// The section parts gallery (docs/parts/index.html, task P24.SS2.SH1.T10): every part with a live preview and its code
// for each framework, and the tool that makes a new part from one. The kit (kit.js) makes every file shown here.
(() => {
  const kit = window.FleetParts;
  const data = window.FLEET_PARTS;
  const parts = data.parts.map((p) => ({ ...p, theme: data.theme, icons: data.icons }));
  /** Where this page has a part's pictures. A new part shows those of the part it is made from. */
  const picturesOf = (name) => new URL(`../../assets/parts/img/${name}/`, document.baseURI).href;
  /** The file names of the pictures the content names as img/<file>. */
  const pictures = (part) => [
    ...new Set(part.content.items.map((i) => /^img\/([\w.-]+)$/.exec(i.image || "")?.[1]).filter(Boolean)),
  ];

  /** An element with properties, attributes (those with a dash, and `for`) and children. */
  function el(tag, props = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props))
      if (k.includes("-") || k === "for" || k === "list") e.setAttribute(k, v);
      else e[k] = v;
    e.append(...children);
    return e;
  }

  async function copy(button, text) {
    let words = "Copied";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      words = "Copy failed: select the text instead";
    }
    const was = button.dataset.label || button.textContent;
    button.dataset.label = was;
    button.textContent = words;
    setTimeout(() => {
      button.textContent = was;
    }, 1600);
  }
  const copyButton = (label, text) => {
    const b = el("button", { type: "button", className: "pill" }, label);
    b.addEventListener("click", () => copy(b, text()));
    return b;
  };

  // ---- a live preview, at the width of a desktop, a tablet or a phone, scaled to fit -----------------------------

  const WIDTHS = { Desktop: 1240, Tablet: 820, Phone: 390 };
  function preview(name) {
    // On a phone the desktop preview is too small to read, so start with the phone one.
    let width = window.innerWidth <= 640 ? WIDTHS.Phone : WIDTHS.Desktop;
    const frame = el("iframe", { title: `Preview of ${name}` });
    // No scripts run inside; same-origin only so the frame's height can be read.
    // A link in a part opens a new tab, as an ordinary page there, and leaves the preview as it is.
    frame.setAttribute("sandbox", "allow-same-origin allow-popups allow-popups-to-escape-sandbox");
    const box = el("div", { className: "parts-frame" }, frame);
    const fit = () => {
      const body = frame.contentDocument?.body;
      if (!body || !box.clientWidth) return;
      const scale = Math.min(1, box.clientWidth / width);
      frame.style.width = `${width}px`;
      const height = Math.ceil(body.getBoundingClientRect().height);
      frame.style.height = `${height}px`;
      frame.style.transform = `scale(${scale})`;
      box.style.height = `${Math.ceil(height * scale)}px`;
    };
    // The frame runs no scripts, so the page says when a picture has loaded, as the part's own onload does. It starts as
    // soon as the words are in: the frame's own load event waits for every picture.
    let turn = 0;
    const settle = (n, prefix) => {
      if (n !== turn) return;
      const doc = frame.contentDocument;
      if (doc?.body?.dataset.turn !== String(n) || doc.readyState === "loading") {
        setTimeout(() => settle(n, prefix), 30);
        return;
      }
      for (const img of doc.images) {
        const done = () => img.parentNode.classList.add(`${prefix}-${img.naturalWidth ? "loaded" : "missing"}`);
        if (img.complete) done();
        else for (const e of ["load", "error"]) img.addEventListener(e, done);
      }
      fit();
    };
    new ResizeObserver(fit).observe(box);
    const buttons = Object.entries(WIDTHS).map(([label, w]) => {
      const b = el("button", { type: "button", className: "pill", "aria-pressed": String(w === width) }, label);
      b.addEventListener("click", () => {
        width = w;
        for (const other of buttons) other.setAttribute("aria-pressed", String(other === b));
        fit();
      });
      return b;
    });
    return {
      node: el("div", {}, el("div", { className: "parts-row" }, ...buttons), box),
      show(part, from = part.name) {
        const html = kit
          .exports(part)
          [kit.paths(part.name).html].replaceAll('src="img/', `src="${picturesOf(from)}`)
          .replaceAll('loading="lazy"', "")
          .replace(/ on(load|error)="this\.parentNode[^"]*"/g, "");
        turn++;
        frame.srcdoc = `<!doctype html><html lang="en"><meta charset="utf-8"><base target="_blank"><body data-turn="${turn}" style="margin:0;overflow:hidden">${html}</body></html>`;
        settle(turn, part.name);
      },
    };
  }

  // ---- a part's code, one tab per framework ----------------------------------------------------------------------

  function code(get) {
    const usage = () => kit.usage(get().name);
    const kinds = [...Object.keys(kit.usage("a")), "content"];
    let kind = kinds[0];
    const steps = el("p");
    const call = el("pre", { className: "parts-call" });
    const file = el("p", { className: "parts-file" });
    const body = el("pre", { className: "parts-code", tabIndex: 0 });
    const images = el("p");
    const text = () => {
      const part = get();
      return kind === "content"
        ? `${JSON.stringify(part.content, null, 2)}\n`
        : kit.exports(part)[kit.paths(part.name)[kind]];
    };
    const draw = () => {
      const part = get();
      const u = usage()[kind];
      steps.textContent = u
        ? u.steps
        : "The words, icons and pictures the part shows, for the Jekyll, Astro and Handlebars versions. Change them to yours.";
      call.textContent = u?.code ?? "";
      call.hidden = !u?.code;
      file.textContent =
        kind === "content" ? `${part.name}.json` : `parts/${part.name}/${kit.paths(part.name)[kind]}`;
      const own = parts.some((p) => p.name === part.name) ? part.name : part.base;
      images.replaceChildren(
        "Its pictures go in a folder named img beside the page, or change their addresses to yours. A missing one shows the icon instead. Download: ",
        ...pictures(part).flatMap((f, i) => [i ? ", " : "", el("a", { href: picturesOf(own) + f, download: f }, f)]),
      );
      images.hidden = !pictures(part).length;
      body.textContent = text();
      for (const [i, b] of tabs.entries()) b.setAttribute("aria-pressed", String(kinds[i] === kind));
    };
    const tabs = kinds.map((k) => {
      const b = el(
        "button",
        { type: "button", className: "pill", "aria-pressed": "false" },
        k === "content" ? "Content" : kit.usage("a")[k].label,
      );
      b.addEventListener("click", () => {
        kind = k;
        draw();
      });
      return b;
    });
    return {
      node: el(
        "div",
        { className: "parts-codebox" },
        el("div", { className: "parts-row" }, ...tabs),
        steps,
        call,
        images,
        el("div", { className: "parts-row" }, file, copyButton("Copy", text)),
        body,
      ),
      draw,
    };
  }

  // ---- the tool --------------------------------------------------------------------------------------------------

  const tool = (() => {
    const from = el("select", {}, ...parts.map((p) => el("option", { value: p.name }, p.title)));
    let free = "my-part";
    for (let n = 2; parts.some((p) => p.name === free); n++) free = `my-part-${n}`;
    const name = el("input", { type: "text", value: free, spellcheck: false, autocomplete: "off" });
    const hue = el("input", { type: "range", min: 0, max: 360, step: 1, className: "parts-hue" });
    const hueOut = el("output");
    const fonts = (first) =>
      el("select", {}, ...first, ...Object.keys(kit.FONTS).map((f) => el("option", { value: f }, f)), el("option", { value: "own" }, "your own"));
    const font = fonts([]);
    const fontOwn = el("input", { type: "text", placeholder: "Avenir Next, sans-serif", "aria-label": "Your own font names" });
    const heading = fonts([el("option", { value: "" }, "same as the text")]);
    const headingOwn = el("input", { type: "text", placeholder: "Futura, sans-serif", "aria-label": "Your own heading font names" });
    const size = el("input", { type: "number", min: 10, max: 28, step: 1 });
    const radius = el("input", { type: "range", min: 0, max: 60, step: 1 });
    const radiusOut = el("output");
    const pick = (o) => el("select", {}, ...Object.keys(o).map((k) => el("option", { value: k }, k)));
    const density = pick(kit.DENSITIES);
    const card = pick(kit.CARDS);
    const mode = pick({ ...kit.MODES, auto: 1 });
    const settings = el("div", { className: "parts-fields" });
    const problem = el("p", { className: "parts-problem", role: "alert" });
    const command = el("pre", { className: "parts-call" });
    const status = el("p", { role: "status" });
    const shown = preview("your new part");
    let made = null;

    const base = () => parts.find((p) => p.name === from.value);
    const setFont = (select, own, v) => {
      select.value = v === "" || Object.hasOwn(kit.FONTS, v) ? v : "own";
      own.value = select.value === "own" ? v : "";
    };
    /** Put the chosen part's own look into the controls. */
    function load() {
      const look = { ...kit.DEFAULT_LOOK, ...base().look };
      hue.value = look.hue;
      setFont(font, fontOwn, look.font);
      setFont(heading, headingOwn, look.headingFont || "");
      size.value = look.size;
      radius.value = look.radius;
      density.querySelector("[data-own]")?.remove();
      if (!Object.hasOwn(kit.DENSITIES, look.density))
        density.append(el("option", { value: look.density, "data-own": "" }, String(look.density)));
      density.value = look.density;
      card.value = look.card;
      mode.value = look.mode;
      settings.replaceChildren(
        ...Object.entries(kit.layoutSettings(base().layout)).map(([k, v]) =>
          el("label", {}, k, el("input", { type: "text", value: v, "data-set": k, "data-was": v, spellcheck: false })),
        ),
      );
      draw();
    }
    /** What differs from the part it is made from. */
    function options() {
      const look = { ...kit.DEFAULT_LOOK, ...base().look };
      const out = {};
      const put = (k, v) => {
        if (String(v) !== String(look[k] ?? "")) out[k] = v;
      };
      put("hue", hue.value);
      put("font", font.value === "own" ? fontOwn.value || look.font : font.value);
      put("headingFont", heading.value === "own" ? headingOwn.value || look.headingFont : heading.value);
      // The command cannot blank a heading font, so "same as the text" is said as the text's own font.
      if (out.headingFont === "") out.headingFont = out.font || look.font;
      put("size", size.value);
      put("radius", radius.value);
      put("density", density.value);
      put("card", card.value);
      put("mode", mode.value);
      const set = {};
      for (const i of settings.querySelectorAll("input"))
        if (i.value.trim() && i.value.trim() !== i.dataset.was) set[i.dataset.set] = i.value.trim();
      if (Object.keys(set).length) out.set = set;
      return out;
    }
    function draw() {
      hueOut.textContent = hue.value;
      radiusOut.textContent = `${radius.value}px`;
      fontOwn.hidden = font.value !== "own";
      headingOwn.hidden = heading.value !== "own";
      made = null;
      problem.textContent = "";
      try {
        const o = options();
        if (parts.some((p) => p.name === name.value))
          throw new Error(`there is already a part named ${name.value}; pick another name`);
        const next = kit.clone(base(), name.value, o);
        shown.show(next, from.value);
        command.textContent = kit.command(from.value, name.value, o);
        made = next;
        codebox.draw();
      } catch (e) {
        problem.textContent = `Not ready: ${e.message}`;
      }
      codebox.node.hidden = !made;
      command.hidden = !made;
      for (const b of actions.querySelectorAll("button")) b.disabled = !made;
    }
    const codebox = code(() => made);

    const save = el("button", { type: "button", className: "pill parts-main" });
    if (window.FLEET_PARTS_LOCAL) {
      save.textContent = "Make this part";
      save.addEventListener("click", async () => {
        const body = JSON.stringify({ from: from.value, name: name.value, options: options() });
        save.disabled = true;
        try {
          const r = await fetch("/clone", { method: "POST", headers: { "content-type": "application/json" }, body });
          const got = await r.json();
          if (!r.ok) throw new Error(got.error);
          location.hash = got.name;
          location.reload();
        } catch (e) {
          problem.textContent = `Not made: ${e.message}`;
          save.disabled = false;
        }
      });
    } else {
      save.textContent = "Download the new part (.zip)";
      save.addEventListener("click", async () => {
        const part = made;
        const files = kit.files(part);
        try {
          for (const f of pictures(part)) {
            const r = await fetch(picturesOf(from.value) + f);
            if (!r.ok) throw new Error(`the picture ${f} did not load`);
            files[`html/img/${f}`] = new Uint8Array(await r.arrayBuffer());
          }
        } catch (e) {
          problem.textContent = `Not downloaded: ${e.message}`;
          return;
        }
        const url = URL.createObjectURL(new Blob([kit.zip(`parts/${part.name}/`, files)], { type: "application/zip" }));
        el("a", { href: url, download: `${part.name}.zip` }).click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        status.textContent = `Unzip it at the top of the repository (it holds parts/${part.name}/), then run bun run parts:build to add it to this gallery.`;
      });
    }
    const actions = el("div", { className: "parts-row" }, save, copyButton("Copy the command", () => command.textContent));

    const field = (label, ...inputs) => el("label", {}, label, ...inputs);
    const form = el(
      "form",
      {},
      el(
        "div",
        { className: "parts-fields" },
        field("Start from", from),
        field("New part's name", name),
        field("Hue ", hueOut, hue),
        field("Corners ", radiusOut, radius),
        field("Font", font, fontOwn),
        field("Heading font", heading, headingOwn),
        field("Text size", size),
        field("Spacing", density),
        field("Card style", card),
        field("Light or dark", mode),
      ),
      el("details", {}, el("summary", {}, "Layout settings of this part"), settings),
    );
    form.addEventListener("submit", (e) => e.preventDefault());
    form.addEventListener("input", (e) => {
      status.textContent = "";
      if (e.target === from) load();
      else draw();
    });
    document
      .getElementById("parts-tool")
      .append(
        el("h2", { id: "make" }, "Make a new part"),
        form,
        problem,
        shown.node,
        el("p", {}, window.FLEET_PARTS_LOCAL ? "Make it here, or run this in the repository:" : "Run this in the repository, or download the files:"),
        command,
        actions,
        status,
        codebox.node,
      );
    load();
    return {
      start(p) {
        from.value = p;
        load();
        document.getElementById("make").scrollIntoView();
      },
    };
  })();

  // ---- the list --------------------------------------------------------------------------------------------------

  const listed = document.getElementById("parts-list");
  listed.append(el("h2", {}, `All parts (${parts.length})`));
  for (const part of parts) {
    const shown = preview(part.title);
    const box = code(() => part);
    const clone = el("button", { type: "button", className: "pill parts-main" }, "Make a new part from this");
    clone.addEventListener("click", () => tool.start(part.name));
    listed.append(
      el(
        "section",
        { className: "parts-part", id: part.name },
        el("h3", {}, part.title),
        el("p", {}, el("code", {}, part.name), ` ${part.description}`),
        shown.node,
        el("div", { className: "parts-row" }, clone),
        box.node,
      ),
    );
    shown.show(part);
    box.draw();
  }
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
