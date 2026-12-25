// `fleetctl window check` (task P30.SS2.SH1.T1, ticket G1 of the FleetView fix plan): what the check holds against each
// page of the real window, and its report. No window is opened here; dev/window-check.ts opens it, on a throwaway
// fleet, and hands this file what it recorded: at 1, 3 and 10 seconds after a page was opened, a picture and the words
// of every part of the window (mods/fleet-view/words.js).
//
// A page fails on:
//   interrupted  a part's draw was cut off by the runtime (the red "could not be re-rendered ... interrupted" bar)
//   updating     "Updating…" anywhere in the window
//   loading      a page with nothing but a loading line after 3 seconds, or any loading line after 10
//   none         a page that says there is nothing when the throwaway fleet has some
//   count        a count that differs from fleetctl's, here or in the header, status bar and bottom line
//   missing      a part of the window that is not there (header, side list, page, chat, status bar, bottom line)
//   no value     a value shown as a dash at the limit
// Standard library only.

/** The words one part of the window drew: `part` is the mod's own name for it ("header", "view bugs", "status"). */
export interface Part {
  part: string;
  words: string[];
  /** A draw of this part began and never ended. */
  drawing: boolean;
}

/** What was recorded `second` seconds after the page was opened. */
export interface Capture {
  second: number;
  /** The picture's file name, beside the report. */
  picture: string;
  parts: Part[];
  /** Parts whose count of cut-off draws rose since the page was opened. */
  cut: string[];
}

/** The true values, from `fleetctl` run on the throwaway fleet. A value not known is left out and not compared. */
export type Truth = Record<string, number>;

export interface Expect {
  what: string;
  /** The part to look in, by the start of its name. Default: the page ("view"). */
  in?: string;
  /** Group 1 is the number shown. */
  find: RegExp;
  /** Which true value it must equal. */
  truth: string;
}

export interface NoneRule {
  /** Words that say "nothing here". */
  text: RegExp;
  /** The true value that must be 0 for those words to be right. */
  truth: string;
}

export interface PageSpec {
  id: string;
  title: string;
  /** The window command that opens it (`herdr-app do <go>`). */
  go: string;
  expect?: Expect[];
  none?: NoneRule[];
}

export type Rule =
  | "interrupted"
  | "updating"
  | "loading"
  | "none"
  | "count"
  | "missing"
  | "no value";

export interface Finding {
  rule: Rule;
  second: number;
  part: string;
  text: string;
}

/** Seconds: content must show by the first, the whole window must be complete by the second. */
export const LIMITS = { content: 3, complete: 10 };
/** The seconds after opening a page at which the window is recorded. */
export const SECONDS = [1, 3, 10];

/** Every part of the window that must be there on every page, and what the report calls it. */
export const PART_NAMES: [string, string][] = [
  ["lcars-top", "top frame"],
  ["lights", "window buttons"],
  ["header", "header"],
  ["lcars-side", "frame side"],
  ["sidebar", "side list"],
  ["view", "page"],
  ["chat", "chat"],
  ["status", "status bar"],
  ["lcars-bottom", "bottom line"],
  ["lcars-tabs", "frame tabs"],
  ["toast", "notice"],
  ["form", "dialog"],
  ["palette", "command list"],
];
const REQUIRED = [
  "header",
  "sidebar",
  "view",
  "chat",
  "status",
  "lcars-bottom",
];

/** The report's name for a part: "view bugs" is "page (bugs)". */
export function partName(part: string): string {
  const [role = "", ...rest] = part.split(" ");
  const name = PART_NAMES.find(([r]) => r === role)?.[1] ?? role;
  return rest.length ? `${name} (${rest.join(" ")})` : name;
}

/** Counts every page's frame shows; each must equal fleetctl's. */
export const CHROME: Expect[] = [
  {
    what: "working agents in the bottom line",
    in: "lcars-bottom",
    find: /^(\d+) WORKING$/,
    truth: "working",
  },
  {
    what: "items that need you in the bottom line",
    in: "lcars-bottom",
    find: /^(\d+) NEED YOU$/,
    truth: "needYou",
  },
  {
    what: "machines in the bottom line",
    in: "lcars-bottom",
    find: /^(\d+) MACHINES$/,
    truth: "machines",
  },
];

/** A line that says the part is still being read. A text cut short with "…" is not one. */
export function isLoading(word: string): boolean {
  const w = word.trim();
  if (!w.includes("…")) return false;
  if (w === "…" || w.startsWith("… ")) return true;
  return /\b(reading|loading|checking)\b/i.test(w) && w.endsWith("…");
}

/** A value shown as a dash: "CPU –", "– WORKING". */
export function isDash(word: string): boolean {
  const w = word.trim();
  return /^[A-Za-z][\w &'.]* [–—-]$/.test(w) || /^[–—] \S/.test(w);
}

const partOf = (c: Capture, role: string): Part | undefined =>
  c.parts.find((p) => p.part === role || p.part.startsWith(`${role} `));

/** Everything wrong with one page, in the order it was seen. A rule is reported once for each part. */
export function judgePage(
  spec: PageSpec,
  captures: Capture[],
  truth: Truth,
): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  const add = (rule: Rule, c: Capture, part: string, text: string) => {
    const key = `${rule}|${part}|${rule === "count" ? text : ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ rule, second: c.second, part, text });
  };
  for (const c of captures) {
    const atLimit = c.second >= LIMITS.complete;
    for (const part of c.cut)
      add(
        "interrupted",
        c,
        part,
        `a draw of the ${partName(part)} was cut off`,
      );
    for (const p of c.parts) {
      if (p.drawing)
        add(
          "interrupted",
          c,
          p.part,
          `a draw of the ${partName(p.part)} began and never ended`,
        );
      if (p.words.some((w) => w.trim() === "Updating…"))
        add("updating", c, p.part, `the ${partName(p.part)} says "Updating…"`);
      if (atLimit) {
        const l = p.words.find(isLoading);
        if (l !== undefined)
          add(
            "loading",
            c,
            p.part,
            `the ${partName(p.part)} still says "${l}" after ${c.second} seconds`,
          );
      }
    }
    const page = partOf(c, "view");
    if (
      c.second >= LIMITS.content &&
      !atLimit &&
      page !== undefined &&
      page.words.length > 0 &&
      page.words.every(isLoading)
    )
      add(
        "loading",
        c,
        page.part,
        `the page shows only "${page.words[0]}" after ${c.second} seconds`,
      );
    if (!atLimit) continue;
    for (const role of REQUIRED) {
      const p = partOf(c, role);
      if (p === undefined || p.words.length === 0)
        add("missing", c, role, `the ${partName(role)} is not drawn`);
    }
    for (const p of c.parts) {
      const d = p.words.find(isDash);
      if (d !== undefined)
        add(
          "no value",
          c,
          p.part,
          `the ${partName(p.part)} shows "${d}" after ${c.second} seconds`,
        );
    }
    for (const n of spec.none ?? []) {
      const said = page?.words.find((w) => n.text.test(w));
      const have = truth[n.truth];
      if (said !== undefined && have !== undefined && have > 0)
        add(
          "none",
          c,
          page?.part ?? "view",
          `the page says "${said}", and fleetctl has ${have}`,
        );
    }
    for (const e of [...(spec.expect ?? []), ...CHROME]) {
      const want = truth[e.truth];
      if (want === undefined) continue;
      const role = e.in ?? "view";
      const p = partOf(c, role);
      if (p === undefined) continue; // a missing part is reported above
      let shown: number | undefined;
      for (const w of p.words) {
        const m = e.find.exec(w.trim());
        if (m?.[1] !== undefined) {
          shown = Number(m[1].replace(/,/g, ""));
          break;
        }
      }
      if (shown === undefined)
        add(
          "count",
          c,
          p.part,
          `${e.what}: not shown, and fleetctl says ${want}`,
        );
      else if (shown !== want)
        add(
          "count",
          c,
          p.part,
          `${e.what}: the window says ${shown}, and fleetctl says ${want}`,
        );
    }
  }
  return out;
}

export interface PageResult {
  spec: PageSpec;
  captures: Capture[];
  findings: Finding[];
}

export interface Report {
  at: string;
  machine: string;
  commit: string;
  truth: Truth;
  pages: PageResult[];
  /** Lines about the run itself: what was started and closed. */
  notes?: string[];
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const attr = (s: string) => esc(s).replace(/"/g, "&quot;");

/** The report page: one row for each FleetView page, green or red, its pictures, and the words of the whole window. */
export function renderReport(r: Report): string {
  const red = r.pages.filter((p) => p.findings.length > 0).length;
  const rows = r.pages
    .map((p) => {
      const bad = p.findings.length > 0;
      const findings = bad
        ? `<ul class="findings">${p.findings
            .map(
              (f) =>
                `<li><b>${esc(f.rule)}</b> at ${f.second} s: ${esc(f.text)}</li>`,
            )
            .join("")}</ul>`
        : '<p class="ok">Nothing wrong was found in any part of the window.</p>';
      const pictures = p.captures
        .map(
          (c) =>
            `<figure><a href="${attr(c.picture)}"><img loading="lazy" src="${attr(c.picture)}" alt="${attr(p.spec.title)} after ${c.second} seconds"></a><figcaption>${c.second} s</figcaption></figure>`,
        )
        .join("");
      const words = p.captures
        .map(
          (c) =>
            `<details><summary>Words of the whole window at ${c.second} s</summary><table class="words">${c.parts
              .map(
                (x) =>
                  `<tr><th>${esc(partName(x.part))}${x.drawing ? " (draw cut off)" : ""}</th><td>${x.words.map((w) => `<span>${esc(w)}</span>`).join(" ")}</td></tr>`,
              )
              .join("")}</table></details>`,
        )
        .join("");
      return `<section id="page-${attr(p.spec.id)}" class="row ${bad ? "red" : "green"}"><h2><span class="mark">${bad ? "RED" : "GREEN"}</span> ${esc(p.spec.title)} <code>${esc(p.spec.go)}</code></h2>${findings}<div class="pictures">${pictures}</div>${words}</section>`;
    })
    .join("\n");
  const index = r.pages
    .map(
      (p) =>
        `<a class="${p.findings.length > 0 ? "red" : "green"}" href="#page-${attr(p.spec.id)}">${esc(p.spec.title)}</a>`,
    )
    .join(" ");
  const truth = Object.entries(r.truth)
    .map(([k, v]) => `${esc(k)} ${v}`)
    .join(" · ");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>FleetView window check</title>
<style>
body{font:14px/1.45 system-ui,sans-serif;margin:24px;background:#f6f6f4;color:#1c1c1c}
h1{margin:0 0 4px}h2{margin:0 0 8px;font-size:17px}code{font-size:12px;color:#666}
.sum{margin:0 0 6px}.index{margin:12px 0 20px;display:flex;flex-wrap:wrap;gap:6px}
.index a{padding:3px 9px;border-radius:4px;text-decoration:none;color:#fff}
.index a.red,.row.red .mark{background:#b3261e}.index a.green,.row.green .mark{background:#1e7d32}
.row{background:#fff;border-left:8px solid;padding:14px 16px;margin:0 0 16px;border-radius:4px}
.row.red{border-color:#b3261e}.row.green{border-color:#1e7d32}
.mark{color:#fff;padding:2px 8px;border-radius:3px;font-size:12px;vertical-align:middle}
.findings{margin:0 0 10px;padding-left:20px}.ok{margin:0 0 10px;color:#1e7d32}
.pictures{display:flex;gap:10px;flex-wrap:wrap}figure{margin:0}
figure img{width:560px;max-width:100%;border:1px solid #ccc;display:block}figcaption{font-size:12px;color:#555}
details{margin-top:8px}table.words{border-collapse:collapse;margin-top:6px}
table.words th{text-align:left;vertical-align:top;padding:3px 12px 3px 0;white-space:nowrap}
table.words td{padding:3px 0}table.words span{background:#eee;border-radius:3px;padding:0 4px;margin:1px;display:inline-block}
</style></head><body>
<h1>FleetView window check</h1>
<p class="sum"><b>${red} of ${r.pages.length} pages red.</b> Run ${esc(r.at)} on ${esc(r.machine)}, commit ${esc(r.commit)}. The real window, hidden, on a throwaway fleet: nothing here is from the real fleet.</p>
<p class="sum">Each page was recorded ${SECONDS.join(", ")} seconds after it was opened. fleetctl on the throwaway fleet says: ${truth || "nothing was read"}.</p>
${r.notes?.length ? `<ul class="notes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
<nav class="index">${index}</nav>
${rows}
</body></html>
`;
}
