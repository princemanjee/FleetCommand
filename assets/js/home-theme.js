/* The marketing pages' theme (P24.SS2.SH1.T1). Hyperreal 3D owns the page root; Terminal is the guest.
   One Prism state, Hyperreal's, sets both: Hyperreal's engine paints the root, and the same state is turned
   into Terminal's tokens by Terminal's engine and written on every .ds-terminal wrapper, so one hue colours
   both systems (spec, "Two systems on one page"). Terminal is always dark.
   The site's opening setting is hue 263 (D2) in Hybrid (dusk) (D3); a visitor's own choice is kept. */
(() => {
  const H = window.Hyperreal3D;
  const T = window.Terminal;
  if (!H || !H.engine) return;
  const E = H.engine;
  const SITE = Object.assign({}, E.defaults, { hue: 263, mode: "hybrid" });

  // "Reset to defaults" in the Prism panel returns to the site's opening setting, not the system's own.
  E.reset = () => E.apply(Object.assign({}, SITE));

  /** Terminal's state from Hyperreal's: the same hue, mixing, contrast, chroma, swatch and palette. */
  function terminalState(s) {
    return {
      mode: "dark",
      mixing: s.mix,
      mixChosen: s.mix !== "analogous",
      hue: s.hue,
      contrast: s.contrast,
      chroma: s.chroma,
      swatch: s.swatch,
      palette: s.palette,
    };
  }

  function paintGuests(s) {
    if (!T || !T.engine) return;
    const vars = T.engine.vars(T.engine.terminal(terminalState(s)));
    for (const el of document.querySelectorAll(".ds-terminal")) {
      for (const k of Object.keys(vars)) el.style.setProperty(`--${k}`, vars[k]);
      el.setAttribute("data-theme", "dark");
    }
  }

  let saved = null;
  try {
    saved = localStorage.getItem(E.storageKey);
  } catch (_e) {
    saved = null;
  }
  E.subscribe(paintGuests);
  if (saved) E.restore();
  else E.apply(Object.assign({}, SITE), { save: false });
  paintGuests(E.getState());

  // Escape closes the open panel and puts focus back on its button.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!document.querySelector(".hyp-prism-panel.is-open")) return;
    const trigger = document.querySelector(".hyp-prism-trigger");
    if (trigger) {
      trigger.click();
      trigger.focus();
    }
  });

  // The one Prism control panel on the page (D12).
  const root = document.getElementById("prism-root");
  if (root && window.React && window.ReactDOM && H.PrismPanel) {
    window.ReactDOM.createRoot(root).render(
      window.React.createElement(H.PrismPanel, null),
    );
  }
})();
