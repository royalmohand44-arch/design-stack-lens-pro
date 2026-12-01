/*!
 * Design & Stack Lens Pro - detector.js
 * Tech Stack Fingerprinting Engine
 * ------------------------------------------------------------------
 * Runs in the page MAIN world (world: "MAIN") so it can read the real
 * JavaScript globals (window.React, window.__NEXT_DATA__, window.Shopify ...)
 * which are invisible from the extension's Isolated World.
 * Results are shipped back to content.js through a namespaced postMessage bridge.
 */
(function () {
  'use strict';

  var CHANNEL = 'DSLENS_CHANNEL_V1';
  var MAX_HTML = 400000;

  if (window.__DSLENS_MAIN_READY__) return; // idempotent: never install twice
  window.__DSLENS_MAIN_READY__ = true;

  /* ------------------------------------------------------------------ */
  /* helpers                                                            */
  /* ------------------------------------------------------------------ */

  function q(sel) {
    try { return document.querySelector(sel); } catch (e) { return null; }
  }
  function qa(sel, limit) {
    try { return Array.prototype.slice.call(document.querySelectorAll(sel), 0, limit || 300); }
    catch (e) { return []; }
  }
  function gp(path) {
    try {
      var cur = window, parts = String(path).split('.');
      for (var i = 0; i < parts.length; i++) {
        if (cur === null || cur === undefined) return undefined;
        cur = cur[parts[i]];
      }
      return cur;
    } catch (e) { return undefined; }
  }
  function has(path) {
    var v = gp(path);
    return v !== undefined && v !== null && v !== false;
  }
  function verFromUrls(urls, re) {
    for (var i = 0; i < urls.length; i++) {
      var m = String(urls[i]).match(re);
      if (m && m[1]) return m[1];
    }
    return null;
  }
  function anyUrl(urls, re) {
    for (var i = 0; i < urls.length; i++) { if (re.test(urls[i])) return true; }
    return false;
  }

  var _cssText = null;
  function cssText() {
    if (_cssText !== null) return _cssText;
    var out = '';
    try {
      var sheets = Array.prototype.slice.call(document.styleSheets);
      for (var i = 0; i < sheets.length; i++) {
        try {
          var rules = sheets[i].cssRules;
          if (!rules) continue;
          for (var j = 0; j < rules.length; j++) {
            out += rules[j].cssText + '\n';
            if (out.length > 450000) break;
          }
        } catch (e) { /* cross-origin stylesheet, ignore */ }
        if (out.length > 450000) break;
      }
    } catch (e) { /* noop */ }
    _cssText = out;
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* scan context                                                       */
  /* ------------------------------------------------------------------ */

  function buildContext() {
    var html = '';
    try { html = document.documentElement.outerHTML.slice(0, MAX_HTML); } catch (e) {}

    var scripts = qa('script[src]', 500).map(function (s) { return s.src; });
    var links = qa('link[href]', 250).map(function (l) { return l.href; });
    var metas = qa('meta', 120).map(function (m) {
      return (m.getAttribute('name') || m.getAttribute('property') || m.getAttribute('http-equiv') || '') +
        '=' + (m.getAttribute('content') || '');
    });

    var classSet = new Set();
    var els = qa('body *', 3000);
    for (var i = 0; i < els.length; i++) {
      var cn = els[i].className;
      if (typeof cn === 'string' && cn) {
        var parts = cn.split(/\s+/);
        for (var k = 0; k < parts.length; k++) { if (parts[k]) classSet.add(parts[k]); }
      }
    }

    var gen = '';
    var gm = q('meta[name="generator"]');
    if (gm) gen = gm.getAttribute('content') || '';

    return {
      html: html,
      scripts: scripts,
      links: links,
      metas: metas,
      classSet: classSet,
      classStr: Array.from(classSet).slice(0, 4000).join(' '),
      generator: gen,
      host: location.hostname
    };
  }

  /* ------------------------------------------------------------------ */
  /* signatures                                                         */
  /* ------------------------------------------------------------------ */

  var SIGS = [

    /* ----------------------- FRONTEND FRAMEWORKS ---------------------- */
    {
      id: 'react', name: 'React', cat: 'frontend', color: '#61dafb',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (has('React.version')) { s += 0.55; ev.push('window.React'); v = String(gp('React.version')); }
        else if (has('React')) { s += 0.4; ev.push('window.React'); }
        if (has('__REACT_DEVTOOLS_GLOBAL_HOOK__')) { s += 0.15; ev.push('React DevTools hook'); }
        if (c.html.indexOf('data-reactroot') > -1) { s += 0.15; ev.push('[data-reactroot]'); }
        if (anyUrl(c.scripts, /(^|\/)react(-dom)?[.@-][\w.]*\.js/)) { s += 0.2; ev.push('react script url'); }
        if (q('[data-reactid]')) { s += 0.1; ev.push('[data-reactid]'); }
        if (!v) v = verFromUrls(c.scripts, /react@(\d+\.\d+\.\d+)/);
        return { s: s, ev: ev, v: v };
      }
    },
    {
      id: 'nextjs', name: 'Next.js', cat: 'frontend', color: '#ffffff',
      run: function (c) {
        var s = 0, ev = [];
        if (has('__NEXT_DATA__')) { s += 0.6; ev.push('window.__NEXT_DATA__'); }
        if (anyUrl(c.scripts, /\/_next\/static\//)) { s += 0.3; ev.push('/_next/static/*'); }
        if (q('#__next')) { s += 0.15; ev.push('#__next root'); }
        if (has('next')) { s += 0.2; ev.push('window.next router'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'vue', name: 'Vue.js', cat: 'frontend', color: '#41b883',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (has('Vue.version')) { s += 0.55; ev.push('window.Vue'); v = String(gp('Vue.version')); }
        else if (has('Vue')) { s += 0.4; ev.push('window.Vue'); }
        if (has('__VUE__')) { s += 0.3; ev.push('window.__VUE__'); }
        if (q('[data-v-app]')) { s += 0.35; ev.push('[data-v-app]'); }
        if (q('[data-server-rendered]')) { s += 0.2; ev.push('[data-server-rendered]'); }
        if (/vue(@|\.|-)\d/.test(c.scripts.join(' '))) { s += 0.2; ev.push('vue script url'); }
        if (!v) v = verFromUrls(c.scripts, /vue@(\d+\.\d+\.\d+)/);
        return { s: s, ev: ev, v: v };
      }
    },
    {
      id: 'nuxt', name: 'Nuxt', cat: 'frontend', color: '#00dc82',
      run: function (c) {
        var s = 0, ev = [];
        if (has('__NUXT__')) { s += 0.65; ev.push('window.__NUXT__'); }
        if (anyUrl(c.scripts, /\/_nuxt\//)) { s += 0.3; ev.push('/_nuxt/*'); }
        if (q('#__nuxt') || q('#__layout')) { s += 0.15; ev.push('#__nuxt root'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'angular', name: 'Angular', cat: 'frontend', color: '#dd0031',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (q('[ng-version]')) {
          s += 0.65; ev.push('[ng-version]');
          v = q('[ng-version]').getAttribute('ng-version');
        }
        if (has('ng.VERSION.full')) { s += 0.45; ev.push('window.ng.VERSION'); v = v || String(gp('ng.VERSION.full')); }
        else if (has('ng')) { s += 0.25; ev.push('window.ng'); }
        if (q('[ng-app]') || q('app-root')) { s += 0.2; ev.push('Angular root element'); }
        if (q('[class*="_nghost"]') || q('[class*="_ngcontent"]')) { s += 0.2; ev.push('_nghost / _ngcontent'); }
        return { s: s, ev: ev, v: v };
      }
    },
    {
      id: 'svelte', name: 'Svelte', cat: 'frontend', color: '#ff3e00',
      run: function (c) {
        var s = 0, ev = [];
        if (has('__svelte')) { s += 0.5; ev.push('window.__svelte'); }
        if (q('[class*="svelte-"]')) { s += 0.4; ev.push('hashed svelte-* classes'); }
        if (has('__SVELTE_HMR')) { s += 0.3; ev.push('__SVELTE_HMR'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'astro', name: 'Astro', cat: 'frontend', color: '#ff5d01',
      run: function (c) {
        var s = 0, ev = [];
        if (c.generator.toLowerCase().indexOf('astro') > -1) { s += 0.6; ev.push('meta generator'); }
        if (q('[data-astro-cid]') || q('[data-astro-transition]')) { s += 0.4; ev.push('data-astro-cid'); }
        if (q('astro-island')) { s += 0.3; ev.push('<astro-island>'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'remix', name: 'Remix', cat: 'frontend', color: '#7cd4ff',
      run: function (c) {
        var s = 0, ev = [];
        if (has('__remixContext')) { s += 0.6; ev.push('window.__remixContext'); }
        if (has('__remixManifest')) { s += 0.2; ev.push('__remixManifest'); }
        if (anyUrl(c.scripts, /\/build\/manifest-[\w]+\.js/)) { s += 0.15; ev.push('remix manifest chunk'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'alpine', name: 'Alpine.js', cat: 'frontend', color: '#77c1d2',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (has('Alpine.version')) { s += 0.6; ev.push('window.Alpine'); v = String(gp('Alpine.version')); }
        else if (has('Alpine')) { s += 0.45; ev.push('window.Alpine'); }
        if (q('[x-data]') || q('[x-init]')) { s += 0.35; ev.push('x-data directive'); }
        return { s: s, ev: ev, v: v };
      }
    },

    /* --------------------- CSS & UI LIBRARIES ------------------------ */
    {
      id: 'tailwind', name: 'Tailwind CSS', cat: 'ui', color: '#38bdf8',
      run: function (c) {
        var s = 0, ev = [], v = null;
        var css = cssText();
        if (css.indexOf('--tw-') > -1) { s += 0.55; ev.push('CSS custom props --tw-*'); }
        if (anyUrl(c.scripts.concat(c.links), /cdn\.tailwindcss\.com/)) {
          s += 0.5; ev.push('Tailwind Play CDN');
          v = verFromUrls(c.scripts.concat(c.links), /tailwindcss(?:\.com)?[@/](\d+\.\d+\.\d+)/);
        }
        var util = ['flex', 'grid', 'hidden', 'items-center', 'justify-between', 'justify-center',
          'font-bold', 'font-semibold', 'text-sm', 'text-lg', 'rounded-lg', 'rounded-md',
          'px-4', 'py-2', 'mt-4', 'gap-2', 'w-full', 'h-full', 'bg-white', 'text-white',
          'max-w-7xl', 'mx-auto', 'space-y-4', 'md:flex'];
        var hits = 0;
        for (var i = 0; i < util.length; i++) { if (c.classSet.has(util[i])) hits++; }
        if (hits >= 7) { s += 0.5; ev.push(hits + ' utility classes matched'); }
        else if (hits >= 4) { s += 0.28; ev.push(hits + ' utility classes matched'); }
        if (/\b[a-z-]+-\[[^\]]+\]/.test(c.classStr) && hits >= 2) { s += 0.1; ev.push('arbitrary value syntax'); }
        return { s: s, ev: ev, v: v };
      }
    },
    {
      id: 'bootstrap', name: 'Bootstrap', cat: 'ui', color: '#7952b3',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (anyUrl(c.links.concat(c.scripts), /bootstrap(\.min)?\.(css|js)/)) {
          s += 0.55; ev.push('bootstrap asset');
          v = verFromUrls(c.links.concat(c.scripts), /bootstrap[@/](\d+\.\d+\.\d+)/);
        }
        if (has('bootstrap')) { s += 0.25; ev.push('window.bootstrap'); }
        var cls = ['container', 'row', 'col-md-6', 'btn', 'btn-primary', 'navbar', 'card', 'form-control', 'modal'];
        var hits = 0;
        for (var i = 0; i < cls.length; i++) { if (c.classSet.has(cls[i])) hits++; }
        if (hits >= 4) { s += 0.45; ev.push(hits + ' bootstrap classes'); }
        else if (hits >= 2) { s += 0.2; ev.push(hits + ' bootstrap classes'); }
        return { s: s, ev: ev, v: v };
      }
    },
    {
      id: 'mui', name: 'Material UI', cat: 'ui', color: '#007fff',
      run: function (c) {
        var s = 0, ev = [];
        if (q('[class*="MuiButton-root"]') || q('[class*="MuiBox-root"]')) { s += 0.5; ev.push('Mui* class names'); }
        if (q('style[data-emotion]')) { s += 0.25; ev.push('emotion style tags'); }
        if (c.html.indexOf('MuiTypography') > -1) { s += 0.15; ev.push('MuiTypography'); }
        if (has('__MUI_USE_NEXT_TYPOGRAPHY_VARIANTS__')) { s += 0.1; ev.push('MUI runtime flag'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'chakra', name: 'Chakra UI', cat: 'ui', color: '#319795',
      run: function (c) {
        var s = 0, ev = [];
        if (q('[class*="chakra-"]')) { s += 0.55; ev.push('chakra-* classes'); }
        if (cssText().indexOf('--chakra-') > -1) { s += 0.35; ev.push('--chakra-* CSS vars'); }
        if (q('[class*="css-"]') && has('__chakra_theme')) { s += 0.2; ev.push('chakra theme runtime'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'antd', name: 'Ant Design', cat: 'ui', color: '#1677ff',
      run: function (c) {
        var s = 0, ev = [];
        if (q('[class*="ant-btn"]') || q('[class*="ant-layout"]')) { s += 0.5; ev.push('ant-* classes'); }
        if (cssText().indexOf('--ant-') > -1) { s += 0.3; ev.push('--ant-* CSS vars'); }
        if (has('antd')) { s += 0.25; ev.push('window.antd'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'styled', name: 'styled-components', cat: 'ui', color: '#db7093',
      run: function (c) {
        var s = 0, ev = [];
        if (q('style[data-styled]') || q('style[data-styled-version]')) { s += 0.6; ev.push('style[data-styled]'); }
        if (has('__styledComponents')) { s += 0.25; ev.push('window.__styledComponents'); }
        if (q('[class^="sc-"]') || q('[class*=" sc-"]')) { s += 0.3; ev.push('sc-* hashed classes'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'emotion', name: 'Emotion', cat: 'ui', color: '#d26ac2',
      run: function (c) {
        var s = 0, ev = [];
        if (q('style[data-emotion]')) { s += 0.6; ev.push('style[data-emotion]'); }
        if (q('[class^="css-"]') || q('[class*=" css-"]')) { s += 0.3; ev.push('css-* hashed classes'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'bulma', name: 'Bulma', cat: 'ui', color: '#00d1b2',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (anyUrl(c.links, /bulma(\.min)?\.css/)) {
          s += 0.6; ev.push('bulma css');
          v = verFromUrls(c.links, /bulma[@/](\d+\.\d+\.\d+)/);
        }
        var cls = ['navbar-burger', 'is-primary', 'button', 'hero', 'column'];
        var hits = 0;
        for (var i = 0; i < cls.length; i++) { if (c.classSet.has(cls[i])) hits++; }
        if (hits >= 3) { s += 0.35; ev.push(hits + ' bulma classes'); }
        return { s: s, ev: ev, v: v };
      }
    },

    /* -------------------- CMS & E-COMMERCE --------------------------- */
    {
      id: 'wordpress', name: 'WordPress', cat: 'cms', color: '#21759b',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (/wordpress/i.test(c.generator)) {
          s += 0.7; ev.push('meta generator: WordPress');
          var m = c.generator.match(/(\d+\.\d+(\.\d+)?)/); if (m) v = m[1];
        }
        if (anyUrl(c.scripts.concat(c.links), /\/wp-(content|includes)\//)) { s += 0.55; ev.push('/wp-content/ assets'); }
        if (has('wp')) { s += 0.15; ev.push('window.wp'); }
        return { s: s, ev: ev, v: v };
      }
    },
    {
      id: 'woocommerce', name: 'WooCommerce', cat: 'cms', color: '#96588a',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (/woocommerce/i.test(c.classStr)) { s += 0.4; ev.push('woocommerce-* classes'); }
        if (anyUrl(c.scripts, /woocommerce(-assets)?/)) { s += 0.4; ev.push('woocommerce assets'); }
        if (has('woocommerce_params')) { s += 0.35; ev.push('woocommerce_params'); }
        v = verFromUrls(c.scripts, /woocommerce[@/](\d+\.\d+\.\d+)/);
        return { s: s, ev: ev, v: v };
      }
    },
    {
      id: 'shopify', name: 'Shopify', cat: 'cms', color: '#95bf47',
      run: function (c) {
        var s = 0, ev = [];
        if (has('Shopify')) { s += 0.6; ev.push('window.Shopify'); }
        if (anyUrl(c.scripts.concat(c.links), /cdn\.shopify\.com|shopifycdn\.com/)) { s += 0.4; ev.push('cdn.shopify.com'); }
        if (q('.shopify-section') || q('[id^="shopify-section"]')) { s += 0.3; ev.push('.shopify-section'); }
        if (has('Shopify.theme')) { s += 0.1; ev.push('Shopify.theme'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'webflow', name: 'Webflow', cat: 'cms', color: '#4353ff',
      run: function (c) {
        var s = 0, ev = [];
        if (document.documentElement.hasAttribute('data-wf-site') || document.documentElement.hasAttribute('data-wf-page')) {
          s += 0.65; ev.push('html[data-wf-site]');
        }
        if (anyUrl(c.scripts, /webflow(\.\w+)?\.js/)) { s += 0.4; ev.push('webflow.js'); }
        if (/webflow/i.test(c.generator)) { s += 0.5; ev.push('meta generator: Webflow'); }
        if (q('[class*="w-container"]') || q('.w-nav')) { s += 0.25; ev.push('w-* classes'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'wix', name: 'Wix', cat: 'cms', color: '#faad4d',
      run: function (c) {
        var s = 0, ev = [];
        if (has('wixBiSession')) { s += 0.6; ev.push('window.wixBiSession'); }
        if (anyUrl(c.scripts.concat(c.links), /static\.wixstatic\.com|parastorage\.com/)) { s += 0.45; ev.push('wixstatic.com'); }
        if (/wix/i.test(c.generator)) { s += 0.5; ev.push('meta generator: Wix'); }
        if (q('#wixSiteProperties') || q('[data-mesh-id]')) { s += 0.2; ev.push('wix DOM markers'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'squarespace', name: 'Squarespace', cat: 'cms', color: '#1a1a1a',
      run: function (c) {
        var s = 0, ev = [];
        if (anyUrl(c.scripts.concat(c.links), /static1?\.squarespace\.com/)) { s += 0.6; ev.push('squarespace static assets'); }
        if (/squarespace/i.test(c.generator)) { s += 0.55; ev.push('meta generator: Squarespace'); }
        if (has('Static') && has('Squarespace')) { s += 0.2; ev.push('Squarespace globals'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'salla', name: 'Salla', cat: 'cms', color: '#004956',
      run: function (c) {
        var s = 0, ev = [];
        if (/salla\.sa$/.test(c.host) || /(^|\.)salla\.sa$/.test(c.host)) { s += 0.6; ev.push('salla.sa host'); }
        if (anyUrl(c.scripts.concat(c.links), /cdn\.salla\.sa|salla\.sa\//)) { s += 0.45; ev.push('cdn.salla.sa'); }
        if (has('Salla')) { s += 0.4; ev.push('window.Salla'); }
        if (c.html.indexOf('s-') > -1 && q('[class*="s-button"]')) { s += 0.2; ev.push('Salla UI classes'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'zid', name: 'Zid', cat: 'cms', color: '#00b2a9',
      run: function (c) {
        var s = 0, ev = [];
        if (/zid\.(sa|store)$/.test(c.host)) { s += 0.6; ev.push('zid.sa host'); }
        if (anyUrl(c.scripts.concat(c.links), /cdn\.zid\.(store|sa)|zid\.store\//)) { s += 0.45; ev.push('cdn.zid.store'); }
        if (has('zid')) { s += 0.35; ev.push('window.zid'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'magento', name: 'Magento', cat: 'cms', color: '#f26322',
      run: function (c) {
        var s = 0, ev = [];
        if (has('mage') || has('Magento')) { s += 0.5; ev.push('window.mage'); }
        if (anyUrl(c.scripts.concat(c.links), /\/static\/(version\d+\/)?frontend\//)) { s += 0.4; ev.push('/static/version*/frontend'); }
        if (c.html.indexOf('Magento_') > -1) { s += 0.25; ev.push('Magento_* modules'); }
        if (q('.mage/cookies') || has('mage.cookies')) { s += 0.1; ev.push('mage/cookies'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'ghost', name: 'Ghost', cat: 'cms', color: '#15171a',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (/ghost/i.test(c.generator)) {
          s += 0.65; ev.push('meta generator: Ghost');
          var m = c.generator.match(/(\d+\.\d+(\.\d+)?)/); if (m) v = m[1];
        }
        if (anyUrl(c.scripts.concat(c.links), /\/ghost\/|ghost-sdk|content\/themes\//)) { s += 0.4; ev.push('ghost assets'); }
        if (q('meta[property="og:site_name"]') && has('Ghost')) { s += 0.15; ev.push('Ghost SDK'); }
        return { s: s, ev: ev, v: v };
      }
    },

    /* ------------------ ANIMATION & ANALYTICS ------------------------ */
    {
      id: 'gsap', name: 'GSAP', cat: 'motion', color: '#88ce02',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (has('gsap.version')) { s += 0.6; ev.push('window.gsap'); v = String(gp('gsap.version')); }
        else if (has('gsap')) { s += 0.45; ev.push('window.gsap'); }
        if (has('TweenMax') || has('TweenLite')) { s += 0.35; ev.push('window.TweenMax'); }
        if (anyUrl(c.scripts, /gsap(\.min)?\.js|TweenMax/)) { s += 0.3; ev.push('gsap script'); }
        return { s: s, ev: ev, v: v };
      }
    },
    {
      id: 'framer', name: 'Framer Motion', cat: 'motion', color: '#0055ff',
      run: function (c) {
        var s = 0, ev = [];
        if (has('__framer') || has('__framer_events')) { s += 0.5; ev.push('window.__framer*'); }
        if (q('[data-framer-name]') || q('[data-framer-appear-id]')) { s += 0.5; ev.push('data-framer-* attributes'); }
        if (q('[class*="framer-"]')) { s += 0.2; ev.push('framer-* classes'); }
        if (has('__FRAMER_MOTION__')) { s += 0.3; ev.push('__FRAMER_MOTION__'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'three', name: 'Three.js', cat: 'motion', color: '#049ef4',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (has('THREE.REVISION')) { s += 0.65; ev.push('window.THREE'); v = 'r' + String(gp('THREE.REVISION')); }
        else if (has('THREE')) { s += 0.45; ev.push('window.THREE'); }
        if (anyUrl(c.scripts, /three(\.min|\.module)?\.js/)) { s += 0.3; ev.push('three.js script'); }
        if (q('canvas') && has('WebGLRenderingContext')) { s += 0.05; ev.push('canvas + WebGL'); }
        return { s: s, ev: ev, v: v };
      }
    },
    {
      id: 'lottie', name: 'Lottie', cat: 'motion', color: '#00ddb3',
      run: function (c) {
        var s = 0, ev = [];
        if (has('lottie')) { s += 0.5; ev.push('window.lottie'); }
        if (anyUrl(c.scripts, /lottie(\.min|_light)?\.js|bodymovin/)) { s += 0.45; ev.push('lottie-web script'); }
        if (q('[data-animation-type="lottie"]') || q('lottie-player')) { s += 0.3; ev.push('lottie container'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'swiper', name: 'Swiper', cat: 'motion', color: '#6332f6',
      run: function (c) {
        var s = 0, ev = [];
        if (has('Swiper')) { s += 0.5; ev.push('window.Swiper'); }
        if (q('.swiper') || q('.swiper-container')) { s += 0.35; ev.push('.swiper container'); }
        if (anyUrl(c.scripts.concat(c.links), /swiper(-bundle)?(\.min)?\.(js|css)/)) { s += 0.3; ev.push('swiper asset'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'aos', name: 'AOS', cat: 'motion', color: '#ff6b6b',
      run: function (c) {
        var s = 0, ev = [];
        if (has('AOS')) { s += 0.5; ev.push('window.AOS'); }
        if (q('[data-aos]')) { s += 0.45; ev.push('data-aos attributes'); }
        if (anyUrl(c.scripts.concat(c.links), /aos(\.min)?\.(js|css)/)) { s += 0.25; ev.push('aos asset'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'anime', name: 'Anime.js', cat: 'motion', color: '#f7b32b',
      run: function (c) {
        var s = 0, ev = [];
        if (has('anime')) { s += 0.55; ev.push('window.anime'); }
        if (anyUrl(c.scripts, /anime(\.min)?\.js/)) { s += 0.3; ev.push('anime.js script'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'ga', name: 'Google Analytics', cat: 'motion', color: '#f9ab00',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (has('gtag')) { s += 0.5; ev.push('window.gtag'); }
        if (has('dataLayer')) { s += 0.2; ev.push('window.dataLayer'); }
        if (anyUrl(c.scripts, /googletagmanager\.com\/gtag\/js|google-analytics\.com\/(analytics|ga)\.js/)) {
          s += 0.45; ev.push('GA script');
        }
        var m = c.html.match(/G-[A-Z0-9]{6,12}/);
        if (m) { s += 0.15; ev.push('Measurement ID ' + m[0]); v = m[0]; }
        return { s: s, ev: ev, v: v };
      }
    },
    {
      id: 'gtm', name: 'Google Tag Manager', cat: 'motion', color: '#4285f4',
      run: function (c) {
        var s = 0, ev = [], v = null;
        if (has('google_tag_manager')) { s += 0.55; ev.push('window.google_tag_manager'); }
        if (anyUrl(c.scripts, /googletagmanager\.com\/gtm\.js/)) { s += 0.4; ev.push('gtm.js'); }
        var m = c.html.match(/GTM-[A-Z0-9]{4,9}/);
        if (m) { s += 0.2; ev.push('Container ' + m[0]); v = m[0]; }
        return { s: s, ev: ev, v: v };
      }
    },
    {
      id: 'fbpixel', name: 'Meta Pixel', cat: 'motion', color: '#1877f2',
      run: function (c) {
        var s = 0, ev = [];
        if (has('fbq')) { s += 0.55; ev.push('window.fbq'); }
        if (anyUrl(c.scripts, /connect\.facebook\.net\/.+\/fbevents\.js/)) { s += 0.4; ev.push('fbevents.js'); }
        return { s: s, ev: ev, v: null };
      }
    },
    {
      id: 'cloudflare', name: 'Cloudflare', cat: 'motion', color: '#f38020',
      run: function (c) {
        var s = 0, ev = [];
        if (has('__CF$cv$params')) { s += 0.6; ev.push('window.__CF$cv$params'); }
        if (anyUrl(c.scripts, /\/cdn-cgi\//)) { s += 0.45; ev.push('/cdn-cgi/ script'); }
        if (q('script[src*="challenge-platform"]')) { s += 0.2; ev.push('challenge platform'); }
        return { s: s, ev: ev, v: null };
      }
    }
  ];

  /* ------------------------------------------------------------------ */
  /* engine                                                             */
  /* ------------------------------------------------------------------ */

  function run() {
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    var c = buildContext();
    var found = [];

    for (var i = 0; i < SIGS.length; i++) {
      var sig = SIGS[i];
      var out;
      try { out = sig.run(c); } catch (e) { out = null; }
      if (!out) continue;
      var score = Math.max(0, Math.min(0.99, out.s));
      if (score < 0.28) continue;
      found.push({
        id: sig.id,
        name: sig.name,
        category: sig.cat,
        color: sig.color,
        confidence: Math.round(score * 100),
        version: out.v || null,
        evidence: (out.ev || []).slice(0, 4)
      });
    }

    found.sort(function (a, b) { return b.confidence - a.confidence; });

    var t1 = (window.performance && performance.now) ? performance.now() : Date.now();

    return {
      engine: 'detector.js',
      world: 'MAIN',
      elapsed: Math.round(t1 - t0),
      scanned: {
        scripts: c.scripts.length,
        stylesheets: c.links.length,
        classes: c.classSet.size
      },
      tech: found
    };
  }

  /* ------------------------------------------------------------------ */
  /* bridge                                                             */
  /* ------------------------------------------------------------------ */

  function reply(requestId, payload) {
    try {
      window.postMessage({
        channel: CHANNEL,
        type: 'SCAN_RESULT',
        requestId: requestId || null,
        payload: payload
      }, '*');
    } catch (e) { /* noop */ }
  }

  window.addEventListener('message', function (event) {
    var d = event.data;
    if (!d || d.channel !== CHANNEL || d.type !== 'SCAN_REQUEST') return;
    var payload;
    try { payload = run(); } catch (e) {
      payload = { error: String(e && e.message || e), tech: [] };
    }
    reply(d.requestId, payload);
  }, false);

  // warm-up: expose an immediate snapshot for late-injected listeners
  window.__DSLENS_MAIN_SNAPSHOT__ = null;
  try { window.__DSLENS_MAIN_SNAPSHOT__ = run(); } catch (e) {}
})();
