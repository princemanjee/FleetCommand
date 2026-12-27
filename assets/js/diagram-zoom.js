// A diagram is too small to read on a phone, so each one opens large: a button above it, or a tap on
// it, shows it at its drawn size in a dialog that scrolls. Escape and Close shut it. Used by the
// site's layout and by the manuals site (scripts/docs-site.ts).
(function () {
  var blocks = document.querySelectorAll("pre.mermaid");
  if (!blocks.length || !window.HTMLDialogElement) return;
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
  function show(pre) {
    var svg = pre.querySelector("svg");
    if (!svg) return;
    var copy = svg.cloneNode(true);
    var view = (svg.getAttribute("viewBox") || "").split(/\s+/);
    var wide = Number(view[2]) || svg.getBoundingClientRect().width;
    copy.style.maxWidth = "none";
    copy.style.width = Math.round(wide) + "px";
    copy.style.height = "auto";
    box.textContent = "";
    box.appendChild(copy);
    dialog.showModal();
  }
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
