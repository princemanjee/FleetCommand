// Which pages of FleetView show which files (task P32.SS1.SH2.T5): before a whole window check, `fleetctl window check`
// looks at the pages the branch's changed files are shown on (`shortRunFirst`, src/window-check-whole.ts).
//
// The list is made from the mod's own import lines, read each time. What draws a page (DRAWN_BY) and which pages show
// the made-up fleet's plan (MADE_UP_PAGES) are written by hand in src/window-check-pages.ts, for no import says it.
// Which pages read a file under src/ is the window gate's own list (PAGE_READS, src/window-proof.ts).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mains } from "./accepted-commit.ts";
import { forkPoint } from "./fork-point.ts";
import { runGitHidden } from "./git-run.ts";
import {
  DRAWN_BY,
  MADE_UP_FILES,
  MADE_UP_PAGES,
  pageNames,
} from "./window-check-pages.ts";
import { ANY_PAGE, gatedFiles } from "./window-proof.ts";

const MOD = "mods/fleet-view/";
const WORKSPACE = "workspace.js";
/** Drawn around every page, or the page's own shell: a change there is on all of them. */
const FRAME = [
  "main.js",
  "views.js",
  WORKSPACE,
  "sidebar.js",
  "toolbar.js",
  "status.js",
  "lcars.js",
  "panehead.js",
];
/** Files that load a good part of the mod: what they load says nothing of the page that loads them. */
const HUBS = new Set([...FRAME, "lib.js"]);

/** Every page, in the check's own order. */
export const PAGE_IDS: string[] = Object.keys(DRAWN_BY);

/** The files of the mod a file loads as it starts. One loaded on a click (`import(...)`) is not on the page. */
const importsOf = (text: string): string[] => [
  ...new Set(
    [...text.matchAll(/\b(?:from|import)\s*"\.\/([\w-]+\.js)"/g)].map(
      (m) => m[1] as string,
    ),
  ),
];

/** The files whose names one method of workspace.js uses, with the methods it calls on `this`. */
function usedBy(text: string, method: string): string[] {
  const from = new Map<string, string>();
  for (const [, names = "", file = ""] of text.matchAll(
    /^import\s*\{([^}]*)\}\s*from\s*"\.\/([\w-]+\.js)"/gm,
  ))
    for (const n of names.split(",")) {
      const name = n
        .trim()
        .split(/\s+as\s+/)
        .pop();
      if (name) from.set(name, file);
    }
  const files = new Set<string>();
  // The page's shell reads and draws for every page there is: a tab that asks it to read again shows none of the others.
  const seen = new Set(["init", "reload", "render", "onKey", "projectView"]);
  const todo = [method];
  for (let m = todo.pop(); m !== undefined; m = todo.pop()) {
    if (seen.has(m)) continue;
    seen.add(m);
    const start = new RegExp(`^ {2}(?:async )?${m}\\(`, "m").exec(text)?.index;
    if (start === undefined) continue;
    const rest = text.slice(start);
    // To the next method, or the end of the class.
    const end = /\n(?: {2}(?:async )?\w+\(.*\{|\})/.exec(rest)?.index;
    const body = rest.slice(0, end);
    for (const [word] of body.matchAll(/[A-Za-z_$][\w$]*/g)) {
      const file = from.get(word);
      if (file !== undefined) files.add(file);
    }
    for (const [, called = ""] of body.matchAll(/\bthis\.(\w+)\(/g))
      todo.push(called);
  }
  return [...files];
}

/**
 * The pages that show each file of the mod, by its path in the repository: the page it draws and the pages whose own file
 * loads it, or, when there is none, the pages that come nearest to it by what is loaded on the way.
 */
export function pagesByFile(checkout: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of MADE_UP_FILES) out.set(f, [...MADE_UP_PAGES]);
  const dir = join(checkout, MOD);
  if (!existsSync(dir)) return out;
  const loads = new Map<string, string[]>();
  let workspace = "";
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    const text = readFileSync(join(dir, f), "utf8").replaceAll("\r\n", "\n");
    if (f === WORKSPACE) workspace = text;
    loads.set(f, importsOf(text));
  }
  // How many steps of loading lie between a file and each page.
  const steps = new Map<string, Map<string, number>>();
  for (const [page, by] of Object.entries(DRAWN_BY)) {
    const [file = "", method] = by.split("#");
    let level =
      method === undefined || !loads.has(file)
        ? [file]
        : usedBy(workspace, method);
    const seen = new Set<string>();
    for (let n = method === undefined ? 0 : 1; level.length > 0; n++) {
      const next = new Set<string>();
      for (const f of level) {
        if (seen.has(f) || !loads.has(f)) continue;
        seen.add(f);
        const at = steps.get(f) ?? new Map<string, number>();
        steps.set(f, at.set(page, n));
        if (!HUBS.has(f)) for (const l of loads.get(f) ?? []) next.add(l);
      }
      level = [...next];
    }
  }
  for (const [f, at] of steps) {
    const near = Math.max(1, Math.min(...at.values()));
    out.set(
      MOD + f,
      PAGE_IDS.filter((p) => (at.get(p) ?? Number.POSITIVE_INFINITY) <= near),
    );
  }
  for (const f of FRAME) if (loads.has(f)) out.set(MOD + f, [...PAGE_IDS]);
  return out;
}

export interface Picked {
  /** The pages of the short run, in the check's order; none when there is to be no short run. */
  pages: string[];
  /** The changed files those pages show. */
  files: string[];
  /** The changed files more than half of the pages show: the whole check looks at those. */
  everywhere: string[];
}

/** The pages that show `changed`. A short run of more than half of the pages would save nothing: then there is none. */
export function pickPages(checkout: string, changed: string[]): Picked {
  const list = pagesByFile(checkout);
  const most = PAGE_IDS.length / 2;
  const files: string[] = [];
  const everywhere: string[] = [];
  const on = new Set<string>();
  // The files under src/ a page reads through. The frame is no page of its own, so it picks none.
  const read = new Map(
    gatedFiles(changed.filter((f) => f.startsWith("src/"))).map((g) => [
      g.file,
      g.pages.includes(ANY_PAGE)
        ? PAGE_IDS
        : PAGE_IDS.filter((p) => g.pages.includes(p)),
    ]),
  );
  for (const f of changed) {
    const pages = [
      ...new Set([...(list.get(f) ?? []), ...(read.get(f) ?? [])]),
    ];
    if (pages.length === 0) continue;
    if (pages.length > most) {
      everywhere.push(f);
      continue;
    }
    files.push(f);
    for (const p of pages) on.add(p);
  }
  return {
    pages: on.size > most ? [] : PAGE_IDS.filter((p) => on.has(p)),
    files,
    everywhere,
  };
}

/** The files the branch of `checkout` changes against the default branch, those not committed yet too. */
export function changedFiles(checkout: string): string[] {
  const git = (args: string[]): string => {
    const r = runGitHidden(checkout, args);
    if (r.code !== 0) throw new Error(`git ${args[0]} did not answer`);
    return r.out.trim();
  };
  // This machine's default branch may be behind origin's: the nearer fork point is the branch's own.
  let best: { base: string; ahead: number } | undefined;
  for (const m of mains(checkout)) {
    const base = forkPoint(checkout, m, "HEAD");
    if (base === undefined) throw new Error("git merge-base did not answer");
    const ahead = Number(git(["rev-list", "--count", `${base}..HEAD`]));
    if (best === undefined || ahead < best.ahead) best = { base, ahead };
  }
  if (best === undefined) throw new Error("no default branch was found");
  return git([
    "-c",
    "core.quotePath=false",
    "diff",
    "--name-only",
    "--no-renames",
    best.base,
  ])
    .split(/\r?\n/)
    .filter(Boolean);
}

/** The pages by the names in their headers; where two of them have the same one, with the page's id. */
export function namesOf(pages: string[]): string {
  const names = pages.map((p) => pageNames[p] ?? p);
  return names
    .map((n, i) =>
      names.indexOf(n) === names.lastIndexOf(n) ? n : `${n} (${pages[i]})`,
    )
    .join(", ");
}
