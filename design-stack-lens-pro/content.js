/*!
 * Design & Stack Lens Pro - content.js
 * Deep Design Scanner + Live Element Inspector
 * ------------------------------------------------------------------
 * Runs in the extension Isolated World. It owns:
 *   1. Visual design extraction (colors / typography / layout fingerprint)
 *   2. The hover inspector overlay (uses inspector.css)
 *   3. The postMessage bridge to detector.js (MAIN world)
 */
(function () {
  'use strict';

  var CHANNEL = 'DSLENS_CHANNEL_V1';
  var UI_ATTR = 'data-dslens-ui';
  var VERSION = '1.0.0';

  window.__DSLENS_ISOLATED_READY__ = true;

  /* ================================================================== */
  /* 0. runtime listener (re-registered safely on every injection)      */
  /* ================================================================== */

  try {
    if (window.__DSLENS_ONMSG__) chrome.runtime.onMessage.removeListener(window.__DSLENS_ONMSG__);
  } catch (e) { /* orphaned context after an extension reload */ }

  function handleMessage(msg, sender, sendResponse) {
    if (!msg || !msg.type) return;

    if (msg.type === 'DSLENS_PING') {
      sendResponse({ ok: true, version: VERSION, inspector: INSPECT.active });
      return;
    }

    if (msg.type === 'DSLENS_SCAN') {
      scanAll()
        .then(function (data) { sendResponse({ ok: true, data: data }); })
        .catch(function (err) { sendResponse({ ok: false, error: String((err && err.message) || err) }); });
      return true; // async response
    }

    if (msg.type === 'DSLENS_INSPECTOR') {
      var active = INSPECT.active;
      if (msg.action === 'start') { inspectorStart(); active = true; }
      else if (msg.action === 'stop') { inspectorStop(); active = false; }
      else if (msg.action === 'toggle') { active = inspectorToggle(); }
      sendResponse({ ok: true, active: active });
      return;
    }

    if (msg.type === 'DSLENS_COPY') {
      var text = msg.text || INSPECT.lastCss || '';
      copyText(text).then(function (ok) { sendResponse({ ok: ok }); });
      return true;
    }
  }

  window.__DSLENS_ONMSG__ = handleMessage;
  chrome.runtime.onMessage.addListener(handleMessage);

  /* ================================================================== */
  /* 1. small utilities                                                 */
  /* ================================================================== */

  function clamp(n, a, b) { return n < a ? a : (n > b ? b : n); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var _cvs = null, _ctx = null;
  function colorCtx() {
    if (!_ctx) {
      _cvs = document.createElement('canvas');
      _cvs.width = _cvs.height = 1;
      _ctx = _cvs.getContext('2d', { willReadFrequently: true });
    }
    return _ctx;
  }

  /** Parse any CSS color string into [r,g,b,a] (0-255, a 0-1). */
  function parseColor(str) {
    if (!str) return null;
    str = String(str).trim();
    if (str === 'transparent' || str === 'none' || str === '') return null;

    var m = str.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.%]+))?\s*\)$/i);
    if (m) {
      var a = m[4] === undefined ? 1 : (m[4].indexOf('%') > -1 ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
      return [Math.round(+m[1]), Math.round(+m[2]), Math.round(+m[3]), a];
    }
    if (/^#[0-9a-f]{3,8}$/i.test(str)) {
      var h = str.slice(1);
      if (h.length === 3 || h.length === 4) {
        h = h.split('').map(function (c) { return c + c; }).join('');
      }
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16),
        h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
    }
    // fallback: let the browser normalize it (oklch, lab, color(), named colors ...)
    try {
      var ctx = colorCtx();
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = str;
      ctx.fillRect(0, 0, 1, 1);
      var d = ctx.getImageData(0, 0, 1, 1).data;
      if (d[3] === 0) return null;
      return [d[0], d[1], d[2], d[3] / 255];
    } catch (e) { return null; }
  }

  function toHex(rgb) {
    function p(n) { var s = clamp(Math.round(n), 0, 255).toString(16); return s.length === 1 ? '0' + s : s; }
    return ('#' + p(rgb[0]) + p(rgb[1]) + p(rgb[2])).toUpperCase();
  }

  function colorDistance(a, b) {
    var dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
    return Math.sqrt(dr * dr + dg * dg + db * db); // Euclidean RGB distance
  }

  function saturation(rgb) {
    var r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx === 0) return 0;
    return (mx - mn) / mx;
  }

  /** True only for vivid brand-like colours (dark navy / near-grey are not accents). */
  function isVivid(rgb) {
    var r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    var l = (mx + mn) / 2;
    var d = mx - mn;
    var s = 0;
    if (d !== 0) s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    return s >= 0.35 && l >= 0.18 && l <= 0.88;
  }

  function luminance(rgb) {
    function ch(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126 * ch(rgb[0]) + 0.7152 * ch(rgb[1]) + 0.0722 * ch(rgb[2]);
  }

  function contrastRatio(a, b) {
    var l1 = luminance(a), l2 = luminance(b);
    var hi = Math.max(l1, l2), lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  function directTextLength(el) {
    var n = 0, kids = el.childNodes;
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].nodeType === 3) {
        var t = kids[i].nodeValue;
        if (t) n += t.trim().length;
      }
    }
    return n;
  }

  function bump(map, key, w) {
    var cur = map.get(key);
    if (cur) { cur.w += w; cur.count++; }
    else map.set(key, { key: key, w: w, count: 1 });
  }

  function topEntries(map, n) {
    var arr = Array.from(map.values());
    arr.sort(function (a, b) { return b.w - a.w; });
    return arr.slice(0, n || 5);
  }

  function isVisible(el, cs, rect) {
    if (!rect || rect.width < 2 || rect.height < 2) return false;
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    if (parseFloat(cs.opacity) === 0) return false;
    if (cs.clipPath && cs.clipPath.indexOf('inset(50%') === 0) return false;
    return true;
  }

  function firstFamily(cs) {
    var f = cs.fontFamily || '';
    var first = f.split(',')[0] || '';
    return first.replace(/["']/g, '').trim();
  }

  /* ================================================================== */
  /* 2. MAIN world bridge (tech stack)                                  */
  /* ================================================================== */

  var _techCache = null;
  var _techCacheTime = 0;

  function requestTech(timeoutMs) {
    return new Promise(function (resolve) {
      var id = 'dsl_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
      var settled = false;
      var timer = null;

      function finish(payload) {
        if (settled) return;
        settled = true;
        try { window.removeEventListener('message', onMsg); } catch (e) {}
        if (timer) clearTimeout(timer);
        resolve(payload || null);
      }

      function onMsg(e) {
        var d = e.data;
        if (!d || d.channel !== CHANNEL || d.type !== 'SCAN_RESULT') return;
        if (d.requestId !== id) return;
        finish(d.payload);
      }

      window.addEventListener('message', onMsg);
      timer = setTimeout(function () { finish(null); }, timeoutMs || 1500);
      try {
        window.postMessage({ channel: CHANNEL, type: 'SCAN_REQUEST', requestId: id }, '*');
      } catch (e) { finish(null); }
    });
  }

  /* ================================================================== */
  /* 3. design scan                                                     */
  /* ================================================================== */

  function scanDesign() {
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    var vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    var vh = window.innerHeight || document.documentElement.clientHeight || 800;
    var vpArea = Math.max(1, vw * vh);

    var all = document.querySelectorAll('body *');
    var limit = Math.min(all.length, 3200);

    // <html> and <body> carry the real page background, so they must be scanned
    // explicitly (querySelectorAll('body *') never returns them).
    var roots = [];
    if (document.documentElement) roots.push(document.documentElement);
    if (document.body) roots.push(document.body);
    var list = roots.concat(Array.prototype.slice.call(all, 0, limit));
    var count = list.length;

    var colors = [];           // clustered palette
    var displayCount = { flex: 0, grid: 0, block: 0, inline: 0, other: 0 };
    var radiusMap = new Map();
    var shadowMap = new Map();
    var maxWidthMap = new Map();
    var familyMap = new Map();
    var sizeMap = new Map();
    var weightMap = new Map();
    var headingMap = {};       // h1..h6 -> Map(size -> count)
    var gridTplMap = new Map();

    var visibleCount = 0;
    var textEls = 0;

    for (var i = 0; i < count; i++) {
      var el = list[i];
      if (!el || el.nodeType !== 1) continue;
      if (el.hasAttribute(UI_ATTR)) continue;
      var tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'META' ||
          tag === 'LINK' || tag === 'HEAD' || tag === 'TITLE' || tag === 'BR') continue;
      if (el.ownerSVGElement) continue; // skip deep SVG internals
      if (el.closest && el.closest('[' + UI_ATTR + ']')) continue;

      var rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;

      var cs;
      try { cs = getComputedStyle(el); } catch (e) { continue; }
      if (!isVisible(el, cs, rect)) continue;
      visibleCount++;

      /* ---- colors ---- */
      var area = Math.min(rect.width * rect.height, vpArea);

      var bg = parseColor(cs.backgroundColor);
      if (bg && bg[3] > 0.15) {
        addColor(colors, bg, area, 'bg');
      }

      var txtLen = directTextLength(el);
      if (txtLen > 0) {
        var fg = parseColor(cs.color);
        if (fg && fg[3] > 0.15) {
          var w = Math.min(txtLen, 260) * 3;
          addColor(colors, fg, w, 'text');
          textEls++;
        }
      }

      /* ---- layout ---- */
      var d = cs.display;
      if (d === 'flex') displayCount.flex++;
      else if (d === 'grid') displayCount.grid++;
      else if (d === 'inline-flex') displayCount.flex++;
      else if (d === 'block' || d === 'flow-root' || d === 'list-item' || d === 'table') displayCount.block++;
      else if (d === 'inline' || d === 'inline-block') displayCount.inline++;
      else displayCount.other++;

      if (d === 'grid' && cs.gridTemplateColumns && cs.gridTemplateColumns !== 'none') {
        var cols = cs.gridTemplateColumns.trim().split(/\s+/).length;
        if (cols > 1) bump(gridTplMap, cols + ' columns', 1);
      }

      /* ---- shapes ---- */
      var r = cs.borderTopLeftRadius;
      if (r && r !== '0px' && r !== '0%') {
        var rv = parseFloat(r);
        if (!isNaN(rv)) {
          if (rv >= 10000) r = '9999px';   // Chrome clamps 50% to ~3.35e7px
          else if (rv === 0) r = null;
        }
        if (r) bump(radiusMap, r, 1);
      }
      var sh = cs.boxShadow;
      if (sh && sh !== 'none') bump(shadowMap, sh, 1);
      var mw = cs.maxWidth;
      if (mw && mw !== 'none' && parseFloat(mw) >= 320) bump(maxWidthMap, mw, 1);

      /* ---- typography ---- */
      var isRoot = (el === document.documentElement);
      var fam = isRoot ? null : firstFamily(cs);
      if (fam) {
        var famW = txtLen > 0 ? Math.min(txtLen, 200) + 4 : 1;
        bump(familyMap, fam, famW);
        if (txtLen > 0) {
          bump(sizeMap, cs.fontSize, txtLen);
          bump(weightMap, cs.fontWeight, txtLen);
        }
      }

      if (/^H[1-6]$/.test(tag)) {
        if (!headingMap[tag]) headingMap[tag] = new Map();
        bump(headingMap[tag], cs.fontSize + '|' + cs.fontWeight + '|' + cs.lineHeight, 1);
        headingMap[tag].__meta = headingMap[tag].__meta || {};
        headingMap[tag].__meta[cs.fontSize] = (headingMap[tag].__meta[cs.fontSize] || 0) + 1;
      }
    }

    /* ---- finalize palette ---- */
    colors.sort(function (a, b) { return (b.bgW + b.textW) - (a.bgW + a.textW); });
    var total = colors.reduce(function (s, c) { return s + c.bgW + c.textW; }, 0) || 1;
    var totalBg = colors.reduce(function (s, c) { return s + c.bgW; }, 0) || 1;
    var totalText = colors.reduce(function (s, c) { return s + c.textW; }, 0) || 1;

    var palette = colors.slice(0, 12).map(function (c) {
      var w = c.bgW + c.textW;
      var bgPct = Math.round((c.bgW / totalBg) * 1000) / 10;
      var txPct = Math.round((c.textW / totalText) * 1000) / 10;
      var dom = c.bgW >= c.textW ? 'bg' : 'text';
      return {
        hex: toHex(c.rgb),
        rgb: c.rgb.slice(0, 3),
        alpha: Math.round(c.alpha * 100) / 100,
        weight: Math.round(w),
        share: dom === 'bg' ? bgPct : txPct,
        shareType: dom,
        bgShare: bgPct,
        textShare: txPct,
        coverage: Math.round((w / total) * 1000) / 10,
        usage: c.count,
        saturated: isVivid(c.rgb),
        lum: Math.round(luminance(c.rgb) * 100) / 100,
        roles: [].concat(c.bgW > 0 ? ['bg'] : [], c.textW > 0 ? ['text'] : [])
      };
    });

    var dominantBg = null, dominantText = null;
    for (var bi = 0; bi < colors.length; bi++) {
      if (!dominantBg && colors[bi].bgW > 0) { dominantBg = colors[bi]; break; }
    }
    // the heaviest text colour that is actually distinguishable from that background
    if (dominantBg) {
      for (var ti = 0; ti < colors.length; ti++) {
        if (colors[ti].textW <= 0) continue;
        if (colorDistance(colors[ti].rgb, dominantBg.rgb) < 40) continue;
        dominantText = colors[ti];
        break;
      }
    }
    if (!dominantText) {
      for (var tj = 0; tj < colors.length; tj++) {
        if (colors[tj].textW > 0) { dominantText = colors[tj]; break; }
      }
    }

    var contrast = null;
    if (dominantBg && dominantText) {
      var ratio = contrastRatio(dominantText.rgb, dominantBg.rgb);
      contrast = {
        text: toHex(dominantText.rgb),
        bg: toHex(dominantBg.rgb),
        ratio: Math.round(ratio * 100) / 100,
        aa: ratio >= 4.5,
        aaa: ratio >= 7,
        aaLarge: ratio >= 3
      };
    }

    /* ---- typography ---- */
    var families = topEntries(familyMap, 8).map(function (f) {
      return { family: f.key, weight: Math.round(f.w), usage: f.count };
    });

    var loadedFonts = [];
    try {
      if (document.fonts && document.fonts.forEach) {
        document.fonts.forEach(function (f) {
          loadedFonts.push({
            family: String(f.family || '').replace(/["']/g, ''),
            weight: f.weight || '400',
            style: f.style || 'normal',
            status: f.status || 'unknown'
          });
        });
      }
    } catch (e) {}

    // de-duplicate loaded fonts
    var seenFont = {};
    loadedFonts = loadedFonts.filter(function (f) {
      var k = f.family + '|' + f.weight + '|' + f.style;
      if (seenFont[k]) return false;
      seenFont[k] = 1;
      return true;
    });

    var scale = [];
    ['H1', 'H2', 'H3', 'H4', 'H5', 'H6'].forEach(function (tag) {
      var m = headingMap[tag];
      if (!m) return;
      var entries = topEntries(m, 1);
      if (!entries.length) return;
      var parts = entries[0].key.split('|');
      scale.push({
        tag: tag,
        size: parts[0],
        weight: parts[1],
        lineHeight: parts[2],
        count: m.__meta ? Object.keys(m.__meta).reduce(function (s, k) { return s + m.__meta[k]; }, 0) : entries[0].count
      });
    });

    var bodySize = topEntries(sizeMap, 1)[0];
    var bodyWeight = topEntries(weightMap, 1)[0];

    var typography = {
      families: families,
      loadedFonts: loadedFonts.slice(0, 12),
      scale: scale,
      body: {
        size: bodySize ? bodySize.key : null,
        weight: bodyWeight ? bodyWeight.key : null,
        family: families.length ? families[0].family : null
      },
      sizes: topEntries(sizeMap, 8).map(function (s) { return s.key; })
        .sort(function (a, b) { return (parseFloat(a) || 0) - (parseFloat(b) || 0); })
    };

    /* ---- layout fingerprint ---- */
    var totalDisplay = displayCount.flex + displayCount.grid + displayCount.block + displayCount.inline + displayCount.other || 1;
    var dominant = 'block';
    var best = displayCount.block;
    if (displayCount.flex > best) { best = displayCount.flex; dominant = 'flex'; }
    if (displayCount.grid > best) { best = displayCount.grid; dominant = 'grid'; }

    var layout = {
      dominant: dominant,
      counts: displayCount,
      flexPct: Math.round((displayCount.flex / totalDisplay) * 100),
      gridPct: Math.round((displayCount.grid / totalDisplay) * 100),
      radii: topEntries(radiusMap, 5).map(function (r) { return { value: r.key, count: r.count }; }),
      shadows: topEntries(shadowMap, 4).map(function (s) { return { value: s.key, count: s.count }; }),
      containers: topEntries(maxWidthMap, 4).map(function (m) { return { value: m.key, count: m.count }; }),
      gridColumns: topEntries(gridTplMap, 1).map(function (g) { return g.key; })[0] || null
    };

    var t1 = (window.performance && performance.now) ? performance.now() : Date.now();

    return {
      scanned: { elements: visibleCount, textNodes: textEls, candidates: count },
      elapsed: Math.round(t1 - t0),
      palette: palette,
      contrast: contrast,
      typography: typography,
      layout: layout
    };
  }

  function addColor(list, rgba, weight, role) {
    var rgb = [rgba[0], rgba[1], rgba[2]];
    var alpha = rgba[3];
    for (var i = 0; i < list.length; i++) {
      if (colorDistance(list[i].rgb, rgb) <= 16 && Math.abs(list[i].alpha - alpha) < 0.25) {
        var c = list[i];
        var prev = c.bgW + c.textW;
        var next = prev + weight;
        c.rgb = [
          (c.rgb[0] * prev + rgb[0] * weight) / next,
          (c.rgb[1] * prev + rgb[1] * weight) / next,
          (c.rgb[2] * prev + rgb[2] * weight) / next
        ];
        if (role === 'bg') c.bgW += weight; else c.textW += weight;
        c.count++;
        return;
      }
    }
    list.push({
      rgb: rgb,
      alpha: alpha,
      bgW: role === 'bg' ? weight : 0,
      textW: role === 'text' ? weight : 0,
      count: 1
    });
  }

  /* ---- page meta ---- */
  function pageInfo() {
    var title = document.title || '';
    var desc = '';
    var md = document.querySelector('meta[name="description"]');
    if (md) desc = md.getAttribute('content') || '';
    var themeColor = '';
    var tc = document.querySelector('meta[name="theme-color"]');
    if (tc) themeColor = tc.getAttribute('content') || '';

    var h1 = document.querySelector('h1');
    var bodyText = '';
    try { bodyText = (document.body.innerText || '').slice(0, 4000); } catch (e) {}

    return {
      url: location.href,
      host: location.hostname,
      title: title,
      description: desc.slice(0, 220),
      lang: document.documentElement.lang || '',
      dir: document.documentElement.dir || (getComputedStyle(document.documentElement).direction || ''),
      themeColor: themeColor,
      h1: h1 ? (h1.textContent || '').trim().slice(0, 140) : '',
      viewport: { w: window.innerWidth, h: window.innerHeight },
      docHeight: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0),
      images: document.images.length,
      links: document.querySelectorAll('a[href]').length,
      forms: document.querySelectorAll('form').length,
      buttons: document.querySelectorAll('button, [role="button"]').length,
      words: bodyText ? bodyText.trim().split(/\s+/).length : 0
    };
  }

  /* ---- orchestration ---- */
  function scanAll() {
    return new Promise(function (resolve) {
      var design = null, designError = null;
      try { design = scanDesign(); } catch (e) { designError = String((e && e.message) || e); }

      requestTech(1600).then(function (tech) {
        resolve({
          ok: true,
          version: VERSION,
          generatedAt: new Date().toISOString(),
          page: pageInfo(),
          tech: (tech && tech.tech) || [],
          techMeta: {
            elapsed: tech ? tech.elapsed : null,
            scanned: tech ? tech.scanned : null,
            available: !!tech
          },
          design: design,
          designError: designError,
          inspectorActive: INSPECT.active
        });
      });
    });
  }

  /* ================================================================== */
  /* 4. clipboard                                                       */
  /* ================================================================== */

  function copyText(text) {
    return new Promise(function (resolve) {
      if (!text) return resolve(false);
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { resolve(true); }, function () { resolve(fallbackCopy(text)); });
          return;
        }
      } catch (e) {}
      resolve(fallbackCopy(text));
    });
  }

  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute(UI_ATTR, '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  /* ================================================================== */
  /* 5. live element inspector                                          */
  /* ================================================================== */

  var INSPECT = {
    active: false,
    box: null,
    tip: null,
    hint: null,
    toast: null,
    hoverEl: null,
    raf: 0,
    lastCss: '',
    mx: 0,
    my: 0,
    toastTimer: null
  };

  function ensureUi() {
    if (INSPECT.box && INSPECT.box.isConnected) return;

    INSPECT.box = document.createElement('div');
    INSPECT.box.className = 'dsl-box';
    INSPECT.box.setAttribute(UI_ATTR, '');

    INSPECT.tip = document.createElement('div');
    INSPECT.tip.className = 'dsl-tip';
    INSPECT.tip.setAttribute(UI_ATTR, '');

    INSPECT.hint = document.createElement('div');
    INSPECT.hint.className = 'dsl-hint';
    INSPECT.hint.setAttribute(UI_ATTR, '');
    INSPECT.hint.innerHTML = '<b>وضع الفحص مفعّل</b><span>حرّك الماوس · انقر للنسخ · ESC للخروج</span>';

    INSPECT.toast = document.createElement('div');
    INSPECT.toast.className = 'dsl-toast';
    INSPECT.toast.setAttribute(UI_ATTR, '');

    document.documentElement.appendChild(INSPECT.box);
    document.documentElement.appendChild(INSPECT.tip);
    document.documentElement.appendChild(INSPECT.hint);
    document.documentElement.appendChild(INSPECT.toast);
  }

  function showToast(text, kind) {
    if (!INSPECT.toast) return;
    INSPECT.toast.textContent = text;
    INSPECT.toast.className = 'dsl-toast dsl-show' + (kind === 'warn' ? ' dsl-warn' : '');
    clearTimeout(INSPECT.toastTimer);
    INSPECT.toastTimer = setTimeout(function () {
      INSPECT.toast.className = 'dsl-toast';
    }, 1900);
  }

  function onMove(e) {
    INSPECT.mx = e.clientX;
    INSPECT.my = e.clientY;
    if (INSPECT.raf) return;
    INSPECT.raf = requestAnimationFrame(function () {
      INSPECT.raf = 0;
      updateHover();
    });
  }

  function updateHover() {
    if (!INSPECT.active) return;
    var el = document.elementFromPoint(INSPECT.mx, INSPECT.my);
    if (!el || el === INSPECT.box || el === INSPECT.tip || el === INSPECT.hint) return;
    if (el.closest && el.closest('[' + UI_ATTR + ']')) return;
    if (el === document.documentElement || el === document.body) {
      // still inspectable, just less useful
    }
    if (el !== INSPECT.hoverEl) {
      INSPECT.hoverEl = el;
      renderTip(el);
    }
    placeBox(el);
    placeTip(el);
  }

  function placeBox(el) {
    var r = el.getBoundingClientRect();
    var b = INSPECT.box;
    b.style.transform = 'translate(' + Math.round(r.left) + 'px,' + Math.round(r.top) + 'px)';
    b.style.width = Math.round(r.width) + 'px';
    b.style.height = Math.round(r.height) + 'px';
    b.style.display = 'block';
    b.style.opacity = '1';
  }

  function placeTip(el) {
    var r = el.getBoundingClientRect();
    var tip = INSPECT.tip;
    tip.style.display = 'block';
    var tw = tip.offsetWidth || 260;
    var th = tip.offsetHeight || 150;
    var top = r.top - th - 10;
    if (top < 8) top = Math.min(window.innerHeight - th - 8, r.bottom + 10);
    var left = r.left;
    if (left + tw > window.innerWidth - 8) left = window.innerWidth - tw - 8;
    if (left < 8) left = 8;
    tip.style.transform = 'translate(' + Math.round(left) + 'px,' + Math.round(top) + 'px)';
    tip.style.opacity = '1';
  }

  function selectorFor(el) {
    var tag = el.tagName.toLowerCase();
    if (el.id) return tag + '#' + el.id;
    var cls = '';
    if (typeof el.className === 'string' && el.className.trim()) {
      cls = '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.');
    }
    return tag + cls;
  }

  function buildCss(el, cs) {
    var r = el.getBoundingClientRect();
    var lines = [
      'display: ' + cs.display + ';',
      'width: ' + Math.round(r.width) + 'px;',
      'height: ' + Math.round(r.height) + 'px;'
    ];
    if (cs.padding !== '0px') lines.push('padding: ' + cs.padding + ';');
    if (cs.margin !== '0px') lines.push('margin: ' + cs.margin + ';');
    lines.push('color: ' + cs.color + ';');
    if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)') lines.push('background-color: ' + cs.backgroundColor + ';');
    if (cs.borderTopWidth !== '0px') lines.push('border: ' + cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor + ';');
    if (cs.borderTopLeftRadius !== '0px') lines.push('border-radius: ' + cs.borderTopLeftRadius + ';');
    if (cs.boxShadow !== 'none') lines.push('box-shadow: ' + cs.boxShadow + ';');
    lines.push('font-family: ' + cs.fontFamily + ';');
    lines.push('font-size: ' + cs.fontSize + ';');
    lines.push('font-weight: ' + cs.fontWeight + ';');
    lines.push('line-height: ' + cs.lineHeight + ';');
    if (cs.letterSpacing !== 'normal') lines.push('letter-spacing: ' + cs.letterSpacing + ';');
    if (cs.textAlign !== 'start') lines.push('text-align: ' + cs.textAlign + ';');

    return '/* Design & Stack Lens Pro - ' + selectorFor(el) + ' */\n' +
      selectorFor(el) + ' {\n  ' + lines.join('\n  ') + '\n}\n';
  }

  /** Walk up the tree until a non-transparent background is found. */
  function effectiveBg(el) {
    var node = el;
    while (node && node.nodeType === 1) {
      var c = parseColor(getComputedStyle(node).backgroundColor);
      if (c && c[3] > 0.05) return c;
      node = node.parentElement;
    }
    return [255, 255, 255, 1];
  }

  function renderTip(el) {
    var cs = getComputedStyle(el);
    var r = el.getBoundingClientRect();
    var bg = effectiveBg(el);
    var fg = parseColor(cs.color) || [0, 0, 0, 1];
    var ratio = contrastRatio(fg, bg);
    var ratioTxt = (Math.round(ratio * 100) / 100).toFixed(2) + ':1';
    var grade = ratio >= 7 ? 'AAA' : (ratio >= 4.5 ? 'AA' : (ratio >= 3 ? 'AA Large' : 'Fail'));
    var gradeCls = ratio >= 4.5 ? 'ok' : (ratio >= 3 ? 'mid' : 'bad');

    INSPECT.lastCss = buildCss(el, cs);

    var html = '';
    html += '<div class="dsl-tip-head"><code>' + esc(selectorFor(el)) + '</code>' +
      '<span class="dsl-dim">' + Math.round(r.width) + '×' + Math.round(r.height) + '</span></div>';
    html += '<div class="dsl-tip-row"><span class="dsl-k">الخط</span><span class="dsl-v">' +
      esc(firstFamily(cs)) + ' · ' + esc(cs.fontSize) + ' · ' + esc(cs.fontWeight) + '</span></div>';
    html += '<div class="dsl-tip-row"><span class="dsl-k">النص</span><span class="dsl-v">' +
      '<i class="dsl-chip" style="background:' + toHex(fg) + '"></i>' + toHex(fg) + '</span></div>';
    html += '<div class="dsl-tip-row"><span class="dsl-k">الخلفية</span><span class="dsl-v">' +
      '<i class="dsl-chip" style="background:' + toHex(bg) + '"></i>' + toHex(bg) + '</span></div>';
    html += '<div class="dsl-tip-row"><span class="dsl-k">التباين</span><span class="dsl-v">' +
      ratioTxt + ' <b class="dsl-grade ' + gradeCls + '">' + grade + '</b></span></div>';
    html += '<div class="dsl-tip-foot">انقر لنسخ خصائص CSS</div>';

    INSPECT.tip.innerHTML = html;
  }

  function onClickCapture(e) {
    if (!INSPECT.active) return;
    var el = e.target;
    if (el && el.closest && el.closest('[' + UI_ATTR + ']')) return;
    e.preventDefault();
    e.stopPropagation();
    var target = document.elementFromPoint(e.clientX, e.clientY) || el;
    var cs = getComputedStyle(target);
    var css = buildCss(target, cs);
    INSPECT.lastCss = css;
    copyText(css).then(function (ok) {
      showToast(ok ? 'تم نسخ خصائص ' + selectorFor(target) + ' ✓' : 'تعذّر النسخ', ok ? '' : 'warn');
    });
  }

  function onKey(e) {
    if (!INSPECT.active) return;
    if (e.key === 'Escape') {
      inspectorStop();
      showToast('تم إيقاف وضع الفحص');
    }
  }

  function onScroll() {
    if (!INSPECT.active || !INSPECT.hoverEl || !INSPECT.hoverEl.isConnected) return;
    placeBox(INSPECT.hoverEl);
    placeTip(INSPECT.hoverEl);
  }

  function inspectorStart() {
    ensureUi();
    if (INSPECT.active) return;
    INSPECT.active = true;
    document.documentElement.classList.add('dsl-inspecting');
    INSPECT.hint.classList.add('dsl-show');
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClickCapture, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll, true);
    showToast('وضع الفحص مفعّل — حرّك الماوس فوق أي عنصر');
  }

  function inspectorStop() {
    INSPECT.active = false;
    document.documentElement.classList.remove('dsl-inspecting');
    if (INSPECT.box) {
      INSPECT.box.style.opacity = '0';
      INSPECT.box.style.display = 'none';
      INSPECT.box.style.width = '0px';
      INSPECT.box.style.height = '0px';
    }
    if (INSPECT.tip) {
      INSPECT.tip.style.opacity = '0';
      INSPECT.tip.style.display = 'none';
    }
    if (INSPECT.hint) INSPECT.hint.classList.remove('dsl-show');
    INSPECT.hoverEl = null;
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClickCapture, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onScroll, true);
  }

  function inspectorToggle() {
    if (INSPECT.active) inspectorStop(); else inspectorStart();
    return INSPECT.active;
  }

  /* ================================================================== */
  /* 6. public surface for debugging                                    */
  /* ================================================================== */

  window.__DSLENS__ = {
    version: VERSION,
    scan: scanAll,
    scanDesign: scanDesign,
    inspector: { start: inspectorStart, stop: inspectorStop, toggle: inspectorToggle, state: function () { return INSPECT.active; } }
  };

  // If the popup already asked for the inspector before injection completed
  try {
    if (window.__DSLENS_WANT_INSPECTOR__) inspectorStart();
  } catch (e) {}
})();
