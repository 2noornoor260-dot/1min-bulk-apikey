#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');

const API = 'https://api.1min.ai';
const PANEL_HEADERS = {
  'Content-Type': 'application/json',
  'X-App-Version': '1.0.0',
  'X-Client-Platform': 'web',
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) 1min-bulk/1.1',
};
const KEYS_FILE = 'keys.txt';
const ACCOUNTS_FILE = 'accounts.json';

function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const has = (f) => process.argv.includes(f);

const COUNT = parseInt(arg('--count', '1'), 10);
const BROWSER = has('--browser');
const GAP = parseInt(arg('--gap', BROWSER ? '8000' : '15000'), 10);
const MT_TOKEN = process.env.ONEMIN_MAILTRAP_TOKEN || arg('--mailtrap-token', '');
const MT_FOLDER = arg('--mt-folder', '1min-bulk');
const MAIL_PROVIDER = process.env.MAIL_PROVIDER || arg('--mail-provider', 'mailtrap');
const STATIC_EMAIL = process.env.STATIC_EMAIL || arg('--static-email', '');

function randName() {
  const a = 'kravitz,vela,nyx,orin,sable,thorne,quill,brisk'.split(',');
  const w = 'storm,ember,frost,drift,spark,ridge,veil,flux'.split(',');
  const p = (x) => x[Math.floor(Math.random() * x.length)];
  return p(a) + p(w) + Math.floor(Math.random() * 900 + 100);
}

async function exitJson(exit, url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.body != null && !headers['Content-Type'] && !headers['content-type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers,
    body: opts.body != null ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json };
}

async function mtCall(exit, method, endpoint, body) {
  if (!MT_TOKEN) throw new Error('ONEMIN_MAILTRAP_TOKEN is required');
  const r = await exitJson(exit, `https://mailtrap.io/api${endpoint}`, {
    method,
    body,
    headers: { Authorization: `Bearer ${MT_TOKEN}`, Accept: 'application/json' },
  });
  if (r.status >= 400) {
    throw new Error(`Mailtrap ${method} ${endpoint} -> HTTP ${r.status}: ${r.text.slice(0, 160)}`);
  }
  return r.json;
}

function allStrings(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => allStrings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => allStrings(x, out));
  return out;
}

function codeFrom(text) {
  const s = String(text || '').replace(/\s+/g, ' ');
  const near = /(?:code|kod|otp|verification|password)[^0-9]{0,120}(\d{6})(?!\d)/i.exec(s);
  if (near) return near[1];
  const any = /\b(\d{6})\b/.exec(s);
  return any ? any[1] : null;
}

async function mailbox(exit) {
  const foldersRaw = await mtCall(exit, 'GET', '/inbound/folders');
  const folders = Array.isArray(foldersRaw) ? foldersRaw : foldersRaw?.folders || foldersRaw?.data || [];
  let folder = folders.find((f) => f.name === MT_FOLDER);
  if (!folder) {
    folder = await mtCall(exit, 'POST', '/inbound/folders', { name: MT_FOLDER });
  }
  if (!folder || !folder.id) {
    throw new Error(`Mailtrap folder failed: ${JSON.stringify(folder).slice(0, 140)}`);
  }
  const inbox = await mtCall(exit, 'POST', `/inbound/folders/${folder.id}/inboxes`, {
    name: `box-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
  });
  const address = inbox && (inbox.address || inbox.email);
  if (!inbox || !address) {
    throw new Error(`Mailtrap inbox creation failed: ${JSON.stringify(inbox).slice(0, 140)}`);
  }
  return { ...inbox, email: address, address, inboxId: inbox.id };
}

async function pollMail(exit, box, { timeoutMs = 150000, filter }) {
  const t0 = Date.now();
  const seen = [];
  while (Date.now() - t0 < timeoutMs) {
    try {
      const raw = await mtCall(exit, 'GET', `/inbound/inboxes/${box.inboxId}/threads`);
      const list = Array.isArray(raw) ? raw : raw?.data || raw?.threads || [];
      for (const m of list) {
        const body = allStrings(m).join(' ');
        if (filter && !filter(body)) continue;
        const code = codeFrom(body);
        if (code) return { code, seen };
        seen.push(body.slice(0, 60));
      }
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 4000));
  }
  return { code: null, seen };
}

async function tempmailLolCall(method, endpoint, body) {
  const headers = { Accept: 'application/json', 'User-Agent': 'TempMailPythonAPI/3.0' };
  if (body != null) headers['Content-Type'] = 'application/json';
  const r = await exitJson(null, `https://api.tempmail.lol/v2${endpoint}`, { method, body, headers });
  if (r.status >= 400) throw new Error(`tempmail.lol ${method} ${endpoint} HTTP ${r.status}: ${r.text.slice(0, 160)}`);
  return r.json || {};
}

async function mailboxTempmailLol() {
  const j = await tempmailLolCall('POST', '/inbox/create', { domain: null, prefix: null });
  if (!j.address || !j.token) throw new Error(`tempmail.lol create failed: ${JSON.stringify(j).slice(0, 160)}`);
  console.log(`[mail] tempmail.lol address: ${j.address}`);
  return { email: j.address, address: j.address, inboxId: j.token, id: j.token, provider: 'tempmail_lol' };
}

async function pollMailTempmailLol(box, { timeoutMs = 150000, filter }) {
  const t0 = Date.now();
  const seen = [];
  while (Date.now() - t0 < timeoutMs) {
    try {
      const j = await tempmailLolCall('GET', `/inbox?token=${encodeURIComponent(box.inboxId)}`);
      if (j.expired) throw new Error('tempmail.lol token expired');
      const emails = Array.isArray(j.emails) ? j.emails : [];
      for (const m of emails) {
        const body = `${m.subject || ''} ${m.body || ''} ${m.html || ''}`;
        if (filter && !filter(body)) continue;
        const code = codeFrom(body);
        if (code) return { code, seen };
        seen.push(body.slice(0, 80));
      }
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 4000));
  }
  return { code: null, seen };
}

async function emailnatorCall(method, endpoint, body) {
  const headers = {
    Accept: 'application/json',
    'User-Agent': 'Mozilla/5.0',
    Referer: 'https://www.emailnator.com/',
    Origin: 'https://www.emailnator.com',
  };
  if (body != null) headers['Content-Type'] = 'application/json';
  const r = await exitJson(null, `https://www.emailnator.com${endpoint}`, { method, body, headers });
  if (r.status >= 400) throw new Error(`emailnator ${method} ${endpoint} HTTP ${r.status}: ${r.text.slice(0, 160)}`);
  return r.json || {};
}

async function mailboxEmailnator() {
  let email = STATIC_EMAIL;
  if (!email) {
    const j = await emailnatorCall('POST', '/api/generate-email', { ids: [2] });
    if (!j.email) throw new Error(`emailnator generate failed: ${JSON.stringify(j).slice(0, 160)}`);
    email = j.email;
  }
  const base = email.replace(/\+[^@]*(?=@)/, '');
  // Verify inbox is reachable before signing up.
  await emailnatorCall('POST', '/api/message-list', { email: base, limit: 1 });
  console.log(`[mail] emailnator address: ${base} (from ${email})`);
  return { email: base, address: base, inboxId: base, id: base, since: Math.floor(Date.now() / 1000) - 30, provider: 'emailnator' };
}

async function pollMailEmailnator(box, { timeoutMs = 150000, filter }) {
  const t0 = Date.now();
  const seen = [];
  while (Date.now() - t0 < timeoutMs) {
    try {
      const list = await emailnatorCall('POST', '/api/message-list', { email: box.inboxId, limit: 20 });
      const msgs = Array.isArray(list.messages) ? list.messages : [];
      for (const m of msgs) {
        if (m.timestamp && box.since && m.timestamp < box.since) continue;
        const meta = `${m.from || ''} ${m.subject || ''}`;
        const full = await emailnatorCall('GET', `/api/message/${encodeURIComponent(m.id)}`);
        const content = full.content || full.body || '';
        const body = `${meta} ${content}`;
        if (filter && !filter(body)) continue;
        const code = codeFrom(body.replace(/<[^>]+>/g, ' '));
        if (code) return { code, seen };
        seen.push(`${m.from || ''} | ${m.subject || ''}`.slice(0, 100));
      }
    } catch (e) {
      const tag = `err:${e.message}`;
      if (!seen.includes(tag)) seen.push(tag);
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
  return { code: null, seen };
}

async function mailboxStatic() {
  if (!STATIC_EMAIL) throw new Error('MAIL_PROVIDER=static requires STATIC_EMAIL');
  console.log(`[mail] static address: ${STATIC_EMAIL}`);
  return { email: STATIC_EMAIL, address: STATIC_EMAIL, inboxId: STATIC_EMAIL, id: STATIC_EMAIL, provider: 'static' };
}

async function guerrillaCall(params) {
  const qs = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&');
  const r = await exitJson(null, `https://api.guerrillamail.com/ajax.php?${qs}`);
  if (r.status >= 400) throw new Error(`guerrilla HTTP ${r.status}: ${r.text.slice(0, 120)}`);
  return r.json || {};
}

async function mailboxGuerrilla() {
  const init = await guerrillaCall({ f: 'get_email_address', lang: 'en' });
  const sid = init.sid_token;
  if (!sid) throw new Error(`guerrilla init failed: ${JSON.stringify(init).slice(0, 140)}`);
  const user = 'u' + Date.now().toString(36) + Math.floor(Math.random() * 10000);
  const set = await guerrillaCall({ f: 'set_email_user', email_user: user, lang: 'en', sid_token: sid });
  const email = set.email_addr || `${user}@guerrillamailblock.com`;
  console.log(`[mail] guerrilla address: ${email}`);
  return { email, address: email, sid, inboxId: email, id: email, provider: 'guerrilla' };
}

async function pollMailGuerrilla(box, { timeoutMs = 150000, filter }) {
  const t0 = Date.now();
  const seen = [];
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await guerrillaCall({ f: 'check_email', seq: 0, sid_token: box.sid });
      const list = Array.isArray(r.list) ? r.list : [];
      for (const m of list) {
        if (!m || !m.mail_id || String(m.mail_id) === '0') continue;
        let body = '';
        try {
          const full = await guerrillaCall({ f: 'fetch_email', email_id: m.mail_id, sid_token: box.sid });
          body = `${m.mail_subject || ''} ${full.mail_body || ''} ${full.mail_text || ''} ${full.mail_excerpt || ''}`;
        } catch (e) {
          body = `${m.mail_subject || ''} ${m.mail_excerpt || ''}`;
        }
        if (filter && !filter(body)) continue;
        const code = codeFrom(body);
        if (code) return { code, seen };
        seen.push(body.slice(0, 60));
      }
    } catch (e) {}
    await new Promise((res) => setTimeout(res, 4000));
  }
  return { code: null, seen };
}

async function signUp(exit, index) {
  const box = MAIL_PROVIDER === 'guerrilla'
    ? await mailboxGuerrilla()
    : MAIL_PROVIDER === 'tempmail_lol'
      ? await mailboxTempmailLol()
      : MAIL_PROVIDER === 'emailnator'
        ? await mailboxEmailnator()
        : MAIL_PROVIDER === 'static'
          ? await mailboxStatic()
          : await mailbox(exit);
  let email = box.email;
  const userName = randName();
  const teamName = randName();

  let teamUuid = null;
  if (BROWSER) {
    const { browserSignup } = require('./browser-signup');
    const r = await browserSignup({ email, userName, teamName });
    console.log('[debug] browser signup json:', JSON.stringify(r.json || r.text).slice(0, 2500));
    if (r.status === 429) throw new Error(`signup rate-limited on this exit: ${r.text} (rotate the exit)`);
    if (r.status !== 200) throw new Error(`browser signup HTTP ${r.status}: ${r.text}`);
    const storedEmail = r.json && r.json.user && r.json.user.email;
    if (storedEmail && storedEmail !== email) {
      console.log('[debug] signup normalized email:', storedEmail);
      email = storedEmail;
      if (MAIL_PROVIDER === 'emailnator') {
        box.inboxId = email;
        box.address = email;
        box.email = email;
      }
    }
    teamUuid = r.json && (
      (r.json.teams && r.json.teams[0] && r.json.teams[0].team && r.json.teams[0].team.uuid) ||
      (r.json.user && r.json.user.teams && r.json.user.teams[0] && r.json.user.teams[0].team && r.json.user.teams[0].team.uuid)
    );
  } else {
    const { REFERRER_ID } = require('./browser-signup');
    const ch = await exitJson(exit, `${API}/auth/signup-challenge`, { method: 'POST', headers: PANEL_HEADERS, body: { email } });
    const challengeId = ch.json && ch.json.challengeId;
    if (!challengeId) throw new Error(`signup-challenge HTTP ${ch.status}: ${ch.text.slice(0, 140)}`);
    const token = await solveTurnstile(challengeId, exit);
    const su = await exitJson(exit, `${API}/auth/signup`, {
      method: 'POST', headers: PANEL_HEADERS,
      body: { email, userName, teamName, cfTurnstileToken: token, cfTurnstileChallengeId: challengeId, referrerId: REFERRER_ID },
    });
    if (su.status === 429) throw new Error(`signup rate-limited on this exit: ${su.text.slice(0, 140)}`);
    if (su.status !== 200) throw new Error(`signup HTTP ${su.status}: ${su.text.slice(0, 200)}`);
    teamUuid = su.json.teams[0].team.uuid;
  }
  if (!teamUuid) throw new Error('signup returned no team uuid');

  const mailFilter = (b) => /1min/i.test(b) || /password to log in|initial access/i.test(b);
  const pw = MAIL_PROVIDER === 'guerrilla'
    ? await pollMailGuerrilla(box, { filter: mailFilter })
    : MAIL_PROVIDER === 'tempmail_lol'
      ? await pollMailTempmailLol(box, { filter: mailFilter })
      : MAIL_PROVIDER === 'emailnator'
        ? await pollMailEmailnator(box, { filter: mailFilter })
        : MAIL_PROVIDER === 'static'
          ? (console.log('[mail] static provider: no mailbox polling, signup acceptance is the only signal'), { code: null, seen: [] })
          : await pollMail(exit, box, { filter: mailFilter });
  if (!pw.code) console.log('[debug] mail seen:', JSON.stringify((pw.seen || []).slice(0, 5)));
  if (!pw.code) throw new Error(`no initial-password mail in ${email}`);
  console.log(`[step] logging in as ${email} with initial password (len=${pw.code.length})`);
  const li = await exitJson(exit, `${API}/auth/login`, { method: 'POST', headers: PANEL_HEADERS, body: { email, password: pw.code } });
  console.log('[debug] login response:', li.status, li.text.slice(0, 300));
  const token2 = li.json && li.json.user && li.json.user.token;
  if (!token2) throw new Error(`login HTTP ${li.status}: ${li.text.slice(0, 200)}`);
  const teamId = (li.json.user.teams[0] && li.json.user.teams[0].teamId) || teamUuid;
  const created = await exitJson(exit, `${API}/api/teams/${teamId}/keys`, {
    method: 'POST', headers: { ...PANEL_HEADERS, 'X-Auth-Token': `Bearer ${token2}` }, body: {},
  });
  const keyObj = created.json && created.json.apiKey;
  const key = typeof keyObj === 'string' ? keyObj : (keyObj && (keyObj.key || keyObj.apiKey));
  if (!key) throw new Error(`key mint HTTP ${created.status}: ${created.text.slice(0, 160)}`);

  const gate = await exitJson(exit, `${API}/openai/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: { model: 'deepseek-flash', messages: [{ role: 'user', content: 'hi' }], max_tokens: 16 },
  });
  const msg = gate.json && gate.json.choices && gate.json.choices[0] && gate.json.choices[0].message;
  if (gate.status !== 200 || !msg || !(msg.content || msg.reasoning_content)) {
    throw new Error(`chat gate HTTP ${gate.status}: ${gate.text.slice(0, 160)}`);
  }
  return { email, key, teamId, box: box.id };
}

async function solveTurnstile(challengeId, exit) {
  const { solveCaptcha } = require('./solver');
  const r = await solveCaptcha({ type: 'turnstile', sitekey: '0x4AAAAAADlG3pCk8mNqMU5i', url: 'https://app.1min.ai/', proxy: null, cdata: challengeId, action: 'signup' });
  if (!r || !r.token) throw new Error('turnstile solver gave nothing');
  return r.token;
}

function appendKey(key) {
  fs.appendFileSync(KEYS_FILE, (fs.existsSync(KEYS_FILE) && fs.statSync(KEYS_FILE).size ? '\n' : '') + key + '\n');
}
function loadAccounts() { try { return JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8')); } catch { return []; } }
function saveAccounts(l) { fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(l, null, 2) + '\n'); }

async function main() {
  console.log(`minting ${COUNT} account(s) — mode: ${BROWSER ? 'browser (referral link, auto slide-captcha)' : 'HTTP'}, mail provider: ${MAIL_PROVIDER}`);
  const accounts = loadAccounts();
  let made = 0;
  for (let i = 0; i < COUNT; i++) {
    try {
      const a = await signUp(null, i);
      appendKey(a.key);
      accounts.push({ ...a, status: 'ok', at: new Date().toISOString() });
      made++;
      console.log(`[${i + 1}/${COUNT}] ok — ${a.email}`);
    } catch (e) {
      console.error(`[${i + 1}/${COUNT}] fail — ${e.message}`);
      accounts.push({ status: 'fail', error: e.message, at: new Date().toISOString() });
    }
    saveAccounts(accounts);
    if (i < COUNT - 1) await new Promise((r) => setTimeout(r, GAP));
  }
  console.log(`done — ${made}/${COUNT} key(s) in ${KEYS_FILE}`);
  process.exit(made > 0 ? 0 : 1);
}

main().catch((e) => { console.error('[fatal]', e.message); process.exit(1); });
