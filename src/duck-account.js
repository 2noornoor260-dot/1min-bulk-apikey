'use strict';
const DEBUG = process.env.DEBUG_DIAGNOSTICS === '1';

const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const { solveCaptcha } = require('./solver');

const DDG_HOME = 'https://duckduckgo.com/email';
const DDG_SIGNUP_URL = 'https://quack.duckduckgo.com/api/auth/signup';
const DDG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomName() {
  const left = ['amber', 'cobalt', 'fable', 'lumen', 'moss', 'quartz', 'river', 'violet'];
  const right = ['arrow', 'bloom', 'cloud', 'ember', 'field', 'harbor', 'orbit', 'stone'];
  return left[Math.floor(Math.random() * left.length)] + right[Math.floor(Math.random() * right.length)] + Math.floor(Math.random() * 900 + 100);
}

function rateLimitedError() {
  return Object.assign(new Error('DuckDuckGo IP rate limited: Oops! Patience please. You can try again shortly.'), { ddgIpRateLimited: true });
}

function visibleInput(el) {
  if (!el) return false;
  const box = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  return box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
}

async function bodyText(page) {
  return page.evaluate(() => (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').trim()).catch(() => '');
}

async function logDuckPage(page, reason) {
  const url = String(page.url() || '').slice(0, 300);
  const title = String(await page.title().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
  const text = (await bodyText(page)).slice(0, 700);
  if (process.env.DEBUG_DIAGNOSTICS === '1') if (DEBUG) await page.screenshot({ path: 'debug-duck-page.png', fullPage: false }).catch(() => {});
  console.error('[ddg-debug] ' + reason + ' url=' + url + ' title=' + title + ' text=' + text);
}

async function clickText(page, pattern, { timeoutMs = 20000, required = true, postClickDelayMs = 700 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      const clicked = await frame.evaluate((source) => {
        const rx = new RegExp(source, 'i');
        const roots = [];
        const visit = (root) => {
          roots.push(root);
          for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
        };
        visit(document);
        for (const root of roots) {
          const nodes = [...root.querySelectorAll('button,a,[role="button"],label')];
          const hit = nodes.find((el) => {
            const box = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            const searchable = [el.innerText, el.textContent, el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('href')]
              .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
            return box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
              && rx.test(searchable);
          });
          if (hit) {
            hit.click();
            return true;
          }
        }
        return false;
      }, pattern.source).catch(() => false);
      if (clicked) {
        if (postClickDelayMs > 0) await sleep(postClickDelayMs);
        return true;
      }
    }
    await sleep(400);
  }
  if (required) {
    await logDuckPage(page, 'selector not found: ' + pattern);
    throw new Error('DuckDuckGo text not found: ' + pattern);
  }
  return false;
}

async function fillInput(page, value, hints, { exclude = [], timeoutMs = 20000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let result = false;
  while (Date.now() < deadline) {
    result = await page.evaluate(({ value, hints, exclude }) => {
      const rx = new RegExp(hints, 'i');
      const erx = exclude.length ? new RegExp(exclude.join('|'), 'i') : null;
      const inputs = [...document.querySelectorAll('input,textarea')].filter((el) => {
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (!(box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden')) return false;
        const label = [el.type, el.name, el.id, el.placeholder, el.getAttribute('aria-label')].join(' ');
        return rx.test(label) && (!erx || !erx.test(label));
      });
      const input = inputs[0];
      if (!input) return false;
      const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      return true;
    }, { value, hints, exclude });
    if (result) return true;
    await sleep(300);
  }
  if (!result) {
    await logDuckPage(page, 'input not found: ' + hints);
    throw new Error('DuckDuckGo input not found: ' + hints);
  }
}

async function clickContinue(page) {
  return clickText(page, /^Continue$/i);
}

async function fillChooseAddressInputs(page, duckName, dropAddress, { timeoutMs = 20000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastDetails = [];
  while (Date.now() < deadline) {
    const result = await page.evaluate(({ duckName, dropAddress }) => {
      const isVisible = (el) => {
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      };
      const visible = [...document.querySelectorAll('input,textarea')].filter(isVisible);
      const details = visible.map((el, index) => {
        const box = el.getBoundingClientRect();
        return {
          index,
          type: el.getAttribute('type') || el.tagName.toLowerCase(),
          name: el.getAttribute('name') || '',
          id: el.id || '',
          placeholder: el.getAttribute('placeholder') || '',
          ariaLabel: el.getAttribute('aria-label') || '',
          box: { x: box.x, y: box.y, width: box.width, height: box.height },
        };
      });
      const metadata = (el) => [
        el.getAttribute('type'), el.getAttribute('name'), el.id,
        el.getAttribute('placeholder'), el.getAttribute('aria-label'),
      ].filter(Boolean).join(' ');
      const nearbyText = (el) => {
        let node = el;
        let text = '';
        for (let depth = 0; node && depth < 5; depth++, node = node.parentElement) {
          text += ' ' + (node.innerText || node.textContent || '');
        }
        return text.replace(/\s+/g, ' ');
      };
      const pick = (pattern, exclude) => visible.find((el) => {
        const searchable = metadata(el) + ' ' + nearbyText(el);
        return pattern.test(searchable) && (!exclude || !exclude.test(searchable));
      });
      const duck = pick(/duck address|@duck\.com|create a unique duck address/i) || visible[0];
      const drop = pick(/email address|forward your email|verification email/i, /duck address|@duck\.com/i)
        || visible.find((el) => el !== duck && /email|mail/i.test(metadata(el)))
        || visible.find((el) => el !== duck)
        || visible[1];
      const setValue = (el, value) => {
        if (!el) return false;
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true, composed: true }));
        return el.value === value;
      };
      const duckIndex = duck ? visible.indexOf(duck) : -1;
      const dropIndex = drop ? visible.indexOf(drop) : -1;
      return {
        details,
        duckIndex,
        dropIndex,
        duckFilled: setValue(duck, duckName),
        dropFilled: setValue(drop, dropAddress),
      };
    }, { duckName, dropAddress }).catch(() => null);
    if (result) {
      lastDetails = result.details || [];
      console.log('[ddg-form] visibleInputs=' + JSON.stringify(lastDetails));
      console.log('[ddg-form] chooseAddress=' + JSON.stringify({
        duckIndex: result.duckIndex,
        dropIndex: result.dropIndex,
        duckFilled: result.duckFilled,
        dropFilled: result.dropFilled,
      }));
      if (result.duckFilled && result.dropFilled) return result;
    }
    await sleep(300);
  }
  await logDuckPage(page, 'choose-address inputs not filled; visibleInputs=' + JSON.stringify(lastDetails));
  throw new Error('DuckDuckGo choose-address inputs could not be filled');
}

async function clickContinueAndDiagnose(page) {
  const before = await duckPageSnapshot(page);
  const beforePages = page.context().pages().length;
  const details = await page.evaluate(() => {
    const visible = (el) => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const hit = [...document.querySelectorAll('button,a,[role="button"]')].find((el) =>
      visible(el) && /^Continue$/i.test((el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim()));
    if (!hit) return null;
    const box = hit.getBoundingClientRect();
    return {
      tag: hit.tagName,
      text: (hit.innerText || hit.textContent || '').replace(/\s+/g, ' ').trim(),
      disabled: Boolean(hit.disabled || hit.getAttribute('aria-disabled') === 'true'),
      href: hit.getAttribute('href'),
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      outerHTML: hit.outerHTML.slice(0, 1200),
    };
  }).catch(() => null);
  console.log('[ddg-continue] matched=' + JSON.stringify(details));
  if (!details) {
    await logDuckPage(page, 'Continue button not found after choose-address');
    throw new Error('DuckDuckGo Continue button not found after choose-address');
  }
  let locatorError = '';
  try {
    const locator = page.locator('button,a,[role="button"]').filter({ hasText: /^Continue$/i }).first();
    await locator.click({ timeout: 15000 });
  } catch (error) {
    locatorError = error.message;
    console.error('[ddg-continue] locator.click failed=' + locatorError);
  }
  let changed = await waitForDuckReviewReady(page);
  let after = await duckPageSnapshot(page);
  let afterPages = page.context().pages().length;
  if (!changed) {
    const box = details.box;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    console.log('[ddg-continue] mouseFallback=' + JSON.stringify(point));
    await page.mouse.click(point.x, point.y);
    changed = await waitForDuckReviewReady(page);
    after = await duckPageSnapshot(page);
    afterPages = page.context().pages().length;
  }
  if (DEBUG) await page.screenshot({ path: 'debug-duck-after-continue.png', fullPage: false }).catch(() => {});
  console.log('[ddg-continue] after=' + JSON.stringify({
    beforeUrl: before.url,
    afterUrl: after.url,
    urlChanged: before.url !== after.url,
    textChanged: before.text !== after.text,
    pagesBefore: beforePages,
    pagesAfter: afterPages,
    changed,
    locatorError,
    text: after.text,
  }));
  if (!changed) throw new Error('DuckDuckGo review page did not become ready after Continue');
  return changed;
}

async function duckPageSnapshot(page) {
  return {
    url: page.url(),
    title: await page.title().catch(() => ''),
    text: (await bodyText(page)).slice(0, 700),
  };
}

async function waitForDuckPageChange(page, before, timeoutMs = 1500, pollMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let after = await duckPageSnapshot(page);
  while (Date.now() < deadline) {
    const pages = page.context().pages().length;
    if (before.url !== after.url || before.text !== after.text || pages !== before.pages) return after;
    await sleep(pollMs);
    after = await duckPageSnapshot(page);
  }
  return after;
}

async function waitForDuckReviewReady(page, timeoutMs = 15000) {
  return page.waitForFunction(() => {
    if (!/\/email\/review\/?$/.test(location.pathname)) return false;
    return [...document.querySelectorAll('button,a,[role="button"]')].some((el) => {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
        && /^This is correct$/i.test((el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim());
    });
  }, { timeout: timeoutMs, polling: 150 }).then(() => true).catch(() => false);
}

async function clickNextIfPresent(page) {
  const button = page.getByRole('button', { name: /^Next$/i }).first();
  if (await button.isVisible().catch(() => false)) {
    const before = await duckPageSnapshot(page);
    const beforePages = page.context().pages().length;
    const details = await button.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return {
        tag: el.tagName,
        text: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim(),
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        href: el.getAttribute('href'),
        box: { x: box.x, y: box.y, width: box.width, height: box.height },
        outerHTML: el.outerHTML.slice(0, 1200),
      };
    }).catch((error) => ({ inspectError: error.message }));
    console.log('[ddg-next] matched=' + JSON.stringify(details));
    let locatorError = '';
    try {
      await button.click({ timeout: 15000 });
    } catch (error) {
      locatorError = error.message;
      console.error('[ddg-next] locator.click failed=' + locatorError);
    }
    let after = await waitForDuckPageChange(page, { ...before, pages: beforePages });
    let afterPages = page.context().pages().length;
    let changed = before.url !== after.url || before.text !== after.text || afterPages !== beforePages;
    if (!changed) {
      const box = await button.boundingBox().catch(() => null);
      if (box) {
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        console.log('[ddg-next] mouseFallback=' + JSON.stringify(point));
        await page.mouse.click(point.x, point.y);
        after = await waitForDuckPageChange(page, { ...before, pages: beforePages });
        afterPages = page.context().pages().length;
        changed = before.url !== after.url || before.text !== after.text || afterPages !== beforePages;
      }
    }
    if (DEBUG) if (DEBUG) await page.screenshot({ path: 'debug-duck-after-next.png', fullPage: false }).catch(() => {});
    console.log('[ddg-next] after=' + JSON.stringify({
      beforeUrl: before.url,
      afterUrl: after.url,
      urlChanged: before.url !== after.url,
      textChanged: before.text !== after.text,
      pagesBefore: beforePages,
      pagesAfter: afterPages,
      changed,
      locatorError,
      text: after.text,
    }));
    return true;
  }
  const domDetails = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('button,a,[role="button"]')];
    const hit = nodes.find((el) => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
        && /^Next$/i.test((el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim());
    });
    if (!hit) return null;
    const box = hit.getBoundingClientRect();
    return {
      tag: hit.tagName,
      text: (hit.innerText || hit.textContent || '').replace(/\s+/g, ' ').trim(),
      disabled: Boolean(hit.disabled || hit.getAttribute('aria-disabled') === 'true'),
      href: hit.getAttribute('href'),
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      outerHTML: hit.outerHTML.slice(0, 1200),
    };
  }).catch(() => null);
  if (domDetails) {
    const before = await duckPageSnapshot(page);
    const beforePages = page.context().pages().length;
    console.log('[ddg-next] matched=' + JSON.stringify(domDetails));
    const point = { x: domDetails.box.x + domDetails.box.width / 2, y: domDetails.box.y + domDetails.box.height / 2 };
    console.log('[ddg-next] mousePrimary=' + JSON.stringify(point));
    await page.mouse.click(point.x, point.y);
    const after = await waitForDuckPageChange(page, { ...before, pages: beforePages });
    const afterPages = page.context().pages().length;
    if (DEBUG) await page.screenshot({ path: 'debug-duck-after-next.png', fullPage: false }).catch(() => {});
    console.log('[ddg-next] after=' + JSON.stringify({
      beforeUrl: before.url,
      afterUrl: after.url,
      urlChanged: before.url !== after.url,
      textChanged: before.text !== after.text,
      pagesBefore: beforePages,
      pagesAfter: afterPages,
      changed: before.url !== after.url || before.text !== after.text || afterPages !== beforePages,
      text: after.text,
    }));
    return true;
  }
  return clickText(page, /^Next$/i, { timeoutMs: 15000, required: false });
}

async function advanceDuckWelcome(page) {
  for (let step = 0; step < 3; step++) {
    const hasInput = await page.evaluate(() => [...document.querySelectorAll('input,textarea')].some((el) => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    })).catch(() => false);
    if (hasInput) return true;
    if (!await clickNextIfPresent(page)) break;
    if (step < 2) {
      const targetPath = step === 0 ? '/email/privacy-terms-step' : '/email/choose-address';
      await page.waitForFunction((expectedPath) => {
        if (location.pathname.replace(/\/$/, '') !== expectedPath) return false;
        const visible = (element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
        };
        if (expectedPath === '/email/privacy-terms-step') {
          return [...document.querySelectorAll('button,a,[role="button"]')].some((element) =>
            visible(element) && /^Next$/i.test((element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim()));
        }
        return [...document.querySelectorAll('input,textarea')].some(visible);
      }, targetPath, { timeout: 1500, polling: 150 }).catch(() => {});
    }
  }
  return page.evaluate(() => [...document.querySelectorAll('input,textarea')].some((el) => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  })).catch(() => false);
}

async function checkForRateLimit(page) {
  const text = await bodyText(page);
  if (/Oops!\s*Patience please\. You can try again shortly\./i.test(text)) throw rateLimitedError();
  return text;
}

async function openDuckEmail(page, timeoutMs) {
  let lastError = null;
  const url = DDG_HOME.endsWith('/') ? DDG_HOME : DDG_HOME + '/';
  for (let attempt = 1; attempt <= 2; attempt++) {
    console.log('[ddg-open] goto-start attempt=' + attempt + ' url=' + url);
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
      console.log('[ddg-open] goto-end attempt=' + attempt + ' status=loaded');
    } catch (error) {
      lastError = error;
      console.log('[ddg-open] goto-end attempt=' + attempt + ' status=error reason=' + String(error.message || error).slice(0, 220));
      if (attempt === 1) { await sleep(1000); continue; }
      break;
    }
    console.log('[ddg-open] wait-start-control attempt=' + attempt);
    const ready = await page.waitForFunction(() => {
      const visible = (el) => { const r=el.getBoundingClientRect(); const s=getComputedStyle(el); return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'; };
      const patterns = [/get\s*started/i,/start.*email protection/i,/try.*email protection/i,/create.*duck address/i,/enable.*email protection/i];
      const hit = [...document.querySelectorAll('button,a,[role="button"]')].find((el) => visible(el) && patterns.some((rx) => rx.test((el.innerText||el.textContent||'').replace(/\s+/g,' ').trim())));
      if (hit) { hit.click(); return true; }
      return false;
    }, { timeout: 2000, polling: 250 }).then(() => true).catch(() => false);
    if (ready) { console.log('[ddg-open] start-control-ready attempt=' + attempt); return; }
    console.log('[ddg-open] start-control-ready=false attempt=' + attempt);
    if (attempt === 1) await sleep(1000);
  }
  await logDuckPage(page, 'DuckDuckGo open/start control failed; lastError=' + (lastError ? lastError.message : 'start control not found'));
  throw new Error('DuckDuckGo email page failed to load or start control was not found after one retry: ' + (lastError ? lastError.message : 'start control not found'));
}

async function locateCaptchaTiles(page) {
  const result = await page.evaluate(() => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width >= 40 && r.height >= 40 && s.display !== 'none' && s.visibility !== 'hidden';
    };
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    const unique = (els) => {
      const seen = [];
      for (const el of els) {
        if (!visible(el)) continue;
        const b = box(el);
        if (!seen.some((x) => Math.abs(x.x - b.x) < 2 && Math.abs(x.y - b.y) < 2)) seen.push(b);
      }
      return seen.sort((a, b) => a.y - b.y || a.x - b.x).slice(0, 9);
    };

    // 1) The captcha in Run #81 exposed nine visible images but put the label
    // in surrounding text, not alt/aria-label.
    const images = [...document.querySelectorAll('img')].filter(visible);
    if (images.length === 9) return { boxes: unique(images), selector: 'visible img (exactly 9)' };

    // 2) Use Puzzle tile text and select the image/tile container.
    const labels = [...document.querySelectorAll('*')].filter((el) => /^Puzzle tile\s*[1-9]$/i.test((el.innerText || el.textContent || '').trim()));
    const labelled = [];
    for (const label of labels) {
      const candidate = label.matches('img') ? label : label.querySelector('img') || label.closest('button,label,[role="button"]') || label;
      if (candidate && visible(candidate)) labelled.push(candidate);
    }
    const labelledBoxes = unique(labelled);
    if (labelledBoxes.length === 9) return { boxes: labelledBoxes, selector: 'Puzzle tile text -> img/tile container' };

    // 3) Last resort: nine equal-sized squares near the captcha prompt.
    const prompt = [...document.querySelectorAll('*')].find((el) =>
      /select all squares containing a duck|unfortunately, bots use duckduckgo too/i.test(el.textContent || ''));
    const root = prompt || document.body;
    const candidates = [...root.querySelectorAll('img,button,label,[role="button"],div,span,canvas')].filter(visible);
    const groups = [];
    for (const item of candidates) {
      const b = box(item);
      const near = candidates.filter((other) => {
        const o = box(other);
        return Math.abs(o.width - b.width) < 8 && Math.abs(o.height - b.height) < 8
          && Math.abs(o.x - b.x) < b.width * 3.5 && Math.abs(o.y - b.y) < b.height * 3.5;
      });
      if (near.length >= 9) groups.push(unique(near));
    }
    const fallback = groups.sort((a, b) => a.length - b.length)[0] || [];
    if (fallback.length === 9) return { boxes: fallback, selector: 'equal squares near captcha prompt' };

    return {
      boxes: [],
      selector: 'none',
      containerHTML: String((prompt && (prompt.parentElement || prompt)) || document.body).innerHTML.slice(0, 1500),
    };
  });
  console.log('[ddg-captcha] selector=' + result.selector + ' tileCount=' + result.boxes.length);
  if (!result.boxes.length) console.log('[ddg-captcha] captchaContainerInnerHTML=' + JSON.stringify(result.containerHTML || ''));
  return result.boxes;
}

async function logCaptchaDiagnostics(context, reason) {
  const tabs = context.pages();
  console.log('[ddg-captcha] scanStart reason=' + reason + ' tabCount=' + tabs.length);
  let detected = false;
  for (let ti = 0; ti < tabs.length; ti++) {
    const tab = tabs[ti];
    const frames = tab.frames();
    const title = await tab.title().catch(() => '');
    for (let fi = 0; fi < frames.length; fi++) {
      const info = await frames[fi].evaluate(() => ({
        imgCount: document.querySelectorAll('img').length,
        buttonCount: document.querySelectorAll('button').length,
        text: (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').slice(0, 200),
        captchaText: /select all squares containing a duck|unfortunately, bots use duckduckgo too/i.test(document.body ? document.body.innerText : ''),
        submit: [...document.querySelectorAll('button')].some((b) => /^Submit$/i.test((b.innerText || b.textContent || '').trim())),
      })).catch(() => ({ imgCount: 0, buttonCount: 0, text: '', captchaText: false, submit: false }));
      console.log('[ddg-captcha] tab=' + ti + ' url=' + tab.url() + ' title=' + title + ' frames=' + frames.length
        + ' frame=' + fi + ' imgCount=' + info.imgCount + ' buttonCount=' + info.buttonCount
        + ' bodyText=' + JSON.stringify(info.text));
      if (info.captchaText || info.submit) detected = true;
    }
  }
  console.log('[ddg-captcha] captchaDetected=' + detected + ' reason=' + (detected ? 'prompt-or-submit-found' : 'no-prompt-submit-in-any-tab-frame'));
  return detected;
}

async function activeDuckCaptchaPage(page, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pages = [page, ...page.context().pages().filter((candidate) => candidate !== page)].reverse();
    for (const candidate of pages) {
      const text = await bodyText(candidate);
      const hasPrompt = /select all squares containing a duck|unfortunately, bots use duckduckgo too/i.test(text);
      const hasSubmit = await candidate.getByRole('button', { name: /^Submit$/i }).isVisible().catch(() => false);
      if (hasPrompt || hasSubmit) {
        console.log('[ddg-captcha] activePage=' + candidate.url() + ' pages=' + page.context().pages().length + ' prompt=' + hasPrompt + ' submit=' + hasSubmit);
        return candidate;
      }
    }
    await sleep(250);
  }
  return null;
}

let clipWorker = null;
let clipWorkerBuffer = '';
let clipWorkerQueue = [];
function classifyDuckTilesLocal(imageB64s) {
  return new Promise((resolve, reject) => {
    const clipStart = Date.now();
    if (!clipWorker) {
      const script = path.join(process.cwd(), 'scripts', 'duck_clip_classifier.py');
      clipWorker = childProcess.spawn('python3', [script], { stdio: ['pipe', 'pipe', 'pipe'] });
      clipWorker.stdout.setEncoding('utf8');
      clipWorker.stdout.on('data', (chunk) => {
        clipWorkerBuffer += chunk;
        let nl;
        while ((nl = clipWorkerBuffer.indexOf('\n')) >= 0) {
          const line = clipWorkerBuffer.slice(0, nl); clipWorkerBuffer = clipWorkerBuffer.slice(nl + 1);
          const item = clipWorkerQueue.shift(); if (!item) continue;
          try { const result = JSON.parse(line); if (result.error) item.reject(new Error(result.error)); else global.__clipMs = Date.now() - clipStart; item.resolve(result); } catch (e) { item.reject(e); }
        }
      });
      clipWorker.on('error', (e) => { while (clipWorkerQueue.length) clipWorkerQueue.shift().reject(e); clipWorker = null; });
    }
    clipWorkerQueue.push({ resolve, reject });
    clipWorker.stdin.write(JSON.stringify(imageB64s) + '\n');
  });
}

function duckSignupCreated(signupState) {
  return Boolean(signupState.response && signupState.response.status === 200
    && /"status"\s*:\s*"created"/i.test(String(signupState.response.body || '')));
}

async function duckSignupCompletionReason(page, signupState) {
  if (duckSignupCreated(signupState)) return 'signup-created';
  for (const frame of page.frames()) {
    const text = await frame.evaluate(() => document.body ? document.body.innerText : '').catch(() => '');
    if (/check your inbox|complete signup|one-time passphrase/i.test(text)) return 'inbox-text';
  }
  return '';
}

async function solveDuckGridCaptcha(page, signupState) {
  const text = await bodyText(page);
  if (!/select all squares containing a duck|unfortunately, bots use duckduckgo too/i.test(text)
    && !await page.getByRole('button', { name: /^Submit$/i }).isVisible().catch(() => false)) return false;
  const boxes = await locateCaptchaTiles(page);
  console.log('[ddg-captcha] tileCount=' + boxes.length + ' selector=visible square elements near captcha prompt');
  if (boxes.length !== 9) throw new Error('Duck captcha found but 9 tiles were not isolated');
  const images = [];
  for (const box of boxes) {
    const clip = { x: Math.max(0, Math.floor(box.x)), y: Math.max(0, Math.floor(box.y)),
      width: Math.max(1, Math.ceil(box.width)), height: Math.max(1, Math.ceil(box.height)) };
    images.push((await page.screenshot({ clip })).toString('base64'));
  }
  let result;
  try {
    result = await classifyDuckTilesLocal(images);
    if (process.env.DEBUG_DIAGNOSTICS === '1') if (DEBUG) console.log('[ddg-captcha] classifier=local-clip scores=' + JSON.stringify(result.scores));
  } catch (localError) {
    console.log('[ddg-captcha] classifier=local-unavailable reason=' + String(localError.message || localError));
    console.log('[ddg-vlm] vlmUrlSet=' + Boolean(String(process.env.SOLVER_VLM_URL || '').trim()) + ' vlmKeySet=' + Boolean(String(process.env.SOLVER_VLM_KEY || '').trim()) + ' vlmModelSet=' + Boolean(String(process.env.SOLVER_VLM_MODEL || '').trim()));
    result = { scores: [], selectedIndices: [] };
    for (let i = 0; i < images.length; i++) {
      try {
        const solved = await solveCaptcha({ type: 'image', imageB64: images[i], url: page.url(), log: () => {} },
          { instruction: 'Classify this isolated DuckDuckGo captcha tile. Return only JSON {"containsDuck":true} or {"containsDuck":false}.' });
        const parsed = JSON.parse((solved.token || '').trim());
        if (parsed.containsDuck === true) result.selectedIndices.push(i);
      } catch (error) {
        throw new Error('Duck captcha local and VLM classifiers failed: ' + String(error.message || error).slice(0, 220));
      }
    }
  }
  const picks = (result.selectedIndices || []).slice(0, 3);
  console.log('[ddg-captcha] classifier=local-clip scores=' + JSON.stringify(result.scores)
    + ' margins=' + JSON.stringify(result.margins) + ' gap34=' + result.gap34
    + ' trusted=' + Boolean(result.trusted) + ' selectedIndices=' + JSON.stringify(picks)
    + ' elapsedMs=' + result.elapsedMs);
  if (picks.length !== 3) throw new Error('Local CLIP did not return exactly three ranked tiles');
  for (const index of picks) {
    const box = boxes[index];
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await sleep(180);
  }
  await sleep(300);
  const before = await duckPageSnapshot(page);
  const beforePages = page.context().pages().length;
  const responseBeforeSubmit = signupState.response;
  let clickedSubmit = false;
  for (const frame of page.frames()) {
    clickedSubmit = await frame.evaluate(() => {
      const el = [...document.querySelectorAll('button,[role="button"],input[type="submit"]')]
        .find((node) => /^Submit$/i.test((node.innerText || node.textContent || node.value || '').trim()));
      if (!el) return false;
      el.click();
      return true;
    }).catch(() => false);
    if (clickedSubmit) break;
  }
  console.log('[ddg-captcha] submitClicked=' + clickedSubmit);
  if (!clickedSubmit) {
    const completionReason = await duckSignupCompletionReason(page, signupState);
    const currentText = await bodyText(page);
    console.log('[ddg-captcha] submitMissingRecheck completion=' + (completionReason || 'none')
      + ' text=' + currentText.slice(0, 220));
    if (completionReason) return true;
    throw new Error('Duck captcha Submit button was not found/clicked');
  }

  const waitStartedAt = Date.now();
  const waitDeadline = waitStartedAt + 8000;
  let stopReason = '';
  while (Date.now() < waitDeadline) {
    const completionReason = await duckSignupCompletionReason(page, signupState);
    if (completionReason) {
      stopReason = completionReason;
      break;
    }
    if (signupState.response !== responseBeforeSubmit && signupState.response?.status === 401
      && /"error"\s*:\s*"rc"/i.test(String(signupState.response.body || ''))) {
      stopReason = 'new-401-rc';
      break;
    }
    let captchaVisible = false;
    let submitEnabled = false;
    for (const frame of page.frames()) {
      const state = await frame.evaluate(() => {
        const text = document.body ? document.body.innerText : '';
        const submit = [...document.querySelectorAll('button,[role="button"],input[type="submit"]')]
          .find((el) => /^Submit$/i.test((el.innerText || el.textContent || el.value || '').replace(/\s+/g, ' ').trim()));
        if (!submit) return { captchaVisible: /select all squares containing a duck|unfortunately, bots use duckduckgo too/i.test(text), submitEnabled: false };
        const rect = submit.getBoundingClientRect();
        const style = getComputedStyle(submit);
        const visible = rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
        return {
          captchaVisible: /select all squares containing a duck|unfortunately, bots use duckduckgo too/i.test(text),
          submitEnabled: visible && !submit.disabled && submit.getAttribute('aria-disabled') !== 'true',
        };
      }).catch(() => ({ captchaVisible: false, submitEnabled: false }));
      captchaVisible ||= state.captchaVisible;
      submitEnabled ||= state.submitEnabled;
    }
    if (Date.now() - waitStartedAt >= 2000 && captchaVisible && submitEnabled) {
      stopReason = 'captcha-submit-returned';
      break;
    }
    await sleep(150);
  }
  if (!stopReason) stopReason = 'timeout';
  console.log('[ddg-captcha] afterSubmitWait waitedMs=' + (Date.now() - waitStartedAt) + ' reason=' + stopReason);
  const afterText = await bodyText(page);
  console.log('[ddg-captcha] afterSubmitText=' + afterText.slice(0, 220));
  if (stopReason === 'signup-created' || stopReason === 'inbox-text') return true;
  if (/select all squares containing a duck|unfortunately, bots use duckduckgo too/i.test(afterText)) {
    if (process.env.DEBUG_DIAGNOSTICS === '1') if (DEBUG) if (DEBUG) await page.screenshot({ path: 'debug-duck-after-captcha.png', fullPage: false }).catch(() => {});
    console.log('[ddg-captcha] result=second-round-or-still-visible');
  }
  return true;
}

async function handleDuckCaptcha(page, timeoutMs, signupState) {
  let solvedAny = false;
  for (let round = 0; round < 5; round++) {
    const active = await activeDuckCaptchaPage(page, 20000);
    if (!active) {
      await logCaptchaDiagnostics(page.context(), 'captchaRequired but active page not found');
      throw new Error('Duck captcha required but no captcha prompt or Submit button was found in any tab/frame');
    }
    if (DEBUG) await active.screenshot({ path: 'debug-duck-captcha.png', fullPage: false }).catch(() => {});
    try {
      await solveDuckGridCaptcha(active, signupState);
      solvedAny = true;
      if (DEBUG) await active.screenshot({ path: 'debug-duck-after-captcha.png', fullPage: false }).catch(() => {});
    } catch (error) {
      await active.screenshot({ path: 'debug-duck-captcha.png', fullPage: false }).catch(() => {});
      await active.screenshot({ path: 'debug-duck-after-captcha.png', fullPage: false }).catch(() => {});
      throw error;
    }
    signupState.captchaSolved = true;
    const after = await bodyText(active);
    if (/oops!\s*patience please/i.test(after)) throw rateLimitedError();
    if (!/select all squares containing a duck|unfortunately, bots use duckduckgo too/i.test(after)
      && !await active.getByRole('button', { name: /^Submit$/i }).isVisible().catch(() => false)) {
      return true;
    }
  }
  throw new Error('Duck captcha did not clear after 5 rounds');
}

function extractConfirmation(text, html = '') {
  const clean = (value) => String(value || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const visible = clean(text);
  const source = String(html || '') + ' ' + visible;
  const links = [...source.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1])
    .concat([...source.matchAll(/https:\/\/[^\s<>"']+/gi)].map((m) => m[0]))
    .map((value) => value.replace(/&amp;/gi, '&'));
  const url = links.find((value) => /^https:\/\/duckduckgo\.com\/email\//i.test(value) || /(?:confirm|verify|signup|duck\.com)/i.test(value)) || '';
  const labeled = visible.match(/(?:passphrase|one[- ]time passphrase|verification code|otp)\s*(?:is|:)?\s*([A-Za-z][A-Za-z -]{3,48})/i);
  const numeric = visible.match(/\b\d{4,8}\b/);
  const code = labeled ? labeled[1].trim() : (numeric ? numeric[0] : '');
  const hosts = links.map((value) => { try { return new URL(value).hostname; } catch { return ''; } }).filter(Boolean);
  console.log('[ddg-mail] hasText=' + Boolean(text) + ' hasHtml=' + Boolean(html) + ' textLen=' + visible.length + ' htmlLen=' + String(html || '').length + ' linkCount=' + links.length + ' url=' + Boolean(url) + ' code=' + Boolean(code));
  if (!url && !code) console.log('[ddg-mail] linkHosts=' + JSON.stringify([...new Set(hosts)]));
  return { url, code, rawText: visible.slice(0, 200) };
}

async function captureAccessToken(page) {
  const values = await page.evaluate(() => {
    const found = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      const value = localStorage.getItem(key);
      if (/access[_-]?token|auth[_-]?token|token/i.test(key) && value) found.push({ key, value });
    }
    for (const cookie of document.cookie.split(';')) {
      const [key, ...rest] = cookie.trim().split('=');
      const value = rest.join('=');
      if (/access[_-]?token|auth[_-]?token|token/i.test(key) && value) found.push({ key, value });
    }
    return found;
  }).catch(() => []);
  return values.sort((a, b) => b.value.length - a.value.length)[0] || null;
}

async function signOut(page) {
  await clickText(page, /^Sign Out$/i, { timeoutMs: 5000, required: false });
}

async function waitForDuckExtension(context, manifest, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const workers = typeof context.serviceWorkers === 'function' ? context.serviceWorkers() : [];
    const backgroundPages = typeof context.backgroundPages === 'function' ? context.backgroundPages() : [];
    const extensionUrl = [...workers, ...backgroundPages]
      .map((item) => (typeof item.url === 'function' ? item.url() : ''))
      .find((url) => /^chrome-extension:\/\//i.test(url));
    if (extensionUrl) {
      const extensionId = extensionUrl.split('/')[2] || 'unknown';
      console.log('[ddg] ddgExtensionLoaded=true extensionName=' + String(manifest.name) + ' extensionId=' + extensionId);
      return extensionId;
    }
    await sleep(500);
  }
  throw new Error('DuckDuckGo extension did not load a chrome-extension:// service worker or background page');
}

async function waitForSignupResponse(signupState, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !signupState.response) await sleep(100);
  if (signupState.failure) throw signupState.failure;
  return signupState.response;
}

async function createOneDuckAccount({ page, mailClient, session, timeoutMs, signupState }) {
  const dropAddress = await mailClient.extendedAddress(session, { prefix: 'ddg' });
  const duckName = randomName();
  const duckAddress = duckName + '@duck.com';
  const startedAt = Date.now();

  await openDuckEmail(page, timeoutMs);
  signupState.timingStartedAt = Date.now();
  await advanceDuckWelcome(page);
  await checkForRateLimit(page);
  await fillChooseAddressInputs(page, duckName, dropAddress);
  await clickContinueAndDiagnose(page);
  await sleep(Math.max(1300, 5500 - (Date.now() - signupState.timingStartedAt)));
  console.log('[ddg-review] click-confirm [+' + (Date.now() - signupState.timingStartedAt) + 'ms]');
  const reviewClicked = await clickText(page, /This is correct/i, { timeoutMs: 10000, required: false, postClickDelayMs: 150 });
  console.log('[ddg-review] click-confirm-result clicked=' + reviewClicked);
  await sleep(150);
  if (DEBUG) if (DEBUG) await page.screenshot({ path: 'debug-duck-after-review.png', fullPage: false }).catch(() => {});
  await waitForSignupResponse(signupState, 10000);
  if (signupState.captchaRequired) {
    await logCaptchaDiagnostics(page.context(), 'HTTP 401 rc after review');
    const solved = await handleDuckCaptcha(page, timeoutMs, signupState);
    if (!solved || !signupState.captchaSolved) {
      throw new Error('Duck captcha was required but was not solved; refusing to poll DropMail');
    }
  }
  await checkForRateLimit(page);
  if (!signupState.response || signupState.response.status < 200 || signupState.response.status >= 300) {
    throw new Error('Duck signup did not return 2xx; refusing to poll DropMail');
  }

  console.log('[ddg-mail] polling start address=' + dropAddress);
  const confirmation = await mailClient.poll(session.id, {
    timeoutMs: 120000,
    startedAt,
    targetAddresses: [dropAddress, session.address],
    matcher: ({ text, html }) => /duckduckgo|duck address|confirm|verify|passphrase|one-time/i.test(text) ? { confirmation: extractConfirmation(text, html) } : null,
  });
  console.log('[ddg-mail] polling received url=' + Boolean(confirmation.confirmation.url)
    + ' code=' + Boolean(confirmation.confirmation.code));
  if (confirmation.confirmation.url) {
    console.log('[ddg-mail] activation=opening-link same-context');
    console.log('[+' + (Date.now() - startedAt) + 'ms] [ddg-mail] activation-goto-start');
    let activationGotoError = null;
    try {
      await page.goto(confirmation.confirmation.url, { waitUntil: 'domcontentloaded', timeout: 15000 });
    } catch (error) {
      activationGotoError = error;
    }
    console.log('[+' + (Date.now() - startedAt) + 'ms] [ddg-mail] activation-goto-end'
      + (activationGotoError ? ' error=' + String(activationGotoError.message || activationGotoError).slice(0, 180) : ' status=loaded'));
    if (activationGotoError) throw activationGotoError;
  } else if (confirmation.confirmation.code) {
    console.log('[ddg-mail] activation=entering-passphrase');
    await fillInput(page, confirmation.confirmation.code, 'passphrase|one.?time|verification|otp|code');
    const completed = await clickText(page, /^Complete$/i, { timeoutMs: 10000, required: false })
      || await clickContinue(page);
    console.log('[ddg-mail] passphraseSubmitted=' + completed);
  } else {
    throw new Error('DropMail DuckDuckGo confirmation had no safe link or passphrase');
  }
  console.log('[+' + (Date.now() - startedAt) + 'ms] [ddg-mail] activation-wait-ready');
  const inspectActivationTabs = async () => {
    const tabs = [];
    for (const activePage of page.context().pages()) {
      if (activePage.isClosed()) continue;
      const bodyText = await activePage.evaluate(() => document.body?.innerText || '').catch(() => '');
      const url = activePage.url();
      tabs.push({ url, bodyText: bodyText.slice(0, 700) });
      const text = bodyText.toLowerCase();
      if (text.includes('private duck address generator')
        || text.includes('generate private duck address')
        || text.includes('autofill enabled')) {
        return { reason: 'generator-ready', page: activePage, tabs };
      }
      const welcomePage = url.toLowerCase().includes('/email/welcome') || text.includes('is yours!');
      if (welcomePage) {
        const nextVisible = await activePage.evaluate(() => {
          const visible = (el) => {
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
          };
          const next = [...document.querySelectorAll('a,button,[role="button"],.NewButton')]
            .find((el) => String(el.innerText || el.textContent || el.value || '').trim().toLowerCase() === 'next');
          const className = next && typeof next.className === 'string' ? next.className : '';
          return Boolean(next && visible(next) && !next.disabled
            && next.getAttribute('aria-disabled') !== 'true' && !/disabled/i.test(className));
        }).catch(() => false);
        if (nextVisible) return { reason: 'welcome-next-visible', page: activePage, tabs };
      }
    }
    return { reason: '', page: null, tabs };
  };
  const activationWaitStartedAt = Date.now();
  const activationDeadline = activationWaitStartedAt + 8000;
  let activationState = { reason: '', page: null, tabs: [] };
  while (Date.now() <= activationDeadline) {
    activationState = await inspectActivationTabs();
    if (activationState.reason) break;
    const remainingMs = activationDeadline - Date.now();
    if (remainingMs <= 0) break;
    await sleep(Math.min(150, remainingMs));
  }
  const activationWaitedMs = Date.now() - activationWaitStartedAt;
  const activationReason = activationState.reason || 'timeout';
  console.log('[+' + (Date.now() - startedAt) + 'ms] [ddg-mail] activation-ready=' + Boolean(activationState.reason)
    + ' waitedMs=' + activationWaitedMs + ' reason=' + activationReason);
  if (!activationState.reason) {
    console.log('[ddg-mail] activation-ready-timeout tabs=' + JSON.stringify(activationState.tabs));
  }
  await checkForRateLimit(page);
  if (DEBUG) await page.screenshot({ path: 'debug-duck-after-activation.png', fullPage: false }).catch(() => {});
  let afterActivationNextClicked = false;
  let generatorReady = activationReason === 'generator-ready';
  const waitForGeneratorReady = async (timeoutMs = 5000) => {
    const waitStartedAt = Date.now();
    const deadline = waitStartedAt + timeoutMs;
    let ready = false;
    while (Date.now() <= deadline) {
      for (const activePage of page.context().pages()) {
        if (activePage.isClosed()) continue;
        const bodyText = await activePage.evaluate(() => document.body?.innerText || '').catch(() => '');
        const text = bodyText.toLowerCase();
        if (text.includes('private duck address generator')
          || text.includes('generate private duck address')
          || text.includes('autofill enabled')) {
          ready = true;
          break;
        }
      }
      if (ready) break;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      await sleep(Math.min(150, remainingMs));
    }
    return { ready, waitedMs: Date.now() - waitStartedAt, reason: ready ? 'generator-ready' : 'timeout' };
  };
  if (activationReason === 'welcome-next-visible' && activationState.page) {
    const welcomePage = activationState.page;
    const playwrightClickStartedAt = Date.now();
    let nextClicked = false;
    try {
      await welcomePage.getByRole('button', { name: /^next$/i }).first().click({ timeout: 2000 });
      nextClicked = true;
    } catch {}
    console.log('[ddg-mail] welcome-next-click method=playwright-button ok=' + nextClicked
      + ' urlAfter=' + welcomePage.url() + ' elapsedMs=' + (Date.now() - playwrightClickStartedAt));
    if (nextClicked) afterActivationNextClicked = true;

    const firstWaitStartedAt = Date.now();
    const firstWaitDeadline = firstWaitStartedAt + 150;
    let afterNext = { ready: false, waitedMs: 0, reason: 'timeout' };
    while (Date.now() < firstWaitDeadline) {
      const remainingMs = firstWaitDeadline - Date.now();
      const poll = await waitForGeneratorReady(Math.min(150, remainingMs));
      if (poll.ready) {
        afterNext = { ready: true, waitedMs: Date.now() - firstWaitStartedAt, reason: 'generator-ready' };
        break;
      }
      if (!welcomePage.url().includes('/email/welcome')) {
        afterNext = { ready: false, waitedMs: Date.now() - firstWaitStartedAt, reason: 'url-changed' };
        break;
      }
    }
    if (!afterNext.waitedMs) afterNext.waitedMs = Date.now() - firstWaitStartedAt;
    console.log('[ddg-mail] afterNextWait waitedMs=' + afterNext.waitedMs + ' reason=' + afterNext.reason);
    generatorReady = afterNext.ready;
    if (!generatorReady && welcomePage.url().includes('/email/welcome')) {
      const fallbackStartedAt = Date.now();
      nextClicked = false;
      try {
        nextClicked = await clickText(welcomePage, /next|let'?s get started|got it|done/i, { timeoutMs: 1500, required: false });
      } catch {}
      console.log('[ddg-mail] welcome-next-click method=clickText-fallback ok=' + nextClicked
        + ' urlAfter=' + welcomePage.url() + ' elapsedMs=' + (Date.now() - fallbackStartedAt));
      if (nextClicked) afterActivationNextClicked = true;
      if (nextClicked || !welcomePage.url().includes('/email/welcome')) {
        afterNext = await waitForGeneratorReady(2500);
        console.log('[ddg-mail] afterNextWait waitedMs=' + afterNext.waitedMs + ' reason=' + afterNext.reason);
        generatorReady = afterNext.ready;
      }
    } else if (!generatorReady) {
      afterNext = await waitForGeneratorReady(2500);
      console.log('[ddg-mail] afterNextWait waitedMs=' + afterNext.waitedMs + ' reason=' + afterNext.reason);
      generatorReady = afterNext.ready;
    }
  }
  if (!generatorReady) {
    for (let step = 0; step < 6; step++) {
      const before = await duckPageSnapshot(page);
      const beforePages = page.context().pages().length;
      const textNow = await bodyText(page);
      if (!/is yours!|welcome|email protection|let's get started/i.test(textNow)) break;
      let clicked = await clickText(page, /next|let'?s get started|got it|done/i, { timeoutMs: 1500, required: false });
      if (!clicked) {
        const candidates = await page.evaluate(() => [...document.querySelectorAll('a,button,[role="button"],.NewButton')]
          .map((el) => ({ el, text: (el.innerText || el.textContent || el.value || '').replace(/\s+/g, ' ').trim() }))
          .filter((x) => x.text && /next|let'?s get started|got it|done/i.test(x.text)));
        console.log('[ddg-mail] clickableCandidates=' + JSON.stringify(candidates.map((x) => ({
          tag: x.el.tagName, text: x.text, href: x.el.getAttribute('href'), class: x.el.className,
        }))));
        clicked = await page.evaluate(() => {
          const el = [...document.querySelectorAll('a,button,[role="button"],.NewButton')]
            .find((node) => /next|let'?s get started|got it|done/i.test((node.innerText || node.textContent || node.value || '').trim()));
          if (!el) return false;
          el.click();
          return true;
        }).catch(() => false);
      }
      if (!clicked) break;
      afterActivationNextClicked = true;
      await waitForDuckPageChange(page, { ...before, pages: beforePages });
      const afterNext = await waitForGeneratorReady(5000);
      console.log('[ddg-mail] afterNextWait waitedMs=' + afterNext.waitedMs + ' reason=' + afterNext.reason);
      if (DEBUG) await page.screenshot({ path: 'debug-duck-after-activation-next-' + step + '.png', fullPage: false }).catch(() => {});
      if (afterNext.ready) {
        generatorReady = true;
        break;
      }
    }
  }
  console.log('[ddg-mail] afterActivationNextClicked=' + afterActivationNextClicked);
  console.log('[ddg-mail] afterActivation text=' + (await bodyText(page)).slice(0, 500));

  const enterAddress = await bodyText(page);
  if (/enter your duck address/i.test(enterAddress)) {
    await fillInput(page, duckAddress, 'duck address|address|username');
    await clickContinue(page);
    await checkForRateLimit(page);
  }
  await checkForRateLimit(page);

  const storageAccess = await captureAccessToken(page);
  const access = storageAccess || (signupState.networkToken ? { key: 'network', value: signupState.networkToken } : null);
  console.log('[ddg] accessTokenCaptured=' + Boolean(access) + ' tokenLength=' + (access ? access.value.length : 0)
    + ' source=' + (storageAccess ? 'storage' : (signupState.networkToken ? signupState.networkTokenSource : 'none')));

  let privateAddress = '';
  for (let attempt = 0; attempt < 2 && !privateAddress; attempt++) {
    await clickText(page, /Generate Private Duck Address|New Private Duck Address|Create Private Duck Address/i, { timeoutMs: 3000, required: false });
    const visible = await page.evaluate(() => {
      const values = [...document.querySelectorAll('input')].filter((el) => {
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      }).map((el) => el.value || '');
      const body = document.body ? document.body.innerText : '';
      return values.concat(body.match(/[a-z0-9._-]+@duck\.com/gi) || []);
    });
    privateAddress = visible.find((value) => /@duck\.com$/i.test(value) && value.toLowerCase() !== duckAddress.toLowerCase()) || '';
    if (!privateAddress) await sleep(700);
  }
  if (!privateAddress) throw new Error('DuckDuckGo account created but no private @duck.com address was returned');
  return {
    email: dropAddress,
    duckAddress,
    privateAddress: privateAddress.toLowerCase(),
    accessTokenCaptured: Boolean(access),
  };
}

async function createDuckAccount({ mailClient, session, usedPrivateAddresses = new Set(), timeoutMs = 90000 }) {
  const { chromium } = (() => {
    try { return require('playwright'); } catch {}
    try { return require(process.cwd() + '/node_modules/playwright'); } catch {}
    throw new Error('playwright is required for DuckDuckGo account creation');
  })();
  const extensionPath = String(process.env.DDG_EXT_PATH || '').trim();
  if (!extensionPath) throw new Error('DDG_EXT_PATH is not set');
  const manifestPath = path.join(extensionPath, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error('DuckDuckGo extension manifest.json not found at ' + extensionPath);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest.name || !manifest.manifest_version) throw new Error('DuckDuckGo extension manifest.json is invalid');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddg-playwright-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    userAgent: DDG_UA,
    ignoreDefaultArgs: ['--enable-automation'],
    args: [
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1280,900',
      '--hide-scrollbars',
      '--mute-audio',
      '--no-first-run',
      '--disable-extensions-except=' + extensionPath,
      '--load-extension=' + extensionPath,
    ],
    viewport: { width: 1280, height: 900 },
  });
  await waitForDuckExtension(context, manifest);
  context.on('page', async (p) => { if (/duckduckgo\.com\/extension-success/i.test(p.url())) await p.close().catch(() => {}); else p.once('framenavigated', () => { if (/duckduckgo\.com\/extension-success/i.test(p.url())) p.close().catch(() => {}); }); });
  const page = context.pages()[0] || await context.newPage();
  const signupState = { response: null, failure: null, captchaRequired: false, captchaSolved: false, networkToken: null, networkTokenSource: '' };
  page.on('console', (message) => {
    if (message.type() === 'error') console.error('[ddg] console.error=' + message.text());
  });
  page.on('pageerror', (error) => console.error('[ddg] pageerror=' + error.message));
  page.on('response', async (response) => {
    if (!/quack\\.duckduckgo\\.com/i.test(response.url())) return;
    const headers = await response.allHeaders().catch(() => ({}));
    const body = await response.text().catch(() => '');
    const candidate = String(headers.authorization || '').replace(/^Bearer\s+/i, '')
      || (String(body).match(/"(?:accessToken|access_token|token)"\s*:\s*"([^"]+)"/i) || [])[1] || '';
    if (candidate && candidate.length > 20) {
      signupState.networkToken = candidate;
      signupState.networkTokenSource = 'network';
    }
  });
  page.on('response', async (response) => {
    const url = response.url().split('?')[0];
    if (url === DDG_SIGNUP_URL && response.request().method() === 'POST') {
      const headers = await response.request().allHeaders().catch(() => ({}));
      const body = await response.text().catch((error) => '[unreadable response body: ' + error.message + ']');
      const safeBody = String(body || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
      const safeHeaders = {
        authorizationPresent: Boolean(headers.authorization),
        cookiePresent: Boolean(headers.cookie),
        contentTypePresent: Boolean(headers['content-type']),
        originPresent: Boolean(headers.origin),
        refererPresent: Boolean(headers.referer),
      };
      signupState.response = {
        status: response.status(),
        statusText: response.statusText(),
        body: safeBody,
        headers: safeHeaders,
      };
      console.error('[ddg-signup] [+' + (Date.now() - (signupState.timingStartedAt || Date.now())) + 'ms] status=' + response.status() + ' statusText=' + response.statusText()
        + ' body=' + safeBody + ' requestHeaders=' + JSON.stringify(safeHeaders));
      const captcha401 = response.status() === 401 && /"error"\s*:\s*"rc"/i.test(safeBody);
      if (captcha401) signupState.captchaRequired = true;
      if ((response.status() < 200 || response.status() >= 300) && !captcha401) {
        const reason = safeBody || response.statusText() || 'no response body';
        signupState.failure = new Error('DuckDuckGo signup rejected HTTP ' + response.status() + ': ' + reason.slice(0, 500));
      } else if (captcha401) {
        console.error('[ddg-signup] [+' + (Date.now() - (signupState.timingStartedAt || Date.now())) + 'ms] HTTP 401 rc is a captcha challenge; continuing to solve the visible duck grid');
      }
    }
    if (response.status() >= 400) console.error('[ddg] network status=' + response.status() + ' url=' + response.url());
  });
  try {
    for (let attempt = 1; attempt <= 3; attempt++) {
      signupState.response = null;
      signupState.failure = null;
      const account = await createOneDuckAccount({ page, mailClient, session, timeoutMs, signupState });
      if (!usedPrivateAddresses.has(account.privateAddress)) {
        usedPrivateAddresses.add(account.privateAddress);
        return account;
      }
      console.log('[ddg] duplicate private address; signing out and creating a fresh DDG account');
      await signOut(page);
    }
    throw new Error('DuckDuckGo returned a previously used private address three times');
  } finally {
    await context.close();
  }
}

module.exports = { createDuckAccount, rateLimitedError };
