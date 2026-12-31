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

async function mailboxDuck() {
  console.log('[mail] DuckDuckGo Email Protection: requesting a new private address');
  return { email: '', address: '', inboxId: '', id: 'duck-' + Date.now(), provider: 'duckduckgo' };
}

async function pollMailGas(box, { timeoutMs = 180000, filter }) {
  const alias = box.email;
  const t0 = Date.now();
  const seen = [];
  while (Date.now() - t0 < timeoutMs) {
    try {
      const targeted = await gasMessages({ to: alias, unread_only: 'true', mark_read: 'true', limit: '1' });
      const fallback = targeted.length ? targeted : await gasMessages({ limit: '10', unread_only: 'true' });
      for (const m of fallback) {
        const body = messageText(m);
        if (alias && !body.toLowerCase().includes(alias.toLowerCase())) continue;
        if (filter && !filter(body)) continue;
        const code = codeFrom(body);
        if (code) return { code, seen };
        const pass = /(?:password|passcode|initial access)[^A-Za-z0-9]{0,80}([A-Za-z0-9!@#$%^&*_-]{6,})/i.exec(body);
        if (pass) return { code: pass[1], seen };
        seen.push(body.slice(0, 120));
      }
    } catch (e) {
      const tag = 'err:' + e.message;
      if (!seen.includes(tag)) seen.push(tag);
    }
    await new Promise((r) => setTimeout(r, 4000));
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
