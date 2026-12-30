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

async function dismissOnboarding(page) {
  const info = await page.evaluate(() => {
    const rectOf = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let tn = null;
    let n;
    while ((n = tw.nextNode())) {
      if ((n.textContent || '').includes('Workspace Management')) { tn = n; break; }
    }
    if (!tn) return { found: false };
    let node = tn.parentElement;
    let closeEl = null;
    let popupEl = null;
    for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
      if (node === document.body || node === document.documentElement) break;
      const nr = node.getBoundingClientRect();
      if (nr.width > 700 || nr.height > 700) break;
      const cands = [...node.querySelectorAll('button, [role="button"], [class*="close" i], [aria-label*="close" i], [title*="close" i], svg, div, span')]
        .filter((el) => {
          if (el === node) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 6 || r.height < 6 || r.width > 80 || r.height > 80) return false;
          const cls = typeof el.className === 'string' ? el.className : '';
          const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + cls + ' ' + (el.textContent || '')).trim();
          return /close|dismiss|إغلاق|×|✕|✖/i.test(label);
        });
      if (cands.length) {
        const score = (el) => {
          const r = el.getBoundingClientRect();
          return Math.abs(r.y - nr.y) + Math.abs((nr.x + nr.width) - (r.x + r.width));
        };
        cands.sort((a, b) => score(a) - score(b));
        closeEl = cands[0];
        popupEl = node;
        break;
      }
    }
    if (!closeEl) return { found: true, closed: false, titleBox: rectOf(tn.parentElement) };
    closeEl.setAttribute('data-ai-onboarding-close', '1');
    return {
      found: true,
      closed: false,
      popupBox: rectOf(popupEl),
      closeBox: rectOf(closeEl),
      closeTag: closeEl.tagName,
      closeClass: typeof closeEl.className === 'string' ? closeEl.className.slice(0, 120) : '',
      closeLabel: ((closeEl.getAttribute('aria-label') || '') + ' ' + (closeEl.textContent || '')).trim().slice(0, 60),
      popupOuterHTML: (popupEl.outerHTML || '').slice(0, 1200),
    };
  });
  if (!info.found) return info;
  if (!info.closeBox) {
    console.log('[debug] onboarding found but close button not found:', JSON.stringify(info));
    return info;
  }
  const x = info.closeBox.x + info.closeBox.width / 2;
  const y = info.closeBox.y + info.closeBox.height / 2;
  console.log('[debug] onboarding close X:', JSON.stringify({ ...info, click: { x, y } }));
  await page.mouse.click(x, y);
  await new Promise((r) => setTimeout(r, 700));
  const stillVisible = await page.evaluate(() => /Workspace Management/.test(document.body ? document.body.innerText : ''));
  if (stillVisible) {
    await page.evaluate(() => {
      const btn = document.querySelector('[data-ai-onboarding-close]');
      if (btn) btn.click();
    });
    await new Promise((r) => setTimeout(r, 500));
  }
  const closed = !(await page.evaluate(() => /Workspace Management/.test(document.body ? document.body.innerText : '')));
  return { ...info, closed };
}

async function locateHumanCheckbox(page) {
  return page.evaluate(() => {
    const rectOf = (r) => ({ x: r.x, y: r.y, width: r.width, height: r.height });
    const modal = document.querySelector('[role="dialog"], .ant-modal, .modal') || document.body;
    const modalFound = modal !== document.body;

    const shadowHosts = [];
    const scanShadow = (root) => {
      let els = [];
      try { els = [...root.querySelectorAll('*')]; } catch {}
      for (const el of els) {
        if (el.shadowRoot) {
          shadowHosts.push({
            tag: el.tagName,
            id: el.id || '',
            cls: typeof el.className === 'string' ? el.className.slice(0, 120) : '',
            text: (el.shadowRoot.textContent || '').trim().slice(0, 200),
          });
          scanShadow(el.shadowRoot);
        }
      }
    };
    scanShadow(modal);

    const findTextNode = (root, visited) => {
      if (visited.has(root)) return null;
      visited.add(root);
      let tw;
      try { tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); } catch { return null; }
      let n;
      while ((n = tw.nextNode())) {
        if (/i\s*am\s*human/i.test((n.textContent || '').replace(/\s+/g, ' '))) return n;
      }
      let els = [];
      try { els = [...root.querySelectorAll('*')]; } catch {}
      for (const el of els) {
        if (el.shadowRoot) {
          const found = findTextNode(el.shadowRoot, visited);
          if (found) return found;
        }
      }
      return null;
    };

    const findLeafElement = (root, visited) => {
      if (visited.has(root)) return null;
      visited.add(root);
      let els = [];
      try { els = [...root.querySelectorAll('*')]; } catch {}
      let best = null;
      for (const el of els) {
        const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!/i\s*am\s*human/i.test(txt)) continue;
        if (txt.length > 40) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 10 || r.height < 8) continue;
        const area = r.width * r.height;
        if (!best || area < best.area) best = { el, area };
      }
      if (best) return best.el;
      for (const el of els) {
        if (el.shadowRoot) {
          const found = findLeafElement(el.shadowRoot, visited);
          if (found) return found;
        }
      }
      return null;
    };

    let textNode = findTextNode(modal, new Set());
    let textEl = null;
    let searchScope = 'modal';
    if (textNode) {
      textEl = textNode.parentElement || (textNode.parentNode && textNode.parentNode.host) || document.body;
    } else {
      const leaf = findLeafElement(modal, new Set());
      if (leaf) {
        textEl = leaf;
        textNode = leaf.firstChild && leaf.firstChild.nodeType === Node.TEXT_NODE ? leaf.firstChild : null;
      }
    }
    if (!textEl && modal !== document.body) {
      const n2 = findTextNode(document.body, new Set());
      if (n2) {
        textNode = n2;
        textEl = n2.parentElement || (n2.parentNode && n2.parentNode.host) || document.body;
        searchScope = 'document';
      } else {
        const leaf = findLeafElement(document.body, new Set());
        if (leaf) {
          textEl = leaf;
          textNode = leaf.firstChild && leaf.firstChild.nodeType === Node.TEXT_NODE ? leaf.firstChild : null;
          searchScope = 'document';
        }
      }
    }
    if (!textEl) {
      return {
        found: false,
        searchScope,
        modalFound,
        modalRect: modalFound ? rectOf(modal.getBoundingClientRect()) : null,
        shadowHosts,
      };
    }

    const rootNode = textEl.getRootNode();
    const inShadowRoot = typeof ShadowRoot !== 'undefined' && rootNode instanceof ShadowRoot;
    const host = inShadowRoot ? rootNode.host : null;
    const range = document.createRange();
    if (textNode) range.selectNodeContents(textNode);
    else range.selectNodeContents(textEl);
    const textBox = rectOf(range.getBoundingClientRect());
    const textElBox = rectOf(textEl.getBoundingClientRect());
    const cy = textBox.y + textBox.height / 2;
    const fallbackClick = { x: textBox.x - 24, y: cy };
    const elementOuterHTML = textEl.outerHTML || '';
    const parentEl = textEl.parentElement && textEl.parentElement !== document.body ? textEl.parentElement : null;
    const parentOuterHTML = parentEl ? parentEl.outerHTML : '';

    const candidates = [];
    const seen = new Set();
    const addCandidate = (el, why) => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      if (el === textEl || el.contains(textEl) || textEl.contains(el)) return;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.width > 60 || r.height < 8 || r.height > 60) return;
      const cyEl = r.y + r.height / 2;
      if (Math.abs(cyEl - cy) > 30) return;
      if (r.x + r.width > textBox.x + 10) return;
      if (r.x + r.width < textBox.x - 120) return;
      const dist = Math.hypot((r.x + r.width / 2) - fallbackClick.x, cyEl - cy);
      candidates.push({
        why,
        tag: el.tagName,
        type: el.getAttribute('type') || '',
        role: el.getAttribute('role') || '',
        aria: el.getAttribute('aria-label') || '',
        cls: typeof el.className === 'string' ? el.className.slice(0, 120) : '',
        rect: rectOf(r),
        center: { x: r.x + r.width / 2, y: cyEl },
        dist: Math.round(dist),
      });
    };

    const searchRoots = new Set([rootNode, modal, document]);
    for (const root of searchRoots) {
      let els = [];
      try {
        els = [...root.querySelectorAll('input[type="checkbox"], [role="checkbox"], [class*="checkbox" i], [id*="checkbox" i], [aria-label*="checkbox" i], [class*="check-" i], label')];
      } catch {}
      for (const el of els) {
        if (el.tagName === 'LABEL') {
          const inp = el.querySelector('input[type="checkbox"], [role="checkbox"]');
          if (inp) addCandidate(inp, 'label-input');
          continue;
        }
        addCandidate(el, 'explicit-checkbox');
      }
    }
    let cur = textEl;
    for (let depth = 0; cur && depth < 3; depth++, cur = cur.parentElement) {
      let sib = cur.previousElementSibling;
      let count = 0;
      while (sib && count < 4) {
        addCandidate(sib, 'previous-sibling');
        sib = sib.previousElementSibling;
        count++;
      }
    }
    candidates.sort((a, b) => a.dist - b.dist);
    return {
      found: true,
      searchScope,
      modalFound,
      modalRect: rectOf(modal.getBoundingClientRect()),
      tag: textEl.tagName,
      text: (textEl.textContent || '').trim().slice(0, 120),
      textNode: (textNode ? (textNode.textContent || '') : (textEl.textContent || '')).trim().slice(0, 120),
      inShadowRoot,
      shadowHost: host ? { tag: host.tagName, id: host.id || '', cls: typeof host.className === 'string' ? host.className.slice(0, 120) : '' } : null,
      textBox,
      textElBox,
      parentTag: parentEl ? parentEl.tagName : null,
      parentClass: parentEl && typeof parentEl.className === 'string' ? parentEl.className.slice(0, 120) : '',
      elementOuterHTML: elementOuterHTML.slice(0, 3000),
      elementOuterHTMLLength: elementOuterHTML.length,
      parentOuterHTML: parentOuterHTML.slice(0, 4000),
      parentOuterHTMLLength: parentOuterHTML.length,
      shadowHosts,
      fallbackClick,
      checkboxCandidate: candidates[0] || null,
    };
  });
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
    console.log('[step] closing onboarding if present');
    const onboarding = await dismissOnboarding(page);
    if (onboarding.found) console.log('[debug] onboarding:', JSON.stringify(onboarding));
    else console.log('[debug] onboarding: not found');

    console.log('[step] locating I am human in modal (waiting up to 15s)');
    const humanStart = Date.now();
    let human = await locateHumanCheckbox(page);
    while (!human.found && Date.now() - humanStart < 15000) {
      await new Promise((r) => setTimeout(r, 500));
      human = await locateHumanCheckbox(page);
    }
    console.log('[debug] I am human wait ms:', Date.now() - humanStart);
    if (human.found) {
      console.log('[debug] I am human info:', JSON.stringify({
        searchScope: human.searchScope,
        modalFound: human.modalFound,
        modalRect: human.modalRect,
        tag: human.tag,
        text: human.text,
        textNode: human.textNode,
        textBox: human.textBox,
        textElBox: human.textElBox,
        inShadowRoot: human.inShadowRoot,
        shadowHost: human.shadowHost,
        shadowHostsCount: human.shadowHosts.length,
        checkboxCandidate: human.checkboxCandidate,
        fallbackClick: human.fallbackClick,
      }));
      console.log('[debug] I am human element outerHTML:', human.elementOuterHTML + (human.elementOuterHTMLLength > human.elementOuterHTML.length ? ' ...[truncated total ' + human.elementOuterHTMLLength + ']' : ''));
      console.log('[debug] I am human parent outerHTML:', human.parentOuterHTML ? human.parentOuterHTML + (human.parentOuterHTMLLength > human.parentOuterHTML.length ? ' ...[truncated total ' + human.parentOuterHTMLLength + ']' : '') : 'null');
      console.log('[debug] modal shadowHosts:', JSON.stringify(human.shadowHosts));
    } else {
      console.log('[debug] I am human: not found', JSON.stringify({ searchScope: human.searchScope, modalFound: human.modalFound, modalRect: human.modalRect, shadowHosts: human.shadowHosts }));
    }

    if (human.found) {
      const clickPoint = human.checkboxCandidate ? human.checkboxCandidate.center : human.fallbackClick;
      console.log('[step] clicking I am human checkbox at:', JSON.stringify({ x: clickPoint.x, y: clickPoint.y, via: human.checkboxCandidate ? 'checkbox element center' : 'left of text center' }));
      await page.mouse.click(clickPoint.x, clickPoint.y);
    } else {
      console.log('[debug] clicking I am human: skipped (not found)');
    }

    await new Promise((r) => setTimeout(r, 3000));
    console.log('[debug] frames after click:', JSON.stringify(page.frames().map((f) => f.url())));
    const afterClick = await page.evaluate(() => {
      const modal = document.querySelector('[role="dialog"], .ant-modal, .modal');
      const scope = modal || document.body;
      const text = scope ? (scope.innerText || '') : '';
      const bodyText = document.body ? (document.body.innerText || '') : '';
      return {
        modalText: text.slice(0, 500),
        hasHuman: /i\s*am\s*human/i.test(text),
        hasSlidePuzzle: /Slide to complete the puzzle/i.test(bodyText),
      };
    });
    console.log('[debug] after click text:', afterClick.modalText);
    console.log('[debug] after click flags:', JSON.stringify({ hasHuman: afterClick.hasHuman, hasSlidePuzzle: afterClick.hasSlidePuzzle }));
    try {
      await page.screenshot({ path: 'debug-after-click.png' });
      console.log('[debug] screenshot saved: debug-after-click.png');
    } catch (err) {
      console.log('[debug] screenshot failed:', err.message);
    }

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
