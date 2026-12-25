// The section parts on disk (task P24.SS2.SH1.T10): reads parts/<name>/ into the kit's shape, and writes what the kit
// makes from it. The kit itself is assets/parts/kit.js, the same file the gallery page runs.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import "../assets/parts/kit.js";

export type Look = {
  hue?: number;
  font?: string;
  headingFont?: string;
  size?: number;
  radius?: number;
  density?: string | number;
  card?: string;
  mode?: string;
};
export type Options = Look & { title?: string; set?: Record<string, string> };
export type Content = {
  title?: string;
  intro?: string;
  id?: string;
  style?: string;
  items: Record<string, string>[];
};
export type Part = {
  name: string;
  title: string;
  description: string;
  base?: string;
  look: Look;
  content: Content;
  markup: string;
  layout: string;
  theme: string;
  icons: Record<string, string>;
};
/** A set of text files, each by its path. */
export type Texts = Record<string, string>;
/** A set of files, pictures among them, each by its path. */
export type Files = Record<string, string | Uint8Array>;
export type Kit = {
  checkName(name: string): string;
  checkOptions(o: object): Options;
  fromLook(css: string, look: string): string;
  layoutSettings(layout: string): Record<string, string>;
  css(part: Part): string;
  exports(part: Part): Texts;
  files(part: Part): Texts;
  paths(name: string): Record<string, string>;
  usage(
    name: string,
  ): Record<string, { label: string; steps: string; code: string }>;
  clone(base: Part, name: string, options: object): Part;
  command(from: string, name: string, options: object): string;
  zip(folder: string, files: Files): Uint8Array;
};

export const kit = (globalThis as unknown as { FleetParts: Kit }).FleetParts;

/** The gallery page's data, every part's sources. */
export const DATA_FILE = "assets/parts/parts.data.js";
/** The gallery page's copy of each part's pictures, one folder per part. */
export const GALLERY_PICTURES = "assets/parts/img";

const text = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

/** Every part's name: each folder of parts/ with a part.json. */
export function partNames(root: string): string[] {
  return readdirSync(join(root, "parts"), { withFileTypes: true })
    .filter(
      (e) =>
        e.isDirectory() && existsSync(join(root, "parts", e.name, "part.json")),
    )
    .map((e) => e.name)
    .sort();
}

/** The site's line icons, by name, from the include that draws them. */
export function icons(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text(join(root, "_includes", "home-icon.html")).matchAll(
    /\{%- when "([\w-]+)" -%\}(.+)/g,
  ))
    out[m[1] as string] = (m[2] as string).trim();
  return out;
}

/**
 * One part from its folder. part.json may name another file as its markup, layout or content, relative to the folder:
 * the shipped parts take their layout from the home page's own look stylesheets, so there is one source for both.
 */
export function loadPart(root: string, name: string): Part {
  const dir = join(root, "parts", name);
  const j = JSON.parse(text(join(dir, "part.json")));
  if (j.name !== name)
    throw new Error(
      `parts/${name}/part.json names the part "${j.name}"; it must be the folder's name`,
    );
  const layoutFile = join(dir, j.layout ?? "layout.css");
  const look = /look-([a-z]+)\.css$/.exec(layoutFile)?.[1];
  let layout = text(layoutFile);
  if (look) layout = kit.fromLook(layout, look);
  if (j.extra) layout = `${layout.trim()}\n${text(join(dir, j.extra))}`;
  return {
    name,
    title: j.title,
    description: j.description,
    ...(j.base ? { base: j.base } : {}),
    look: kit.checkOptions(j.look ?? {}),
    content: JSON.parse(text(join(dir, j.content ?? "content.json"))),
    markup: text(join(dir, j.markup ?? "markup.html")),
    layout,
    theme: text(join(root, "parts", "shared", "theme.css")),
    icons: icons(root),
  };
}

/**
 * The pictures a part's content names as img/<file>, by file name. They sit in the part's html/img folder, beside its
 * HTML; a shipped part's part.json says where its originals are instead (`pictures`).
 */
export function pictures(root: string, part: Part): Record<string, Buffer> {
  const dir = join(root, "parts", part.name);
  const j = JSON.parse(text(join(dir, "part.json")));
  const from = join(dir, j.pictures ?? "html/img");
  const out: Record<string, Buffer> = {};
  for (const i of part.content.items) {
    const file = /^img\/([\w.-]+)$/.exec(i.image ?? "")?.[1];
    if (!file) continue;
    if (!existsSync(join(from, file)))
      throw new Error(
        `${part.name}: the content names the picture img/${file}, which is not in ${from}`,
      );
    out[file] = readFileSync(join(from, file));
  }
  return out;
}

/** Everything `parts:build` writes, by path from the repository root. */
export function outputs(root: string): Files {
  const out: Files = {};
  const parts = partNames(root).map((n) => loadPart(root, n));
  for (const p of parts) {
    for (const [f, body] of Object.entries(kit.exports(p)))
      out[`parts/${p.name}/${f}`] = body;
    for (const [f, body] of Object.entries(pictures(root, p))) {
      out[`parts/${p.name}/html/img/${f}`] = body;
      // The site leaves parts/ out, so the gallery page has its own copy.
      out[`${GALLERY_PICTURES}/${p.name}/${f}`] = body;
    }
  }
  const data = {
    theme: parts[0]?.theme ?? "",
    icons: parts[0]?.icons ?? {},
    parts: parts.map(({ theme: _t, icons: _i, ...rest }) => rest),
  };
  out[DATA_FILE] =
    `// Every part's sources, for the gallery page. Written by bun run parts:build; do not edit.\nwindow.FLEET_PARTS = ${JSON.stringify(data, null, 2)};\n`;
  return out;
}

/** The outputs that are missing or not what the sources make now. */
export function staleOutputs(root: string): string[] {
  const same = (f: string, body: string | Uint8Array) =>
    existsSync(join(root, f)) &&
    (typeof body === "string"
      ? text(join(root, f)) === body
      : readFileSync(join(root, f)).equals(body));
  return Object.entries(outputs(root))
    .filter(([f, body]) => !same(f, body))
    .map(([f]) => f)
    .concat(leftPictures(root));
}

/** The gallery's picture folders of parts that are gone. */
function leftPictures(root: string): string[] {
  const dir = join(root, GALLERY_PICTURES);
  const names = partNames(root);
  return (existsSync(dir) ? readdirSync(dir) : [])
    .filter((n) => !names.includes(n))
    .map((n) => `${GALLERY_PICTURES}/${n}`);
}

export function writeFiles(root: string, files: Files): void {
  for (const [f, body] of Object.entries(files)) {
    const to = join(root, f);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, body);
  }
}

/** Write every part's exports and the gallery's data; returns the files written. */
export function buildParts(root: string): string[] {
  const out = outputs(root);
  writeFiles(root, out);
  for (const d of leftPictures(root))
    rmSync(join(root, d), { recursive: true, force: true });
  return Object.keys(out);
}

/**
 * A rendered part as one comparable text: the section only, without styles and comments, entities as characters, and
 * white space as a browser reads it (kept in <pre>, dropped beside a tag, one space elsewhere).
 */
export function normalise(html: string): string {
  const section = /<section[\s\S]*<\/section>/.exec(
    html
      .replace(/<style[\s\S]*?<\/style>/g, "")
      .replace(/<!--[\s\S]*?-->/g, ""),
  )?.[0];
  if (section === undefined) throw new Error("no <section> in the output");
  return (
    section
      .split(/(<pre[\s\S]*?<\/pre>)/)
      .map((s) =>
        s.startsWith("<pre")
          ? s
          : s.replace(/\s+/g, " ").replace(/\s*(<[^>]*>)\s*/g, "$1"),
      )
      .join("")
      // Astro writes an SVG shape as <path></path>, the others as <path/>: the same element.
      .replace(/<(\w+)([^<>]*?)\s*\/>/g, "<$1$2></$1>")
      .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (m, dec, hex, name) =>
        dec
          ? String.fromCodePoint(Number(dec))
          : hex
            ? String.fromCodePoint(Number.parseInt(hex, 16))
            : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[
                name as string
              ] ?? m),
      )
  );
}
