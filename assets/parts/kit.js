// The section parts kit (task P24.SS2.SH1.T10): turns one part's source (markup, layout, look and content) into a
// Jekyll include, an Astro component, a plain HTML snippet and a Handlebars partial, and clones a part with a new look.
// One file for both sides: the gallery page loads it as a plain script, and scripts/parts-lib.ts imports it, so the page
// and `bun run parts:clone` always make the same files. No imports, no network, no DOM.
//
// A part is { name, title, description, base, look, content, markup, layout, theme, icons }.
//   markup  HTML with {{part}} for the part's name, {{title}} {{intro}} {{id}} {{style}},
//           {{#each items}} … {{item.x}} … {{/each}} and {{#if x}} … {{else}} … {{/if}} ({{#if @first}} in a loop).
//   layout, theme  CSS written for a part called "part": .part, .part-item, --part-columns. The name is put in on export.
(() => {
  const SECTION_FIELDS = ["title", "intro", "id", "style"];

  const FONTS = {
    system:
      'system-ui, -apple-system, "Segoe UI", "Helvetica Neue", Arial, sans-serif',
    sans: '"Avenir Next", "Segoe UI", "Helvetica Neue", Arial, sans-serif',
    humanist: 'Optima, Candara, "Gill Sans", "Noto Sans", sans-serif',
    rounded:
      'ui-rounded, "SF Pro Rounded", Nunito, Quicksand, "Trebuchet MS", sans-serif',
    serif: 'Georgia, Charter, "Iowan Old Style", "Times New Roman", serif',
    slab: 'Rockwell, "Rockwell Nova", "Roboto Slab", "Courier New", serif',
    mono: 'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace',
  };
  const DENSITIES = { compact: 0.75, normal: 1, roomy: 1.3 };
  const CARDS = {
    raised: {
      fill: "var(--surface-1)",
      edge: "var(--border)",
      shadow:
        "2px 5px 5px oklch(0 0 0 / 0.22), 6px 12px 12px oklch(0 0 0 / 0.18), 15px 30px 30px oklch(0 0 0 / 0.14)",
    },
    flat: { fill: "var(--surface-1)", edge: "transparent", shadow: "none" },
    outline: {
      fill: "transparent",
      edge: "var(--border-strong)",
      shadow: "none",
    },
    tinted: {
      fill: "color-mix(in oklab, var(--primary-soft) 55%, var(--surface-1))",
      edge: "transparent",
      shadow: "none",
    },
  };
  // Lightness and chroma of each colour, from the Hyperreal tokens of the home page; the hue is the part's own.
  const MODES = {
    light: {
      page: [0.94, 0.02],
      "surface-1": [0.985, 0.007],
      "surface-2": [0.97, 0.008],
      "surface-3": [0.92, 0.02],
      text: [0.25, 0.04],
      "text-2": [0.375, 0.036],
      "border-strong": [0.6, 0.04],
      border: [0.8, 0.02],
      primary: [0.52, 0.198],
      "primary-strong": [0.44, 0.198],
      "primary-soft": [0.92, 0.038],
      "on-primary-soft": [0.44, 0.198],
      accent: [0.63, 0.198],
    },
    dusk: {
      page: [0.33, 0.044],
      "surface-1": [0.43, 0.02],
      "surface-2": [0.44, 0.02],
      "surface-3": [0.38, 0.024],
      text: [0.97, 0.01],
      "text-2": [0.9, 0.012],
      "border-strong": [0.715, 0.04],
      border: [0.5, 0.02],
      primary: [0.8, 0.1],
      "primary-strong": [0.88, 0.058],
      "primary-soft": [0.3, 0.069],
      "on-primary-soft": [0.88, 0.058],
      accent: [0.84, 0.087],
    },
    dark: {
      page: [0.16, 0.04],
      "surface-1": [0.25, 0.02],
      "surface-2": [0.27, 0.02],
      "surface-3": [0.2, 0.024],
      text: [0.97, 0.01],
      "text-2": [0.885, 0.012],
      "border-strong": [0.66, 0.04],
      border: [0.36, 0.02],
      primary: [0.74, 0.134],
      "primary-strong": [0.82, 0.09],
      "primary-soft": [0.3, 0.069],
      "on-primary-soft": [0.82, 0.09],
      accent: [0.8, 0.111],
    },
  };
  const DEFAULT_LOOK = {
    hue: 263,
    font: "system",
    headingFont: "",
    size: 16,
    radius: 10,
    density: "normal",
    card: "raised",
    mode: "dusk",
  };

  const own = (o, k) => Object.hasOwn(o, k);
  const list = (o) => Object.keys(o).join(", ");

  // ---- options -------------------------------------------------------------------------------------------------

  function number(flag, v, min, max) {
    const n = typeof v === "number" ? v : /^\d+(\.\d+)?$/.test(v) ? Number(v) : Number.NaN;
    if (!(n >= min && n <= max))
      throw new Error(`${flag} takes a number from ${min} to ${max}, not "${v}"`);
    return n;
  }
  function font(flag, v) {
    if (own(FONTS, v)) return v;
    if (typeof v !== "string" || !/^[\w][\w\s,"-]*$/.test(v) || (v.match(/"/g) || []).length % 2)
      throw new Error(
        `${flag} takes ${list(FONTS)}, or your own list of font names such as "Avenir Next, sans-serif"`,
      );
    return v;
  }
  function choice(flag, v, from) {
    if (!own(from, v)) throw new Error(`${flag} takes ${list(from)}, not "${v}"`);
    return v;
  }

  /** Check the look options, whoever sends them; throws an Error in plain words. */
  function checkOptions(o) {
    const out = {};
    for (const [k, v] of Object.entries(o || {})) {
      if (v === undefined || v === "") continue;
      if (k === "hue") out.hue = number("--hue", v, 0, 360);
      else if (k === "font") out.font = font("--font", v);
      else if (k === "headingFont") out.headingFont = font("--heading-font", v);
      else if (k === "size") out.size = number("--size", v, 10, 28);
      else if (k === "radius") out.radius = number("--radius", v, 0, 60);
      else if (k === "density")
        out.density = own(DENSITIES, v) ? v : number(`--density (${list(DENSITIES)}, or a number)`, v, 0.4, 2.5);
      else if (k === "card") out.card = choice("--card", v, CARDS);
      else if (k === "mode") out.mode = choice("--mode", v, { ...MODES, auto: 1 });
      else if (k === "title") out.title = String(v).slice(0, 80);
      else if (k === "set") out.set = v;
      else throw new Error(`there is no look option ${k}`);
    }
    return out;
  }

  function checkName(name) {
    if (typeof name !== "string" || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name) || name.length > 60)
      throw new Error(
        `"${name}" cannot name a part: use lower-case letters, digits and single dashes, starting with a letter, such as my-cards`,
      );
    if (name === "shared") throw new Error('"shared" is the folder the parts have in common; pick another name');
    return name;
  }

  // ---- stylesheet ----------------------------------------------------------------------------------------------

  /** One of the home page's look stylesheets (assets/css/look-<look>.css), written for a part called "part". */
  function fromLook(css, look) {
    return css
      .replace(/^\/\*[\s\S]*?\*\/\s*/, "")
      .replace(/\.look-text\b/g, ".part-copy")
      .replaceAll(`.look-${look}`, ".part")
      .replaceAll(`--look-${look}-`, "--part-")
      .replace(/\.look-(kicker|icon|title|more)\b/g, ".part-$1")
      .replace(/\.home-icon\b/g, ".part-svg")
      .replace(/\.home-art\b/g, ".part-picture");
  }

  const FIRST_BLOCK = /\.part \{([\s\S]*?)\}/;

  /** The layout's own settings, { columns: "6", … }: the custom properties of its first .part block. */
  function layoutSettings(layout) {
    const out = {};
    const block = FIRST_BLOCK.exec(layout)?.[1] ?? "";
    for (const m of block.matchAll(/--part-([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
    return out;
  }

  function setLayout(layout, set) {
    let out = layout;
    const known = layoutSettings(layout);
    for (const [k, v] of Object.entries(set || {})) {
      if (!own(known, k)) throw new Error(`--set: this part has no layout setting ${k}; it has ${list(known)}`);
      if (typeof v !== "string" || !/^[\w\s.,%#()+*/-]+$/.test(v) || /\/\*|\*\//.test(v))
        throw new Error(`--set ${k}: "${v}" is not a plain CSS value`);
      out = out.replace(FIRST_BLOCK, (block) =>
        block.replace(new RegExp(`(--part-${k}:\\s*)[^;]+;`), (_m, lead) => `${lead}${v};`),
      );
    }
    return out;
  }

  const stack = (f) => (own(FONTS, f) ? FONTS[f] : f);

  function colours(mode, indent) {
    return Object.entries(MODES[mode])
      .map(([k, [l, c]]) => {
        const hue = k === "accent" ? "calc(var(--part-hue) + 30)" : "var(--part-hue)";
        return `${indent}--${k}: oklch(${l} ${c} ${hue});`;
      })
      .join("\n");
  }

  /**
   * The icons as mask pictures, .part-i-<name>, each in the usual line and a thin one for large sizes. They live in the
   * stylesheet and not in the markup, which so holds no ids: the same part can be on a page any number of times.
   */
  function iconRules(icons) {
    const draw = (shapes, line) =>
      `url("data:image/svg+xml,${`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='${line}' stroke-linecap='round' stroke-linejoin='round'>${shapes.replaceAll('"', "'")}</svg>`
        .replaceAll("%", "%25")
        .replaceAll("#", "%23")
        .replaceAll("<", "%3C")
        .replaceAll(">", "%3E")}")`;
    return Object.entries(icons)
      .map(([k, v]) => `.part-i-${k} {\n  --part-draw: ${draw(v, 1.8)};\n  --part-draw-thin: ${draw(v, 1.1)};\n}`)
      .join("\n");
  }

  /** The part's whole stylesheet, its settings first. */
  function css(part) {
    const look = { ...DEFAULT_LOOK, ...part.look };
    const card = CARDS[look.card];
    const auto = look.mode === "auto";
    const density = own(DENSITIES, look.density) ? DENSITIES[look.density] : look.density;
    const sheet = `.part-section {
  --part-hue: ${look.hue};
  --part-font: ${stack(look.font)};
  --part-heading-font: ${look.headingFont ? stack(look.headingFont) : "var(--part-font)"};
  --part-size: ${look.size}px;
  --part-corner: ${look.radius}px;
  --part-density: ${density};
  --part-card-fill: ${card.fill};
  --part-card-edge: ${card.edge};
  --part-card-shadow: ${card.shadow};

${colours(auto ? "light" : look.mode, "  ")}
  color-scheme: ${auto ? "light dark" : look.mode === "light" ? "light" : "dark"};
}
${auto ? `@media (prefers-color-scheme: dark) {\n  .part-section {\n${colours("dark", "    ")}\n  }\n}\n` : ""}${part.theme.trim()}

${part.layout.trim()}
${iconRules(part.icons)}
`;
    return sheet.replace(/(\.|--)part(?![\w])/g, `$1${part.name}`);
  }

  // ---- markup --------------------------------------------------------------------------------------------------

  /** The markup as a tree of text, var, if and each. */
  function parse(part) {
    const src = part.markup
      .replace(/^\s*<!--[\s\S]*?-->\s*/, "")
      .trim()
      .replaceAll("{{part}}", part.name);
    const root = [];
    const open = [{ list: root, tag: "" }];
    const bad = (m) => {
      throw new Error(`${part.name}/markup.html: ${m}`);
    };
    const field = (name) => {
      const inLoop = open.some((o) => o.tag === "each");
      if (/^item\.[a-z_]+$/.test(name)) {
        if (!inLoop) bad(`{{${name}}} is outside {{#each items}}`);
        return { item: name.slice(5) };
      }
      if (name === "@first") {
        if (!inLoop) bad("@first is outside {{#each items}}");
        return { first: true };
      }
      if (!SECTION_FIELDS.includes(name))
        bad(`there is no field {{${name}}}; use ${SECTION_FIELDS.join(", ")} or item.<name>`);
      return { section: name, inLoop };
    };
    const bits = src.split(/(\{\{[^{}]*\}\})/);
    for (const bit of bits) {
      const here = open[open.length - 1];
      const tag = /^\{\{([^{}]*)\}\}$/.exec(bit)?.[1].trim();
      if (tag === undefined) {
        if (bit) here.list.push({ t: "text", v: bit });
      } else if (tag === "#each items") {
        if (open.some((o) => o.tag === "each")) bad("one {{#each items}} cannot hold another");
        const node = { t: "each", body: [] };
        here.list.push(node);
        open.push({ list: node.body, tag: "each" });
      } else if (tag.startsWith("#if ")) {
        const node = { t: "if", on: field(tag.slice(4).trim()), then: [], other: [] };
        here.list.push(node);
        open.push({ list: node.then, tag: "if", node });
      } else if (tag === "else") {
        if (here.tag !== "if") bad("{{else}} is outside {{#if}}");
        here.list = here.node.other;
      } else if (tag === "/if" || tag === "/each") {
        if (here.tag !== tag.slice(1)) bad(`{{${tag}}} closes nothing`);
        open.pop();
      } else if (/^[#/]/.test(tag)) bad(`{{${tag}}} is not one the kit knows`);
      else {
        const on = field(tag);
        if (on.first) bad("{{@first}} can only be asked with {{#if @first}}");
        here.list.push({ t: "var", on });
      }
    }
    if (open.length > 1) bad(`{{#${open[open.length - 1].tag}}} is never closed`);
    return root;
  }

  const escape = (v) =>
    String(v ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");

  function toHtml(nodes, content, item, index) {
    const value = (on) => (on.first ? index === 0 : on.item ? item[on.item] : content[on.section]);
    return nodes
      .map((n) => {
        if (n.t === "text") return n.v;
        if (n.t === "var") return escape(value(n.on));
        if (n.t === "if") return toHtml(value(n.on) ? n.then : n.other, content, item, index);
        return (content.items || []).map((it, i) => toHtml(n.body, content, it, i)).join("");
      })
      .join("");
  }

  function toHandlebars(nodes) {
    const name = (on) =>
      on.first ? "@first" : on.item ? `item.${on.item}` : `${on.inLoop ? "../" : ""}${on.section}`;
    return nodes
      .map((n) => {
        if (n.t === "text") return n.v;
        if (n.t === "var") return `{{${name(n.on)}}}`;
        if (n.t === "if")
          return `{{#if ${name(n.on)}}}${toHandlebars(n.then)}${n.other.length ? `{{else}}${toHandlebars(n.other)}` : ""}{{/if}}`;
        return `{{#each items as |item|}}${toHandlebars(n.body)}{{/each}}`;
      })
      .join("");
  }

  function toLiquid(nodes) {
    const name = (on) => (on.item ? `part_item.${on.item}` : `include.${on.section}`);
    // An empty string counts as true in Liquid, so a field is asked for both ways.
    const ask = (on) => (on.first ? "forloop.first" : `${name(on)} and ${name(on)} != ""`);
    return nodes
      .map((n) => {
        if (n.t === "text") return n.v;
        if (n.t === "var") return `{{ ${name(n.on)} | escape }}`;
        if (n.t === "if")
          return `{% if ${ask(n.on)} %}${toLiquid(n.then)}${n.other.length ? `{% else %}${toLiquid(n.other)}` : ""}{% endif %}`;
        return `{% for part_item in include.items %}${toLiquid(n.body)}{% endfor %}`;
      })
      .join("");
  }

  /** Astro has no text templating inside a tag, so attributes with fields in them become expressions. */
  function toAstro(tree) {
    const name = (on) => (on.first ? "index === 0" : on.item ? `item.${on.item}` : on.section);
    const chars = (nodes) => nodes.flatMap((n) => (n.t === "text" ? [...n.v] : [n]));
    const quoted = (nodes) =>
      `\`${nodes
        .map((n) => {
          if (n.t === "text") return n.v.replace(/[\\`]|\$\{/g, "\\$&");
          if (n.t === "var") return `\${${name(n.on)} ?? ""}`;
          if (n.t === "if") return `\${${name(n.on)} ? ${quoted(n.then)} : ${quoted(n.other)}}`;
          throw new Error("{{#each}} cannot sit inside an attribute");
        })
        .join("")}\``;
    /** The value from just after its opening quote: [nodes, index after the closing quote]. */
    const value = (cs, from) => {
      const out = [];
      let i = from;
      for (; i < cs.length && cs[i] !== '"'; i++) {
        const last = out[out.length - 1];
        if (typeof cs[i] !== "string") out.push(cs[i]);
        else if (last?.t === "text") last.v += cs[i];
        else out.push({ t: "text", v: cs[i] });
      }
      if (i >= cs.length) throw new Error("an attribute's closing quote is not where its opening one is");
      return [out, i + 1];
    };
    let state = "text";
    const walk = (nodes) => {
      const cs = chars(nodes);
      let out = "";
      for (let i = 0; i < cs.length; ) {
        const c = cs[i];
        if (typeof c === "string") {
          if (state === "text") {
            if (c === "<" && typeof cs[i + 1] === "string" && /[a-z/]/i.test(cs[i + 1])) state = "tag";
            out += c === "{" ? "&#123;" : c === "}" ? "&#125;" : c;
          } else if (c === '"') {
            const [v, next] = value(cs, i + 1);
            const plain = v.every((n) => n.t === "text");
            out += plain ? `"${v.map((n) => n.v).join("")}"` : `{${quoted(v)}}`;
            i = next;
            continue;
          } else {
            if (c === ">") state = "text";
            out += c;
          }
        } else if (state === "tag") {
          const inner = c.t === "if" && !c.other.length ? chars(c.then) : [];
          const text = inner.map((x) => (typeof x === "string" ? x : "\0")).join("");
          const m = /^\s+([\w:-]+)="/.exec(text);
          if (!m) throw new Error('inside a tag, {{#if}} can only wrap one whole attribute, as in {{#if x}} name="…"{{/if}}');
          const [v, next] = value(inner, m[0].length);
          if (text.slice(next).trim()) throw new Error("inside a tag, one {{#if}} can wrap one attribute only");
          out += ` ${m[1]}={${name(c.on)} ? ${quoted(v)} : undefined}`;
        } else if (c.t === "var") out += `{${name(c.on)}}`;
        else if (c.t === "each")
          out += `{items.map((item, index) => (<Fragment>${walk(c.body)}</Fragment>))}`;
        else
          out += `{${name(c.on)} ? (<Fragment>${walk(c.then)}</Fragment>) : ${c.other.length ? `(<Fragment>${walk(c.other)}</Fragment>)` : "null"}}`;
        i++;
      }
      return out;
    };
    return walk(tree);
  }

  // ---- files ---------------------------------------------------------------------------------------------------

  const pascal = (name) =>
    name
      .split("-")
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join("");

  const paths = (name) => ({
    jekyll: `jekyll/${name}.html`,
    astro: `astro/${pascal(name)}.astro`,
    html: `html/${name}.html`,
    handlebars: `handlebars/${name}.hbs`,
  });

  /** Where each format goes and how it is used. */
  function usage(name) {
    const c = pascal(name);
    return {
      jekyll: {
        label: "Jekyll",
        steps: `Save this as _includes/${name}.html and the content as _data/${name}.json. Then, in a page:`,
        code: `{% include ${name}.html title=site.data.${name}.title intro=site.data.${name}.intro items=site.data.${name}.items %}`,
      },
      astro: {
        label: "Astro",
        steps: `Save this as src/components/${c}.astro and the content as src/data/${name}.json. Then, in a page:`,
        code: `---\nimport ${c} from "../components/${c}.astro";\nimport content from "../data/${name}.json";\n---\n<${c} {...content} />`,
      },
      html: {
        label: "HTML",
        steps: "Paste this where the section goes, and change the words in it.",
        code: "",
      },
      handlebars: {
        label: "Handlebars",
        steps: `Save this as ${name}.hbs, register it as the partial "${name}" and give your page the content as data. Then:`,
        code: `{{> ${name} data}}`,
      },
    };
  }

  /** The four generated files, by path inside the part's folder. */
  function exports(part) {
    const tree = parse(part);
    const sheet = css(part);
    const p = paths(part.name);
    const note = `The section part "${part.name}". Made by bun run parts:build from parts/${part.name}; change it there, or clone it.`;
    const style = `<style>\n${sheet}</style>\n`;
    let astro;
    try {
      astro = toAstro(tree);
    } catch (e) {
      throw new Error(`${part.name}/markup.html: ${e.message}`);
    }
    return {
      [p.jekyll]: `{%- comment -%} ${note} {%- endcomment -%}\n${style}${toLiquid(tree)}\n`,
      [p.astro]: `---
// ${note}
interface Item {
  id: string;
  icon?: string;
  title: string;
  [field: string]: string | undefined;
}
interface Props {
  title?: string;
  intro?: string;
  id?: string;
  style?: string;
  items?: Item[];
}
const { title, intro, id, style, items = [] } = Astro.props as Props;
---
<style is:global>
${sheet}</style>
${astro}
`,
      [p.html]: `<!-- ${note} -->\n${style}${toHtml(tree, part.content)}\n`,
      [p.handlebars]: `{{!-- ${note} --}}\n${style}${toHandlebars(tree)}\n`,
    };
  }

  const json = (v) => `${JSON.stringify(v, null, 2)}\n`;

  /** Every file of a part that stands on its own: its sources, then its exports. */
  function files(part) {
    return {
      "part.json": json({
        name: part.name,
        title: part.title,
        description: part.description,
        base: part.base,
        look: part.look,
      }),
      "markup.html": part.markup,
      "layout.css": part.layout,
      "content.json": json(part.content),
      ...exports(part),
    };
  }

  /** A new part made from `base`, with its own copy of every source and the look options over the base's look. */
  function clone(base, name, options) {
    checkName(name);
    const { set, title, ...look } = checkOptions(options);
    const words = name.replaceAll("-", " ");
    return {
      ...base,
      name,
      title: title || words[0].toUpperCase() + words.slice(1),
      description: `Made from ${base.title}.`,
      base: base.name,
      look: { ...DEFAULT_LOOK, ...base.look, ...look },
      content: structuredClone(base.content),
      layout: `${setLayout(base.layout, set).trim()}\n`,
    };
  }

  /** The `bun run parts:clone` line that makes the same clone. */
  function command(from, name, options) {
    const { set, ...o } = checkOptions(options);
    const flags = { headingFont: "heading-font" };
    const word = (v) => (/^[\w.%-]+$/.test(String(v)) ? String(v) : `'${String(v).replaceAll("'", "’")}'`);
    const out = ["bun run parts:clone", from, name];
    for (const [k, v] of Object.entries(o)) out.push(`--${flags[k] || k}`, word(v));
    for (const [k, v] of Object.entries(set || {}))
      out.push("--set", /^[\w.%-]+$/.test(v) ? `${k}=${v}` : `'${k}=${v}'`);
    return out.join(" ");
  }

  // ---- zip -----------------------------------------------------------------------------------------------------

  const CRC = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  function crc32(bytes) {
    let c = 0xffffffff;
    for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /** The files (text, or bytes for a picture) as an uncompressed .zip, each path under `folder`. */
  function zip(folder, all) {
    const utf8 = new TextEncoder();
    const chunks = [];
    const directory = [];
    let at = 0;
    const record = (size, fields) => {
      const b = new Uint8Array(size);
      const v = new DataView(b.buffer);
      for (const [offset, width, n] of fields)
        if (width === 4) v.setUint32(offset, n, true);
        else v.setUint16(offset, n, true);
      return b;
    };
    const push = (b) => {
      chunks.push(b);
      at += b.length;
    };
    for (const [path, text] of Object.entries(all)) {
      const name = utf8.encode(folder + path);
      const body = typeof text === "string" ? utf8.encode(text) : text;
      const start = at;
      // Version, the UTF-8 names flag, no compression, 1 Jan 1980, checksum, sizes, name length.
      const common = (o) => [
        [o, 2, 20],
        [o + 2, 2, 0x0800],
        [o + 8, 2, 0x21],
        [o + 10, 4, crc32(body)],
        [o + 14, 4, body.length],
        [o + 18, 4, body.length],
        [o + 22, 2, name.length],
      ];
      push(record(30, [[0, 4, 0x04034b50], ...common(4)]));
      push(name);
      push(body);
      directory.push([record(46, [[0, 4, 0x02014b50], [4, 2, 20], ...common(6), [42, 4, start]]), name]);
    }
    const start = at;
    for (const [head, name] of directory) {
      push(head);
      push(name);
    }
    push(
      record(22, [
        [0, 4, 0x06054b50],
        [8, 2, directory.length],
        [10, 2, directory.length],
        [12, 4, at - start],
        [16, 4, start],
      ]),
    );
    const out = new Uint8Array(at);
    let i = 0;
    for (const c of chunks) {
      out.set(c, i);
      i += c.length;
    }
    return out;
  }

  globalThis.FleetParts = {
    FONTS,
    DENSITIES,
    CARDS,
    MODES,
    DEFAULT_LOOK,
    checkName,
    checkOptions,
    fromLook,
    layoutSettings,
    css,
    exports,
    files,
    paths,
    usage,
    clone,
    command,
    zip,
  };
})();
