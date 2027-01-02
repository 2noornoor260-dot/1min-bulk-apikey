#!/usr/bin/env node
'use strict';
require('node:dns').setDefaultResultOrder('ipv4first');
const RUN_START = Date.now();
const DEBUG = process.env.DEBUG_DIAGNOSTICS === '1';
const _log = console.log.bind(console); console.log = (...args) => { const s=args.map(String).join(' '); if (!DEBUG && (/\[debug\]|outerHTML|scores=|dom-root|dom-el|dom-key/.test(s))) return; _log('[+' + (Date.now()-RUN_START) + 'ms] ' + s); };

const fs = require('fs');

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

const has = (flag) => process.argv.includes(flag);
const COUNT = Math.max(1, parseInt(arg('--count', '1'), 10) || 1);
const BROWSER = has('--browser');
const GAP = parseInt(arg('--gap', BROWSER ? '8000' : '15000'), 10);
const DROPMAIL_TOKEN = process.env.DROPMAIL_TOKEN || '';
const DDG_TOKEN = process.env.DDG_TOKEN || '';
const EXISTING_EMAIL = process.env.EXISTING_EMAIL || '';

const { DropMailClient, messageText } = require('./dropmail');
const { createDuckAccount } = require('./duck-account');

function randName() {
  const a = 'kravitz,vela,nyx,orin,sable,thorne,quill,brisk'.split(',');
  const w = 'storm,ember,frost,drift,spark,ridge,veil,flux'.split(',');
  const pick = (items) => items[Math.floor(Math.random() * items.length)];
  return pick(a) + pick(w) + Math.floor(Math.random() * 900 + 100);
}

async function exitJson(url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.body != null && !headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, {
    method: opts.method || 'GET',
    headers,
    body: opts.body != null ? JSON.stringify(opts.body) : undefined,
    redirect: 'follow',
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: response.status, text, json };
}

function sixDigitCode(text) {
  const value = String(text || '').replace(/\s+/g, ' ');
  const near = /(?:code|otp|verification|password|passcode|initial access)[^0-9]{0,120}(\d{6})(?!\d)/i.exec(value);
  const any = /\b(\d{6})\b/.exec(value);
  return (near && near[1]) || (any && any[1]) || null;
}

async function legacyDuckAddress({ avoid = '' } = {}) {
  if (!DDG_TOKEN) throw new Error('DDG_TOKEN fallback was selected but DDG_TOKEN is empty');
  const response = await fetch('https://quack.duckduckgo.com/api/email/addresses', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + DDG_TOKEN,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/json',
      'Content-Length': '0',
      'Cache-Control': 'no-cache, no-store',
    },
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!response.ok) throw new Error('DuckDuckGo legacy address HTTP ' + response.status);
  const raw = json && json.address;
  const email = raw ? (/@duck\.com$/i.test(raw) ? raw : raw + '@duck.com') : '';
  if (!email) throw new Error('DuckDuckGo legacy address response missing address');
  if (avoid && email.toLowerCase() === avoid.toLowerCase()) throw new Error('DuckDuckGo legacy address repeated');
  console.log('[ddg] legacy DDG_TOKEN fallback selected; addressReceived=true');
  return email.toLowerCase();
}

async function poll1minPassword(mailClient, session, targetAddresses, startedAt) {
  if (!session) throw new Error('DropMail session unavailable; cannot poll 1min.ai activation mail');
  const result = await mailClient.poll(session.id, {
    timeoutMs: 180000,
    startedAt,
    targetAddresses: [...targetAddresses, session.address],
    matcher: ({ text }) => {
      if (!/1min(?:\.ai)?/i.test(text)) return null;
      const code = sixDigitCode(text);
      return code ? { code } : null;
    },
  });
  console.log('[mail] 1minMessageMatched=true passwordLength=' + result.code.length);
  return result.code;
}

async function createOrReuseDuckAddress(mailClient, session, usedPrivateAddresses, { allowLegacyFallback = false } = {}) {
  if (allowLegacyFallback && DDG_TOKEN) {
    const email = await legacyDuckAddress({ avoid: [...usedPrivateAddresses][0] || '' });
    if (usedPrivateAddresses.has(email)) throw new Error('DuckDuckGo legacy address was already used');
    usedPrivateAddresses.add(email);
    return { email, source: 'DDG_TOKEN fallback', accessTokenCaptured: false };
  }
  const account = await createDuckAccount({
    mailClient,
    session,
    usedPrivateAddresses,
    timeoutMs: 120000,
  });
  console.log('[ddg] accountCreated=true privateAddressReceived=true accessTokenCaptured=' + account.accessTokenCaptured);
  return { email: account.privateAddress, source: 'DropMail + new DDG account', accessTokenCaptured: account.accessTokenCaptured };
}

async function create1minAccount({ mailClient, session, usedPrivateAddresses, index, allowLegacyFallback = false }) {
  const totalStart = Date.now();
  if (!BROWSER) throw new Error('Test flow requires --browser to preserve the Tencent Sign Up/Log In checks');
  const signupStartedAt = Date.now();
  const ddg = await createOrReuseDuckAddress(mailClient, session, usedPrivateAddresses, { allowLegacyFallback });
  const ddgMs = Date.now() - totalStart;
  const email = ddg.email;
  const userName = randName();
  const teamName = randName();
  const { browserSignup, browserLoginAndMint, createCroxySession, closeCroxySession } = require('./browser-signup');
  const croxySession = process.env.USE_CROXYPROXY === '1'
    ? await createCroxySession(index + 1, COUNT) : null;
  try {

  const signup = await browserSignup({ email, userName, teamName, croxySession });
  const signupMs = Date.now() - totalStart - ddgMs;
  if (signup.status === 409 && /ACCOUNT_ALREADY_EXISTS|EMAIL_ALREADY_EXISTS/i.test(signup.text || '')) {
    throw new Error('1min.ai signup returned an existing-account response');
  }
  if (signup.status === 429) throw new Error('1min.ai signup rate-limited on this exit');
  if (signup.status !== 200) throw new Error('1min.ai signup HTTP ' + signup.status);
  console.log('[1min] signupAccepted=true responseStatus=' + signup.status);

  const teamUuid = signup.json && (
    (signup.json.teams && signup.json.teams[0] && signup.json.teams[0].team && signup.json.teams[0].team.uuid) ||
    (signup.json.user && signup.json.user.teams && signup.json.user.teams[0] && signup.json.user.teams[0].team && signup.json.user.teams[0].team.uuid)
  );
  if (!teamUuid) throw new Error('1min.ai signup returned no team uuid');

  const passwordStart = Date.now();
  const password = await poll1minPassword(mailClient, session, [email], signupStartedAt);
  const dropmailMs = Date.now() - passwordStart;
  const loginResult = await browserLoginAndMint({ email, password, croxySession });
  const loginMs = Date.now() - totalStart - ddgMs - signupMs;
  console.log('[login] browserLoginStatus=' + loginResult.loginStatus + ' keyHttpStatus=' + loginResult.keyStatus + ' keyCreated=' + Boolean(loginResult.key));
  if (!loginResult.key) throw new Error('1min.ai key creation returned no key');

  const gate = await exitJson(API + '/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + loginResult.key },
    body: { model: 'deepseek-flash', messages: [{ role: 'user', content: 'hi' }], max_tokens: 16 },
  });
  const msg = gate.json && gate.json.choices && gate.json.choices[0] && gate.json.choices[0].message;
  if (gate.status !== 200 || !msg || !(msg.content || msg.reasoning_content)) {
    throw new Error('1min.ai chat gate HTTP ' + gate.status);
  }
  const totalMs = Date.now() - totalStart;
  const clipMs = global.__clipMs || 0;
  const keyMs = loginResult.keyMs || 0;
  console.log('[profile] ddgMs=' + ddgMs + ' clipMs=' + clipMs + ' dropmailMs=' + dropmailMs + ' signupWaitEmailMs=' + dropmailMs + ' signupMs=' + signupMs + ' loginCaptchaMs=' + loginMs + ' loginMs=' + loginMs + ' keyMs=' + keyMs + ' totalMs=' + totalMs);
  return { email, key: loginResult.key, teamId: loginResult.teamId, box: session.id, index };
  } finally {
    await closeCroxySession(croxySession);
  }
}

function appendKey(key) {
  fs.appendFileSync(KEYS_FILE, (fs.existsSync(KEYS_FILE) && fs.statSync(KEYS_FILE).size ? '\n' : '') + key + '\n');
}

function loadAccounts() {
  try { return JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8')); } catch { return []; }
}

function saveAccounts(accounts) {
  fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(accounts, null, 2) + '\n');
}

async function main() {
  if (EXISTING_EMAIL) throw new Error('EXISTING_EMAIL is not supported by the DropMail-only Test flow');
  if (!DROPMAIL_TOKEN) throw new Error('DROPMAIL_TOKEN is required');
  if (!BROWSER) throw new Error('Run the Test diagnostic with --browser');

  const mailClient = new DropMailClient(DROPMAIL_TOKEN);
  let session = null;
  let allowLegacyFallback = false;
  try {
    session = await mailClient.introduceSession();
  } catch (error) {
    if (process.env.USE_CROXYPROXY === '1') throw error;
    if (!DDG_TOKEN) throw error;
    allowLegacyFallback = true;
    console.error('[dropmail] introduceSession failed; DDG_TOKEN fallback allowed for this run only');
  }
  if (!session && !allowLegacyFallback) throw new Error('DropMail session unavailable');
  console.log('[config] dropMailSessionReady=' + Boolean(session) + ' addressDomain=' + (session ? session.address.split('@').pop() : 'unavailable') + ' hasDdgFallback=' + Boolean(allowLegacyFallback));
  console.log('minting ' + COUNT + ' account(s) — mode: browser, mail: DropMail GraphQL, max-parallel=1');

  const accounts = loadAccounts();
  const usedPrivateAddresses = new Set();
  let made = 0;
  for (let i = 0; i < COUNT; i++) {
    const accountStartedAt = Date.now();
    let accountStatus = 'failed';
    try {
      const account = await create1minAccount({ mailClient, session, usedPrivateAddresses, index: i, allowLegacyFallback });
      appendKey(account.key);
      accounts.push({ email: account.email, teamId: account.teamId, box: account.box, status: 'ok', at: new Date().toISOString() });
      made++;
      accountStatus = 'ok';
      console.log('[' + (i + 1) + '/' + COUNT + '] ok — email=' + account.email + ' keySaved=true');
    } catch (error) {
      console.error('[' + (i + 1) + '/' + COUNT + '] fail — ' + String(error.message || error).slice(0, 300));
      accounts.push({ status: 'fail', error: String(error.message || error).slice(0, 300), at: new Date().toISOString() });
      if (error.ddgIpRateLimited) {
        console.error('[ddg] ddgIpRateLimited=true; ending this session for IP rotation');
        saveAccounts(accounts);
        process.exit(1);
      }
    } finally {
      if (process.env.USE_CROXYPROXY === '1') {
        console.log('[croxy-result] account=' + (i + 1) + '/' + COUNT
          + ' status=' + accountStatus + ' durationMs=' + (Date.now() - accountStartedAt));
      }
    }
    saveAccounts(accounts);
    if (i < COUNT - 1) await new Promise((resolve) => setTimeout(resolve, GAP));
  }
  console.log('done — ' + made + '/' + COUNT + ' key(s) saved in ' + KEYS_FILE);
  process.exit(made > 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('[fatal] ' + String(error.message || error).slice(0, 300));
  process.exit(1);
});

