#!/usr/bin/env node
'use strict';
const fs = require('fs');
const crypto = require('crypto');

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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function bufHash(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

async function collectSlideDom(targetFrame, attempt) {
  const dom = await targetFrame.evaluate(() => {
    const rectOf = (r) => ({ x: r.x, y: r.y, width: r.width, height: r.height });
    const clean = (s, n = 700) => String(s || '').replace(/data:image\/[^"'\s)]+/g, 'data:image/...[omitted]').slice(0, n);
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity || '1') > 0;
    };
    let root = document.querySelector('.tencent-captcha-dy__slider-type-wrap');
    if (!root || !visible(root)) {
      const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let tn = null;
      let n;
      while ((n = tw.nextNode())) {
        if (/slide to complete the puzzle/i.test(n.textContent || '')) { tn = n; break; }
      }
      let el = tn && tn.parentElement;
      let best = root;
      while (el && el !== document.body) {
        const r = el.getBoundingClientRect();
        if (r.width >= 240 && r.width <= 620 && r.height >= 180 && r.height <= 650) best = el;
        el = el.parentElement;
      }
      root = best || document.querySelector('.tencent-captcha-dy__content') || document.body;
    }

    const describe = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return {
        tag: el.tagName,
        id: el.id || '',
        cls: typeof el.className === 'string' ? el.className.slice(0, 160) : '',
        box: rectOf(r),
        visible: visible(el),
        text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60),
        bg: st.backgroundImage && st.backgroundImage !== 'none' ? clean(st.backgroundImage, 300) : '',
        bgSize: st.backgroundSize,
        bgPos: st.backgroundPosition,
        src: el.tagName === 'IMG' ? clean(el.src || '', 300) : '',
        outerHTML: clean(el.outerHTML || '', 1200),
      };
    };

    const elements = [];
    for (const el of [...root.querySelectorAll('*')]) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      const cls = typeof el.className === 'string' ? el.className : '';
      const id = el.id || '';
      const st = getComputedStyle(el);
      const bg = st.backgroundImage || '';
      const txt = (el.textContent || '').trim();
      const isTencent = /tencent-captcha/i.test(cls + ' ' + id);
      const isVisual = ['IMG', 'CANVAS', 'SVG'].includes(el.tagName) || (bg && bg !== 'none');
      const isHandleLike = /»|>>|→/.test(txt) && r.width <= 120;
      if (!isTencent && !isVisual && !isHandleLike) continue;
      if (elements.length >= 70) break;
      elements.push({
        tag: el.tagName,
        id: id.slice(0, 100),
        cls: cls.slice(0, 160),
        box: rectOf(r),
        text: txt.replace(/\s+/g, ' ').slice(0, 40),
        bg: bg && bg !== 'none' ? clean(bg, 300) : '',
        bgSize: st.backgroundSize,
        bgPos: st.backgroundPosition,
        src: el.tagName === 'IMG' ? clean(el.src || '', 300) : '',
        outerHTML: clean(el.outerHTML, 650),
      });
    }

    let bgEl = document.querySelector('.tencent-captcha-dy__verify-bg-img');
    if (!bgEl || !visible(bgEl)) {
      const cands = [...root.querySelectorAll('*')].filter((el) => {
        if (!visible(el)) return false;
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        const hasBg = st.backgroundImage && st.backgroundImage !== 'none';
        return r.width >= 150 && r.width <= 500 && r.height >= 80 && r.height <= 320 && (el.tagName === 'IMG' || el.tagName === 'CANVAS' || hasBg);
      }).sort((a, b) => {
        const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        return rb.width * rb.height - ra.width * ra.height;
      });
      bgEl = cands[0] || bgEl;
    }
    let pieceEl = document.querySelector('.tencent-captcha-dy__fg-item');
    if (!pieceEl || !visible(pieceEl)) {
      const cands = [...root.querySelectorAll('*')].filter((el) => {
        if (!visible(el)) return false;
        const r = el.getBoundingClientRect();
        const cls = typeof el.className === 'string' ? el.className : '';
        return /fg-item|piece|puzzle/i.test(cls + ' ' + (el.id || '')) && r.width >= 20 && r.width <= 100 && r.height >= 20 && r.height <= 100;
      }).sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height);
      pieceEl = cands[0] || pieceEl;
    }
    let handleEl = document.querySelector('.tencent-captcha-dy__slider-block');
    if (!handleEl || !visible(handleEl)) {
      const cands = [...root.querySelectorAll('*')].filter((el) => {
        if (!visible(el)) return false;
        const r = el.getBoundingClientRect();
        const cls = typeof el.className === 'string' ? el.className : '';
        return /slider-block|slider-btn|handle/i.test(cls + ' ' + (el.id || '')) && r.width >= 20 && r.width <= 120 && r.height >= 20 && r.height <= 120;
      });
      handleEl = cands[0] || handleEl;
    }
    let refreshEl = document.querySelector('.tencent-captcha-dy__footer-icon--refresh');
    if (!refreshEl || !visible(refreshEl)) {
      const cands = [...root.querySelectorAll('*')].filter((el) => {
        if (!visible(el)) return false;
        const r = el.getBoundingClientRect();
        const cls = typeof el.className === 'string' ? el.className : '';
        const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + cls + ' ' + (el.textContent || '')).trim();
        return r.width >= 6 && r.width <= 100 && r.height >= 6 && r.height <= 100 && /refresh|reload|reset|↻|⟳|↺/i.test(label);
      });
      refreshEl = cands[0] || refreshEl;
    }
    let trackEl = null;
    if (handleEl) {
      const hw = handleEl.getBoundingClientRect().width;
      let pnode = handleEl.parentElement;
      while (pnode && pnode !== document.body) {
        const r = pnode.getBoundingClientRect();
        if (r.width >= hw * 1.5 && r.width <= 500 && r.height <= 130) { trackEl = pnode; break; }
        pnode = pnode.parentElement;
      }
    }
    const imageAreaEl = document.querySelector('.tencent-captcha-dy__image-area');
    return {
      rootBox: rectOf(root.getBoundingClientRect()),
      rootClass: typeof root.className === 'string' ? root.className.slice(0, 160) : '',
      rootOuterHTML: clean(root.outerHTML || '', 1800),
      elements,
      key: {
        imageArea: describe(imageAreaEl),
        bg: describe(bgEl),
        piece: describe(pieceEl),
        handle: describe(handleEl),
        track: describe(trackEl),
        refresh: describe(refreshEl),
      },
    };
  });
  console.log(`[slide] attempt=${attempt} dom-root:`, JSON.stringify({ box: dom.rootBox, cls: dom.rootClass, html: dom.rootOuterHTML }));
  for (const el of dom.elements) console.log(`[slide] attempt=${attempt} dom-el:`, JSON.stringify(el));
  console.log(`[slide] attempt=${attempt} dom-key:`, JSON.stringify(dom.key));
  return dom;
}

async function analyseSlidePixels(page, targetFrame, puzzleBox) {
  const clip = {
    x: Math.max(0, Math.floor(puzzleBox.x)),
    y: Math.max(0, Math.floor(puzzleBox.y)),
    width: Math.max(1, Math.round(puzzleBox.width)),
    height: Math.max(1, Math.round(puzzleBox.height)),
  };
  const buf = await page.screenshot({ clip });
  const b64 = buf.toString('base64');
  const res = await targetFrame.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    const W = c.width;
    const H = c.height;
    const gray = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) {
      const p = i * 4;
      gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }
    const IW = W + 1;
    const S = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let run = 0;
      for (let x = 0; x < W; x++) {
        run += gray[y * W + x];
        S[(y + 1) * IW + (x + 1)] = S[y * IW + (x + 1)] + run;
      }
    }
    const rectSum = (x, y, w, h) => S[(y + h) * IW + (x + w)] - S[y * IW + (x + w)] - S[(y + h) * IW + x] + S[y * IW + x];
    const collect = (dark) => {
      const cands = [];
      const margin = 8;
      for (let h = 24; h <= 56; h += 4) {
        if (h + margin * 2 + 4 > H) continue;
        for (let w = 24; w <= 56; w += 4) {
          if (w + margin * 2 + 4 > W) continue;
          for (let y = 4; y < H - h - 4; y += 3) {
            for (let x = 4; x < W - w - 4; x += 3) {
              const ex = x - margin, ey = y - margin, ew = w + 2 * margin, eh = h + 2 * margin;
              if (ex < 0 || ey < 0 || ex + ew > W || ey + eh > H) continue;
              const si = rectSum(x, y, w, h);
              const so = rectSum(ex, ey, ew, eh);
              const inside = si / (w * h);
              const ring = (so - si) / (ew * eh - w * h);
              const score = dark ? ring - inside : inside - ring;
              if (score < 10) continue;
              cands.push({ score: Math.round(score * 10) / 10, x, y, w, h, cx: x + w / 2, cy: y + h / 2 });
            }
          }
        }
      }
      cands.sort((a, b) => b.score - a.score);
      const picked = [];
      for (const cand of cands) {
        if (picked.some((q) => Math.abs(q.cx - cand.cx) < 22 && Math.abs(q.cy - cand.cy) < 22)) continue;
        picked.push(cand);
        if (picked.length >= 8) break;
      }
      return picked;
    };
    return { W, H, dark: collect(true), bright: collect(false) };
  }, b64);
  return { ...res, buf, hash: bufHash(buf), clip, scaleX: puzzleBox.width / res.W, scaleY: puzzleBox.height / res.H };
}

async function dragSlider(page, targetFrame, dragPx, handleBox) {
  let box = handleBox;
  if (!box) {
    const handle = await targetFrame.evaluateHandle(() => {
      const direct = document.querySelector('.tencent-captcha-dy__slider-block');
      if (direct) return direct;
      const els = [...document.querySelectorAll('div,button,span')]
        .filter((e) => {
          const r = e.getBoundingClientRect();
          if (r.width < 30 || r.width > 100 || r.height < 25 || r.height > 90) return false;
          const bg = getComputedStyle(e).backgroundColor;
          return /»|>>|→/.test(e.textContent || '') || /0, 102, 255|37, 99, 235|59, 130, 246/.test(bg);
        });
      return els[0] || null;
    });
    const el = handle.asElement();
    if (!el) throw new Error('slider handle not found');
    box = await el.boundingBox();
  }
  if (!box) throw new Error('slider handle has no box');
  const y = box.y + box.height / 2;
  const startX = box.x + box.width / 2;
  const distance = Math.abs(dragPx);
  const duration = Math.max(950, Math.min(2200, 750 + distance * 4.5));
  const steps = Math.max(32, Math.round(duration / 28));
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await sleep(120 + Math.random() * 120);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const jitterX = i === steps ? 0 : (Math.random() - 0.5) * 1.2;
    const jitterY = i === steps ? 0 : (Math.random() - 0.5) * 0.9;
    await page.mouse.move(startX + dragPx * ease + jitterX, y + jitterY);
    await sleep(Math.max(8, duration / steps + (Math.random() - 0.5) * 8));
  }
  await sleep(160 + Math.random() * 160);
  await page.mouse.up();
}

async function isSlideSolved(targetFrame) {
  return targetFrame.evaluate(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return false;
      const s = getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity || '1') > 0;
    };
    if (isVisible(document.querySelector('.tencent-captcha-dy__verify-bg-img'))) return false;
    if (isVisible(document.querySelector('.tencent-captcha-dy__fg-item'))) return false;
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = tw.nextNode())) {
      if (/slide to complete the puzzle/i.test(n.textContent || '')) {
        const el = n.parentElement;
        if (isVisible(el)) return false;
      }
    }
    return true;
  }).catch(() => false);
}

async function refreshSlide(targetFrame) {
  return targetFrame.evaluate(() => {
    const rectOf = (r) => ({ x: r.x, y: r.y, width: r.width, height: r.height });
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6) return false;
      const s = getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity || '1') > 0;
    };
    const sels = [
      '.tencent-captcha-dy__footer-icon--refresh',
      '[class*="footer-icon--refresh" i]',
      '[class*="refresh" i]',
      '[class*="reload" i]',
      '[aria-label*="refresh" i]',
      '[title*="refresh" i]',
    ];
    let el = null;
    for (const sel of sels) {
      const c = [...document.querySelectorAll(sel)].find((e) => {
        const r = e.getBoundingClientRect();
        return visible(e) && r.width <= 110 && r.height <= 110;
      });
      if (c) { el = c; break; }
    }
    if (!el) {
      el = [...document.querySelectorAll('svg,span,div,button')].find((e) => {
        const r = e.getBoundingClientRect();
        return visible(e) && r.width <= 110 && r.height <= 110 && /↻|⟳|↺/.test(e.textContent || '');
      }) || null;
    }
    if (!el) return { found: false };
    const r = el.getBoundingClientRect();
    const info = {
      found: true,
      box: rectOf(r),
      tag: el.tagName,
      cls: typeof el.className === 'string' ? el.className.slice(0, 160) : '',
      aria: el.getAttribute('aria-label') || '',
      outerHTML: (el.outerHTML || '').replace(/data:image\/[^"'\s)]+/g, 'data:image/...[omitted]').slice(0, 500),
    };
    el.click();
    return info;
  });
}

async function solveSlide(page, targetFrame = page) {
  const MAX_ATTEMPTS = 5;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const dom = await collectSlideDom(targetFrame, attempt);
      const key = dom.key || {};
      const puzzleBox = key.imageArea && key.imageArea.box && key.imageArea.box.width >= 100 && key.imageArea.box.height >= 60
        ? key.imageArea.box
        : (key.bg && key.bg.box && key.bg.box.width >= 100 && key.bg.box.height >= 60
          ? key.bg.box
          : (dom.rootBox && dom.rootBox.width >= 200 && dom.rootBox.height >= 150 ? dom.rootBox : null));
      if (!puzzleBox) {
        console.log(`[slide] attempt=${attempt} pieceX=null gapX=null delta=null scale=null result=analysis-failed(no-bg-box)`);
        if (attempt < MAX_ATTEMPTS) {
          const ref = await refreshSlide(targetFrame);
          console.log(`[slide] attempt=${attempt} refresh:`, JSON.stringify(ref));
          await sleep(1500);
        }
        continue;
      }
      const px = await analyseSlidePixels(page, targetFrame, puzzleBox);
      const darkCss = px.dark.map((c) => ({ ...c, cxCss: c.cx * px.scaleX, cyCss: c.cy * px.scaleY, wCss: c.w * px.scaleX, hCss: c.h * px.scaleY }));
      const brightCss = px.bright.map((c) => ({ ...c, cxCss: c.cx * px.scaleX, cyCss: c.cy * px.scaleY, wCss: c.w * px.scaleX, hCss: c.h * px.scaleY }));
      const short = (arr) => arr.slice(0, 5).map((c) => ({ score: c.score, cx: Number(c.cxCss.toFixed(1)), cy: Number(c.cyCss.toFixed(1)), w: Number(c.wCss.toFixed(1)), h: Number(c.hCss.toFixed(1)) }));
      console.log(`[slide] attempt=${attempt} pixels:`, JSON.stringify({ shot: { W: px.W, H: px.H, scaleX: Number(px.scaleX.toFixed(3)) }, darkTop: short(darkCss), brightTop: short(brightCss) }));

      let pieceBox = key.piece && key.piece.box && key.piece.box.width >= 10 && key.piece.box.height >= 10 ? key.piece.box : null;
      let pieceX;
      let pieceW;
      let pieceFrom = 'dom';
      if (pieceBox) {
        pieceX = pieceBox.x + pieceBox.width / 2 - puzzleBox.x;
        pieceW = pieceBox.width;
      } else {
        const leftBright = brightCss.filter((c) => c.cxCss < px.W * px.scaleX * 0.45).sort((a, b) => b.score - a.score);
        const pc = leftBright[0] || brightCss[0] || null;
        pieceFrom = 'pixels';
        pieceX = pc ? pc.cxCss : null;
        pieceW = pc ? pc.wCss : 40;
        if (pc) console.log(`[slide] attempt=${attempt} piece-from-pixels:`, JSON.stringify({ score: pc.score, centerCss: Number(pieceX.toFixed(1)), wCss: Number(pieceW.toFixed(1)) }));
      }
      let gap = null;
      const pieceRight = pieceBox ? pieceBox.x + pieceBox.width - puzzleBox.x : (pieceX != null ? pieceX + pieceW / 2 : null);
      if (pieceRight != null) gap = darkCss.find((c) => c.cxCss > pieceRight + 15) || null;
      if (!gap && pieceX != null) gap = darkCss.find((c) => c.cxCss > pieceX + 15) || null;
      if (!gap) gap = darkCss[0] || null;
      const gapX = gap ? gap.cxCss : null;
      if (pieceX == null || gapX == null) {
        console.log(`[slide] attempt=${attempt} pieceX=${pieceX == null ? 'null' : pieceX.toFixed(1)} gapX=null delta=null scale=null result=analysis-failed(no-piece-or-gap)`);
        if (attempt < MAX_ATTEMPTS) {
          const ref = await refreshSlide(targetFrame);
          console.log(`[slide] attempt=${attempt} refresh:`, JSON.stringify(ref));
          await sleep(1500);
        }
        continue;
      }
      const delta = gapX - pieceX;
      const bgW = puzzleBox.width;
      const handleBox = key.handle && key.handle.box && key.handle.box.width >= 10 ? key.handle.box : null;
      const trackBox = key.track && key.track.box && key.track.box.width >= 30 ? key.track.box : null;
      const pieceLeft = pieceBox ? pieceBox.x - puzzleBox.x : (pieceX - pieceW / 2);
      const pieceTravel = bgW - pieceW - pieceLeft;
      let scale = 1;
      let scaleWhy = 'default';
      if (handleBox && trackBox && trackBox.width > handleBox.width && pieceTravel > 20) {
        scale = (trackBox.width - handleBox.width) / pieceTravel;
        scaleWhy = 'track/pieceTravel';
      }
      if (!isFinite(scale) || scale <= 0.2 || scale > 3) { scale = 1; scaleWhy = 'fallback'; }
      const dragPx = delta * scale;
      console.log(`[slide] attempt=${attempt} pieceX=${pieceX.toFixed(1)} gapX=${gapX.toFixed(1)} delta=${delta.toFixed(1)} scale=${scale.toFixed(3)} drag=${dragPx.toFixed(1)} pieceFrom=${pieceFrom} scaleWhy=${scaleWhy} result=pending`);
      if (Math.abs(dragPx) < 1) {
        console.log(`[slide] attempt=${attempt} pieceX=${pieceX.toFixed(1)} gapX=${gapX.toFixed(1)} delta=${delta.toFixed(1)} scale=${scale.toFixed(3)} result=bad-delta`);
      } else {
        await dragSlider(page, targetFrame, dragPx, handleBox);
        let solved = false;
        const waitStart = Date.now();
        while (Date.now() - waitStart < 4000) {
          if (await isSlideSolved(targetFrame)) { solved = true; break; }
          await sleep(250);
        }
        const statusText = solved ? '' : await targetFrame.evaluate(() => {
          const el = document.querySelector('.tencent-captcha-dy__body-wrap');
          return el ? (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 160) : '';
        }).catch(() => '');
        console.log(`[slide] attempt=${attempt} pieceX=${pieceX.toFixed(1)} gapX=${gapX.toFixed(1)} delta=${delta.toFixed(1)} scale=${scale.toFixed(3)} drag=${dragPx.toFixed(1)} result=${solved ? 'solved' : 'failed'}`);
        if (statusText) console.log(`[slide] attempt=${attempt} statusText:`, JSON.stringify(statusText));
        if (solved) return true;
      }
      if (attempt < MAX_ATTEMPTS) {
        const ref = await refreshSlide(targetFrame);
        console.log(`[slide] attempt=${attempt} refresh:`, JSON.stringify(ref));
        if (ref.found) {
          await sleep(1500);
          let changed = false;
          const t0 = Date.now();
          while (Date.now() - t0 < 4500) {
            const b2 = await page.screenshot({ clip: px.clip });
            if (bufHash(b2) !== px.hash) { changed = true; break; }
            await sleep(300);
          }
          console.log(`[slide] attempt=${attempt} refresh imageChanged=${changed}`);
        }
      }
    } catch (err) {
      console.log(`[slide] attempt=${attempt} pieceX=null gapX=null delta=null scale=null result=error:${err.message}`);
      if (attempt < MAX_ATTEMPTS) {
        try {
          await refreshSlide(targetFrame);
          await sleep(1500);
        } catch {}
      }
    }
  }
  console.log(`[slide] all ${MAX_ATTEMPTS} attempts failed`);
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

async function inspectSubmitState(page) {
  return page.evaluate(() => {
    const rectOf = (r) => ({ x: r.x, y: r.y, width: r.width, height: r.height });
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      const s = getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity || '1') > 0;
    };
    const isDisabled = (el) => {
      const cls = typeof el.className === 'string' ? el.className : '';
      return !!(el.disabled || el.getAttribute('aria-disabled') === 'true' || /disabled/i.test(cls));
    };
    const modal = document.querySelector('[role="dialog"], .ant-modal, .modal');
    const scope = modal || document.body;
    const modalText = scope ? (scope.innerText || '') : '';
    const expired = /unavailable or expired|Retry security check/i.test(modalText);

    let retryEl = null;
    if (modal) {
      const pool = [...scope.querySelectorAll('button, [role="button"], a')].filter((el) => {
        if (!visible(el)) return false;
        const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!/retry security check/i.test(txt)) return false;
        const r = el.getBoundingClientRect();
        return r.width <= 400 && r.height <= 100;
      });
      if (!pool.length) {
        const pool2 = [...scope.querySelectorAll('div, span')].filter((el) => {
          if (!visible(el)) return false;
          const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (!/retry security check/i.test(txt)) return false;
          const r = el.getBoundingClientRect();
          return r.width <= 400 && r.height <= 100;
        });
        pool.push(...pool2);
      }
      pool.sort((a, b) => {
        const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        return ra.width * ra.height - rb.width * rb.height;
      });
      retryEl = pool[0] || null;
    }
    let retry = null;
    if (retryEl) {
      retryEl.setAttribute('data-ai-retry-security', '1');
      const r = retryEl.getBoundingClientRect();
      retry = {
        tag: retryEl.tagName,
        text: (retryEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
        box: rectOf(r),
        outerHTML: (retryEl.outerHTML || '').slice(0, 500),
      };
    }

    let button = null;
    const buttons = [];
    if (modal) {
      const all = [...modal.querySelectorAll('button, [role="button"], input[type="submit"]')].filter(visible);
      for (const el of all) {
        const r = el.getBoundingClientRect();
        buttons.push({
          tag: el.tagName,
          text: (el.textContent || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 50),
          disabled: isDisabled(el),
          box: rectOf(r),
        });
      }
      const cands = all.filter((el) => {
        const txt = (el.textContent || el.value || '').replace(/\s+/g, ' ').trim();
        const aria = el.getAttribute('aria-label') || '';
        return /^sign\s*up$/i.test(txt) || /^sign\s*up$/i.test(aria);
      });
      cands.sort((a, b) => {
        const ad = isDisabled(a), bd = isDisabled(b);
        if (ad !== bd) return ad ? 1 : -1;
        return 0;
      });
      const btnEl = cands[0] || null;
      if (btnEl) {
        btnEl.setAttribute('data-ai-signup-submit', '1');
        const r = btnEl.getBoundingClientRect();
        button = {
          tag: btnEl.tagName,
          text: (btnEl.textContent || btnEl.value || '').replace(/\s+/g, ' ').trim().slice(0, 80),
          cls: typeof btnEl.className === 'string' ? btnEl.className.slice(0, 160) : '',
          disabled: isDisabled(btnEl),
          box: rectOf(r),
          outerHTML: (btnEl.outerHTML || '').slice(0, 500),
        };
      }
    }
    return { modalFound: !!modal, modalText: modalText.slice(0, 300), expired, retry, button, buttons };
  });
}

async function retrySecurityCheck(page, state) {
  if (state && state.retry && state.retry.box && state.retry.box.width > 0 && state.retry.box.height > 0) {
    const rx = state.retry.box.x + state.retry.box.width / 2;
    const ry = state.retry.box.y + state.retry.box.height / 2;
    console.log('[debug] clicking Retry security check at:', JSON.stringify({ x: rx, y: ry }));
    await page.mouse.click(rx, ry);
  } else {
    console.log('[debug] Retry security check box missing; trying DOM click');
    await page.evaluate(() => {
      const el = document.querySelector('[data-ai-retry-security="1"]');
      if (el) el.click();
    });
  }
  await new Promise((r) => setTimeout(r, 800));
  const human = await locateHumanCheckbox(page);
  if (human.found) {
    const hp = human.checkboxCandidate ? human.checkboxCandidate.center : human.fallbackClick;
    console.log('[step] re-clicking I am human after retry at:', JSON.stringify({ x: hp.x, y: hp.y }));
    await page.mouse.click(hp.x, hp.y);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function waitAndSolveCaptcha(page) {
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
  if (!solved) throw new Error('slide captcha not solved after 5 attempts');
}

function loadPuppeteer() {
  try { return require('puppeteer-core'); } catch {}
  try { return require(process.cwd() + '/node_modules/puppeteer-core'); } catch {}
  throw new Error('puppeteer-core not found');
}

async function gasBridgeMessages(gasMailUrl, gasMailToken, params = {}) {
  if (!gasMailUrl || !gasMailToken) throw new Error('GAS_MAIL_URL and GAS_MAIL_TOKEN are required');
  const url = new URL(gasMailUrl);
  url.searchParams.set('token', gasMailToken);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const res = await fetch(url, { redirect: 'follow', headers: { Accept: 'application/json' } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!res.ok) throw new Error('Apps Script mail bridge HTTP ' + res.status);
  const list = Array.isArray(json) ? json : (json && (json.messages || json.emails || json.data)) || [];
  return Array.isArray(list) ? list : [];
}

function mailStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => mailStrings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => mailStrings(v, out));
  return out;
}

function redactDuckUrl(value) {
  try {
    const u = new URL(String(value));
    if (u.searchParams.has('otp')) u.searchParams.set('otp', '[redacted]');
    return u.toString();
  } catch { return String(value || '').replace(/([?&]otp=)[^&\s]+/i, '$1[redacted]'); }
}

function duckMailText(message) {
  return mailStrings(message).join(' ')
    .replace(/=\r?\n/g, '')
    .replace(/=3D/gi, '=')
    .replace(/&amp;/gi, '&')
    .replace(/&#x26;/gi, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function duckPassphrase(text) {
  const s = String(text || '').replace(/=\r?\n/g, '').replace(/=3D/gi, '=').replace(/\s+/g, ' ').trim();
  const patterns = [
    /(?:open DuckDuckGo tab|passphrase)\s*:\s*([A-Za-z][A-Za-z'-]{2,}(?:\s+[A-Za-z][A-Za-z'-]{2,}){3})/i,
    /(?:one[- ]time passphrase|passphrase)[^:]{0,120}:\s*([A-Za-z][A-Za-z'-]{2,}(?:\s+[A-Za-z][A-Za-z'-]{2,}){3})/i,
  ];
  for (const pattern of patterns) {
    const m = pattern.exec(s);
    if (m) return m[1].trim().split(/\s+/).slice(0, 4).join(' ');
  }
  return null;
}

function mailId(message) {
  return String(message.id || message.messageId || message.message_id || message.uid || message.threadId || message.thread_id || '');
}

function mailDate(message) {
  return message.date || message.timestamp || message.internalDate || message.receivedAt || message.received_at || '';
}

function mailSubject(message) {
  return message.subject || message.title || '';
}

async function waitForDuckLoginMail(gasMailUrl, gasMailToken, clickedAt, timeoutMs, baseline) {
  const deadline = Date.now() + timeoutMs;
  const baselineIds = new Set((baseline || []).map(mailId).filter(Boolean));
  let lastCount = 0;
  while (Date.now() < deadline) {
    const messages = await gasBridgeMessages(gasMailUrl, gasMailToken, { limit: 10, unread_only: 'true' });
    lastCount = messages.length;
    for (const message of messages) {
      const raw = mailStrings(message).join(' ');
      const text = duckMailText(message);
      const id = mailId(message);
      const date = mailDate(message);
      const parsed = Date.parse(date);
      const isNewEmail = Boolean(id && !baselineIds.has(id)) || (!Number.isNaN(parsed) && parsed >= clickedAt);
      if (!isNewEmail) continue;
      if (!/support@duck\.com/i.test(text) && !/duckduckgo/i.test(text)) continue;
      const otpLinkHasAmpEntity = /&amp;|&#x26;/i.test(raw);
      const linkSource = text.replace(/=\r?\n/g, '').replace(/\r?\n/g, ' ');
      const linkMatch = linkSource.match(/https:\/\/duckduckgo\.com\/email\/login\?otp=[a-z0-9-]+&user=uniqemailbatot/i);
      const loginUrl = linkMatch ? linkMatch[0] : null;
      const passphrase = duckPassphrase(text);
      console.log('[duck] OTP mail diagnostics:', JSON.stringify({
        baselineCount: baselineIds.size, emailCount: messages.length, isNewEmail: true,
        emailDate: date, subject: mailSubject(message), passphraseWordCount: passphrase ? passphrase.split(/\s+/).length : 0,
        otpLinkHasUserParam: Boolean(loginUrl && /[?&]user=uniqemailbatot$/i.test(loginUrl)),
        otpLinkHasAmpEntity,
      }));
      return { passphrase, loginUrl, text, emailDate: date, subject: mailSubject(message), isNewEmail: true };
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
  console.log('[duck] OTP mail diagnostics:', JSON.stringify({
    baselineCount: baselineIds.size, emailCount: lastCount, isNewEmail: false,
    passphraseWordCount: 0, otpLinkHasUserParam: false,
  }));
  throw new Error('DuckDuckGo OTP mail did not arrive as a new message within ' + Math.round(timeoutMs / 1000) + 's');
}

async function clickDuckText(page, re) {
  for (const frame of page.frames()) {
    const found = await frame.evaluate((source) => {
      const rx = new RegExp(source, 'i');
      const roots = [];
      const visit = (root) => { roots.push(root); for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot); };
      visit(document);
      const selectors = ['button', 'a', '[role="button"]', 'label'];
      for (const selector of selectors) {
        const el = roots.flatMap((root) => [...root.querySelectorAll(selector)]).find((node) => {
          const r = node.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && rx.test((node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim());
        });
        if (el) { el.click(); return true; }
      }
      return false;
    }, re.source).catch(() => false);
    if (found) return true;
  }
  return false;
}

async function setDuckAddress(page, value) {
  for (const frame of page.frames()) {
    const found = await frame.evaluate((v) => {
      const roots = [];
      const visit = (root) => {
        roots.push(root);
        for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
      };
      visit(document);
      const candidates = roots.flatMap((root) => [...root.querySelectorAll('input,textarea')]);
      const input = candidates.find((el) => {
        const hint = ((el.placeholder || '') + ' ' + (el.name || '') + ' ' + (el.getAttribute('aria-label') || '')).toLowerCase();
        return /duck address|email|address|username|passphrase|one-time/.test(hint) || el.type === 'text';
      });
      if (!input) return false;
      const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(input, v);
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      return true;
    }, value).catch(() => false);
    if (found) return true;
  }
  return false;
}

async function rejectUnexpectedDuckCaptcha(page, timeoutMs) {
  for (let attempt = 0; attempt <= 2; attempt++) {
    const unusual = await page.evaluate(() => {
      const text = document.body ? document.body.innerText : '';
      return /recaptcha|hcaptcha|cloudflare|turnstile|verify you are human|security challenge/i.test(text)
        || !!document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="cloudflare"]');
    }).catch(() => false);
    if (!unusual) return;
    try { await page.screenshot({ path: 'debug-duck-captcha.png' }); } catch {}
    if (attempt < 2) {
      console.log('[duck] unexpected captcha detected; reloading (' + (attempt + 1) + '/2)');
      await page.reload({ waitUntil: 'domcontentloaded', timeout: timeoutMs });
      continue;
    }
    throw new Error('Unexpected DuckDuckGo captcha persisted after two reloads');
  }
}

async function logDuckPage(page, screenshotPath = 'ddg-debug.png') {
  const info = await page.evaluate(() => ({
    url: location.href,
    title: document.title,
    body: (document.body ? document.body.innerText : '').slice(0, 500),
  }));
  console.log('[duck] page.url=' + redactDuckUrl(info.url));
  console.log('[duck] page.title=' + info.title);
  console.log('[duck] body.first500=' + JSON.stringify(info.body));
  try {
    await page.screenshot({ path: screenshotPath });
    console.log('[duck] screenshot saved: ' + screenshotPath);
  } catch (err) {
    console.log('[duck] screenshot failed: ' + err.message);
  }
  return info;
}

async function inspectDuckInputs(page) {
  const result = { url: page.url(), title: '', body: '', frames: [], inputs: [] };
  try { result.title = await page.title(); result.body = await page.evaluate(() => (document.body ? document.body.innerText : '').slice(0, 500)); } catch {}
  for (const frame of page.frames()) {
    const data = await frame.evaluate(() => {
      const roots = [];
      const visit = (root) => { roots.push(root); for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot); };
      visit(document);
      const inputs = roots.flatMap((root) => [...root.querySelectorAll('input,textarea')]).map((el) => ({
        type: el.type || el.tagName.toLowerCase(), name: el.name || '', id: el.id || '',
        placeholder: el.placeholder || '', ariaLabel: el.getAttribute('aria-label') || '',
        outerHTML: (el.outerHTML || '').slice(0, 800),
      }));
      return { url: location.href, inputs, body: (document.body ? document.body.innerText : '').slice(0, 500) };
    }).catch((error) => ({ url: frame.url(), inputs: [], body: '[frame error] ' + error.message }));
    result.frames.push(data);
    result.inputs.push(...data.inputs.map((input) => ({ ...input, frameUrl: data.url })));
  }
  return result;
}

async function clickDuckExistingDetailed(page) {
  for (const frame of page.frames()) {
    const info = await frame.evaluate(() => {
      const rx = /I\s+Already\s+Have\s+a\s+Duck\s+Address/i;
      const roots = [];
      const visit = (root) => { roots.push(root); for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot); };
      visit(document);
      const selectors = ['button', 'a', '[role="button"]', 'label'];
      let el = null;
      for (const selector of selectors) {
        const hit = roots.flatMap((root) => [...root.querySelectorAll(selector)]).find((node) => {
          const r = node.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && rx.test((node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim());
        });
        if (hit) { el = hit; break; }
      }
      if (!el) return null;
      const info = { tagName: el.tagName, href: el.href || '', outerHTML: (el.outerHTML || '').slice(0, 1500) };
      el.click();
      return info;
    }).catch(() => null);
    if (info) return { ...info, frameUrl: frame.url() };
  }
  return null;
}

async function debugDuckTabs(browser, label) {
  const pages = await browser.pages();
  console.log('[duck] ' + label + ' tabCount=' + pages.length);
  for (let i = 0; i < pages.length; i++) {
    const info = await inspectDuckInputs(pages[i]);
    console.log('[duck] ' + label + ' tab[' + i + '] url=' + info.url + ' title=' + JSON.stringify(info.title));
    console.log('[duck] ' + label + ' tab[' + i + '] body.first500=' + JSON.stringify(info.body));
    console.log('[duck] ' + label + ' tab[' + i + '] inputs=' + JSON.stringify(info.inputs));
  }
  return pages;
}

async function ensureDuckSession(page, gasMailUrl, gasMailToken, timeoutMs, browser) {
  const pages = await browser.pages();
  for (const p of pages) if (p !== page && p.url() === 'about:blank') { try { await p.close(); } catch {} }
  await page.goto('https://duckduckgo.com/email', { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await new Promise((r) => setTimeout(r, 1500));
  await logDuckPage(page, 'ddg-before-click.png');
  await rejectUnexpectedDuckCaptcha(page, timeoutMs);
  const clicked = await clickDuckExistingDetailed(page);
  console.log('[duck] clicked existing-address=' + Boolean(clicked) + ' details=' + JSON.stringify(clicked));
  const deadline = Date.now() + 20000;
  let active = page;
  while (Date.now() < deadline) {
    const current = await browser.pages();
    active = current.find((p) => /duckduckgo\.com\/email/i.test(p.url())) || page;
    const state = await inspectDuckInputs(active);
    if (state.inputs.length || /passphrase|duck address|continue/i.test(state.body)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  for (const p of await browser.pages()) if (p !== active && p.url() === 'about:blank') { try { await p.close(); } catch {} }
  try { await active.screenshot({ path: 'ddg-after-click.png' }); } catch {}
  const info = await inspectDuckInputs(active);
  console.log('[duck] after-click active url=' + redactDuckUrl(info.url) + ' title=' + JSON.stringify(info.title));
  console.log('[duck] after-click body.first500=' + JSON.stringify(info.body));
  console.log('[duck] after-click inputs=' + JSON.stringify(info.inputs));
  if (!info.inputs.length && !/passphrase|duck address|continue/i.test(info.body)) {
    console.log('[duck] no login input after 20s; opening direct login path in same tab');
    await active.goto('https://duckduckgo.com/email/login', { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await new Promise((r) => setTimeout(r, 1500));
    await logDuckPage(active, 'ddg-after-login-path.png');
  }
  const baseline = await gasBridgeMessages(gasMailUrl, gasMailToken, { limit: 10, unread_only: 'true' });
  console.log('[duck] OTP baseline:', JSON.stringify({ baselineCount: baseline.length, ids: baseline.map(mailId).filter(Boolean) }));
  const otpResponses = [];
  const loginlinkResponses = [];
  const onOtpRequest = (req) => {
    if (/duckduckgo\.com/i.test(req.url())) console.log('[duck] OTP request:', JSON.stringify({ method: req.method(), url: redactDuckUrl(req.url()) }));
  };
  const onOtpResponse = async (resp) => {
    if (!/duckduckgo\.com/i.test(resp.url())) return;
    const item = { url: redactDuckUrl(resp.url()), status: resp.status(), body: '' };
    try { item.body = (await resp.text()).slice(0, 300).replace(/\s+/g, ' '); } catch {}
    otpResponses.push(item);
    if (/quack\.duckduckgo\.com\/api\/auth\/loginlink/i.test(resp.url())) {
      loginlinkResponses.push(item);
      console.log('[duck] loginlink response:', JSON.stringify({ status: item.status, body: item.body }));
    } else console.log('[duck] OTP network:', JSON.stringify(item));
  };
  active.on('request', onOtpRequest);
  active.on('response', onOtpResponse);
  try {
    let otpClickedAt = 0;
    let loginlinkOk = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (attempt > 1) {
        console.log('[duck] loginlink captcha retry reload=' + (attempt - 1) + '/2');
        await active.reload({ waitUntil: 'domcontentloaded', timeout: timeoutMs });
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (!await setDuckAddress(active, 'uniqemailbatot')) throw new Error('DuckDuckGo address field not found');
      const responseIndex = loginlinkResponses.length;
      otpClickedAt = Date.now();
      if (!await clickDuckText(active, /^Continue$/i)) throw new Error('DuckDuckGo Continue button not found');
      await new Promise((r) => setTimeout(r, 5000));
      try { await active.screenshot({ path: 'ddg-after-continue.png' }); } catch {}
      const afterContinue = await inspectDuckInputs(active);
      const attemptResponse = loginlinkResponses.slice(responseIndex).find((item) => /quack\.duckduckgo\.com\/api\/auth\/loginlink/i.test(item.url));
      const loginlinkStatus = attemptResponse ? attemptResponse.status : null;
      const botCaptcha = /Unfortunately, bots use DuckDuckGo too|select all squares containing a duck/i.test(afterContinue.body);
      console.log('[duck] Continue attempt:', JSON.stringify({ attempt, loginlinkStatus, botCaptcha, url: redactDuckUrl(afterContinue.url), bodyFirst500: afterContinue.body.slice(0, 500) }));
      if (loginlinkStatus === 401 || botCaptcha) {
        if (attempt === 3) throw new Error('DuckDuckGo bot captcha persisted after 2 reloads (loginlink 401)');
        continue;
      }
      loginlinkOk = loginlinkStatus === 200 || /Check your inbox!/i.test(afterContinue.body);
      if (loginlinkOk) break;
    }
    if (!loginlinkOk) throw new Error('DuckDuckGo loginlink did not succeed or show Check your inbox');
    let mail;
    try {
      mail = await waitForDuckLoginMail(gasMailUrl, gasMailToken, otpClickedAt, 45000, baseline);
    } catch (firstError) {
      const currentBody = await active.evaluate(() => document.body ? document.body.innerText.slice(0, 500) : '');
      if (!/Check your inbox!/i.test(currentBody)) throw firstError;
      console.log('[duck] no new OTP after 45s on Check your inbox; clicking Resend once; reason=' + firstError.message);
      if (!await clickDuckText(active, /^Resend$/i)) throw new Error('DuckDuckGo Resend link not found after 45s');
      mail = await waitForDuckLoginMail(gasMailUrl, gasMailToken, Date.now(), 60000, baseline);
    }
    const waitForSuccess = async () => {
      try {
        await active.waitForFunction(() => /Autofill enabled in this browser|uniqemailbatot@duck\.com|Sign Out/i.test(document.body ? document.body.innerText : ''), { timeout: 20000 });
        return true;
      } catch { return false; }
    };
    if (mail.passphrase && mail.passphrase.split(/\s+/).length === 4) {
      console.log('[duck] trying passphrase first; wordCount=4');
      if (!await setDuckAddress(active, mail.passphrase)) throw new Error('DuckDuckGo passphrase field not found');
      if (!await clickDuckText(active, /^Sign In$/i)) throw new Error('DuckDuckGo Sign In button not found');
      if (await waitForSuccess()) { console.log('[duck] signed in with passphrase; otpNetworkCount=' + otpResponses.length); return true; }
      console.log('[duck] passphrase sign-in did not reach success; body=' + JSON.stringify((await active.evaluate(() => document.body ? document.body.innerText.slice(0, 400) : '')).slice(0, 400)));
    }
    if (mail.loginUrl) {
      console.log('[duck] passphrase fallback: opening sanitized OTP link in same /email/login tab');
      await active.goto(mail.loginUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      await new Promise((r) => setTimeout(r, 3000));
      console.log('[duck] OTP final url=' + redactDuckUrl(active.url()));
      console.log('[duck] OTP body.first400=' + JSON.stringify(await active.evaluate(() => document.body ? document.body.innerText.slice(0, 400) : '')));
      if (await waitForSuccess()) { console.log('[duck] signed in with OTP link; otpNetworkCount=' + otpResponses.length); return true; }
    }
    try { await active.screenshot({ path: 'ddg-otp-after.png' }); } catch {}
    const body = await active.evaluate(() => document.body ? document.body.innerText.slice(0, 400) : '');
    throw new Error('DuckDuckGo OTP login timeout; success selector text not found: Autofill enabled|uniqemailbatot@duck.com|Sign Out; body=' + body);
  } finally {
    active.off('request', onOtpRequest);
    active.off('response', onOtpResponse);
  }
}

async function generatePrivateDuckAddress(page) {
  const opened = await page.evaluate(() => {
    const input = [...document.querySelectorAll('input')].find((el) => el.type === 'email' || /email/i.test((el.placeholder || '') + ' ' + (el.name || '') + ' ' + (el.getAttribute('aria-label') || '')));
    if (!input) return false;
    let root = input;
    for (let i = 0; i < 3 && root.parentElement; i++) root = root.parentElement;
    const candidates = [...root.querySelectorAll('button,[role="button"],svg,img')].filter((el) => {
      const r = el.getBoundingClientRect();
      const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.alt || '') + ' ' + (el.textContent || '')).toLowerCase();
      return r.width > 0 && r.height > 0 && (/duck|private|tracker|hide|address/.test(label) || el.tagName === 'SVG' || el.tagName === 'IMG');
    }).sort((a, b) => b.getBoundingClientRect().x - a.getBoundingClientRect().x);
    const el = candidates[0];
    if (!el) return false;
    el.click();
    return true;
  });
  if (!opened) throw new Error('Duck address button beside Sign Up email field not found');
  await new Promise((r) => setTimeout(r, 700));
  await clickDuckText(page, /Generate Private Duck Address|Block email trackers.*hide address/i);
  await new Promise((r) => setTimeout(r, 500));
  const address = await page.evaluate(() => {
    const input = [...document.querySelectorAll('input')].find((el) => el.type === 'email' || /email/i.test((el.placeholder || '') + ' ' + (el.name || '') + ' ' + (el.getAttribute('aria-label') || '')));
    return input ? input.value : '';
  });
  if (!/@duck\.com$/i.test(address)) throw new Error('DuckDuckGo did not generate a private @duck.com address');
  console.log('[duck] generated private address:', address);
  return address;
}

function loadDuckExtension(extPath) {
  if (!extPath) throw new Error('DDG_EXT_PATH is not set');
  const manifestPath = require('path').join(extPath, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest.name || !manifest.manifest_version) throw new Error('DuckDuckGo extension manifest.json is invalid');
  console.log('[duck] extension manifest valid: ' + JSON.stringify({ name: manifest.name, manifest_version: manifest.manifest_version, path: extPath }));
  return manifest;
}

async function browserSignup({ email, userName, teamName, gasMailUrl, gasMailToken, timeoutMs = 90000 }) {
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
      '--no-first-run',
    ],
  });
  let page;
  try {
    page = await browser.newPage();
    console.log('[config] hasGasUrl=' + Boolean(gasMailUrl) + ' hasGasToken=' + Boolean(gasMailToken));
    page.on('console', (msg) => { if (msg.type() === 'error') console.log('[duck] console.error=' + msg.text()); });
    page.on('pageerror', (err) => console.log('[duck] pageerror=' + err.message));
    page.on('requestfailed', (req) => console.log('[duck] requestfailed=' + req.url() + ' ' + JSON.stringify(req.failure())));
    page.on('response', (resp) => { if (resp.status() >= 400) console.log('[duck] network status=' + resp.status() + ' url=' + resp.url()); });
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
    console.log('[duck] using direct generated address from DDG_TOKEN: ' + email);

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
      if (emailInput && email) set(emailInput, email);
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

    let captchaRetried = false;
    let submitInfo = null;
    for (let round = 0; round < 2; round++) {
      await waitAndSolveCaptcha(page);
      try {
        await page.screenshot({ path: 'debug-after-captcha.png' });
        console.log('[debug] screenshot saved: debug-after-captcha.png');
      } catch (err) {
        console.log('[debug] captcha screenshot failed:', err.message);
      }
      await new Promise((r) => setTimeout(r, 900));
      let state = await inspectSubmitState(page);
      console.log('[debug] submit state:', JSON.stringify({ modalFound: state.modalFound, expired: state.expired, retry: state.retry, button: state.button }));
      if (state.buttons && state.buttons.length) console.log('[debug] modal buttons:', JSON.stringify(state.buttons));
      if (state.expired || state.retry) {
        if (!captchaRetried) {
          console.log('[step] security check unavailable/expired before submit — retrying captcha once');
          captchaRetried = true;
          await retrySecurityCheck(page, state);
          continue;
        }
        console.log('[debug] security check still expired after one captcha retry');
      }
      if (state.button && state.button.disabled) {
        for (let i = 0; i < 12; i++) {
          await new Promise((r) => setTimeout(r, 250));
          state = await inspectSubmitState(page);
          if (state.expired) break;
          if (state.button && !state.button.disabled) break;
        }
        console.log('[debug] submit state after wait:', JSON.stringify({ expired: state.expired, button: state.button }));
        if (state.expired && !captchaRetried) {
          console.log('[step] security check expired while waiting for Sign Up — retrying captcha once');
          captchaRetried = true;
          await retrySecurityCheck(page, state);
          continue;
        }
      }
      if (!state.button) {
        console.log('[debug] modal Sign Up button not found; modalText:', JSON.stringify(state.modalText));
        throw new Error('modal Sign Up button not found');
      }
      console.log('[step] modal Sign Up button before click:', JSON.stringify({
        text: state.button.text,
        disabled: state.button.disabled,
        box: state.button.box,
        tag: state.button.tag,
        cls: state.button.cls,
      }));
      submitInfo = state.button;
      break;
    }
    if (!submitInfo) throw new Error('modal Sign Up button not found');

    const signupResponses = [];
    const signupRequests = [];
    let signupSubmitInFlight = false;
    const onRequest = (req) => {
      if (req.method() === 'POST' && /\/auth\/signup(?:\?|$)/i.test(req.url())) {
        const item = { number: signupRequests.length + 1, at: new Date().toISOString(), method: req.method(), url: req.url() };
        signupRequests.push(item);
        console.log('[debug] signup request:', JSON.stringify({ number: item.number, at: item.at, method: item.method, url: item.url }));
      }
    };
    const onResponse = (resp) => {
      const url = resp.url();
      if (/signup/i.test(url)) {
        const item = { number: signupResponses.length + 1, at: new Date().toISOString(), status: resp.status(), url };
        if (resp.status() < 200 || resp.status() >= 300) item.body = '';
        console.log('[debug] signup response:', JSON.stringify(item));
        signupResponses.push(item);
      }
    };
    const onRequestFailed = (req) => {
      if (/signup/i.test(req.url())) {
        const f = req.failure();
        console.log('[debug] signup request failed:', JSON.stringify({ error: f ? f.errorText : 'unknown', url: req.url() }));
      }
    };
    page.on('request', onRequest);
    page.on('response', onResponse);
    page.on('requestfailed', onRequestFailed);
    const respPromise = page.waitForResponse((r) => /\/auth\/signup(\?|$)/.test(r.url()), { timeout: 30000 });
    if (signupSubmitInFlight) throw new Error('Sign Up submit already in flight; duplicate click blocked');
    signupSubmitInFlight = true;
    if (!submitInfo.disabled && submitInfo.box && submitInfo.box.width > 0 && submitInfo.box.height > 0) {
      const sx = submitInfo.box.x + submitInfo.box.width / 2;
      const sy = submitInfo.box.y + submitInfo.box.height / 2;
      console.log('[step] clicking modal Sign Up button at:', JSON.stringify({ x: sx, y: sy }));
      await page.mouse.click(sx, sy);
    } else {
      console.log('[step] modal Sign Up button disabled or missing box; clicking via DOM');
      await page.evaluate(() => {
        const el = document.querySelector('[data-ai-signup-submit="1"]');
        if (el) el.click();
      });
    }
    let resp;
    try {
      resp = await respPromise;
    } finally {
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfailed', onRequestFailed);
    }
    console.log('[debug] signupRequests:', JSON.stringify(signupRequests));
    console.log('[debug] signup response captured:', JSON.stringify({ status: resp.status(), url: resp.url(), count: signupResponses.length }));
    const status = resp.status();
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status, json, text: text.slice(0, 300), email: filledInfo.email };
  } catch (err) {
    if (page) {
      try {
        await page.screenshot({ path: 'debug-fail.png', fullPage: true });
        console.log('[debug] url:', redactDuckUrl(page.url()));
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


async function browserLoginAndMint({ email, password, timeoutMs = 90000 }) {
  const puppeteer = loadPuppeteer();
  const browser = await puppeteer.launch({
    executablePath: findChrome(),
    headless: false,
    ignoreDefaultArgs: ['--enable-automation'],
    args: ['--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-blink-features=AutomationControlled','--window-size=1280,900','--hide-scrollbars','--mute-audio','--no-first-run'],
  });
  let page;
  let tourDismissed = false;
  let captchaAppeared = false;
  let captchaSolved = false;
  let modalSubmitEnabledAfterCaptcha = false;
  const shot = async (name, fullPage = false) => { try { await page.screenshot({ path: name, fullPage }); } catch {} };

  const closeTour = async () => {
    const first = await dismissOnboarding(page).catch(() => ({ found: false, closed: false }));
    await new Promise((r) => setTimeout(r, 400));
    const second = await dismissOnboarding(page).catch(() => ({ found: false, closed: false }));
    const visible = await page.evaluate(() => /Workspace Management/i.test(document.body ? document.body.innerText : ''));
    tourDismissed = !visible && (Boolean(first.found && first.closed) || Boolean(second.found && second.closed) || !visible);
    console.log('[login] tourDismissed=' + tourDismissed);
    return !visible;
  };

  const modalState = async () => page.evaluate(() => {
    const visible = (e) => { if (!e) return false; const r=e.getBoundingClientRect(); const s=getComputedStyle(e); return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'; };
    const emailInputs = [...document.querySelectorAll('input[placeholder*="email" i], input[type="email"]')].filter(visible);
    const passInputs = [...document.querySelectorAll('input[type="password"]')].filter(visible);
    let best = null;
    for (const email of emailInputs) {
      for (const pass of passInputs) {
        let node = email;
        for (let depth=0; node && depth<10; depth++, node=node.parentElement) {
          const text = (node.innerText || '').replace(/\s+/g,' ');
          if (node.contains(pass) && /Forgot your password|Create an account/i.test(text)) {
            const r=node.getBoundingClientRect();
            const area=r.width*r.height;
            if (!best || area < best.area) best={node,email,pass,area};
            break;
          }
        }
      }
    }
    if (!best) return { found:false };
    const buttons=[...best.node.querySelectorAll('button,[role="button"],a')].filter(visible).filter(e => /^log\s*in$/i.test((e.innerText||e.textContent||'').replace(/\s+/g,' ').trim()));
    const search=[...document.querySelectorAll('input')].find(e => visible(e) && /search|⌘K|command/i.test((e.placeholder||'')+' '+(e.getAttribute('aria-label')||'')));
    const allText=(best.node.innerText||'').replace(/\s+/g,' ');
    const refMatch=allText.match(/Referrer ID\s*:?\s*([^\\n]+)/i);
    return {found:true,emailValue:best.email.value||'',passwordLength:(best.pass.value||'').length,buttonCount:buttons.length,buttonDisabled:buttons.length ? Boolean(buttons[buttons.length-1].disabled) : null,searchBarHasEmail:Boolean(search && /@duck\.com/i.test(search.value||'')),referrerShown:refMatch ? refMatch[1].trim().slice(0,120) : (allText.match(/No Referrer/i)||[''])[0],modalText:allText.slice(0,500)};
  });

  const fillModal = async () => page.evaluate((mail,pw) => {
    const visible=(e)=>{if(!e)return false;const r=e.getBoundingClientRect();const s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
    const emails=[...document.querySelectorAll('input[placeholder*="email" i],input[type="email"]')].filter(visible);
    const passes=[...document.querySelectorAll('input[type="password"]')].filter(visible);
    let root=null,emailInput=null,passInput=null;
    for(const ei of emails) for(const pi of passes){let n=ei;for(let d=0;n&&d<10;d++,n=n.parentElement){const t=(n.innerText||'').replace(/\s+/g,' ');if(n.contains(pi)&&/Forgot your password|Create an account/i.test(t)){root=n;emailInput=ei;passInput=pi;break;}}if(root)break;} if(!root)return {found:false};
    const set=(el,v)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));};
    set(emailInput,mail);set(passInput,pw);passInput.focus();passInput.blur();
    return {found:true,emailValue:emailInput.value||'',passwordLength:(passInput.value||'').length};
  },email,password);

  try {
    page = await browser.newPage();
    await page.setViewport({width:1280,height:900});
    await page.goto(SIGNUP_URL,{waitUntil:'networkidle2',timeout:timeoutMs});
    await closeTour();
    const opened=await page.evaluate(()=>{const els=[...document.querySelectorAll('button,a,[role="button"]')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&/^log\s*in$/i.test((e.innerText||e.textContent||'').replace(/\s+/g,' ').trim());});if(!els.length)return false;els[0].click();return true;});
    if(!opened)throw new Error('step=open-login-modal: top Log In button not found');
    await new Promise(r=>setTimeout(r,700));
    await closeTour();
    await page.waitForFunction(()=>document.querySelectorAll('input[placeholder*="email" i],input[type="email"]').length>0&&document.querySelectorAll('input[type="password"]').length>0,{timeout:20000}).catch(()=>{throw new Error('step=wait-login-modal: modal Email/Password not found');});
    const filled=await fillModal();
    const state=await modalState();
    const searchBarHasEmail=Boolean(state.searchBarHasEmail);
    const referrerShown=state.referrerShown||'';
    const modalEmailMatched=Boolean(state.found&&state.emailValue===email);
    const modalPasswordFilled=Boolean(state.found&&state.passwordLength>0);
    console.log('[login] tourDismissed='+tourDismissed+' referrerShown='+JSON.stringify(referrerShown));
    console.log('[login] modalEmailMatched='+modalEmailMatched+' modalPasswordFilled='+modalPasswordFilled+' searchBarHasEmail='+searchBarHasEmail);
    await shot('01-login-filled.png');
    if(!modalEmailMatched)throw new Error('step=verify-modal-email: modal Email does not match requested email');
    if(!modalPasswordFilled)throw new Error('step=verify-modal-password: modal Password is empty');
    if(searchBarHasEmail)throw new Error('step=verify-search-bar: search bar unexpectedly contains @duck.com');

    let human=null;
    const deadline=Date.now()+15000;
    while(Date.now()<deadline){human=await locateHumanCheckbox(page);if(human.found)break;await new Promise(r=>setTimeout(r,400));}
    captchaAppeared=Boolean(human&&human.found);
    console.log('[login] captchaAppeared='+captchaAppeared);
    if(!captchaAppeared)throw new Error('step=wait-human-checkbox: I am human did not appear inside Log In modal within 15s');
    const hp=human.checkboxCandidate?human.checkboxCandidate.center:human.fallbackClick;
    await page.mouse.click(hp.x,hp.y);
    await new Promise(r=>setTimeout(r,1200));
    for(let attempt=1;attempt<=3&&!captchaSolved;attempt++){
      try{const has=await page.evaluate(()=>/Slide to complete the puzzle/i.test(document.body?document.body.innerText:''));if(has){await waitAndSolveCaptcha(page);}captchaSolved=!(await page.evaluate(()=>/Slide to complete the puzzle/i.test(document.body?document.body.innerText:'')));}catch(e){console.log('[login] captcha attempt='+attempt+' failed: '+e.message);await new Promise(r=>setTimeout(r,600));}
    }
    console.log('[login] captchaSolved='+captchaSolved);
    if(!captchaSolved)throw new Error('step=solve-login-captcha: Tencent slider not solved after 3 attempts');

    let submit=null;
    const enabledDeadline=Date.now()+15000;
    while(Date.now()<enabledDeadline){const st=await modalState();if(st.found&&st.buttonCount>0&&!st.buttonDisabled){submit=st;break;}await new Promise(r=>setTimeout(r,400));}
    modalSubmitEnabledAfterCaptcha=Boolean(submit);
    console.log('[login] modalSubmitEnabledAfterCaptcha='+modalSubmitEnabledAfterCaptcha);
    await shot('02-login-after-captcha.png');
    if(!submit)throw new Error('step=wait-login-enabled: modal Log In remained disabled after 15s');

    const onResponse=async(resp)=>{if(!/\/auth\/login(?:\?|$)/i.test(resp.url()))return;let body='';try{body=(await resp.text()).slice(0,250);}catch{}console.log('[login] response status='+resp.status()+(resp.status()>=300?' body='+body:''));};
    page.on('response',onResponse);
    try{
      const respPromise=page.waitForResponse(r=>/\/auth\/login(?:\?|$)/i.test(r.url()),{timeout:30000});
      const clicked=await page.evaluate(()=>{const visible=e=>{if(!e)return false;const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).display!=='none';};const emails=[...document.querySelectorAll('input[placeholder*="email" i],input[type="email"]')].filter(visible);const passes=[...document.querySelectorAll('input[type="password"]')].filter(visible);let root=null;for(const ei of emails)for(const pi of passes){let n=ei;for(let d=0;n&&d<10;d++,n=n.parentElement){const t=(n.innerText||'').replace(/\s+/g,' ');if(n.contains(pi)&&/Forgot your password|Create an account/i.test(t)){root=n;break;}}if(root)break;}if(!root)return false;const el=[...root.querySelectorAll('button,[role="button"],a')].filter(e=>visible(e)&&/^log\s*in$/i.test((e.innerText||e.textContent||'').replace(/\s+/g,' ').trim())).pop();if(!el||el.disabled)return false;el.click();return true;});
      if(!clicked)throw new Error('step=click-login: enabled modal Log In button not found');
      const resp=await respPromise;let text='';try{text=await resp.text();}catch{}let json=null;try{json=JSON.parse(text);}catch{}const status=resp.status();console.log('[login] response status='+status+(status>=300?' body='+text.slice(0,250):''));await shot('03-after-login.png');if(status!==200&&status!==201)throw new Error('browser login HTTP '+status+': '+text.slice(0,250));
      const token=json&&json.user&&json.user.token;const teamId=json&&json.user&&json.user.teams&&((json.user.teams[0]&&(json.user.teams[0].teamId||(json.user.teams[0].team&&json.user.teams[0].team.uuid))));if(!token||!teamId)throw new Error('browser login response missing token/team');
      const keyEndpoint = 'https://api.1min.ai/api/teams/' + encodeURIComponent(teamId) + '/keys';
      const keyUrl = new URL(keyEndpoint);
      console.log('[key] keyEndpoint=' + keyUrl.origin + keyUrl.pathname + ' method=POST transport=node-fetch');
      const keyRequestFailed = (req) => {
        if (/\/(api-key|apikey|keys)(?:\/|\?|$)/i.test(req.url())) {
          const u = new URL(req.url());
          const failure = req.failure();
          console.log('[key] requestfailed method=' + req.method() + ' origin=' + u.origin + ' pathname=' + u.pathname + ' failureErrorText=' + (failure ? failure.errorText : 'unknown'));
        }
      };
      const keyResponse = (resp) => {
        if (/\/(api-key|apikey|keys)(?:\/|\?|$)/i.test(resp.url())) {
          const u = new URL(resp.url());
          console.log('[key] page response method=' + resp.request().method() + ' origin=' + u.origin + ' pathname=' + u.pathname + ' status=' + resp.status());
        }
      };
      page.on('requestfailed', keyRequestFailed);
      page.on('response', keyResponse);
      let keyResult = null;
      let keyFailure = '';
      try {
        await page.waitForFunction(() => {
          const modal = document.querySelector('[role="dialog"], .ant-modal, .modal');
          const text = document.body ? document.body.innerText : '';
          return !modal && (/Workspace|AI Circle/i.test(text) || Object.keys(localStorage || {}).some((k) => /token|auth|session/i.test(k)));
        }, { timeout: 15000 }).catch(() => {});
        await new Promise((r) => setTimeout(r, 2000));
        const cookies = await page.cookies();
        const cookieHeader = cookies.map((c) => c.name + '=' + c.value).join('; ');
        const keyResp = await fetch(keyEndpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Auth-Token': 'Bearer ' + token,
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          body: '{}',
          redirect: 'follow',
        });
        const keyText = await keyResp.text();
        keyResult = { status: keyResp.status, text: keyText.slice(0, 500) };
        console.log('[key] keyHttpStatus=' + keyResp.status + (keyResp.status >= 300 ? ' failureErrorText=' + keyText.slice(0, 200) : ''));
      } catch (err) {
        keyFailure = err && err.message ? err.message : String(err);
        console.log('[key] keyHttpStatus=null failureErrorText=' + keyFailure.slice(0, 200));
      }

      let keyJson = null;
      if (keyResult && keyResult.status >= 200 && keyResult.status < 300) {
        try { keyJson = JSON.parse(keyResult.text); } catch {}
      }
      let keyObj = keyJson && keyJson.apiKey;
      let key = typeof keyObj === 'string' ? keyObj : (keyObj && (keyObj.key || keyObj.apiKey));
      if (!key) {
        console.log('[key] primary Node request did not yield a key; trying UI fallback');
        try {
          await page.evaluate(() => {
            const els = [...document.querySelectorAll('button,a,[role="button"]')].filter((e) => {
              const r = e.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && /API Keys|API key|Settings|Developer/i.test((e.innerText || e.textContent || '').replace(/\s+/g, ' '));
            });
            if (els.length) els[els.length - 1].click();
          });
          await new Promise((r) => setTimeout(r, 2500));
          await shot('04-api-keys-page.png');
          const uiResponse = page.waitForResponse((resp) => /\/(api-key|apikey|keys)(?:\/|\?|$)/i.test(resp.url()), { timeout: 30000 }).catch(() => null);
          const clicked = await page.evaluate(() => {
            const els = [...document.querySelectorAll('button,a,[role="button"]')].filter((e) => {
              const r = e.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && /Create|Generate|New.*Key|API Key/i.test((e.innerText || e.textContent || '').replace(/\s+/g, ' '));
            });
            if (!els.length) return false;
            els[els.length - 1].click();
            return true;
          });
          console.log('[key] uiCreateClicked=' + clicked);
          const uiResp = await uiResponse;
          if (uiResp) {
            const u = new URL(uiResp.url());
            console.log('[key] ui response method=' + uiResp.request().method() + ' origin=' + u.origin + ' pathname=' + u.pathname + ' status=' + uiResp.status());
            const uiText = (await uiResp.text()).slice(0, 500);
            let uiJson = null; try { uiJson = JSON.parse(uiText); } catch {}
            const uiObj = uiJson && uiJson.apiKey;
            key = typeof uiObj === 'string' ? uiObj : (uiObj && (uiObj.key || uiObj.apiKey));
            keyResult = { status: uiResp.status(), text: uiText };
          }
          await shot('05-after-create-key.png');
        } catch (err) {
          keyFailure = err && err.message ? err.message : String(err);
          console.log('[key] fallback failureErrorText=' + keyFailure.slice(0, 200));
          await shot('04-api-keys-page.png');
          await shot('05-after-create-key.png');
        }
      } else {
        await shot('04-api-keys-page.png');
        await shot('05-after-create-key.png');
      }
      page.off('requestfailed', keyRequestFailed);
      page.off('response', keyResponse);
      const keyStatus = keyResult ? keyResult.status : null;
      console.log('[key] keyCreated=' + Boolean(key) + ' keyLength=' + (key ? key.length : 0) + ' keyHttpStatus=' + (keyStatus === null ? 'null' : keyStatus) + (keyFailure ? ' failureErrorText=' + keyFailure.slice(0, 200) : ''));
      if (!key) throw new Error('key creation failed: ' + (keyFailure || (keyResult ? keyResult.text.slice(0, 200) : 'no response')));
      return{key,teamId,loginStatus:status,keyStatus};
    }finally{page.off('response',onResponse);}
  }catch(err){
    console.log('[login] tourDismissed='+tourDismissed+' captchaAppeared='+captchaAppeared+' captchaSolved='+captchaSolved+' modalSubmitEnabledAfterCaptcha='+modalSubmitEnabledAfterCaptcha);
    try{await shot('01-login-filled.png');await shot('02-login-after-captcha.png');await shot('03-after-login.png',true);}catch{}
    throw err;
  }finally{await browser.close();}
}

module.exports = { browserSignup, browserLoginAndMint, SIGNUP_URL, REFERRER_ID };

if (require.main === module) {
  const email = process.argv[2] || '';
  browserSignup({ email, userName: 'TestUser', teamName: 'TestTeam' })
    .then((r) => { console.log(JSON.stringify(r, null, 2)); process.exit(r.status === 200 ? 0 : 1); })
    .catch((e) => { console.error('[fatal]', e.message); process.exit(1); });
}
