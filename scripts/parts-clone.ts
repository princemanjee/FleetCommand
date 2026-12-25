// `bun run parts:clone <part> <new-name> [look options]`: make a new part from an existing one, with its own copy of
// every source, in all four formats, and add it to the gallery (task P24.SS2.SH1.T10).
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  buildParts,
  type Files,
  kit,
  loadPart,
  type Options,
  type Part,
  partNames,
  pictures,
  writeFiles,
} from "./parts-lib.ts";

export const USAGE = `Usage: bun run parts:clone <part> <new-name> [options]
  --hue <0-360>            the colour everything is drawn from (30 orange, 140 green, 263 blue)
  --font <name>            system, sans, humanist, rounded, serif, slab, mono, or your own list in quotes
  --heading-font <name>    the same, for the headings only
  --size <10-28>           text size in pixels (16)
  --radius <0-60>          corner radius in pixels (10)
  --density <name>         compact, normal, roomy, or a number such as 1.15
  --card <style>           raised, flat, outline or tinted
  --mode <mode>            light, dusk, dark, or auto (follows the reader's system)
  --title "<words>"        the new part's title in the gallery
  --set <setting>=<value>  one of the layout's own settings, such as columns=4 (may be repeated)
Example: bun run parts:clone five-jobs-cards my-cards --hue 30 --font serif`;

const FLAGS: Record<string, keyof Options> = {
  "--hue": "hue",
  "--font": "font",
  "--heading-font": "headingFont",
  "--size": "size",
  "--radius": "radius",
  "--density": "density",
  "--card": "card",
  "--mode": "mode",
  "--title": "title",
};

/** Read the command line; throws an Error in plain words. */
export function cloneArgs(argv: string[]): {
  from: string;
  name: string;
  options: Options;
} {
  const names: string[] = [];
  const options: Record<string, unknown> = {};
  const set: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (!a.startsWith("--")) {
      names.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const flag = eq > 0 ? a.slice(0, eq) : a;
    if (flag !== "--set" && !FLAGS[flag])
      throw new Error(`there is no option ${flag}\n${USAGE}`);
    const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
    if (value === undefined || value === "" || value.startsWith("--"))
      throw new Error(`${flag} needs a value\n${USAGE}`);
    if (flag === "--set") {
      const m = /^([\w-]+)=(.+)$/.exec(value);
      if (!m)
        throw new Error(
          `--set takes <setting>=<value>, such as --set columns=4`,
        );
      set[m[1] as string] = m[2] as string;
    } else options[FLAGS[flag] as string] = value;
  }
  if (names.length !== 2) throw new Error(USAGE);
  if (Object.keys(set).length) options.set = set;
  return {
    from: names[0] as string,
    name: names[1] as string,
    options: kit.checkOptions(options),
  };
}

/** Make the clone under `root` and rebuild the gallery's data; nothing is written when anything is wrong. */
export function makeClone(
  root: string,
  from: string,
  name: string,
  options: object,
): Part {
  const all = partNames(root);
  if (!all.includes(from))
    throw new Error(
      `there is no part named ${from}; the parts are ${all.join(", ")}`,
    );
  kit.checkName(name);
  if (existsSync(join(root, "parts", name)))
    throw new Error(
      `there is already a part named ${name} (parts/${name}); pick another name, or delete that folder first`,
    );
  const base = loadPart(root, from);
  const part = kit.clone(base, name, options);
  const files: Files = {};
  for (const [f, body] of Object.entries(pictures(root, base)))
    files[`parts/${name}/html/img/${f}`] = body;
  for (const [f, body] of Object.entries(kit.files(part)))
    files[`parts/${name}/${f}`] = body;
  writeFiles(root, files);
  buildParts(root);
  return part;
}

export function runClone(
  root: string,
  argv: string[],
): { part?: Part; error?: string } {
  try {
    const { from, name, options } = cloneArgs(argv);
    return { part: makeClone(root, from, name, options) };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.includes("--help")) {
    console.log(USAGE);
    process.exit(0);
  }
  const r = runClone(join(import.meta.dir, ".."), argv);
  if (!r.part) {
    console.error(`parts:clone: ${r.error}`);
    process.exit(1);
  }
  const { name, base } = r.part;
  console.log(`made parts/${name} from ${base}:`);
  for (const [kind, f] of Object.entries(kit.paths(name)))
    console.log(`  ${kind.padEnd(10)} parts/${name}/${f}`);
  console.log(
    `Change its look in part.json, layout.css, markup.html and content.json there, then run bun run parts:build.\nSee it beside the others with bun run parts:gallery.`,
  );
}
