/* @ds-bundle: {"format":4,"namespace":"Hyperreal3D","components":[{"name":"Button"},{"name":"TextInput"},{"name":"Textarea"},{"name":"Select"},{"name":"Checkbox"},{"name":"Radio"},{"name":"Switch"},{"name":"Slider"},{"name":"SegmentedControl"},{"name":"Tabs"},{"name":"NavBar"},{"name":"Card"},{"name":"Panel"},{"name":"Section"},{"name":"List"},{"name":"ListRow"},{"name":"Table"},{"name":"Badge"},{"name":"Tooltip"},{"name":"Dialog"},{"name":"Toast"},{"name":"PrismPanel"}]} */
(function () {
"use strict";
/* Prism family colour engine. Shared core: OKLCH maths, contrast fitting, the four axes, persistence. */
var PrismCore = (function () {
  var STD = 0.18; // standard chroma: Royal Default
  var MISSES = [];
  function clamp(x, a, b) { return Math.min(b, Math.max(a, x)); }
  function wrap(h) { h = h % 360; return h < 0 ? h + 360 : h; }
  function lab2lin(L, a, b) {
    var l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    var m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    var s_ = L - 0.0894841775 * a - 1.291485548 * b;
    var l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  }
  function lchLin(L, C, H) { var r = H * Math.PI / 180; return lab2lin(L, C * Math.cos(r), C * Math.sin(r)); }
  function inGamut(v) { return v[0] >= -0.0004 && v[0] <= 1.0004 && v[1] >= -0.0004 && v[1] <= 1.0004 && v[2] >= -0.0004 && v[2] <= 1.0004; }
  function clipC(L, C, H) {
    if (inGamut(lchLin(L, C, H))) return C;
    var lo = 0, hi = C;
    for (var i = 0; i < 22; i++) { var m = (lo + hi) / 2; if (inGamut(lchLin(L, m, H))) lo = m; else hi = m; }
    return lo;
  }
  // A colour: {L,C,H,a}. Chroma is always clipped to sRGB so what we measure is what is shown.
  function col(L, C, H, a) {
    L = clamp(L, 0, 1); H = wrap(H); C = Math.max(0, C);
    return { L: L, C: clipC(L, C, H), H: H, a: a == null ? 1 : a };
  }
  function lin(c) { if (c.lin) return c.lin; return lchLin(c.L, c.C, c.H).map(function (x) { return clamp(x, 0, 1); }); }
  function enc(x) { return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; }
  function dec(x) { return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }
  // Alpha-composite fg over bg the way browsers do (gamma-encoded sRGB). Returns an opaque measurement colour.
  function over(fg, a, bg) {
    var f = lin(fg).map(enc), b = lin(bg).map(enc);
    return { lin: f.map(function (x, i) { return dec(x * a + b[i] * (1 - a)); }) };
  }
  function lum(c) { var v = lin(c); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; }
  function ratio(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function minRatio(c, gs) { var m = 99; for (var i = 0; i < gs.length; i++) m = Math.min(m, ratio(c, gs[i])); return m; }
  // Move L away from the grounds until every ground meets the target.
  function fit(L, C, H, grounds, target) {
    target += 0.03;
    var avg = 0; grounds.forEach(function (g) { avg += lum(g); }); avg /= grounds.length;
    var dir = avg > 0.2 ? -1 : 1, c = col(L, C, H);
    for (var i = 0; i < 220 && minRatio(c, grounds) < target; i++) {
      L += dir * 0.005; if (L <= 0 || L >= 1) break; c = col(L, C, H);
    }
    return c;
  }
  // A fill and the text that sits on it, at the target ratio.
  function fill(L, C, H, target, inkL, inkD) {
    target += 0.03;
    var c = col(L, C, H), useLight = ratio(inkL, c) >= ratio(inkD, c);
    var on = useLight ? inkL : inkD, dir = useLight ? -1 : 1;
    for (var i = 0; i < 200 && ratio(on, c) < target; i++) { L += dir * 0.005; if (L <= 0 || L >= 1) break; c = col(L, C, H); }
    return { fill: c, on: on };
  }
  // Highest L at which pure white text on this hue still meets the target.
  function whiteCeil(C, H, target) {
    target += 0.05;
    var W = col(1, 0, 0);
    for (var L = 0.9; L > 0.1; L -= 0.005) { if (ratio(W, col(L, C, H)) >= target) return L; }
    return 0.1;
  }
  function f3(x) { return (Math.round(x * 1000) / 1000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') || '0'; }
  function css(c, a) {
    var al = a == null ? c.a : a;
    var s = 'oklch(' + f3(c.L) + ' ' + f3(c.C) + ' ' + f3(Math.round(c.H * 10) / 10) ;
    return s + (al < 1 ? ' / ' + f3(al) + ')' : ')');
  }
  function lean(fixed, brand) { var d = ((brand - fixed + 540) % 360) - 180; return wrap(fixed + clamp(d * 0.1, -10, 10)); }

  var SWATCHES = [
    { id: 'royal-default', name: 'Royal Default', L: 0.5, C: 0.18, H: 263 },
    { id: 'navy-blue', name: 'Navy Blue', L: 0.25, C: 0.12, H: 250 },
    { id: 'plum-noir', name: 'Plum Noir', L: 0.38, C: 0.16, H: 320 },
    { id: 'cyber-cyan', name: 'Cyber Cyan', L: 0.72, C: 0.2, H: 195 },
    { id: 'cyber-magenta', name: 'Cyber Magenta', L: 0.62, C: 0.3, H: 350 },
    { id: 'acid-lime', name: 'Acid Lime', L: 0.82, C: 0.22, H: 130 },
    { id: 'hot-coral', name: 'Hot Coral', L: 0.68, C: 0.22, H: 25 },
    { id: 'sage-pastel', name: 'Sage Pastel', L: 0.78, C: 0.06, H: 150 },
    { id: 'desert-adobe', name: 'Desert Adobe', L: 0.62, C: 0.08, H: 55 },
    { id: 'forest-moss', name: 'Forest Moss', L: 0.5, C: 0.07, H: 142 },
    { id: 'purple-magenta', name: 'Purple & Magenta', L: 0.45, C: 0.22, H: 320 },
    { id: 'emerald-gold', name: 'Emerald & Gold', L: 0.6, C: 0.16, H: 117 }
  ];
  // Fixed schemes. p = primary anchor, a = accent anchor (L, C, H); g = ground chroma factor; stops paint the chip.
  var PALETTES = [
    { id: 'royal-gold', name: 'Royal & Gold', p: [0.45, 0.19, 264], a: [0.8, 0.15, 86], g: 1, ok: [0.58, 0.15, 160], bad: [0.5, 0.19, 18],
      stops: [[0.45, 0.19, 264], [0.99, 0, 0], [0.8, 0.15, 86], [0.27, 0.09, 262], [0.58, 0.15, 160], [0.5, 0.19, 18]] },
    { id: 'charcoal-noir', name: 'Charcoal Noir', p: [0.3, 0.008, 260], a: [0.52, 0.2, 24], g: 0,
      stops: [[0.17, 0, 0], [0.32, 0.006, 260], [0.6, 0.006, 260], [0.8, 0.005, 260], [0.52, 0.2, 24]] },
    { id: 'pride', name: 'Pride', p: [0.55, 0.2, 340], a: [0.74, 0.1, 225], g: 0.8,
      stops: [[0.6, 0.22, 27], [0.75, 0.17, 60], [0.9, 0.17, 100], [0.62, 0.17, 145], [0.5, 0.18, 255], [0.45, 0.2, 305], [0.8, 0.09, 225], [0.82, 0.08, 350], [0.99, 0, 0]] },
    { id: 'halloween', name: 'Halloween', p: [0.66, 0.18, 50], a: [0.38, 0.14, 305], g: 0.6,
      stops: [[0.16, 0.01, 50], [0.38, 0.06, 50], [0.66, 0.18, 50], [0.38, 0.14, 305], [0.36, 0.11, 15]] },
    { id: 'christmas', name: 'Christmas', p: [0.45, 0.12, 155], a: [0.54, 0.2, 27], g: 0.6,
      stops: [[0.45, 0.12, 155], [0.54, 0.2, 27], [0.99, 0, 0], [0.8, 0.14, 88]] },
    { id: 'patriotic', name: 'Patriotic', p: [0.45, 0.17, 262], a: [0.54, 0.21, 25], g: 0.6,
      stops: [[0.54, 0.21, 25], [0.99, 0, 0], [0.5, 0.17, 262], [0.28, 0.09, 262]] },
    { id: 'lavender-spring', name: 'Lavender Spring', p: [0.6, 0.13, 300], a: [0.78, 0.1, 160], g: 1.2,
      stops: [[0.88, 0.05, 300], [0.86, 0.06, 350], [0.88, 0.07, 160], [0.93, 0.08, 95], [0.86, 0.06, 230]] }
  ];
  function chipCss(s) { return css(col(s.L, s.C, s.H)); }
  function paletteCss(p) {
    return 'linear-gradient(135deg, ' + p.stops.map(function (s) { return css(col(s[0], s[1], s[2])); }).join(', ') + ')';
  }

  // Everything a system's material needs, from the four axes.
  function context(SYS, st, mode) {
    var P = null;
    if (st.palette) PALETTES.forEach(function (p) { if (p.id === st.palette) P = p; });
    var off = { analogous: SYS.analog, split: 150, complement: 180 }[st.mix] || SYS.analog;
    var cf = P ? 1 : (st.chroma || 1);
    var H = P ? P.p[2] : st.hue;
    var x = {
      mode: mode, dark: mode === 'dark' || mode === 'hybrid', P: P, H: H,
      AH: P ? P.a[2] : wrap(st.hue + off), off: off,
      cf: cf, gcf: P ? P.g : Math.min(cf, 1.4),
      pc: P ? Math.max(P.p[1], 0.005) : STD * SYS.chroma * cf,
      ac: P ? Math.max(P.a[1], 0.005) : STD * SYS.chroma * cf,
      pL0: P ? P.p[0] : null, aL0: P ? P.a[0] : null,
      T: st.contrast === 'AAA' ? { text: 7, large: 4.5 } : { text: 4.5, large: 3 },
      okH: P && P.ok ? P.ok : null, badH: P && P.bad ? P.bad : null
    };
    return x;
  }

  // Shared roles. g = {bg, s1, s2, s3, tg (text grounds), eg (edge grounds), pL, aL, inkC}
  function roles(x, g) {
    var v = {}, H = x.H, d = x.dark, T = x.T;
    var tg = g.tg || [g.bg, g.s1, g.s2, g.s3];
    var eg = g.eg || [g.bg, g.s1, g.s2, g.s3];
    var inkC = g.inkC == null ? 0.04 : g.inkC;
    var W = col(1, 0, 0);
    var inkLight = col(0.985, 0.006, H), inkDark = col(0.22, Math.min(inkC + 0.01, 0.06), H);
    v.bg = g.bg; v['surface-1'] = g.s1; v['surface-2'] = g.s2; v['surface-3'] = g.s3;
    var text = fit(d ? 0.97 : 0.25, d ? 0.01 : inkC, H, tg, T.text);
    var muted = fit(d ? 0.8 : 0.5, d ? 0.015 : inkC * 0.8, H, tg, T.text);
    var t2 = fit((text.L + muted.L) / 2, d ? 0.012 : inkC * 0.9, H, tg, T.text);
    v.text = text; v['text-2'] = t2; v['text-muted'] = muted;
    v['border-strong'] = fit(d ? 0.66 : 0.6, 0.03 * x.gcf + 0.01, H, eg, T.large);
    var pL = x.pL0 != null ? (d ? Math.max(x.pL0, g.pL) : Math.min(x.pL0, g.pL + 0.06)) : g.pL;
    var pr = fill(pL, x.pc, H, T.text, inkLight, inkDark);
    v.primary = pr.fill; v['on-primary'] = pr.on;
    var hv = fill(pr.fill.L + (pr.on === inkLight ? -0.05 : 0.05), x.pc, H, T.text, pr.on, pr.on);
    v['primary-hover'] = hv.fill;
    v['primary-strong'] = fit(pr.fill.L + (d ? 0.08 : -0.08), x.pc, H, tg, T.text);
    v['primary-soft'] = col(d ? g.softL || 0.3 : 0.92, Math.min(x.pc * 0.35, 0.07), H);
    v['on-primary-soft'] = fit(v['primary-strong'].L, x.pc, H, [v['primary-soft']], T.text);
    var aL = x.aL0 != null ? x.aL0 : g.aL;
    var ac = fill(aL, x.ac, x.AH, T.text, inkLight, inkDark);
    v.accent = ac.fill; v['on-accent'] = ac.on;
    var sem = { success: [145, 0.56, 0.14], warning: [75, 0.8, 0.15], danger: [27, 0.56, 0.19] };
    Object.keys(sem).forEach(function (k) {
      var s = sem[k], h = lean(s[0], H), L0 = s[1], C0 = s[2];
      if (k === 'success' && x.okH) { h = x.okH[2]; C0 = x.okH[1]; }
      if (k === 'danger' && x.badH) { h = x.badH[2]; C0 = x.badH[1]; }
      if (d && k !== 'warning') L0 += 0.12;
      var f = fill(L0, C0, h, T.text, inkLight, inkDark);
      v[k] = f.fill; v['on-' + k] = f.on;
      v[k + '-soft'] = col(d ? (g.softL || 0.3) : 0.93, 0.05, h);
      v[k + '-ink'] = fit(d ? 0.84 : 0.45, C0 * 0.8, h, [v[k + '-soft']].concat(tg), T.text);
    });
    v.focus = fit(d ? 0.8 : 0.5, Math.max(x.pc, 0.12), H, eg.concat([v['primary-soft']]), Math.max(3, T.large));
    var wc = whiteCeil(x.pc * 1.1, H, T.text);
    var s1L = Math.min(wc, pr.fill.L + 0.06);
    v['seg-bright'] = col(s1L, x.pc * 1.1, H);
    v['seg-mid'] = col(Math.min(s1L - 0.05, wc), x.pc, H);
    v['seg-deep'] = col(Math.min(s1L - 0.05, wc) - 0.1, x.pc, H);
    v['on-seg'] = W;
    return v;
  }

  function toVars(v) {
    var o = {};
    Object.keys(v).forEach(function (k) { o[k] = typeof v[k] === 'string' ? v[k] : css(v[k]); });
    return o;
  }

  function createEngine(SYS) {
    var KEY = 'prism-family/' + SYS.id;
    var DEF = { mode: 'system', mix: 'analogous', hue: 263, contrast: 'AA', chroma: 1, swatch: 'royal-default', palette: null };
    var state = Object.assign({}, DEF), subs = [], mq = null;
    function hasWin() { return typeof window !== 'undefined' && typeof document !== 'undefined'; }
    function resolve(m) {
      if (m === 'system') {
        var dark = false;
        try { dark = hasWin() && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { }
        return dark ? 'dark' : 'light';
      }
      return SYS.modes.indexOf(m) >= 0 ? m : 'light';
    }
    function normalize(s) {
      var o = Object.assign({}, DEF, s || {});
      if (['system'].concat(SYS.modes).indexOf(o.mode) < 0) o.mode = DEF.mode;
      if (['analogous', 'split', 'complement'].indexOf(o.mix) < 0) o.mix = DEF.mix;
      if (['AA', 'AAA'].indexOf(o.contrast) < 0) o.contrast = DEF.contrast;
      o.hue = Math.round(clamp(Number(o.hue) || 0, 0, 360));
      o.chroma = clamp(Number(o.chroma) || 1, 0.2, 2);
      return o;
    }
    function compute(s, mode) {
      s = normalize(s); var m = mode || resolve(s.mode);
      var x = context(SYS, s, m);
      return toVars(SYS.build(x, api));
    }
    function apply(s, opts) {
      state = normalize(s);
      if (!hasWin()) return state;
      var m = resolve(state.mode), vars = compute(state, m), r = document.documentElement;
      Object.keys(vars).forEach(function (k) { r.style.setProperty('--' + k, vars[k]); });
      r.setAttribute('data-theme', m);
      r.setAttribute('data-prism-mode', state.mode);
      if (state.palette) r.setAttribute('data-prism-palette', state.palette); else r.removeAttribute('data-prism-palette');
      if (!opts || opts.save !== false) { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { } }
      subs.forEach(function (f) { try { f(state); } catch (e) { } });
      watch();
      return state;
    }
    function watch() {
      if (mq || !hasWin() || !window.matchMedia) return;
      try {
        mq = window.matchMedia('(prefers-color-scheme: dark)');
        var h = function () { if (state.mode === 'system') apply(state, { save: false }); };
        if (mq.addEventListener) mq.addEventListener('change', h); else if (mq.addListener) mq.addListener(h);
      } catch (e) { }
    }
    function load() { try { var t = localStorage.getItem(KEY); if (t) return normalize(JSON.parse(t)); } catch (e) { } return null; }
    var api = {
      col: col, fit: fit, fill: fill, over: over, ratio: ratio, minRatio: minRatio, css: css, roles: roles, lean: lean, wrap: wrap, whiteCeil: whiteCeil,
      system: { id: SYS.id, name: SYS.name, subtitle: SYS.subtitle, modes: SYS.modes.slice() },
      defaults: Object.assign({}, DEF),
      swatches: SWATCHES.map(function (s) { return Object.assign({ css: chipCss(s) }, s); }),
      palettes: PALETTES.map(function (p) { return { id: p.id, name: p.name, css: paletteCss(p) }; }),
      getState: function () { return Object.assign({}, state); },
      compute: compute, apply: apply, resolve: resolve,
      set: function (patch) { return apply(Object.assign({}, state, patch)); },
      reset: function () { return apply(Object.assign({}, DEF)); },
      restore: function () { return apply(load() || state, { save: false }); },
      subscribe: function (f) { subs.push(f); return function () { subs = subs.filter(function (g) { return g !== f; }); }; },
      storageKey: KEY
    };
    return api;
  }
  return { MISSES: MISSES, createEngine: createEngine, col: col, css: css, ratio: ratio, over: over, STD: STD };
})();

var SYS = {id:"hyperreal-3d",name:"Hyperreal 3D",subtitle:"Hyperreal 3D",analog:30,chroma:1.1,modes:["light","dark","hybrid"],build:function (x, E) {
    var c = E.col, s = E.css, m = x.mode, H = x.H, k = x.gcf;
    var F = { light: [0.985, 0.97, 0.95], dark: [0.25, 0.27, 0.2], hybrid: [0.43, 0.44, 0.38] }[m];
    var fC = x.dark ? 0.02 : 0.008;
    var wall = { light: [0.94, 0.78, 0.83, 0.79, 0.99], dark: [0.3, 0.12, 0.16, 0.13, 0.42], hybrid: [0.52, 0.34, 0.38, 0.35, 0.64] }[m];
    var wC = (x.dark ? 0.04 : 0.035) * k;
    var g = { bg: c((wall[0] + wall[1]) / 2, wC, H), s1: c(F[0], fC, H), s2: c(F[1], fC, H), s3: c(F[2], fC + 0.004, H),
      pL: { light: 0.52, dark: 0.74, hybrid: 0.8 }[m], aL: { light: 0.62, dark: 0.8, hybrid: 0.84 }[m], inkC: 0.04 };
    g.tg = [g.s1, g.s2, g.s3]; g.eg = [g.s1, g.s2, g.s3];
    var v = E.roles(x, g);
    var W = c(1, 0, 0), K = c(0, 0, 0);
    var bev = { light: [0.6, 0.18], dark: [0.35, 0.4], hybrid: [0.45, 0.32] }[m];
    var bevel = 'inset 0 1px 0 ' + s(W, bev[0]) + ', inset 0 -1px 0 ' + s(K, bev[1]);
    var sc = c(x.dark ? 0.04 : 0.2, 0.04 * k, H);
    var stack = function (f) {
      return [[1, 2, 2, 0.35], [3, 6, 6, 0.3], [8, 16, 16, 0.25], [20, 40, 40, 0.2]].map(function (q) {
        return Math.round(q[0] * f) + 'px ' + Math.round(q[1] * f) + 'px ' + Math.round(q[2] * f) + 'px ' + s(sc, q[3]);
      }).join(', ');
    };
    v.border = s(c(x.dark ? 0.5 : 0.7, 0.02, H));
    v['panel-fill'] = g.s1; v['card-fill'] = g.s1; v['control-fill'] = g.s2; v['titlebar-fill'] = g.s1;
    v['panel-edge'] = v.border; v['card-edge'] = v.border; v['control-edge'] = v.border; v['titlebar-edge'] = v.border;
    var hl = s(W, bev[0]);
    v['panel-highlight'] = hl; v['card-highlight'] = hl; v['control-highlight'] = hl; v['titlebar-highlight'] = s(W, x.dark ? 0.16 : 0.85);
    v.highlight = hl; v.shade = s(K, bev[1]);
    v.bevel = bevel;
    v['side-light'] = c(x.dark ? 0.72 : 0.5, 0.03 * k, H);
    v['side-dark'] = c(x.dark ? 0.06 : 0.16, 0.03 * k, H);
    v['env-1'] = c(wall[0], wC * 0.8, H); v['env-2'] = c(wall[1], wC * 1.2, H);
    v['env-3'] = c(wall[2], wC, H); v['env-4'] = c(wall[3], wC, H);
    v['env-5'] = s(c(wall[4], 0.01, H), x.dark ? 0.55 : 0.85);
    v['panel-shadow'] = stack(1);
    v['overlay-shadow'] = stack(1.3);
    v['section-shadow'] = stack(0.85);
    v['card-shadow'] = stack(0.75);
    v['titlebar-shadow'] = stack(1.15);
    v['control-shadow'] = stack(0.5);
    v['control-shadow-hover'] = stack(0.65);
    v['control-shadow-pressed'] = stack(0.2);
    v['control-shadow-selected'] = stack(0.15);
    v['field-shadow'] = 'inset 1px 2px 3px ' + s(sc, 0.25);
    return v;
  }};
var ENGINE = PrismCore.createEngine(SYS);
var P = "hyp";
/* Components. P is this system's class prefix; ENGINE is this system's palette engine. */
var React = window.React, h = React.createElement;
var useState = React.useState, useEffect = React.useEffect, useRef = React.useRef, useId = React.useId || function () { var r = useRef('x' + Math.random().toString(36).slice(2, 8)); return r.current; };
function cx() { return Array.prototype.slice.call(arguments).filter(Boolean).join(' '); }
function st(state) { return state ? 'is-' + state : null; }
function k(n) { return P + '-' + n; }

function Button(props) {
  var variant = props.variant || 'secondary', o = Object.assign({}, props);
  ['variant', 'state', 'selected', 'className', 'size'].forEach(function (n) { delete o[n]; });
  return h('button', Object.assign({ type: 'button' }, o, {
    className: cx(k('btn'), k('btn--' + variant), props.size === 'sm' && k('btn--sm'), k('m-control'), k('label'), st(props.state), props.selected && 'is-selected', props.className),
    'aria-pressed': props.selected == null ? o['aria-pressed'] : !!props.selected
  }), props.children);
}

function Field(props) {
  var id = useId(), hintId = id + '-h';
  var c = React.Children.only(props.children);
  return h('div', { className: cx(k('field'), props.className) },
    h('label', { className: cx(k('field-label'), k('label')), htmlFor: id }, props.label),
    h('div', { className: cx(k('m-field'), k('field-box'), props.multiline && k('field-box--multi'), st(props.state), props.invalid && 'is-invalid', props.disabled && 'is-disabled') },
      React.cloneElement(c, { id: id, 'aria-describedby': props.hint ? hintId : undefined, 'aria-invalid': props.invalid || undefined, disabled: props.disabled }),
      props.suffix || null),
    props.hint ? h('p', { id: hintId, className: cx(k('field-hint'), k('small'), props.invalid && 'is-invalid') }, props.hint) : null);
}
function strip(p, names) { var o = Object.assign({}, p); names.forEach(function (n) { delete o[n]; }); return o; }
var FIELD = ['label', 'hint', 'invalid', 'state', 'className', 'options'];
function TextInput(props) {
  return h(Field, props, h('input', Object.assign({ type: 'text' }, strip(props, FIELD), { className: cx(k('input'), k('body')) })));
}
function Textarea(props) {
  return h(Field, Object.assign({}, props, { multiline: true }), h('textarea', Object.assign({ rows: 4 }, strip(props, FIELD), { className: cx(k('input'), k('textarea'), k('body')) })));
}
function Select(props) {
  var caret = h('svg', { className: k('caret'), viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': true }, h('path', { d: 'M4 6l4 4 4-4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }));
  return h(Field, Object.assign({}, props, { suffix: caret }), h('select', Object.assign({}, strip(props, FIELD), { className: cx(k('input'), k('select'), k('body')) }),
    (props.options || []).map(function (o) { o = typeof o === 'string' ? { value: o, label: o } : o; return h('option', { key: o.value, value: o.value }, o.label); })));
}

function Choice(type, props) {
  var o = strip(props, ['label', 'state', 'className', 'hint']);
  var mark = type === 'checkbox'
    ? h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, className: k('tick') }, h('path', { d: 'M3.5 8.5l3 3 6-7', fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    : h('span', { className: k('dot') });
  return h('label', { className: cx(k('choice'), k('choice--' + type), st(props.state), props.disabled && 'is-disabled', props.className) },
    h('input', Object.assign({ type: type }, o, { className: k('sr') })),
    h('span', { className: cx(k('choice-box'), k('m-field')), 'aria-hidden': true }, mark),
    h('span', { className: cx(k('choice-label'), k('body')) }, props.label));
}
function Checkbox(props) { return Choice('checkbox', props); }
function Radio(props) { return Choice('radio', props); }

function Switch(props) {
  var ctl = props.checked != null, s = useState(!!props.defaultChecked), on = ctl ? props.checked : s[0];
  return h('button', {
    type: 'button', role: 'switch', 'aria-checked': on, disabled: props.disabled,
    className: cx(k('switch'), st(props.state), on && 'is-on', props.className),
    onClick: function () { if (!ctl) s[1](!on); props.onChange && props.onChange(!on); }
  }, h('span', { className: cx(k('switch-track'), k('m-field')), 'aria-hidden': true }, h('span', { className: cx(k('switch-thumb'), k('m-control')) })),
    h('span', { className: cx(k('choice-label'), k('body')) }, props.label));
}

function Slider(props) {
  var min = props.min == null ? 0 : props.min, max = props.max == null ? 100 : props.max;
  var ctl = props.value != null, s = useState(props.defaultValue == null ? (min + max) / 2 : props.defaultValue), v = ctl ? props.value : s[0];
  var id = useId(), pct = ((v - min) / (max - min)) * 100;
  return h('div', { className: cx(k('field'), k('slider'), st(props.state), props.disabled && 'is-disabled', props.className) },
    h('div', { className: k('slider-head') },
      h('label', { htmlFor: id, className: cx(k('field-label'), k('label')) }, props.label),
      h('output', { htmlFor: id, className: cx(k('readout'), k('mono')) }, (props.format || String)(v))),
    h('input', {
      id: id, type: 'range', min: min, max: max, step: props.step || 1, value: v, disabled: props.disabled,
      className: cx(k('range'), st(props.state)), style: { '--pct': pct + '%' },
      onChange: function (e) { var n = Number(e.target.value); if (!ctl) s[1](n); props.onChange && props.onChange(n); }
    }));
}

function roving(e, count, idx, go) {
  var n = null;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = (idx + 1) % count;
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = (idx - 1 + count) % count;
  else if (e.key === 'Home') n = 0; else if (e.key === 'End') n = count - 1;
  if (n != null) { e.preventDefault(); go(n); var b = e.currentTarget.parentNode.children[n]; b && b.focus(); }
}
function SegmentedControl(props) {
  var opts = (props.options || []).map(function (o) { return typeof o === 'string' ? { value: o, label: o } : o; });
  var ctl = props.value != null, s = useState(props.defaultValue != null ? props.defaultValue : (opts[0] || {}).value), v = ctl ? props.value : s[0];
  var set = function (val) { if (!ctl) s[1](val); props.onChange && props.onChange(val); };
  var idx = Math.max(0, opts.findIndex(function (o) { return o.value === v; }));
  return h('div', { role: 'radiogroup', 'aria-label': props.label, 'aria-disabled': props.disabled || undefined, className: cx(k('seg'), k('m-field'), props.className) },
    opts.map(function (o, i) {
      var on = o.value === v;
      return h('button', {
        key: o.value, type: 'button', role: 'radio', 'aria-checked': on, tabIndex: on ? 0 : -1, disabled: props.disabled || o.disabled,
        className: cx(k('seg-item'), k('label'), on && 'is-selected', props.state && props.stateIndex === i && st(props.state)),
        onClick: function () { set(o.value); },
        onKeyDown: function (e) { roving(e, opts.length, idx, function (n) { set(opts[n].value); }); }
      }, o.label);
    }));
}

function Tabs(props) {
  var tabs = props.tabs || [], base = useId();
  var s = useState(props.defaultTab || (tabs[0] || {}).id), cur = props.value || s[0];
  var set = function (id) { s[1](id); props.onChange && props.onChange(id); };
  var idx = Math.max(0, tabs.findIndex(function (t) { return t.id === cur; }));
  var active = tabs[idx] || {};
  return h('div', { className: cx(k('tabs'), props.className) },
    h('div', { role: 'tablist', 'aria-label': props.label, className: cx(k('tablist'), k('m-field')) },
      tabs.map(function (t, i) {
        var on = t.id === cur;
        return h('button', {
          key: t.id, id: base + '-t-' + t.id, type: 'button', role: 'tab', 'aria-selected': on, 'aria-controls': base + '-p-' + t.id, tabIndex: on ? 0 : -1,
          disabled: t.disabled, className: cx(k('tab'), k('label'), on && 'is-selected', props.state && props.stateIndex === i && st(props.state)),
          onClick: function () { set(t.id); },
          onKeyDown: function (e) { roving(e, tabs.length, idx, function (n) { set(tabs[n].id); }); }
        }, t.label);
      })),
    h('div', { role: 'tabpanel', id: base + '-p-' + active.id, 'aria-labelledby': base + '-t-' + active.id, tabIndex: 0, className: cx(k('tabpanel'), k('body')) }, active.content));
}

function Card(props) {
  var o = strip(props, ['title', 'footer', 'selected', 'interactive', 'state', 'className', 'eyebrow', 'children']);
  return h('article', Object.assign({}, o, {
    className: cx(k('card'), k('m-card'), props.interactive && 'is-interactive', props.selected && 'is-selected', st(props.state), props.className),
    tabIndex: props.interactive ? 0 : undefined, 'aria-current': props.selected ? 'true' : undefined
  }),
    props.eyebrow ? h('p', { className: cx(k('card-eyebrow'), k('small')) }, props.eyebrow) : null,
    props.title ? h('h3', { className: cx(k('card-title'), k('title-3')) }, props.title) : null,
    h('div', { className: cx(k('card-body'), k('body')) }, props.children),
    props.footer ? h('div', { className: k('card-footer') }, props.footer) : null);
}

function Panel(props) {
  var id = useId();
  return h('section', { className: cx(k('panel'), k('m-panel'), props.className), 'aria-labelledby': props.title ? id : undefined, style: props.style },
    props.title ? h('header', { className: cx(k('titlebar'), k('m-titlebar')) },
      h('h2', { id: id, className: cx(k('titlebar-title'), k('title-3')) }, props.title),
      props.actions ? h('div', { className: k('titlebar-actions') }, props.actions) : null) : null,
    h('div', { className: k('panel-body') }, props.children));
}

function Section(props) {
  var id = useId();
  return h('section', { className: cx(k('section'), k('m-section'), props.nested && 'is-nested', props.className), 'aria-labelledby': props.title ? id : undefined },
    props.title ? h('h3', { id: id, className: cx(k('section-title'), k('title-3')) }, props.title) : null,
    props.description ? h('p', { className: cx(k('section-desc'), k('body')) }, props.description) : null,
    props.children);
}

function NavBar(props) {
  return h('nav', { className: cx(k('nav'), k('m-panel'), props.className), 'aria-label': props.label || 'Main' },
    h('span', { className: cx(k('nav-brand'), k('title-3')) }, props.brand),
    h('ul', { className: k('nav-list') }, (props.items || []).map(function (it, i) {
      return h('li', { key: i }, h('a', {
        href: it.href || '#', 'aria-current': it.current ? 'page' : undefined, onClick: it.onClick,
        className: cx(k('nav-link'), k('label'), it.current && 'is-selected', it.state && st(it.state))
      }, it.label));
    })),
    props.actions ? h('div', { className: k('nav-actions') }, props.actions) : null);
}

function List(props) { return h('div', { role: 'list', 'aria-label': props.label, className: cx(k('list'), props.className) }, props.children); }
function ListRow(props) {
  var inner = [
    props.leading ? h('span', { key: 'l', className: k('row-lead'), 'aria-hidden': true }, props.leading) : null,
    h('span', { key: 'm', className: k('row-main') }, h('span', { className: cx(k('row-title'), k('body')) }, props.title), props.meta ? h('span', { className: cx(k('row-meta'), k('small')) }, props.meta) : null),
    props.trailing ? h('span', { key: 't', className: k('row-trail') }, props.trailing) : null
  ];
  var cls = cx(k('row'), k('m-control'), props.selected && 'is-selected', st(props.state), props.disabled && 'is-disabled');
  if (props.onClick || props.interactive) return h('div', { role: 'listitem' }, h('button', { type: 'button', className: cls, onClick: props.onClick, disabled: props.disabled, 'aria-current': props.selected ? 'true' : undefined }, inner));
  return h('div', { role: 'listitem', className: cls }, inner);
}

function Badge(props) {
  return h('span', { className: cx(k('badge'), k('badge--' + (props.tone || 'neutral')), k('small'), props.className) }, props.children);
}

function Tooltip(props) {
  var id = useId(), s = useState(false), open = props.open != null ? props.open : s[0];
  var child = React.Children.only(props.children);
  return h('span', {
    className: cx(k('tip-wrap'), props.className),
    onMouseEnter: function () { s[1](true); }, onMouseLeave: function () { s[1](false); },
    onFocus: function () { s[1](true); }, onBlur: function () { s[1](false); },
    onKeyDown: function (e) { if (e.key === 'Escape') s[1](false); }
  }, React.cloneElement(child, { 'aria-describedby': id }),
    h('span', { role: 'tooltip', id: id, className: cx(k('tip'), k('m-overlay'), k('small'), open && 'is-open', props.placement === 'bottom' && 'is-bottom') }, props.content));
}

function focusables(el) { return Array.prototype.slice.call(el.querySelectorAll('button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')); }
function Dialog(props) {
  var ref = useRef(null), id = useId(), back = useRef(null);
  useEffect(function () {
    if (!props.open) return;
    back.current = document.activeElement;
    var el = ref.current; if (!el) return;
    var f = focusables(el); if (!props.noAutoFocus) (f[0] || el).focus({ preventScroll: true });
    function key(e) {
      if (e.key === 'Escape') { e.stopPropagation(); props.onClose && props.onClose(); }
      if (e.key === 'Tab') { var list = focusables(el); if (!list.length) return; var a = list[0], z = list[list.length - 1];
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); } }
    }
    el.addEventListener('keydown', key);
    return function () { el.removeEventListener('keydown', key); if (back.current && back.current.focus && !props.noAutoFocus) back.current.focus(); };
  }, [props.open]);
  if (!props.open) return null;
  return h('div', { className: cx(k('scrim'), props.contained && 'is-contained'), onMouseDown: function (e) { if (e.target === e.currentTarget && props.onClose) props.onClose(); } },
    h('div', { ref: ref, role: 'dialog', 'aria-modal': true, 'aria-labelledby': id, tabIndex: -1, className: cx(k('dialog'), k('m-overlay')) },
      h('header', { className: cx(k('titlebar'), k('m-titlebar')) }, h('h2', { id: id, className: cx(k('titlebar-title'), k('title-3')) }, props.title)),
      h('div', { className: cx(k('dialog-body'), k('body')) }, props.children),
      props.actions ? h('div', { className: k('dialog-actions') }, props.actions) : null));
}

function Toast(props) {
  var tone = props.tone || 'neutral';
  return h('div', { role: tone === 'danger' ? 'alert' : 'status', className: cx(k('toast'), k('toast--' + tone), k('m-overlay'), props.className) },
    h('span', { className: k('toast-mark'), 'aria-hidden': true }),
    h('div', { className: k('toast-text') }, props.title ? h('p', { className: cx(k('toast-title'), k('label')) }, props.title) : null,
      props.children ? h('p', { className: cx(k('toast-msg'), k('small')) }, props.children) : null),
    props.onClose ? h(Button, { variant: 'ghost', size: 'sm', onClick: props.onClose }, props.closeLabel || 'Dismiss') : null);
}

function Table(props) {
  var cols = props.columns || [];
  return h('div', { className: cx(k('table-wrap'), k('m-card'), props.className) },
    h('div', { className: k('table-scroll'), tabIndex: 0, role: 'region', 'aria-label': props.label || props.caption || 'Table' },
      h('table', { className: cx(k('table'), k('body')) },
        props.caption ? h('caption', { className: cx(k('table-caption'), k('label')) }, props.caption) : null,
        h('thead', null, h('tr', null, cols.map(function (c) { return h('th', { key: c.key, scope: 'col', className: cx(k('label'), c.align === 'end' && 'is-end') }, c.label); }))),
        h('tbody', null, (props.rows || []).map(function (r, i) {
          var sel = props.selectedRow === i;
          return h('tr', { key: r.id || i, className: cx(sel && 'is-selected', props.hoverRow === i && 'is-hover'), 'aria-selected': props.selectable ? sel : undefined },
            cols.map(function (c) { return h('td', { key: c.key, className: c.align === 'end' ? cx('is-end', k('mono')) : null }, c.render ? c.render(r) : r[c.key]); }));
        })))));
}

/* The Prism control panel: fixed structure, this system's material. */
function PrismGlyph() {
  return h('svg', { viewBox: '0 0 24 24', width: 22, height: 22, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinejoin: 'round', strokeLinecap: 'round' },
    h('path', { d: 'M12 3.5 21 19.5H3Z' }), h('path', { d: 'M9.2 13.2h5.6' }), h('path', { d: 'M7.6 16.4h8.8', opacity: 0.45 }));
}
var MODE_LABEL = { light: 'Light', dark: 'Dark', hybrid: 'Hybrid', system: 'System', neo: 'Neo' };
function PrismPanel(props) {
  var E = ENGINE;
  var s0 = useState(E.getState()), state = s0[0], setState = s0[1];
  var o0 = useState(!!props.defaultOpen), open = o0[0], setOpen = o0[1];
  var hv = useState(state.hue), hueDraft = hv[0], setHueDraft = hv[1];
  var tip = useState(null), tipId = tip[0], setTip = tip[1];
  var trig = useRef(null), panel = useRef(null), hueRef = useRef(null), uid = useId();
  useEffect(function () { return E.subscribe(function (s) { setState(s); setHueDraft(s.hue); }); }, []);
  useEffect(function () {
    var el = hueRef.current; if (!el) return;
    function commit() { E.set({ hue: Number(el.value), swatch: null }); }
    el.addEventListener('change', commit);
    return function () { el.removeEventListener('change', commit); };
  }, []);
  useEffect(function () {
    if (!open) return;
    function down(e) { if (panel.current && !panel.current.contains(e.target) && trig.current && !trig.current.contains(e.target)) setOpen(false); }
    function key(e) { if (e.key === 'Escape') { setOpen(false); trig.current && trig.current.focus(); } }
    document.addEventListener('pointerdown', down); document.addEventListener('keydown', key);
    if (!props.defaultOpen) { var f = panel.current && panel.current.querySelector('[role=radio][aria-checked=true]'); f && f.focus({ preventScroll: true }); }
    return function () { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [open]);
  var locked = !!state.palette;
  function seg(label, value, opts, onPick, disabled) {
    return h(SegmentedControl, { label: label, value: value, options: opts, onChange: onPick, disabled: disabled, className: k('prism-seg') });
  }
  function sect(id, label, body, extra, dim) {
    return h('div', { className: cx(k('prism-sect'), dim && 'is-dim'), 'aria-disabled': dim || undefined },
      h('div', { className: k('prism-sect-head') }, h('span', { id: uid + id, className: cx(k('prism-label'), k('small')) }, label), extra || null), body);
  }
  function chip(item, isPal) {
    var on = isPal ? state.palette === item.id : (!state.palette && state.swatch === item.id);
    return h('span', { key: item.id, className: k('chip-wrap') },
      h('button', {
        type: 'button', className: cx(k('chip'), on && 'is-selected'), style: { background: item.css }, 'aria-label': item.name, 'aria-pressed': on,
        onMouseEnter: function () { setTip(item.id); }, onMouseLeave: function () { setTip(null); }, onFocus: function () { setTip(item.id); }, onBlur: function () { setTip(null); },
        onClick: function () { if (isPal) E.set({ palette: item.id, swatch: null }); else E.set({ hue: item.H, chroma: item.C / 0.18, swatch: item.id, palette: null }); }
      }),
      h('span', { className: cx(k('tip'), k('m-overlay'), k('small'), tipId === item.id && 'is-open'), 'aria-hidden': true }, item.name));
  }
  var modes = ['light', 'dark', 'hybrid', 'system'].concat(E.system.modes.indexOf('neo') >= 0 ? ['neo'] : []);
  return h('div', { className: cx(k('prism'), props.className) },
    h('button', {
      ref: trig, type: 'button', className: cx(k('prism-trigger'), k('m-control')), 'aria-label': 'Open Prism control panel', 'aria-expanded': open, 'aria-controls': uid + 'panel',
      onClick: function () { setOpen(!open); }
    }, h(PrismGlyph)),
    h('div', { ref: panel, id: uid + 'panel', role: 'dialog', 'aria-label': 'Prism control panel', className: cx(k('prism-panel'), k('m-overlay'), open && 'is-open') },
      h('div', { className: k('prism-scroll') },
        h('div', { className: k('prism-head') }, h('span', { className: cx(k('prism-title'), k('title-3')) }, 'Prism'), h('span', { className: cx(k('prism-sub'), k('small')) }, E.system.subtitle)),
        sect('m', 'Mode', seg('Mode', state.mode, modes.map(function (m) { return { value: m, label: MODE_LABEL[m] }; }), function (v) { E.set({ mode: v }); })),
        sect('x', 'Mixing model', seg('Mixing model', state.mix, [{ value: 'analogous', label: 'Analogous' }, { value: 'split', label: 'Split-comp' }, { value: 'complement', label: 'Complement' }], function (v) { E.set({ mix: v }); }, locked), null, locked),
        sect('h', 'Hue', h('input', {
          ref: hueRef, type: 'range', min: 0, max: 360, step: 1, value: hueDraft, disabled: locked, 'aria-labelledby': uid + 'h', 'aria-valuetext': hueDraft + ' degrees',
          className: k('hue'), onChange: function (e) { setHueDraft(Number(e.target.value)); }
        }), h('output', { className: cx(k('readout'), k('mono')), 'aria-live': 'off' }, hueDraft + '°'), locked),
        sect('c', 'Contrast', seg('Contrast', state.contrast, ['AA', 'AAA'], function (v) { E.set({ contrast: v }); })),
        sect('s', 'Swatches', h('div', { className: k('chips') }, E.swatches.map(function (w) { return chip(w, false); }))),
        sect('p', 'Palettes', h('div', { className: k('chips') }, E.palettes.map(function (p) { return chip(p, true); }))),
        h('div', { className: k('prism-foot') }, h(Button, { variant: 'secondary', className: k('prism-reset'), onClick: function () { E.reset(); } }, 'Reset to defaults')))));
}

var EXPORTS = {
  Button: Button, TextInput: TextInput, Textarea: Textarea, Select: Select, Checkbox: Checkbox, Radio: Radio, Switch: Switch, Slider: Slider,
  SegmentedControl: SegmentedControl, Tabs: Tabs, Card: Card, Panel: Panel, Section: Section, NavBar: NavBar, List: List, ListRow: ListRow,
  Badge: Badge, Tooltip: Tooltip, Dialog: Dialog, Toast: Toast, Table: Table, PrismPanel: PrismPanel, engine: ENGINE
};

window.Hyperreal3D = Object.assign(window.Hyperreal3D || {}, EXPORTS);
})();
