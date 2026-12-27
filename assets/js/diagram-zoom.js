// A diagram or a picture with words in it is too small to read on a phone, so it opens large: in a dialog that
// scrolls, at its own size. A diagram has a button above it and takes a tap; a picture takes a tap. Escape and Close
// shut the dialog. Used by the site's layouts and by the manuals site (scripts/docs-site.ts).
(function () {
  var blocks = document.querySelectorAll("pre.mermaid");
  var pictures = document.querySelectorAll('main img[src*="chain-of-command"], main img[src*="typical-week"], main img[src*="savings-stack"]');
  if ((!blocks.length && !pictures.length) || !window.HTMLDialogElement) return;
  var dialog = document.createElement("dialog");
  dialog.className = "diagram-large";
  dialog.setAttribute("aria-label", "Diagram, large");
  dialog.style.cssText =
    "width:96vw;max-width:96vw;height:92vh;max-height:92vh;padding:0;border:2px solid #ff9900;border-radius:8px;background:#000;color:#f5e6d3;overflow:hidden";
  var close = document.createElement("button");
  close.type = "button";
  close.textContent = "Close";
  var box = document.createElement("div");
  box.tabIndex = 0;
  box.style.cssText = "overflow:auto;height:calc(100% - 48px);padding:12px";
  var button = "font:inherit;padding:6px 14px;border-radius:6px;border:1px solid currentColor;background:transparent;color:inherit;cursor:pointer";
  close.style.cssText = button + ";margin:8px";
  dialog.appendChild(close);
  dialog.appendChild(box);
  document.body.appendChild(dialog);
  close.addEventListener("click", function () {
    dialog.close();
  });
  function large(copy, wide) {
    copy.style.maxWidth = "none";
    copy.style.width = Math.round(wide) + "px";
    copy.style.height = "auto";
    box.textContent = "";
    box.appendChild(copy);
    dialog.showModal();
  }
  function show(pre) {
    var svg = pre.querySelector("svg");
    if (!svg) return;
    var view = (svg.getAttribute("viewBox") || "").split(/\s+/);
    large(svg.cloneNode(true), Number(view[2]) || svg.getBoundingClientRect().width);
  }
  pictures.forEach(function (img) {
    img.style.cursor = "zoom-in";
    img.addEventListener("click", function (e) {
      e.preventDefault();
      var copy = document.createElement("img");
      copy.src = img.currentSrc || img.src;
      copy.alt = img.alt;
      // A drawing keeps its own size. A painted picture has bigger words, so it is sized to show more at once, and a
      // tall one opens at its middle.
      var own = img.naturalWidth || 1100;
      var drawn = /\.svg$/.test(copy.src);
      large(copy, drawn ? own : Math.min(own, Math.max(700, window.innerWidth - 80)));
      if (img.naturalHeight > own) box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
    });
  });
  blocks.forEach(function (pre) {
    var open = document.createElement("button");
    open.type = "button";
    open.className = "diagram-open";
    open.textContent = "Open diagram large";
    open.style.cssText = button + ";display:block;margin:12px 0 4px";
    open.addEventListener("click", function () {
      show(pre);
    });
    pre.parentNode.insertBefore(open, pre);
    pre.style.cursor = "zoom-in";
    pre.addEventListener("click", function () {
      show(pre);
    });
  });
})();
