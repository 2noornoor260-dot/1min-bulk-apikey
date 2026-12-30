#!/usr/bin/env node
'use strict';
const fs = require('fs');

const SIGNUP_URL = 'https://app.1min.ai/?aff=Kpop&source=copy&referrer_id=69f2d523-b8f5-487f-b1f8-44f2135d0900';
const REFERRER_ID = '69f2d523-b8f5-487f-b1f8-44f2135d0900';

function findChrome() {
  const cands = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/chrome',
    '/opt/google/chrome/chrome',
  ].filter(Boolean);
  for (const c of cands) { try { fs.accessSync(c, fs.constants.X_OK); return c; } catch {} }
  const base = (process.env.HOME || '') + '/.cache/puppeteer/chrome';
  try {
    for (const d of fs.readdirSync(base)) {
      const p = `${base}/${d}/chrome-linux64/chrome`;
      try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
    }
  } catch {}
  throw Object.assign(new Error('no Chrome found — set CHROME_PATH'), { code: 'no-chrome' });
}

function analysePuzzle() {
  const img = [...document.querySelectorAll('img')]
    .map((i) => ({ i, r: i.getBoundingClientRect() }))
    .filter((o) => o.r.width > 150 && o.r.height > 80)
    .sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)[0];
  if (!img) return { ok: false, why: 'no puzzle image' };
  const c = document.createElement('canvas');
  c.width = img.i.naturalWidth || img.r.width;
  c.height = img.i.naturalHeight || img.r.height;
  const ctx = c.getContext('2d');
  try { ctx.drawImage(img.i, 0, 0, c.width, c.height); } catch (e) { return { ok: false, why: 'tainted canvas' }; }
  let data;
  try { data = ctx.getImageData(0, 0, c.width, c.height).data; } catch (e) { return { ok: false, why: 'tainted canvas' }; }
  const W = c.width, H = c.height;
  const colMean = new Float64Array(W);
  for (let x = 0; x < W; x++) {
    let s = 0;
    for (let y = 0; y < H; y++) {
      const p = (y * W + x) * 4;
      s += 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }
    colMean[x] = s / H;
  }
  const win = Math.max(20, Math.floor(W / 8));
  const base = new Float64Array(W);
  for (let x = 0; x < W; x++) {
    let s = 0, n = 0;
    for (let k = -win; k <= win; k++) { const j = x + k; if (j >= 0 && j < W) { s += colMean[j]; n++; } }
    base[x] = s / n;
  }
  let darkX = 0, darkN = 0, lightX = 0, lightN = 0;
  for (let x = 0; x < W; x++) {
    const d = colMean[x] - base[x];
    if (d < -18) { darkX += x; darkN++; }
    if (d > 18) { lightX += x; lightN++; }
  }
  if (!darkN || !lightN) return { ok: false, why: 'no blobs' };
  const xp = darkX / darkN, xg = lightX / lightN;
  const delta = xg - xp;
  if (Math.abs(delta) < 5 || Math.abs(delta) > W * 0.9) return { ok: false, why: 'bad delta ' + delta };
  return { ok: true, delta, xp, xg, W };
}

async function dragSlider(page, targetFrame, delta) {
  const handle = await targetFrame.evaluateHandle(() => {
    const els = [...document.querySelectorAll('div,button,span')]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        if (r.width < 30 || r.width > 90 || r.height < 30 || r.height > 70) return false;
        const bg = getComputedStyle(e).backgroundColor;
        return /»|>>|→/.test(e.textContent || '') || /0, 102, 255|37, 99, 235|59, 130, 246/.test(bg);
      });
    return els[0] || null;
  });
  const el = handle.asElement();
  if (!el) throw new Error('slider handle not found');
  const box = await el.boundingBox();
  if (!box) throw new Error('slider handle has no box');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  const steps = 28;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const ease = 1 - Math.pow(1 - t, 3);
    const jitter = (Math.random() - 0.5) * 2;
    await page.mouse.move(box.x + box.width / 2 + delta * ease + jitter, y + (Math.random() - 0.5) * 1.5);
    await new Promise((r) => setTimeout(r, 8 + Math.random() * 14));
  }
  await page.mouse.up();
}

async function solveSlide(page, targetFrame = page) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const a = await targetFrame.evaluate(analysePuzzle);
    if (a.ok) {
      await dragSlider(page, targetFrame, a.delta);
      const gone = await targetFrame.waitForFunction(
        () => !/Slide to complete the puzzle/i.test(document.body.innerText),
        { timeout: 6000 }
      ).then(() => true).catch(() => false);
      if (gone) return true;
    }
    await targetFrame.evaluate(() => {
      const r = [...document.querySelectorAll('button,[role=button],svg,span,div')].find((e) =>
        /refresh|reload|↻|rotate/i.test(((e.getAttribute && (e.getAttribute('aria-label') || '')) + ' ' + (e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className)) || '')
      );
      const btn = r && (r.closest('button,[role=button]') || r);
      if (btn) btn.click();
    });
    await new Promise((r) => setTimeout(r, 900));
  }
  return false;
}

function loadPuppeteer() {
  try { return require('puppeteer-core'); } catch {}
  try { return require(process.cwd() + '/node_modules/puppeteer-core'); } catch {}
  throw new Error('puppeteer-core not found');
}

async function browserSignup({ email, userName, teamName, timeoutMs = 90000 }) {
  const puppeteer = loadPuppeteer();
  const browser = await puppeteer.launch({
    executablePath: findChrome(),
    headless: false,
    ignoreDefaultArgs: ['--enable-automation'],
    args: [
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1280,900',
      '--hide-scrollbars',
      '--mute-audio',
      '--disable-extensions',
      '--no-first-run',
    ],
  });
  let page;
  try {
    page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    console.log('[step] navigating');
    await page.goto(SIGNUP_URL, { waitUntil: 'networkidle2', timeout: timeoutMs });

    console.log('[step] clicking signup');
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button,a')].find((e) => /sign ?up/i.test(e.textContent || ''));
      if (b) b.click();
    });
    console.log('[step] waiting inputs');
    await page.waitForFunction(() => document.querySelectorAll('input').length >= 3, { timeout: 20000 });

    console.log('[step] filling form');
    const filledInfo = await page.evaluate((email, userName, teamName, ref) => {
      const set = (el, v) => {
        const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        s.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const modal = document.querySelector('[role="dialog"], .ant-modal, .modal') || document.body;
      const inputs = [...modal.querySelectorAll('input')].filter((i) => i.type !== 'hidden' && i.offsetParent);
      const labelOf = (i) => ((i.placeholder || '') + ' ' + (i.name || '') + ' ' + (i.getAttribute('aria-label') || '')).toLowerCase();
      const refInput = inputs.find((i) => (i.value || '').includes(ref) || /refer/i.test(labelOf(i)));
      if (refInput && !refInput.value) set(refInput, ref);
      const teamInput = inputs.find((i) => /team/i.test(labelOf(i)));
      const nameInput = inputs.find((i) => /\bname\b/i.test(labelOf(i)) && i !== teamInput);
      const emailInput = inputs.find((i) => i.type === 'email' || /email/i.test(labelOf(i)));
      if (teamInput) set(teamInput, teamName);
      if (nameInput) set(nameInput, userName);
      if (emailInput) set(emailInput, email);
      return {
        modalFound: modal !== document.body,
        inputCount: inputs.length,
        team: teamInput ? teamInput.value : null,
        name: nameInput ? nameInput.value : null,
        email: emailInput ? emailInput.value : null,
      };
    }, email, userName, teamName, REFERRER_ID);
    console.log('[debug] filled:', JSON.stringify(filledInfo));

    await new Promise((r) => setTimeout(r, 2000));
    console.log('[step] inspecting iframes after fill');
    const modalRect = await page.evaluate(() => {
      const m = document.querySelector('[role="dialog"], .ant-modal, .modal');
      if (!m) return null;
      const r = m.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });
    const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    console.log('[debug] modal rect:', JSON.stringify(modalRect));

    const iframes = await page.$$('iframe');
    console.log('[debug] iframe count:', iframes.length);
    let captchaBox = null;
    for (let i = 0; i < iframes.length; i++) {
      const iframe = iframes[i];
      let box = null;
      try { box = await iframe.boundingBox(); } catch {}
      let frameUrl = null;
      let html = null;
      try {
        const frame = await iframe.contentFrame();
        if (frame) {
          frameUrl = frame.url();
          html = await frame.evaluate(() => (document.body ? document.body.innerHTML.slice(0, 200) : ''));
        }
      } catch (err) {
        html = `[error] ${err.message}`;
      }
      let src = '';
      try { src = await iframe.evaluate((e) => e.src || e.getAttribute('src') || ''); } catch {}
      console.log(`[debug] iframe[${i}]:`, JSON.stringify({ src, frameUrl, box, html }));
      if (!captchaBox && box && box.width > 100 && box.height > 40) {
        const insideModal = !modalRect || (
          box.x >= modalRect.x - 2 &&
          box.y >= modalRect.y - 2 &&
          box.x + box.width <= modalRect.x + modalRect.width + 2 &&
          box.y + box.height <= modalRect.y + modalRect.height + 2
        );
        const inViewport = box.x + box.width > 0 && box.y + box.height > 0 &&
          box.x < viewport.width && box.y < viewport.height;
        if (insideModal && inViewport) {
          captchaBox = { index: i, x: box.x, y: box.y, width: box.width, height: box.height };
        }
      }
    }
    if (!captchaBox) {
      // Fallback for iframes hidden inside a shadow root that page.$$('iframe') cannot see.
      for (const f of page.frames()) {
        if (f === page.mainFrame()) continue;
        try {
          const el = await f.frameElement();
          if (!el) continue;
          const box = await el.boundingBox();
          const html = await f.evaluate(() => (document.body ? document.body.innerHTML.slice(0, 200) : ''));
          console.log('[debug] frameElement:', JSON.stringify({ url: f.url(), box, html }));
          if (box && box.width > 100 && box.height > 40) {
            const insideModal = !modalRect || (
              box.x >= modalRect.x - 2 &&
              box.y >= modalRect.y - 2 &&
              box.x + box.width <= modalRect.x + modalRect.width + 2 &&
              box.y + box.height <= modalRect.y + modalRect.height + 2
            );
            const inViewport = box.x + box.width > 0 && box.y + box.height > 0 &&
              box.x < viewport.width && box.y < viewport.height;
            if (insideModal && inViewport) {
              captchaBox = { source: 'frameElement', frame: f.url(), x: box.x, y: box.y, width: box.width, height: box.height };
              break;
            }
          }
        } catch (err) {
          console.log('[debug] frameElement error:', err.message);
        }
      }
    }
    console.log('[debug] captcha iframe box:', JSON.stringify(captchaBox));

    if (captchaBox) {
      const clickX = captchaBox.x + 28;
      const clickY = captchaBox.y + captchaBox.height / 2;
      console.log('[step] clicking I am human checkbox at:', JSON.stringify({ x: clickX, y: clickY }));
      await page.mouse.click(clickX, clickY);
    } else {
      console.log('[debug] captcha iframe: not found');
    }

    await new Promise((r) => setTimeout(r, 3000));
    console.log('[debug] frames after click:', JSON.stringify(page.frames().map((f) => f.url())));
    try {
      await page.screenshot({ path: 'debug-after-click.png' });
      console.log('[debug] screenshot saved: debug-after-click.png');
    } catch (err) {
      console.log('[debug] screenshot failed:', err.message);
    }
    const afterClickText = await page.evaluate(() => {
      const modal = document.querySelector('[role="dialog"], .ant-modal, .modal');
      return (modal ? modal.innerText : document.body.innerText || '').slice(0, 500);
    });
    console.log('[debug] after click text:', afterClickText);

    console.log('[step] waiting slide puzzle');
    let captchaFrame = page;
    const deadline = Date.now() + 20000;
    let foundPuzzle = false;
    while (Date.now() < deadline) {
      for (const f of page.frames()) {
        try {
          const has = await f.evaluate(() => /Slide to complete the puzzle/i.test(document.body ? document.body.innerText : ''));
          if (has) {
            captchaFrame = f;
            foundPuzzle = true;
            break;
          }
        } catch {}
      }
      if (foundPuzzle) break;
      await new Promise((r) => setTimeout(r, 400));
    }
    if (!foundPuzzle) throw new Error('Waiting failed: 20000ms exceeded');
    console.log('[debug] captcha frame:', captchaFrame.url());
    console.log('[step] solving slide');
    const solved = await solveSlide(page, captchaFrame);
    if (!solved) throw new Error('slide captcha not solved after 4 attempts');

    console.log('[step] submitting');
    const respPromise = page.waitForResponse((r) => /\/auth\/signup(\?|$)/.test(r.url()), { timeout: 30000 });
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((e) => /sign ?up/i.test(e.textContent || '') && !e.disabled);
      if (b) b.click();
    });
    const resp = await respPromise;
    const status = resp.status();
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status, json, text: text.slice(0, 300) };
  } catch (err) {
    if (page) {
      try {
        await page.screenshot({ path: 'debug-fail.png', fullPage: true });
        console.log('[debug] url:', page.url());
        const bodyText = await page.evaluate(() => (document.body ? document.body.innerText : ''));
        console.log('[debug] body:', bodyText.slice(0, 500));
      } catch (debugErr) {
        console.log('[debug] failed to capture:', debugErr.message);
      }
    }
    throw err;
  } finally {
    await browser.close();
  }
}

module.exports = { browserSignup, SIGNUP_URL, REFERRER_ID };

if (require.main === module) {
  const email = process.argv[2] || `test-${Date.now()}@inbound-mailtrap.io`;
  browserSignup({ email, userName: 'TestUser', teamName: 'TestTeam' })
    .then((r) => { console.log(JSON.stringify(r, null, 2)); process.exit(r.status === 200 ? 0 : 1); })
    .catch((e) => { console.error('[fatal]', e.message); process.exit(1); });
}
