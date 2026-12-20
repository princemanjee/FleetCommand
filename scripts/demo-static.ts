// Writes the demo's no-JavaScript copy into assets/demo/player.html (task P24.SS2.SH1.T2).
//
//   bun scripts/demo-static.ts            rewrite the two marked regions from run.json and captions.vtt
//   bun scripts/demo-static.ts --check    exit 1 when player.html is out of step with them
//
// The whole recorded session is written into the page as plain text, and the captions as a list, so that without
// JavaScript (and under prefers-reduced-motion) everything shows at once. Nothing here is typed by hand: each line
// comes from run.json, which `scripts/record-demo.ts` wrote from the real run.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export type RunLine = { t: number; k: "cmd" | "out"; s: string };
export type Run = { version: number; total_ms: number; lines: RunLine[] };
export type Cue = { start: number; end: number; text: string };

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The session as the page holds it: a typed command is a prompt and the command; output is the line itself. */
export function renderTranscript(run: Run): string {
  return run.lines
    .map((l) =>
      l.k === "cmd"
        ? `<span class="demo-cmd"><span class="demo-prompt">$ </span>${esc(l.s)}</span>\n`
        : `${esc(l.s)}\n`,
    )
    .join("");
}

const seconds = (stamp: string): number => {
  const [h, m, s] = stamp.split(":");
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
};

export function parseVtt(vtt: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of vtt.split(/\r?\n\r?\n/)) {
    const rows = block.split(/\r?\n/).filter(Boolean);
    const at = rows.findIndex((r) => r.includes("-->"));
    if (at < 0) continue;
    const [a, b] = (rows[at] as string).split("-->").map((x) => x.trim());
    cues.push({
      start: seconds(a as string),
      end: seconds(b as string),
      text: rows.slice(at + 1).join(" "),
    });
  }
  return cues;
}

const clock = (s: number): string =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function renderCaptions(cues: Cue[]): string {
  return cues
    .map(
      (c) =>
        `<li data-cue-start="${c.start.toFixed(2)}" data-cue-end="${c.end.toFixed(2)}"><time>${clock(c.start)}</time> ${esc(c.text)}</li>\n`,
    )
    .join("");
}

/** Replaces what stands between a region's two marker comments. A function does the replacing, so a `$` in the body
 *  (the prompt is one) is never read as a replacement pattern. */
const fill = (page: string, name: string, body: string): string =>
  page.replace(
    new RegExp(
      `(<!-- demo:${name}:start -->)[\\s\\S]*?(<!-- demo:${name}:end -->)`,
    ),
    (_all, a: string, b: string) => `${a}${body}${b}`,
  );

export function rebuild(page: string, run: Run, vtt: string): string {
  return fill(
    fill(page, "transcript", renderTranscript(run)),
    "captions",
    `\n${renderCaptions(parseVtt(vtt))}`,
  );
}

if (import.meta.main) {
  const dir = resolve(import.meta.dir, "..", "assets", "demo");
  const file = join(dir, "player.html");
  const run = JSON.parse(readFileSync(join(dir, "run.json"), "utf8")) as Run;
  const vtt = readFileSync(join(dir, "captions.vtt"), "utf8");
  const page = readFileSync(file, "utf8");
  const next = rebuild(page, run, vtt);
  if (process.argv.includes("--check")) {
    if (next !== page) {
      console.error(
        "assets/demo/player.html is out of step with run.json or captions.vtt: run `bun scripts/demo-static.ts`",
      );
      process.exit(1);
    }
    console.log("assets/demo/player.html matches run.json and captions.vtt");
  } else {
    writeFileSync(file, next);
    console.log(
      `wrote ${run.lines.length} lines and ${parseVtt(vtt).length} captions into assets/demo/player.html`,
    );
  }
}
