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
const GAS_MAIL_URL = process.env.GAS_MAIL_URL || '';
const GAS_MAIL_TOKEN = process.env.GAS_MAIL_TOKEN || '';
const DDG_TOKEN = process.env.DDG_TOKEN || '';
const EXISTING_EMAIL = process.env.EXISTING_EMAIL || '';
const DDG_PROBE = process.env.DDG_PROBE === 'true';
let PREGENERATED_DDG_EMAIL = '';
const DDG_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function randName() {
  const a = 'kravitz,vela,nyx,orin,sable,thorne,quill,brisk'.split(',');
  const w = 'storm,ember,frost,drift,spark,ridge,veil,flux'.split(',');
  const p = (x) => x[Math.floor(Math.random() * x.length)];
  return p(a) + p(w) + Math.floor(Math.random() * 900 + 100);
}

async function exitJson(exit, url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.body != null && !headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { method: opts.method || 'GET', headers, body: opts.body != null ? JSON.stringify(opts.body) : undefined, redirect: 'follow' });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json };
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

function gasUrl(params) {
  if (!GAS_MAIL_URL || !GAS_MAIL_TOKEN) throw new Error('GAS_MAIL_URL and GAS_MAIL_TOKEN are required');
  const qs = new URLSearchParams({ token: GAS_MAIL_TOKEN, ...params });
  return GAS_MAIL_URL + '?' + qs.toString();
}

async function gasMessages(params = {}) {
  const res = await fetch(gasUrl(params), { redirect: 'follow', headers: { Accept: 'application/json' } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!res.ok) throw new Error('Apps Script mail bridge HTTP ' + res.status + ': ' + text.slice(0, 180));
  const list = Array.isArray(json) ? json : (json?.messages || json?.emails || json?.data || []);
  return Array.isArray(list) ? list : [];
}

function messageText(m) {
  return allStrings(m).join(' ').replace(/<[^>]+>/g, ' ');
}

async function probeDuckAddresses() {
  if (!DDG_TOKEN) throw new Error('DDG_TOKEN is required');
  const results = [];
  for (let i = 0; i < 2; i++) {
    if (i) await new Promise((r) => setTimeout(r, 3000));
    const res = await fetch('https://quack.duckduckgo.com/api/email/addresses', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + DDG_TOKEN, 'User-Agent': DDG_USER_AGENT, Accept: 'application/json', 'Content-Length': '0', 'Cache-Control': 'no-cache, no-store' },
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    const raw = json && json.address;
    const email = raw ? (/@duck\.com$/i.test(raw) ? raw : raw + '@duck.com') : '';
    const item = {
      status: res.status,
      email,
      contentType: res.headers.get('content-type') || '',
      cacheControl: res.headers.get('cache-control') || '',
      retryAfter: res.headers.get('retry-after') || '',
    };
    results.push(item);
    console.log('[duck-probe] request=' + (i + 1) + ' ' + JSON.stringify({
      status: item.status, address: item.email,
      isOldDriverAddress: item.email.toLowerCase() === 'driver-wok-stood@duck.com',
      matchesFirst: i === 0 ? false : item.email.toLowerCase() === results[0].email.toLowerCase(),
      contentType: item.contentType, cacheControl: item.cacheControl, retryAfter: item.retryAfter,
    }));
    if (!res.ok || !email) throw new Error('DDG probe request ' + (i + 1) + ' failed: HTTP ' + res.status + ' ' + text.slice(0, 200));
  }
  const old = results.some((x) => x.email.toLowerCase() === 'driver-wok-stood@duck.com');
  const same = results[0].email.toLowerCase() === results[1].email.toLowerCase();
  console.log('[duck-probe] summary ' + JSON.stringify({ oldDriverAddress: old, addressesMatch: same }));
  if (old || same) throw new Error('DDG probe stop: old or duplicate address detected; 1min.ai was not touched');
  PREGENERATED_DDG_EMAIL = results[1].email;
  console.log('[duck-probe] two fresh distinct addresses; continuing with second address');
}

async function mailboxDuck({ avoidEmail = '' } = {}) {
  if (PREGENERATED_DDG_EMAIL) {
    const email = PREGENERATED_DDG_EMAIL;
    PREGENERATED_DDG_EMAIL = '';
    console.log('[duck] using probed fresh address=' + email);
    return { email, address: email.replace(/@duck\.com$/i, ''), inboxId: '', id: 'duck-' + Date.now(), provider: 'duckduckgo' };
  }
  if (!DDG_TOKEN) throw new Error('DDG_TOKEN is required');
  const res = await fetch('https://quack.duckduckgo.com/api/email/addresses', {
    method: 'POST',
    headers: { 'Cache-Control': 'no-cache, no-store', Authorization: 'Bearer ' + DDG_TOKEN, 'User-Agent': DDG_USER_AGENT, Accept: 'application/json', 'Content-Length': '0' },
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  console.log('[duck] address request status=' + res.status);
  if (!res.ok) throw new Error('Duck address HTTP ' + res.status + ': ' + text.slice(0, 200));
  const address = json && json.address;
  if (!address) throw new Error('Duck address response missing address');
  const email = /@duck\.com$/i.test(address) ? address : address + '@duck.com';
  console.log('[duck] generated address=' + email);
  if (avoidEmail && email.toLowerCase() === avoidEmail.toLowerCase()) {
    console.log('[duck] duplicate address returned; waiting 3s and refreshing once');
    await new Promise((r) => setTimeout(r, 3000));
    return mailboxDuck({ avoidEmail: '' });
  }
  return { email, address, inboxId: '', id: 'duck-' + Date.now(), provider: 'duckduckgo' };
}
async function pollMailGas(box, { timeoutMs = 180000, filter, newerThan = 0 }) {
  const alias = box.email;
  const t0 = Date.now();
  const seen = [];
  const dateOf = (m) => m.date || m.timestamp || m.internalDate || m.receivedAt || m.received_at || '';
  const isFresh = (m) => { const d = Date.parse(dateOf(m)); return !newerThan || Number.isNaN(d) || d >= newerThan; };
  const extract = (m) => {
    const body = messageText(m);
    if (filter && !filter(body)) return null;
    if (!isFresh(m)) return null;
    const code = codeFrom(body);
    if (code) return { code };
    const pass = /(?:password|passcode|initial access)[^A-Za-z0-9]{0,80}([A-Za-z0-9!@#$%^&*_-]{6,})/i.exec(body);
    return pass ? { code: pass[1] } : null;
  };
  while (Date.now() - t0 < timeoutMs) {
    try {
      const targeted = await gasMessages({ to: alias, unread_only: 'true', mark_read: 'false', limit: '1' });
      let match = targeted.map(extract).find(Boolean);
      let source = 'to';
      if (!match) {
        const fallback = await gasMessages({ limit: '10', unread_only: 'true', mark_read: 'false' });
        match = fallback.map(extract).find(Boolean);
        source = 'fallback';
      }
      if (match) {
        try {
          if (source === 'to') await gasMessages({ to: alias, unread_only: 'true', mark_read: 'true', limit: '1' });
          else await gasMessages({ unread_only: 'true', mark_read: 'true', limit: '1' });
        } catch {}
        console.log('[mail] 1min.ai message matched via ' + source);
        return { code: match.code, seen, source };
      }
    } catch (e) {
      const tag = 'err:' + e.message;
      if (!seen.includes(tag)) seen.push(tag);
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
  return { code: null, seen, source: null };
}

async function signUp(exit, index) {
  const signupStartedAt = Date.now();
  const box = await mailboxDuck();
  let email = box.email;
  const userName = randName();
  const teamName = randName();

  let teamUuid = null;
  if (BROWSER) {
    const { browserSignup } = require('./browser-signup');
    let r = await browserSignup({ email, userName, teamName, gasMailUrl: GAS_MAIL_URL, gasMailToken: GAS_MAIL_TOKEN });
    if (r.status === 409 && /ACCOUNT_ALREADY_EXISTS|EMAIL_ALREADY_EXISTS/i.test(r.text || '')) {
      throw new Error('signup returned 409 ACCOUNT_ALREADY_EXISTS; stopping without retry on this runner');
    }
    console.log('[debug] browser signup json:', JSON.stringify(r.json || r.text).slice(0, 2500));
    if (r.status === 429) { let retryAfter = ''; try { retryAfter = JSON.parse(r.text).retryAfter || ''; } catch {} throw new Error(`signup rate-limited; retryAfter=${retryAfter || 'unknown'} (no retry on this runner)`); }
    if (r.status !== 200) throw new Error(`browser signup HTTP ${r.status}: ${r.text}`);
    const storedEmail = r.email || (r.json && r.json.user && r.json.user.email);
    if (storedEmail) {
      email = storedEmail;
      box.address = email;
      box.email = email;
      console.log('[mail] generated Duck address:', email);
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
  const pw = await pollMailGas(box, { filter: mailFilter, newerThan: signupStartedAt });
  console.log('[mail] passwordFound=' + Boolean(pw.code) + ' passwordLength=' + (pw.code ? pw.code.length : 0));
  if (!pw.code) console.log('[debug] mail seen:', JSON.stringify((pw.seen || []).slice(0, 5)));
  if (!pw.code) throw new Error(`no initial-password mail in ${email}`);
  let key;
  let teamId;
  if (BROWSER) {
    const { browserLoginAndMint } = require('./browser-signup');
    const loginResult = await browserLoginAndMint({ email, password: pw.code });
    key = loginResult.key;
    teamId = loginResult.teamId;
    console.log('[login] browser login status=' + loginResult.loginStatus + ' key status=' + loginResult.keyStatus);
  } else {
    console.log('[step] logging in as ' + email + ' with initial password (len=' + pw.code.length + ')');
    const li = await exitJson(exit, '${API}/auth/login', { method: 'POST', headers: PANEL_HEADERS, body: { email, password: pw.code } });
    console.log('[debug] login response:', li.status, li.text.slice(0, 300));
    const token2 = li.json && li.json.user && li.json.user.token;
    if (!token2) throw new Error('login HTTP ' + li.status + ': ' + li.text.slice(0, 200));
    teamId = (li.json.user.teams[0] && li.json.user.teams[0].teamId) || teamUuid;
    const created = await exitJson(exit, '${API}/api/teams/' + teamId + '/keys', {
      method: 'POST', headers: { ...PANEL_HEADERS, 'X-Auth-Token': 'Bearer ' + token2 }, body: {},
    });
    const keyObj = created.json && created.json.apiKey;
    key = typeof keyObj === 'string' ? keyObj : (keyObj && (keyObj.key || keyObj.apiKey));
    if (!key) throw new Error('key mint HTTP ' + created.status + ': ' + created.text.slice(0, 160));
  }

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

async function findExistingPassword(email) {
  const messages = await gasMessages({ limit: '20' });
  const normalized = email.toLowerCase();
  const candidates = messages.filter((m) => {
    const body = messageText(m);
    return body.toLowerCase().includes(normalized) && /1min/i.test(body);
  });
  const body = candidates.map(messageText).join('\n');
  const exact = /Password\s+to\s+log\s+in\s+to\s+1min\.AI![\s\S]*?update\s+your\s+password\s+accordingly\.\s*([0-9]{6})/i.exec(body);
  const fallback = /\b([0-9]{6})\b/.exec(body);
  const password = exact ? exact[1] : (fallback ? fallback[1] : null);
  console.log('[mail] existing email messageFound=' + Boolean(candidates.length) + ' passwordFound=' + Boolean(password) + ' passwordLength=' + (password ? password.length : 0));
  return password;
}

async function existingLogin(email) {
  const password = await findExistingPassword(email);
  if (!password) throw new Error('no 1min.ai password message found for existing_email');
  const { browserLoginAndMint } = require('./browser-signup');
  const result = await browserLoginAndMint({ email, password });
  console.log('[login] browser login status=' + result.loginStatus + ' key status=' + result.keyStatus);
  return { email, key: result.key, teamId: result.teamId, box: 'existing-email' };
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
  console.log('[config] hasGasUrl=' + Boolean(GAS_MAIL_URL) + ' hasGasToken=' + Boolean(GAS_MAIL_TOKEN) + ' hasDdgToken=' + Boolean(DDG_TOKEN));
  if (DDG_PROBE && !EXISTING_EMAIL) {
    await probeDuckAddresses();
  }
  console.log(`minting ${COUNT} account(s) — mode: ${EXISTING_EMAIL ? 'existing_email login-only' : (BROWSER ? 'browser (DuckDuckGo alias, auto slide-captcha)' : 'HTTP')}, mail bridge: Google Apps Script`);
  const accounts = loadAccounts();
  let made = 0;
  if (EXISTING_EMAIL) {
    try {
      const a = await existingLogin(EXISTING_EMAIL);
      appendKey(a.key);
      accounts.push({ ...a, status: 'ok', at: new Date().toISOString() });
      made = 1;
      console.log('[1/1] ok — ' + a.email);
    } catch (e) {
      console.error('[1/1] fail — ' + e.message);
      accounts.push({ status: 'fail', error: e.message, at: new Date().toISOString() });
    }
    saveAccounts(accounts);
    console.log('done — ' + made + '/1 key(s) in ' + KEYS_FILE);
    process.exit(made > 0 ? 0 : 1);
  }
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
