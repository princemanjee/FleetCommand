/* @ds-bundle: {"format":4,"namespace":"Terminal","components":[]} */
/* Terminal: OKLCH palette engine and the Prism control panel. Components are CSS classes in bundle.css. */
(function () {
"use strict";
var PrismEngine = (function () {
  "use strict";
  var D2R = Math.PI / 180;

  function lin(L, C, h) {
    var a = C * Math.cos(h * D2R), b = C * Math.sin(h * D2R);
    var l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    var m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    var s_ = L - 0.0894841775 * a - 1.291485548 * b;
    var l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
    ];
  }
  function okv(v) { return v >= -0.0005 && v <= 1.0005; }
  function inGamut(L, C, h) { var r = lin(L, C, h); return okv(r[0]) && okv(r[1]) && okv(r[2]); }
  function r3(x) { return Math.round(x * 1000) / 1000; }
  function f3(x) { return Math.floor(x * 1000) / 1000; }
  function norm(h) { return ((h % 360) + 360) % 360; }
  function clampN(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }

  /* A colour: L, C, h, optional alpha. Chroma is reduced to the sRGB gamut so
     the contrast we compute is the contrast the browser paints. */
  function col(L, C, h, a) {
    L = r3(clampN(L, 0, 1));
    h = Math.round(norm(h) * 10) / 10;
    C = Math.max(0, C);
    if (!inGamut(L, C, h)) {
      var lo = 0, hi = C;
      for (var i = 0; i < 22; i++) { var m = (lo + hi) / 2; if (inGamut(L, m, h)) lo = m; else hi = m; }
      C = lo;
    }
    C = f3(C);
    var o = { L: L, C: C, h: h };
    if (a != null) o.a = a;
    return o;
  }
  function c01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function lum(c) { var r = lin(c.L, c.C, c.h); return 0.2126 * c01(r[0]) + 0.7152 * c01(r[1]) + 0.0722 * c01(r[2]); }
  function contrast(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }

  /* Move lightness (dir +1 lighter, -1 darker) until the colour holds `ratio`
     against every ground. Chroma is re-fitted at each step. */
  function fit(c, grounds, ratio, dir) {
    var x = col(c.L, c.C, c.h, c.a);
    for (var i = 0; i < 220; i++) {
      var pass = true;
      for (var j = 0; j < grounds.length; j++) { if (contrast(x, grounds[j]) < ratio) { pass = false; break; } }
      if (pass) return x;
      var nl = x.L + dir * 0.005;
      if (nl < 0 || nl > 1) break;
      x = col(nl, c.C, c.h, c.a);
    }
    return x;
  }
  function css(c) {
    if (typeof c === "string") return c;
    return "oklch(" + c.L + " " + c.C + " " + c.h + (c.a != null ? " / " + c.a : "") + ")";
  }
  function alpha(c, a) { return { L: c.L, C: c.C, h: c.h, a: a }; }
  function lean(fixed, brand) {
    var d = norm(brand - fixed + 180) - 180;
    return norm(fixed + clampN(d * 0.12, -12, 12));
  }
  var WHITE = col(1, 0, 0);

  /* Single-hue swatches: [id, name, L, C, h] */
  var SWATCHES = [
    ["royal-default", "Royal Default", 0.5, 0.18, 263],
    ["navy-blue", "Navy Blue", 0.25, 0.12, 250],
    ["plum-noir", "Plum Noir", 0.38, 0.16, 320],
    ["cyber-cyan", "Cyber Cyan", 0.72, 0.2, 195],
    ["cyber-magenta", "Cyber Magenta", 0.62, 0.3, 350],
    ["acid-lime", "Acid Lime", 0.82, 0.22, 130],
    ["hot-coral", "Hot Coral", 0.68, 0.22, 25],
    ["sage-pastel", "Sage Pastel", 0.78, 0.06, 150],
    ["desert-adobe", "Desert Adobe", 0.62, 0.08, 55],
    ["forest-moss", "Forest Moss", 0.5, 0.07, 142],
    ["purple-magenta", "Purple & Magenta", 0.45, 0.22, 320],
    ["emerald-gold", "Emerald & Gold", 0.6, 0.16, 117]
  ].map(function (s) { return { id: s[0], name: s[1], L: s[2], C: s[3], h: s[4] }; });

  /* Fixed palettes: chip colours [L, C, h], plus the brand and accent they hand the generator. */
  var PALETTES = [
    { id: "royal-gold", name: "Royal & Gold", colors: [[0.45, 0.2, 264], [0.99, 0, 0], [0.8, 0.15, 85], [0.27, 0.1, 260], [0.6, 0.15, 160], [0.5, 0.2, 15]], brand: [0.45, 0.2, 264], accent: [0.8, 0.15, 85] },
    { id: "charcoal-noir", name: "Charcoal Noir", colors: [[0.15, 0, 0], [0.3, 0.005, 260], [0.55, 0.005, 260], [0.75, 0.005, 260], [0.5, 0.2, 22]], brand: [0.5, 0.2, 22], accent: [0.75, 0.005, 260] },
    { id: "pride", name: "Pride", colors: [[0.63, 0.25, 29], [0.75, 0.18, 60], [0.9, 0.18, 100], [0.65, 0.2, 145], [0.55, 0.2, 260], [0.5, 0.22, 305], [0.8, 0.1, 230], [0.82, 0.09, 350], [0.99, 0, 0]], brand: [0.5, 0.22, 305], accent: [0.8, 0.1, 230] },
    { id: "halloween", name: "Halloween", colors: [[0.15, 0, 0], [0.4, 0.07, 50], [0.7, 0.19, 50], [0.35, 0.13, 305], [0.35, 0.12, 15]], brand: [0.7, 0.19, 50], accent: [0.35, 0.13, 305] },
    { id: "christmas", name: "Christmas", colors: [[0.45, 0.12, 150], [0.55, 0.21, 27], [0.99, 0, 0], [0.8, 0.15, 85]], brand: [0.45, 0.12, 150], accent: [0.55, 0.21, 27] },
    { id: "patriotic", name: "Patriotic", colors: [[0.55, 0.21, 27], [0.99, 0, 0], [0.5, 0.2, 264], [0.27, 0.1, 260]], brand: [0.5, 0.2, 264], accent: [0.55, 0.21, 27] },
    { id: "lavender-spring", name: "Lavender Spring", colors: [[0.85, 0.07, 300], [0.9, 0.07, 160], [0.93, 0.08, 95], [0.88, 0.06, 10], [0.88, 0.06, 230]], brand: [0.85, 0.07, 300], accent: [0.9, 0.07, 160] }
  ];
  function byId(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }

  var MIX = { analogous: 30, split: 150, complement: 180 };
  function selection(st, accentNeedsChoice) {
    var p = st.palette ? byId(PALETTES, st.palette) : null;
    if (p) return { H: p.brand[2], level: p.brand[1] / 0.18, Ha: p.accent[2], aLevel: p.accent[1] / 0.18 };
    var lv = st.chroma == null ? 1 : st.chroma;
    var useAccent = !(accentNeedsChoice && !st.mixChosen);
    return { H: st.hue, level: lv, Ha: useAccent ? norm(st.hue + (MIX[st.mixing] || 0)) : null, aLevel: lv };
  }
  function ratios(st) { return st.contrast === "AAA" ? { body: 7, edge: 4.5 } : { body: 4.5, edge: 3 }; }
  function ramp(H, c, body) {
    var bright = fit({ L: 0.62, C: Math.max(c, 0.12), h: H }, [WHITE], body, -1);
    return { bright: bright, mid: col(bright.L - 0.07, c, H), deep: col(bright.L - 0.14, c, H) };
  }

  /* ---------- Terminal: one phosphor at three brightnesses on one black ---------- */
  function terminal(st) {
    var s = selection(st, true), H = s.H, R = ratios(st);
    var cT = clampN(0.18 * s.level, 0.14, 0.22);
    var bg = col(0.10, 0.03, H), s1 = col(0.13, 0.035, H), s2 = col(0.16, 0.04, H), s3 = col(0.20, 0.045, H);
    var G = [bg, s1, s2];
    var muted = fit({ L: 0.59, C: Math.max(0.14, cT * 0.85), h: H }, G, R.body, 1);
    var text2 = fit({ L: 0.66, C: cT, h: H }, G, R.body, 1);
    if (text2.L < muted.L + 0.05) text2 = col(Math.min(0.93, muted.L + 0.05), cT, H);
    var text = fit({ L: 0.85, C: cT, h: H }, G, R.body, 1);
    if (text.L < text2.L + 0.08) text = col(Math.min(0.97, text2.L + 0.08), cT, H);
    var pStrong = col(Math.min(0.96, text.L + 0.07), cT * 0.75, H);
    var pSoft = col(0.25, cT * 0.4, H);
    var border = fit({ L: 0.5, C: cT * 0.8, h: H }, [bg, s1], R.edge, 1);
    var bStrong = fit({ L: Math.max(0.72, border.L + 0.12), C: cT, h: H }, [bg, s1], R.edge, 1);
    var accent = text;
    if (s.Ha != null) accent = fit({ L: 0.82, C: clampN(0.18 * s.aLevel, 0.14, 0.22), h: s.Ha }, G, R.body, 1);
    function sem(h) { return fit({ L: 0.8, C: 0.17, h: lean(h, H) }, G, R.body, 1); }
    var seg = ramp(H, cT, R.body);
    var colors = [
      ["background", bg], ["surface-1", s1], ["surface-2", s2], ["surface-3", s3],
      ["border", border], ["border-strong", bStrong],
      ["text", text], ["text-secondary", text2], ["text-muted", muted],
      ["primary", text], ["primary-strong", pStrong], ["primary-soft", pSoft], ["accent", accent],
      ["success", sem(145)], ["warning", sem(75)], ["danger", sem(27)],
      ["on-primary", bg], ["on-primary-strong", bg], ["on-primary-soft", text], ["on-accent", bg],
      ["on-success", bg], ["on-warning", bg], ["on-danger", bg],
      ["focus", pStrong], ["scrim", alpha(bg, 0.86)], ["shadow-ink", bg],
      ["env-line", alpha(text, 0.08)], ["env-dot", alpha(text, 0.22)],
      ["segment-bright", seg.bright], ["segment", seg.mid], ["segment-deep", seg.deep],
      ["panel-fill", alpha(bg, 0)], ["panel-edge", "{border-strong}"], ["panel-highlight", "{surface-1}"],
      ["card-fill", alpha(bg, 0)], ["card-edge", "{border}"], ["card-highlight", "{surface-1}"],
      ["control-fill", alpha(bg, 0)], ["control-edge", "{border}"], ["control-highlight", "{primary}"],
      ["titlebar-fill", "{primary}"], ["titlebar-edge", "{primary}"], ["titlebar-text", "{on-primary}"], ["titlebar-highlight", "{primary-strong}"]
    ];
    var shadows = [["panel-shadow", "none"], ["card-shadow", "none"], ["control-shadow", "none"], ["titlebar-shadow", "none"]];
    return { mode: "dark", colors: colors, shadows: shadows };
  }

  /* ---------- Neo Brutalist: ink border, hard offset, flat colour ---------- */
  function neo(st, mode) {
    var s = selection(st, false), H = s.H, R = ratios(st);
    var INK = col(0.12, 0, 0);
    var bg, s1, s2, s3, text, text2, muted, border, shadowInk, pStrong, pSoft, scrim, G;
    if (mode === "dark") {
      bg = col(0.18, 0.015, 95); s1 = col(0.225, 0.015, 95); s2 = col(0.27, 0.017, 95); s3 = col(0.31, 0.02, 95);
      G = [bg, s1, s2];
      text = col(0.96, 0.02, 95);
      text2 = fit({ L: 0.84, C: 0.02, h: 95 }, G, R.body, 1);
      muted = fit({ L: 0.74, C: 0.02, h: 95 }, G, R.body, 1);
      border = text; shadowInk = text;
      pStrong = fit({ L: 0.82, C: 0.16 * Math.max(1, s.level), h: H }, G, R.body, 1);
      pSoft = fit({ L: 0.32, C: 0.07, h: H }, [text], R.body, -1); scrim = alpha(col(0.05, 0, 0), 0.72);
    } else if (mode === "hybrid") {
      bg = col(0.40, 0.04, H); s1 = col(0.35, 0.04, H); s2 = col(0.31, 0.04, H); s3 = col(0.27, 0.04, H);
      G = [bg, s1, s2];
      text = col(0.985, 0.01, 95);
      text2 = fit({ L: 0.9, C: 0.015, h: 95 }, G, R.body, 1);
      muted = fit({ L: 0.84, C: 0.015, h: 95 }, G, R.body, 1);
      border = text; shadowInk = col(0.1, 0.01, H);
      pStrong = fit({ L: 0.9, C: 0.1, h: H }, G, R.body, 1);
      pSoft = fit({ L: 0.5, C: 0.08, h: H }, [text], R.body, -1); scrim = alpha(col(0.08, 0.01, H), 0.66);
    } else {
      bg = col(0.97, 0.026, 95); s1 = col(0.995, 0.008, 95); s2 = col(0.935, 0.03, 95); s3 = col(0.895, 0.035, 95);
      G = [bg, s1, s2];
      text = INK;
      text2 = fit({ L: 0.32, C: 0, h: 0 }, G, R.body, -1);
      muted = fit({ L: 0.44, C: 0, h: 0 }, G, R.body, -1);
      border = INK; shadowInk = INK;
      pStrong = fit({ L: 0.5, C: 0.2 * Math.max(1, s.level), h: H }, G, R.body, -1);
      pSoft = fit({ L: 0.92, C: 0.06, h: H }, [INK], R.body, 1); scrim = alpha(INK, 0.55);
    }
    function fill(h, lv) {
      var t = clampN(0.26 * lv, 0.18, 0.32), best = null;
      for (var L = 0.85; L >= 0.675; L -= 0.01) {
        var c = col(L, t, h);
        if (c.C >= 0.18) return fit(c, [INK], R.body, 1);
        if (!best || c.C > best.C) best = c;
      }
      return fit(best, [INK], R.body, 1);
    }
    var primary = fill(H, s.level);
    var accent = s.Ha != null ? fill(s.Ha, s.aLevel) : primary;
    var onPS = contrast(WHITE, pStrong) >= contrast(INK, pStrong) ? WHITE : INK;
    var seg = ramp(H, clampN(0.2 * s.level, 0.12, 0.26), R.body);
    var colors = [
      ["background", bg], ["surface-1", s1], ["surface-2", s2], ["surface-3", s3],
      ["border", border], ["border-strong", border],
      ["text", text], ["text-secondary", text2], ["text-muted", muted],
      ["primary", primary], ["primary-strong", pStrong], ["primary-soft", pSoft], ["accent", accent],
      ["success", fill(lean(145, H), 0.8)], ["warning", fill(lean(75, H), 0.8)], ["danger", fill(lean(27, H), 0.8)],
      ["on-primary", INK], ["on-primary-strong", onPS], ["on-primary-soft", text], ["on-accent", INK],
      ["on-success", INK], ["on-warning", INK], ["on-danger", INK],
      ["focus", pStrong], ["scrim", scrim], ["shadow-ink", shadowInk],
      ["env-line", alpha(border, 0.3)], ["env-major", alpha(border, 0.5)],
      ["segment-bright", seg.bright], ["segment", seg.mid], ["segment-deep", seg.deep],
      ["panel-fill", "{surface-1}"], ["panel-edge", "{border}"], ["panel-highlight", "{primary-soft}"],
      ["card-fill", "{primary}"], ["card-edge", "{border}"], ["card-highlight", "{accent}"],
      ["control-fill", "{accent}"], ["control-edge", "{border}"], ["control-highlight", "{surface-1}"],
      ["titlebar-fill", "{border}"], ["titlebar-edge", "{border}"], ["titlebar-text", "{background}"], ["titlebar-highlight", "{accent}"]
    ];
    var ink = css(shadowInk);
    var shadows = [["panel-shadow", "6px 6px 0 " + ink], ["card-shadow", "4px 4px 0 " + ink], ["control-shadow", "4px 4px 0 " + ink], ["titlebar-shadow", "none"]];
    return { mode: mode, colors: colors, shadows: shadows };
  }

  /* CSS custom properties for a generated palette. Aliases become var(). */
  function vars(gen) {
    var out = {};
    gen.colors.forEach(function (p) {
      var v = p[1];
      out[p[0]] = typeof v === "string" ? "var(--" + v.slice(1, -1) + ")" : css(v);
    });
    gen.shadows.forEach(function (p) { out[p[0]] = p[1]; });
    return out;
  }

  return {
    col: col, contrast: contrast, fit: fit, css: css, lean: lean, norm: norm,
    SWATCHES: SWATCHES, PALETTES: PALETTES, MIX: MIX,
    swatch: function (id) { return byId(SWATCHES, id); },
    palette: function (id) { return byId(PALETTES, id); },
    terminal: terminal, neo: neo, vars: vars, WHITE: WHITE
  };
})();

var PrismUI = (function () {
  "use strict";
  var E = PrismEngine, uid = 0;

  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k === "html") e.innerHTML = v;
      else e.setAttribute(k, v === true ? "" : v);
    }
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  }
  var GLYPH = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">' +
    '<path d="M12 3.5 21 19.5H3Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="miter"/>' +
    '<path d="M8.6 13.4h6.8" stroke="currentColor" stroke-width="1.6"/>' +
    '<path d="M7 16.4h10" stroke="currentColor" stroke-width="1.6" opacity=".45"/></svg>';

  function create(cfg) {
    var KEYS = ["mode", "mixing", "mixChosen", "hue", "contrast", "chroma", "swatch", "palette"];
    function fresh() { var d = {}; KEYS.forEach(function (k) { d[k] = cfg.defaults[k]; }); return d; }
    function sanitize(s) {
      var d = fresh();
      if (!s || typeof s !== "object") return d;
      if (!cfg.lockedMode && cfg.modes.indexOf(s.mode) > -1) d.mode = s.mode;
      if (E.MIX[s.mixing]) d.mixing = s.mixing;
      if (typeof s.mixChosen === "boolean") d.mixChosen = s.mixChosen;
      if (typeof s.hue === "number" && s.hue >= 0 && s.hue <= 360) d.hue = Math.round(s.hue);
      if (s.contrast === "AA" || s.contrast === "AAA") d.contrast = s.contrast;
      if (typeof s.chroma === "number" && s.chroma > 0 && s.chroma < 3) d.chroma = s.chroma;
      d.swatch = E.swatch(s.swatch) ? s.swatch : null;
      d.palette = E.palette(s.palette) ? s.palette : null;
      return d;
    }
    var saved = null;
    try { var raw = localStorage.getItem(cfg.key); if (raw) saved = sanitize(JSON.parse(raw)); } catch (e) { saved = null; }
    var state = saved || fresh();
    var active = !!saved;
    var mq = null;
    try { mq = window.matchMedia("(prefers-color-scheme: dark)"); } catch (e) { mq = null; }

    function resolve() {
      if (cfg.lockedMode) return cfg.lockedMode;
      if (state.mode === "system") return mq && mq.matches ? "dark" : "light";
      return state.mode;
    }
    function apply() {
      var mode = resolve(), v = E.vars(cfg.generate(state, mode)), root = document.documentElement;
      for (var k in v) root.style.setProperty("--" + k, v[k]);
      root.setAttribute("data-prism-mode", mode);
      root.style.colorScheme = mode === "light" ? "light" : "dark";
      active = true;
    }
    function save() { try { localStorage.setItem(cfg.key, JSON.stringify(state)); } catch (e) { /* storage unavailable */ } }
    if (mq && mq.addEventListener) mq.addEventListener("change", function () { if (active && state.mode === "system") apply(); });
    if (saved) apply();

    var ui = null;
    function commit() { apply(); save(); if (ui) ui.sync(); }

    function segment(label, name, options) {
      var id = "prism-l" + (++uid), group = el("div", { class: "prism-seg", role: "radiogroup", "aria-labelledby": id });
      var inputs = [];
      options.forEach(function (o) {
        var inp = el("input", { type: "radio", name: name + uid, value: o.value, class: "prism-sr", disabled: !!o.disabled });
        inp.addEventListener("change", function () { if (inp.checked) o.pick(o.value); });
        inputs.push(inp);
        group.appendChild(el("label", { class: "prism-opt" + (o.disabled ? " is-disabled" : "") }, [inp, el("span", { text: o.label })]));
      });
      var sec = el("div", { class: "prism-sec" }, [el("span", { class: "prism-label", id: id, text: label }), group]);
      return { root: sec, set: function (v) { inputs.forEach(function (i) { i.checked = i.value === v; }); } };
    }

    function mount(opts) {
      opts = opts || {};
      if (ui) { if (opts.open) ui.open(); return api; }
      var pid = "prism-panel-" + (++uid);
      var trigger = el("button", { type: "button", class: "prism-trigger", "aria-label": "Open Prism control panel", "aria-expanded": "false", "aria-controls": pid, html: GLYPH });
      var panel = el("div", { class: "prism-panel", id: pid, role: "dialog", "aria-label": "Prism control panel", tabindex: "-1", hidden: true });

      var head = el("div", { class: "prism-head" }, [el("span", { class: "prism-title", text: "Prism" }), el("span", { class: "prism-subtitle", text: cfg.name })]);

      var modeSeg = segment("Mode", "prism-mode", ["light", "dark", "hybrid", "system"].map(function (m) {
        return { value: m, label: m.charAt(0).toUpperCase() + m.slice(1), disabled: !!cfg.lockedMode && m !== cfg.lockedMode, pick: function (v) { state.mode = v; commit(); } };
      }));
      if (cfg.lockedNote) modeSeg.root.appendChild(el("p", { class: "prism-note", text: cfg.lockedNote }));

      var mixSeg = segment("Mixing model", "prism-mix", [["analogous", "Analogous"], ["split", "Split-comp"], ["complement", "Complement"]].map(function (m) {
        return { value: m[0], label: m[1], pick: function (v) { state.mixing = v; state.mixChosen = true; commit(); } };
      }));

      var hueId = "prism-l" + (++uid);
      var readout = el("output", { class: "prism-readout", "aria-hidden": "true" });
      var range = el("input", { type: "range", min: "0", max: "360", step: "1", class: "prism-hue", "aria-labelledby": hueId });
      range.addEventListener("input", function () { readout.textContent = range.value + "°"; });
      range.addEventListener("change", function () { state.hue = +range.value; state.swatch = null; commit(); });
      var hueSec = el("div", { class: "prism-sec" }, [el("div", { class: "prism-row" }, [el("span", { class: "prism-label", id: hueId, text: "Hue" }), readout]), range]);

      var conSeg = segment("Contrast", "prism-con", ["AA", "AAA"].map(function (c) { return { value: c, label: c, pick: function (v) { state.contrast = v; commit(); } }; }));

      var swId = "prism-l" + (++uid), swRow = el("div", { class: "prism-chips", role: "group", "aria-labelledby": swId }), swBtns = [];
      E.SWATCHES.forEach(function (sw) {
        var b = el("button", { type: "button", class: "prism-chip", "aria-label": sw.name, "data-tip": sw.name, style: "background:" + E.css({ L: sw.L, C: sw.C, h: sw.h }) });
        b.addEventListener("click", function () { state.hue = sw.h; state.chroma = sw.C / 0.18; state.swatch = sw.id; state.palette = null; commit(); });
        b._id = sw.id; swBtns.push(b); swRow.appendChild(b);
      });
      var swSec = el("div", { class: "prism-sec" }, [el("span", { class: "prism-label", id: swId, text: "Swatches (hue + mixing model)" }), swRow]);

      var paId = "prism-l" + (++uid), paRow = el("div", { class: "prism-chips", role: "group", "aria-labelledby": paId }), paBtns = [];
      E.PALETTES.forEach(function (p) {
        var stops = p.colors.map(function (c) { return E.css({ L: c[0], C: c[1], h: c[2] }); }).join(", ");
        var b = el("button", { type: "button", class: "prism-chip", "aria-label": p.name, "data-tip": p.name, style: "background:linear-gradient(135deg, " + stops + ")" });
        b.addEventListener("click", function () { state.palette = p.id; state.swatch = null; commit(); });
        b._id = p.id; paBtns.push(b); paRow.appendChild(b);
      });
      var paSec = el("div", { class: "prism-sec" }, [el("span", { class: "prism-label", id: paId, text: "Palettes (fixed schemes)" }), paRow]);

      var reset = el("button", { type: "button", class: "prism-reset", text: "Reset to defaults" });
      reset.addEventListener("click", function () { state = fresh(); commit(); });
      var foot = el("div", { class: "prism-foot" }, [reset, el("hr", { class: "prism-hair" })]);

      var body = el("div", { class: "prism-body" }, [modeSeg.root, mixSeg.root, hueSec, conSeg.root, swSec, paSec]);
      panel.appendChild(head); panel.appendChild(body); panel.appendChild(foot);
      var wrap = el("div", { class: "prism" }, [panel, trigger]);
      (opts.target || document.body).appendChild(wrap);

      function sync() {
        modeSeg.set(cfg.lockedMode || state.mode); mixSeg.set(state.mixing); conSeg.set(state.contrast);
        range.value = state.hue; readout.textContent = state.hue + "°";
        swBtns.forEach(function (b) { b.setAttribute("aria-pressed", String(b._id === state.swatch && !state.palette)); });
        paBtns.forEach(function (b) { b.setAttribute("aria-pressed", String(b._id === state.palette)); });
        var dim = !!state.palette;
        [mixSeg.root, hueSec].forEach(function (s) { s.classList.toggle("is-dim", dim); if (dim) s.setAttribute("inert", ""); else s.removeAttribute("inert"); s.setAttribute("aria-disabled", String(dim)); });
      }
      function open() {
        panel.hidden = false; void panel.offsetWidth; panel.classList.add("is-open");
        trigger.setAttribute("aria-expanded", "true"); panel.focus({ preventScroll: true });
      }
      function close(back) {
        panel.classList.remove("is-open"); panel.hidden = true; trigger.setAttribute("aria-expanded", "false");
        if (back) trigger.focus();
      }
      function isOpen() { return !panel.hidden; }
      trigger.addEventListener("click", function () { if (isOpen()) close(false); else open(); });
      document.addEventListener("keydown", function (e) { if (e.key === "Escape" && isOpen()) { e.preventDefault(); close(true); } });
      document.addEventListener("pointerdown", function (e) { if (isOpen() && !panel.contains(e.target) && !trigger.contains(e.target)) close(false); }, true);

      ui = { sync: sync, open: open, close: close };
      sync();
      if (opts.open) open();
      return api;
    }

    var api = {
      mount: mount,
      get state() { return JSON.parse(JSON.stringify(state)); },
      set: function (patch) { state = sanitize(Object.assign({}, state, patch || {})); commit(); },
      reset: function () { state = fresh(); commit(); },
      open: function () { if (ui) ui.open(); },
      close: function () { if (ui) ui.close(false); },
      generate: function (st, mode) { return cfg.generate(sanitize(st || state), mode || resolve()); }
    };
    return api;
  }
  return { create: create };
})();

var FALLBACK_CSS = ":root,[data-theme=\"dark\"]{--background:oklch(0.1 0.03 263);--surface-1:oklch(0.13 0.035 263);--surface-2:oklch(0.16 0.04 263);--surface-3:oklch(0.2 0.045 263);--border:oklch(0.5 0.144 263);--border-strong:oklch(0.72 0.145 263);--text:oklch(0.85 0.073 263);--text-secondary:oklch(0.66 0.18 263);--text-muted:oklch(0.59 0.153 263);--primary:oklch(0.85 0.073 263);--primary-strong:oklch(0.92 0.038 263);--primary-soft:oklch(0.25 0.072 263);--accent:oklch(0.85 0.073 263);--success:oklch(0.8 0.17 157);--warning:oklch(0.8 0.145 63);--danger:oklch(0.8 0.115 15);--on-primary:oklch(0.1 0.03 263);--on-primary-strong:oklch(0.1 0.03 263);--on-primary-soft:oklch(0.85 0.073 263);--on-accent:oklch(0.1 0.03 263);--on-success:oklch(0.1 0.03 263);--on-warning:oklch(0.1 0.03 263);--on-danger:oklch(0.1 0.03 263);--focus:oklch(0.92 0.038 263);--scrim:oklch(0.1 0.03 263 / 0.86);--shadow-ink:oklch(0.1 0.03 263);--env-line:oklch(0.85 0.073 263 / 0.08);--env-dot:oklch(0.85 0.073 263 / 0.22);--segment-bright:oklch(0.575 0.18 263);--segment:oklch(0.505 0.18 263);--segment-deep:oklch(0.435 0.18 263);--panel-fill:oklch(0.1 0.03 263 / 0);--panel-edge:var(--border-strong);--panel-highlight:var(--surface-1);--card-fill:oklch(0.1 0.03 263 / 0);--card-edge:var(--border);--card-highlight:var(--surface-1);--control-fill:oklch(0.1 0.03 263 / 0);--control-edge:var(--border);--control-highlight:var(--primary);--titlebar-fill:var(--primary);--titlebar-edge:var(--primary);--titlebar-text:var(--on-primary);--titlebar-highlight:var(--primary-strong);--panel-shadow:none;--card-shadow:none;--control-shadow:none;--titlebar-shadow:none}\n:root{--space-1:4px;--space-2:8px;--space-3:12px;--space-4:16px;--space-6:24px;--space-8:32px;--space-12:48px;--space-16:64px;--radius-0:0px;--radius-round:9999px;--undefined:undefined;--undefined:undefined;--undefined:undefined;--undefined:undefined;--undefined:undefined;--undefined:undefined;--font-mono:\"Cascadia Mono\", Consolas, \"Courier New\", monospace}\n.display{font-family:var(--font-mono);font-size:37.32px;line-height:1.2;font-weight:400}\n.h1{font-family:var(--font-mono);font-size:31.1px;line-height:1.2;font-weight:400}\n.h2{font-family:var(--font-mono);font-size:25.92px;line-height:1.2;font-weight:400}\n.h3{font-family:var(--font-mono);font-size:21.6px;line-height:1.2;font-weight:400}\n.lead{font-family:var(--font-mono);font-size:18px;line-height:1.2;font-weight:400}\n.body{font-family:var(--font-mono);font-size:15px;line-height:1.2;font-weight:400}\n.small{font-family:var(--font-mono);font-size:12.5px;line-height:1.2;font-weight:400}\n";
function ensureTokens() {
  try {
    var v = getComputedStyle(document.documentElement).getPropertyValue("--background");
    if (v && v.trim()) return;
    if (document.getElementById("ds-fallback-tokens")) return;
    var s = document.createElement("style"); s.id = "ds-fallback-tokens"; s.textContent = FALLBACK_CSS;
    (document.head || document.documentElement).insertBefore(s, (document.head || document.documentElement).firstChild);
  } catch (e) { /* no DOM */ }
}
ensureTokens();
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ensureTokens);
var prism = PrismUI.create({
  name: "Terminal",
  key: "prism:terminal",
  defaults: {"mode":"dark","mixing":"analogous","mixChosen":false,"hue":263,"contrast":"AA","chroma":1,"swatch":"royal-default","palette":null},
  modes: ["light", "dark", "hybrid", "system"],
  lockedMode: "dark",
  lockedNote: "Style decides: Terminal is always dark.",
  generate: function (st) { return PrismEngine.terminal(st); }
});
var C = window;
C.Terminal = C.Terminal || {};
C.Terminal.Prism = prism;
C.Terminal.engine = PrismEngine;
C.Terminal.classes = {"Button":"t-btn","TextInput":"t-input","Textarea":"t-textarea","Select":"t-select","Checkbox":"t-check","Radio":"t-check","Switch":"t-switch","Slider":"t-slider","SegmentedControl":"t-seg","Tabs":"t-tabs","Card":"t-card","Panel":"t-panel","Section":"t-section","NavigationBar":"t-nav","ListRow":"t-row","Badge":"t-badge","Tooltip":"t-tip","Dialog":"t-dialog","Toast":"t-toast","Table":"t-table"};
})();
