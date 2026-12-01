/*!
 * Design & Stack Lens Pro - popup.js
 * Orchestrates injection, rendering, contrast auditing and code export.
 */
'use strict';

/* ==================================================================== */
/* 0. tiny DOM helpers                                                  */
/* ==================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const CATS = [
  { id: 'frontend', label: 'أطر العمل الأمامية', short: 'أطر' },
  { id: 'ui', label: 'مكتبات التصميم', short: 'تصميم' },
  { id: 'cms', label: 'إدارة المحتوى والتجارة', short: 'CMS' },
  { id: 'motion', label: 'الحركة والتحليلات', short: 'حركة' }
];

const SYSTEM_FONTS = /^(system-ui|-apple-system|BlinkMacSystemFont|Segoe UI|Roboto|Helvetica Neue|Helvetica|Arial|Tahoma|Verdana|Times New Roman|Georgia|Courier New|ui-sans-serif|ui-serif|ui-monospace|sans-serif|serif|monospace|cursive|fantasy)$/i;

const state = {
  data: null,
  tab: 'stack',
  theme: 'dark',
  scanning: false,
  inspector: false,
  lastError: null
};

/* ==================================================================== */
/* 1. colour maths                                                      */
/* ==================================================================== */

function hexToRgb(hex) {
  const h = String(hex || '').replace('#', '');
  const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
  if (full.length < 6) return [0, 0, 0];
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
}

function relLum(rgb) {
  const ch = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * ch(rgb[0]) + 0.7152 * ch(rgb[1]) + 0.0722 * ch(rgb[2]);
}

function contrast(a, b) {
  const l1 = relLum(hexToRgb(a));
  const l2 = relLum(hexToRgb(b));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function readableOn(hex) {
  return contrast(hex, '#FFFFFF') >= contrast(hex, '#000000') ? '#FFFFFF' : '#0B1020';
}

/* ==================================================================== */
/* 2. chrome plumbing                                                   */
/* ==================================================================== */

const BLOCKED_SCHEME = /^(chrome|edge|brave|opera|vivaldi|about|devtools|view-source|chrome-extension|moz-extension|edge-extension):/i;
const WEBSTORE = /^https:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com|microsoftedge\.microsoft\.com\/addons)/i;

function getActiveTab() {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(tabs && tabs[0]);
    });
  });
}

function sendToTab(tabId, msg) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, msg, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(res);
    });
  });
}

/**
 * Idempotent injection:
 *  1. ping the isolated world to see if we are already live
 *  2. inject detector.js into MAIN world (window globals) - once
 *  3. inject content.js into the isolated world - once
 *  4. register inspector.css - once
 */
async function ensureInjected(tabId) {
  let alive = false;
  try {
    const [probe] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => !!(window.__DSLENS_ISOLATED_READY__ && window.__DSLENS_ONMSG__)
    });
    alive = !!(probe && probe.result);
  } catch (e) {
    alive = false;
  }

  if (alive) return { injected: false };

  await chrome.scripting.executeScript({ target: { tabId }, files: ['detector.js'], world: 'MAIN' });
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['inspector.css'] });
  } catch (e) { /* css already registered - harmless */ }

  return { injected: true };
}

async function scanTab(tabId) {
  const first = await sendToTab(tabId, { type: 'DSLENS_SCAN' });
  if (first && first.ok) return first.data;
  throw new Error((first && first.error) || 'فشل التحليل');
}

/* ==================================================================== */
/* 3. theme + tabs                                                      */
/* ==================================================================== */

function applyTheme(theme) {
  state.theme = theme;
  document.body.setAttribute('data-theme', theme);
  try { chrome.storage.local.set({ dsl_theme: theme }); } catch (e) {}
}

function initTheme() {
  try {
    chrome.storage.local.get(['dsl_theme'], (res) => {
      applyTheme(res && res.dsl_theme === 'light' ? 'light' : 'dark');
    });
  } catch (e) { applyTheme('dark'); }
}

function switchTab(name) {
  state.tab = name;
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  $$('.panel').forEach(p => p.classList.toggle('active', p.id === 'panel-' + name));
  $('#main').scrollTop = 0;
}

/* ==================================================================== */
/* 4. status / toast                                                    */
/* ==================================================================== */

function setStatus(text, kind) {
  $('#statusText').textContent = text;
  const dot = $('#statusDot');
  dot.className = 'pulse' + (kind ? ' ' + kind : '');
}

let toastTimer = null;
function toast(msg, isError) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'popup-toast show' + (isError ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'popup-toast'; }, 2000);
}

function showLoading() {
  $('#loading').classList.remove('hidden');
  $('#error').classList.add('hidden');
  $$('.panel').forEach(p => p.classList.add('hidden'));
}

function hideLoading() {
  $('#loading').classList.add('hidden');
  $$('.panel').forEach(p => p.classList.remove('hidden'));
}

function showError(title, msg) {
  $('#loading').classList.add('hidden');
  $$('.panel').forEach(p => p.classList.add('hidden'));
  $('#error').classList.remove('hidden');
  $('#errorTitle').textContent = title;
  $('#errorMsg').textContent = msg;
  setStatus('فشل التحليل', 'err');
}

/* ==================================================================== */
/* 5. analyse                                                           */
/* ==================================================================== */

async function analyze() {
  if (state.scanning) return;
  state.scanning = true;
  showLoading();
  setStatus('جارٍ الفحص…', 'busy');
  $('#rescanBtn').classList.add('spin');

  try {
    const tab = await getActiveTab();
    if (!tab || !tab.id) throw new Error('NO_TAB');

    const url = tab.url || '';

    if (!url) {
      showError('لا يمكن الوصول إلى هذه الصفحة', 'لم يُمنح إذن الوصول لهذا التبويب. افتح موقعاً عادياً (http/https) ثم اضغط أيقونة الإضافة من شريط الأدوات.');
      return;
    }
    if (BLOCKED_SCHEME.test(url)) {
      showError('هذه الصفحة محمية', 'لا يمكن لسانت المتصفح حقن السكربتات في صفحات chrome:// أو صفحات الإعدادات الداخلية. افتح أي موقع عادي (http/https) ثم أعد المحاولة.');
      return;
    }
    if (WEBSTORE.test(url)) {
      showError('متجر الإضافات محمي', 'سياسة Chrome تمنع حقن السكربتات في صفحات متجر الإضافات. جرّب على أي موقع آخر.');
      return;
    }

    await ensureInjected(tab.id);

    let data;
    try {
      data = await scanTab(tab.id);
    } catch (err) {
      // stale/orphaned content script after an extension reload -> re-inject once
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['detector.js'], world: 'MAIN' });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      data = await scanTab(tab.id);
    }

    state.data = data;
    state.lastError = null;
    hideLoading();
    render(data, tab);

    const t = data.design ? data.design.elapsed : 0;
    setStatus('اكتمل التحليل', 'ok');
    $('#statusMeta').textContent = 'v' + (data.version || '1.0.0') + ' · ' +
      (data.design ? data.design.scanned.elements : 0) + ' عنصر · ' + t + 'ms';
  } catch (err) {
    const m = String((err && err.message) || err);
    if (/Cannot access|Missing host permission|The extensions gallery/i.test(m)) {
      showError('لا يوجد إذن للوصول', 'هذه الصفحة تمنع الحقن البرمجي (صفحات داخلية أو متجر الإضافات). افتح موقعاً عادياً ثم أعد المحاولة.');
    } else if (/Could not establish connection|Receiving end does not exist/i.test(m)) {
      showError('تعذّر الاتصال بالصفحة', 'أعد تحميل الصفحة (F5) ثم حاول مرة أخرى. إن استمرت المشكلة أعد تحميل الإضافة من chrome://extensions.');
    } else if (m === 'NO_TAB') {
      showError('لا توجد صفحة نشطة', 'افتح تبويباً جديداً على موقع تريد تحليله.');
    } else {
      showError('حدث خطأ غير متوقع', m);
    }
  } finally {
    state.scanning = false;
    $('#rescanBtn').classList.remove('spin');
  }
}

/* ==================================================================== */
/* 6. renderers                                                         */
/* ==================================================================== */

function render(data, tab) {
  renderPageBar(data, tab);
  renderStack(data);
  renderColors(data);
  renderType(data);
  renderInspect(data);
}

function renderPageBar(data, tab) {
  const p = data.page || {};
  $('#pageTitle').textContent = p.title || tab.title || '(بدون عنوان)';
  $('#pageHost').textContent = p.host || '';
  $('#pageHost').title = p.url || '';
  if (tab.favIconUrl) {
    const img = $('#favicon');
    img.src = tab.favIconUrl;
    img.onerror = () => { img.src = 'icons/icon32.png'; };
  }
}

/* ------------------------------- STACK ------------------------------ */

function renderStack(data) {
  const tech = data.tech || [];
  $('#badgeStack').textContent = tech.length;

  const counts = {};
  CATS.forEach(c => counts[c.id] = 0);
  tech.forEach(t => { counts[t.category] = (counts[t.category] || 0) + 1; });

  $('#stackSummary').innerHTML = CATS.map(c => `
    <div class="sum-cell">
      <b>${counts[c.id] || 0}</b>
      <span>${esc(c.short)}</span>
    </div>`).join('');

  if (!tech.length) {
    $('#techList').innerHTML = '';
    $('#techEmpty').classList.remove('hidden');
    return;
  }
  $('#techEmpty').classList.add('hidden');

  let html = '';
  CATS.forEach(cat => {
    const items = tech.filter(t => t.category === cat.id);
    if (!items.length) return;

    html += `<div class="tech-group-label"><span>${esc(cat.label)}</span><em>${items.length}</em></div>`;

    items.forEach(t => {
      const conf = Math.max(1, Math.min(100, t.confidence || 0));
      const cls = conf >= 78 ? '' : (conf >= 55 ? 'mid' : 'low');
      const ev = (t.evidence || []).join('  ·  ');
      html += `
        <div class="tech" title="${esc(ev)}">
          <div class="tech-head">
            <span class="tech-dot" style="background:${esc(t.color || '#7c5cff')}"></span>
            <span class="tech-name">${esc(t.name)}</span>
            ${t.version ? `<span class="tech-ver">${esc(t.version)}</span>` : ''}
            <span class="tech-conf">${conf}%</span>
          </div>
          <div class="conf-bar ${cls}"><i style="width:${conf}%"></i></div>
          ${ev ? `<div class="tech-ev">${esc(ev)}</div>` : ''}
        </div>`;
    });
  });

  $('#techList').innerHTML = html;
}

/* ------------------------------ COLORS ------------------------------ */

function renderColors(data) {
  const design = data.design;
  const palette = (design && design.palette) || [];
  $('#badgeColors').textContent = palette.length;

  /* --- WCAG card --- */
  const card = $('#contrastCard');
  const c = design && design.contrast;
  if (!c) {
    card.innerHTML = `<div class="contrast-top"><h3>فحص تباين WCAG</h3><span class="contrast-badge bad">غير متاح</span></div>
      <p class="micro">لم يتم العثور على زوج نص/خلفية صالح في هذه الصفحة.</p>`;
  } else {
    const grade = c.ratio >= 7 ? 'AAA' : (c.ratio >= 4.5 ? 'AA' : (c.ratio >= 3 ? 'AA Large' : 'Fail'));
    const gcls = c.ratio >= 4.5 ? 'ok' : (c.ratio >= 3 ? 'mid' : 'bad');
    card.innerHTML = `
      <div class="contrast-top">
        <h3>فحص تباين WCAG</h3>
        <span class="contrast-badge ${gcls}">${grade} · ${c.ratio}:1</span>
      </div>
      <div class="contrast-sample" style="background:${esc(c.bg)};color:${esc(c.text)};border-color:${esc(c.bg)}">
        <span class="sample-txt">نموذج نص قابل للقراءة</span>
        <span class="sample-ratio">${c.ratio}:1</span>
      </div>
      <div class="wcag-grid">
        <div class="wcag-cell ${c.aa ? 'pass' : 'fail'}"><b>${c.aa ? '✓' : '✕'}</b>AA عادي 4.5</div>
        <div class="wcag-cell ${c.aaa ? 'pass' : 'fail'}"><b>${c.aaa ? '✓' : '✕'}</b>AAA 7.0</div>
        <div class="wcag-cell ${c.aaLarge ? 'pass' : 'fail'}"><b>${c.aaLarge ? '✓' : '✕'}</b>نص كبير 3.0</div>
      </div>`;
  }

  /* --- palette --- */
  $('#paletteMeta').textContent = palette.length
    ? `${palette.length} لون · ${design.scanned.elements} عنصر`
    : '';

  $('#paletteGrid').innerHTML = palette.map(p => {
    const fg = readableOn(p.hex);
    const kind = (p.roles && p.roles.length > 1) ? 'خلفية+نص' : (p.shareType === 'bg' ? 'خلفية' : 'نص');
    const tip = `${p.hex} · ${p.bgShare}% من مساحة الخلفية · ${p.textShare}% من النص`;
    return `
      <div class="swatch" data-hex="${esc(p.hex)}" title="${esc(tip)}">
        <div class="swatch-color" style="background:${esc(p.hex)};color:${fg}">
          <span style="background:${fg === '#FFFFFF' ? 'rgba(0,0,0,.35)' : 'rgba(255,255,255,.55)'};color:${fg}">${p.share}%</span>
        </div>
        <div class="swatch-meta">
          <div class="swatch-hex">${esc(p.hex)}</div>
          <div class="swatch-share">${kind} · ${p.usage}</div>
        </div>
      </div>`;
  }).join('');

  $$('#paletteGrid .swatch').forEach(el => {
    el.addEventListener('click', () => {
      copyToClipboard(el.dataset.hex).then(ok => {
        toast(ok ? `تم نسخ ${el.dataset.hex}` : 'تعذّر النسخ', !ok);
      });
    });
  });
}

/* ---------------------------- TYPOGRAPHY ---------------------------- */

function renderType(data) {
  const design = data.design;
  const ty = (design && design.typography) || { families: [], loadedFonts: [], scale: [], body: {} };

  /* families */
  const loaded = {};
  (ty.loadedFonts || []).forEach(f => {
    loaded[f.family] = (loaded[f.family] || '');
    if (loaded[f.family].indexOf(f.weight) === -1) {
      loaded[f.family] = (loaded[f.family] ? loaded[f.family] + '/' : '') + f.weight;
    }
  });

  $('#fontsMeta').textContent = (ty.loadedFonts || []).length + ' وزن/نمط محمّل';

  const famHtml = (ty.families || []).map(f => {
    const isLoaded = Object.prototype.hasOwnProperty.call(loaded, f.family);
    const isSystem = SYSTEM_FONTS.test(f.family);
    const tag = isLoaded ? `<i>${esc(loaded[f.family])}</i>`
      : (isSystem ? '<i>نظام</i>' : '<i>غير محمّل</i>');
    return `<span class="chip" title="${esc(f.family)} · ${f.usage} عنصر">
      <span class="dot ${isLoaded ? '' : (isSystem ? 'sys' : 'loading')}"></span>
      <b style="font-family:'${esc(f.family)}',sans-serif">${esc(f.family)}</b>
      ${tag}
    </span>`;
  }).join('');
  $('#fontFamilies').innerHTML = famHtml || '<p class="micro">لم يتم رصد خطوط نصية.</p>';

  /* scale */
  const bodyFam = ty.body && ty.body.family ? ty.body.family : 'inherit';
  const rows = (ty.scale || []).map(s => {
    const px = parseFloat(s.size) || 16;
    const preview = Math.max(10, Math.min(px, 21));
    return `<div class="scale-row">
      <span class="scale-tag">${esc(s.tag)}</span>
      <span class="scale-preview" style="font-family:'${esc(bodyFam)}',sans-serif;font-size:${preview}px;font-weight:${esc(s.weight)}">${esc(s.tag)} — نموذج عنوان</span>
      <span class="scale-spec">${esc(s.size)} / ${esc(s.weight)} / ${esc(s.lineHeight)}</span>
    </div>`;
  }).join('');

  const bodyRow = ty.body && ty.body.size ? `<div class="scale-row">
      <span class="scale-tag">P</span>
      <span class="scale-preview" style="font-family:'${esc(bodyFam)}',sans-serif;font-size:${Math.min(parseFloat(ty.body.size) || 14, 17)}px;font-weight:${esc(ty.body.weight || 400)}">نص الفقرة الأساسي في الموقع</span>
      <span class="scale-spec">${esc(ty.body.size)} / ${esc(ty.body.weight || 400)}</span>
    </div>` : '';

  $('#typeScale').innerHTML = (rows + bodyRow) || '<p class="micro">لا توجد عناوين مرصودة.</p>';

  /* layout fingerprint */
  const L = (design && design.layout) || {};
  const radii = (L.radii || []).map(r => `<span class="fp-chip">${esc(r.value)} ×${r.count}</span>`).join('');
  const shadows = (L.shadows || []).map(s => `<span class="fp-chip" title="${esc(s.value)}">${esc(shortShadow(s.value))} ×${s.count}</span>`).join('');
  const containers = (L.containers || []).map(m => `<span class="fp-chip">${esc(m.value)} ×${m.count}</span>`).join('');
  const domLabel = L.dominant === 'flex' ? 'Flexbox' : (L.dominant === 'grid' ? 'CSS Grid' : 'Block Flow');

  $('#layoutFingerprint').innerHTML = `
    <div class="fp-card">
      <h4>التخطيط السائد</h4>
      <div class="fp-val">${esc(domLabel)}</div>
      <div class="fp-bar">
        <i class="flex" style="width:${L.flexPct || 0}%"></i>
        <i class="grid" style="width:${L.gridPct || 0}%"></i>
      </div>
    </div>
    <div class="fp-card">
      <h4>أعمدة الشبكة</h4>
      <div class="fp-val">${esc(L.gridColumns || '—')}</div>
      <div class="fp-chips">${containers || '<span class="fp-chip">—</span>'}</div>
    </div>
    <div class="fp-card wide">
      <h4>الحواف المستديرة (border-radius)</h4>
      <div class="fp-chips">${radii || '<span class="fp-chip">لا توجد حواف مستديرة</span>'}</div>
    </div>
    <div class="fp-card wide">
      <h4>الظلال (box-shadow)</h4>
      <div class="fp-chips">${shadows || '<span class="fp-chip">بدون ظلال</span>'}</div>
    </div>`;
}

function shortShadow(v) {
  const s = String(v || '');
  if (s.length <= 26) return s;
  return s.slice(0, 24) + '…';
}

/* ------------------------------ INSPECT ----------------------------- */

function setInspectorState(active) {
  state.inspector = !!active;
  const btn = $('#inspectToggle');
  btn.dataset.state = active ? 'on' : 'off';
  $('#inspectLabel').textContent = active ? 'إيقاف الفحص بالماوس' : 'تفعيل الفحص بالماوس';
  $('#inspectState').textContent = 'الحالة: ' + (active ? 'مفعّل — حرّك الماوس داخل الصفحة' : 'متوقف');
}

function renderInspect(data) {
  setInspectorState(!!data.inspectorActive);
}

/* ==================================================================== */
/* 7. clipboard                                                         */
/* ==================================================================== */

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e2) {
      return false;
    }
  }
}

/* ==================================================================== */
/* 8. exporters                                                         */
/* ==================================================================== */

function download(filename, content, mime) {
  const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1200);
}

function slug(s) {
  return String(s || 'site').replace(/^www\./, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'site';
}

function buildCssVars(data) {
  const p = data.page || {};
  const d = data.design || {};
  const palette = d.palette || [];
  const ty = d.typography || {};
  const L = d.layout || {};
  const c = d.contrast || {};

  const lines = [];
  lines.push('/* ============================================================');
  lines.push(' * Design Tokens — ' + (p.title || 'Untitled'));
  lines.push(' * ' + (p.url || ''));
  lines.push(' * Generated by Design & Stack Lens Pro · ' + new Date().toISOString().slice(0, 10));
  lines.push(' * ============================================================ */');
  lines.push('');
  lines.push(':root {');

  lines.push('  /* ---------- Palette (by visual coverage) ---------- */');
  if (c.bg) lines.push('  --color-bg: ' + c.bg + ';');
  if (c.text) lines.push('  --color-text: ' + c.text + ';');
  palette.forEach((col, i) => {
    const note = ' /* ' + col.share + '% · ' + col.usage + ' use */';
    lines.push('  --color-' + (i + 1) + ': ' + col.hex + ';' + note);
  });
  const accents = palette.filter(col => col.saturated).slice(0, 3);
  accents.forEach((col, i) => lines.push('  --color-accent-' + (i + 1) + ': ' + col.hex + ';'));

  lines.push('');
  lines.push('  /* ---------- Typography ---------- */');
  const fams = (ty.families || []).slice(0, 3);
  fams.forEach((f, i) => {
    const stack = [f.family, 'system-ui', 'sans-serif'].join(', ');
    lines.push('  --font-' + (i === 0 ? 'sans' : 'alt-' + i) + ': ' + stack + ';');
  });
  if (ty.body && ty.body.size) lines.push('  --font-size-body: ' + ty.body.size + ';');
  if (ty.body && ty.body.weight) lines.push('  --font-weight-body: ' + ty.body.weight + ';');
  (ty.scale || []).forEach(s => {
    lines.push('  --font-size-' + s.tag.toLowerCase() + ': ' + s.size + ';');
  });
  if (ty.sizes && ty.sizes.length) {
    ty.sizes.slice(0, 6).forEach((s, i) => lines.push('  --text-' + (i + 1) + ': ' + s + ';'));
  }

  lines.push('');
  lines.push('  /* ---------- Radii ---------- */');
  (L.radii || []).forEach((r, i) => lines.push('  --radius-' + (i + 1) + ': ' + r.value + ';'));

  lines.push('');
  lines.push('  /* ---------- Shadows ---------- */');
  (L.shadows || []).forEach((s, i) => lines.push('  --shadow-' + (i + 1) + ': ' + s.value + ';'));

  if (L.containers && L.containers.length) {
    lines.push('');
    lines.push('  /* ---------- Layout ---------- */');
    L.containers.forEach((m, i) => lines.push('  --container-' + (i + 1) + ': ' + m.value + ';'));
  }

  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

function buildTailwind(data) {
  const d = data.design || {};
  const palette = d.palette || [];
  const ty = d.typography || {};
  const L = d.layout || {};
  const c = d.contrast || {};
  const p = data.page || {};

  const colors = {};
  if (c.bg) colors.bg = c.bg;
  if (c.text) colors.ink = c.text;
  palette.forEach((col, i) => { colors['c' + (i + 1)] = col.hex; });
  palette.filter(col => col.saturated).slice(0, 3).forEach((col, i) => { colors['accent' + (i + 1)] = col.hex; });

  const fontFamily = {};
  (ty.families || []).slice(0, 3).forEach((f, i) => {
    fontFamily[i === 0 ? 'sans' : 'alt' + i] = [f.family, 'system-ui', 'sans-serif'];
  });

  const fontSize = {};
  (ty.scale || []).forEach(s => { fontSize[s.tag.toLowerCase()] = [s.size, { lineHeight: s.lineHeight, fontWeight: s.weight }]; });
  if (ty.body && ty.body.size) fontSize.base = [ty.body.size, { fontWeight: ty.body.weight || '400' }];

  const borderRadius = {};
  (L.radii || []).forEach((r, i) => {
    const key = 'r' + String(r.value).replace(/[^0-9.]/g, '');
    borderRadius[key || ('r' + (i + 1))] = r.value;
  });

  const boxShadow = {};
  (L.shadows || []).forEach((s, i) => { boxShadow['e' + (i + 1)] = s.value; });

  const maxWidth = {};
  (L.containers || []).forEach((m, i) => { maxWidth['c' + (i + 1)] = m.value; });

  const obj = {
    theme: {
      extend: {
        colors,
        fontFamily,
        fontSize,
        borderRadius,
        boxShadow,
        maxWidth
      }
    }
  };

  return [
    '/**',
    ' * Tailwind CSS config — ' + (p.title || 'Untitled'),
    ' * ' + (p.url || ''),
    ' * Generated by Design & Stack Lens Pro',
    ' * Usage: replace your tailwind.config.js with this file.',
    ' * @type {import("tailwindcss").Config}',
    ' */',
    'module.exports = ' + JSON.stringify(obj, null, 2) + ';',
    ''
  ].join('\n');
}

/* ==================================================================== */
/* 9. wiring                                                            */
/* ==================================================================== */

function bindEvents() {
  $('#themeToggle').addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  });

  $$('.tab').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));

  $('#rescanBtn').addEventListener('click', () => analyze());
  $('#retryBtn').addEventListener('click', () => analyze());

  $('#exportCss').addEventListener('click', () => {
    if (!state.data) return toast('لا توجد بيانات بعد', true);
    const host = slug(state.data.page && state.data.page.host);
    download('lens-' + host + '-tokens.css', buildCssVars(state.data), 'text/css;charset=utf-8');
    toast('تم تصدير CSS Variables');
  });

  $('#exportTailwind').addEventListener('click', () => {
    if (!state.data) return toast('لا توجد بيانات بعد', true);
    const host = slug(state.data.page && state.data.page.host);
    download('tailwind.config.' + host + '.js', buildTailwind(state.data), 'text/javascript;charset=utf-8');
    toast('تم تصدير Tailwind Config');
  });

  $('#inspectToggle').addEventListener('click', async () => {
    try {
      const tab = await getActiveTab();
      if (!tab || !tab.id) return;
      if (BLOCKED_SCHEME.test(tab.url || '') || WEBSTORE.test(tab.url || '')) {
        return toast('هذه الصفحة محمية', true);
      }
      await ensureInjected(tab.id);
      const res = await sendToTab(tab.id, { type: 'DSLENS_INSPECTOR', action: 'toggle' });
      if (res && res.ok) {
        setInspectorState(res.active);
        toast(res.active ? 'وضع الفحص مفعّل — حرّك الماوس في الصفحة' : 'تم إيقاف وضع الفحص');
      }
    } catch (e) {
      toast('تعذّر تبديل وضع الفحص', true);
    }
  });

  $('#copyReport').addEventListener('click', async () => {
    if (!state.data) return toast('لا توجد بيانات بعد', true);
    const ok = await copyToClipboard(JSON.stringify(state.data, null, 2));
    toast(ok ? 'تم نسخ التقرير الكامل JSON' : 'تعذّر النسخ', !ok);
  });

  $('#copyCss').addEventListener('click', async () => {
    try {
      const tab = await getActiveTab();
      const res = await sendToTab(tab.id, { type: 'DSLENS_COPY', text: '' });
      if (res && res.ok) toast('تم نسخ CSS للعنصر الأخير');
      else toast('لم يتم فحص أي عنصر بعد', true);
    } catch (e) {
      toast('تعذّر النسخ', true);
    }
  });
}

/* ==================================================================== */
/* 10. boot                                                             */
/* ==================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  bindEvents();
  switchTab('stack');
  analyze();
});
