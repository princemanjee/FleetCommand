// The site's demo material (task P24.SS2.SH1.T2): one real run, shown as a replayed Terminal session and a muted,
// captioned video. The files are recorded by `bun scripts/record-demo.ts`; these tests read what it left.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { join, resolve } from "node:path";
import {
  parseVtt,
  type Run,
  renderCaptions,
  renderTranscript,
} from "../scripts/demo-static.ts";

const dir = resolve(import.meta.dir, "..", "assets", "demo");
const read = (f: string): string => readFileSync(join(dir, f), "utf8");
const run = JSON.parse(read("run.json")) as Run & {
  video_ms: number;
  steps: { t: number; v: number; id: string; label: string }[];
};
const page = read("player.html");
const vtt = read("captions.vtt");

test("run.json holds the recorded session: the five steps, in order, with times", () => {
  const cmds = run.lines.filter((l) => l.k === "cmd").map((l) => l.s);
  const want = [
    /^fleetctl bug add /,
    /^fleetctl dispatch /,
    /^fleetctl status$/,
    /^fleetctl answer /,
    /^cd \.fleet\/spacedock\/.* && bun test$/,
    /^fleetctl ship merge /,
  ];
  let at = 0;
  for (const re of want) {
    const i = cmds.findIndex((c, k) => k >= at && re.test(c));
    expect(i, `${re} is in the session`).toBeGreaterThanOrEqual(at);
    at = i + 1;
  }
  expect(run.lines.some((l) => /^ {1,3}3 pass$|\b3 pass\b/.test(l.s))).toBe(
    true,
  );
  expect(run.lines.some((l) => /^merged /.test(l.s))).toBe(true);
  let prev = 0;
  for (const l of run.lines) {
    expect(l.t).toBeGreaterThanOrEqual(prev);
    prev = l.t;
  }
});

test("the page's own copy is exactly run.json and captions.vtt (it shows without JavaScript)", () => {
  expect(page).toContain(
    `<!-- demo:transcript:start -->${renderTranscript(run)}<!-- demo:transcript:end -->`,
  );
  expect(page).toContain(
    `<!-- demo:captions:start -->\n${renderCaptions(parseVtt(vtt))}<!-- demo:captions:end -->`,
  );
});

test("SOURCE.md names the run's source and the script that recorded it", () => {
  const src = read("SOURCE.md");
  expect(src).toContain("scripts/record-demo.ts");
  expect(src).toContain("run.json");
  expect(src).toContain("fleetview.mp4");
  expect(src).toMatch(/scratch Spacedock/i);
});

test("the video is muted, small, with a poster and captions on the same clock as the run", () => {
  for (const f of ["fleetview.mp4", "poster.jpg", "captions.vtt"])
    expect(existsSync(join(dir, f)), f).toBe(true);
  expect(statSync(join(dir, "fleetview.mp4")).size).toBeLessThan(3_000_000);
  expect(statSync(join(dir, "poster.jpg")).size).toBeLessThan(200_000);
  const probe = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type",
      "-of",
      "csv=p=0",
      join(dir, "fleetview.mp4"),
    ],
    { encoding: "utf8" },
  );
  if (probe.status === 0) {
    const kinds = probe.stdout.split(/\s+/).filter(Boolean);
    expect(kinds).toEqual(["video"]); // no audio stream at all
  }
  const cues = parseVtt(vtt);
  expect(cues.length).toBe(run.steps.length);
  cues.forEach((c, i) => {
    expect(c.start).toBeCloseTo((run.steps[i]?.v ?? 0) / 1000, 1);
    expect(c.end).toBeGreaterThan(c.start);
  });
});

test("the markup never autoplays, is muted, has captions and a poster, and loads its script", () => {
  const video = /<video[^>]*>/.exec(page)?.[0] ?? "";
  expect(video).not.toMatch(/\bautoplay\b/);
  expect(video).toMatch(/\bmuted\b/);
  expect(video).toMatch(/\bcontrols\b/);
  expect(video).toMatch(/poster="poster\.jpg"/);
  expect(page).toMatch(/<track kind="captions" src="captions\.vtt"/);
  expect(page).toContain('<script src="player.js" defer>');
  const js = read("player.js");
  expect(js).toContain("prefers-reduced-motion");
  expect(js).not.toMatch(/\.play\(\)/); // the script never starts the video
});

test("nothing private is in the session, the captions or the page: no machine name, home path, key or money", () => {
  const text = `${run.lines.map((l) => l.s).join("\n")}\n${vtt}\n${page}`;
  const names = [
    hostname(),
    hostname().split(".")[0],
    userInfo().username,
    homedir(),
    "/Users/",
  ].filter((n): n is string => typeof n === "string" && n.length > 2);
  for (const n of names)
    expect(text.toLowerCase(), n).not.toContain(n.toLowerCase());
  expect(text).not.toMatch(
    /\bsk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|AKIA[A-Z0-9]{8,}/,
  );
  expect(run.lines.map((l) => l.s).join("\n")).not.toMatch(
    /\$\s?\d|\bUSD\b|\bcost\b/i,
  );
});
