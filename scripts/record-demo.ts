// Records the site's demo material from ONE real run (task P24.SS2.SH1.T2).
//
//   bun scripts/record-demo.ts [out folder]      (default: assets/demo)
//
// It makes a scratch Spacedock (a tiny shop repo) in /tmp/fleet-demo with a fleet home and a private herdr-core of its
// own, so the owner's fleet, windows and cores are never touched. Then it runs the real fleetctl commands in order:
// commission, a bug filed (which starts with an Intake: questions, spec and tickets, not a fix Task at once), its
// Intake Task dispatched to a real Claude Code agent (Haiku), the agent's questions answered, and the resulting spec
// and backlog fix tickets shown. While that runs, a private FleetView window (placed off every screen)
// is shot about twice a second with `herdr-app shot`. Both records share one clock (milliseconds from the first
// command), so the replay and the video are the same run.
//
// Writes into the out folder: run.json (every line the commands printed, with its time), fleetview.mp4 (muted),
// poster.jpg, captions.vtt. SOURCE.md is written by hand beside them and names this script.
//
// Nothing private may reach the output: the script scans run.json for the machine name, the user name and home path,
// and key- or money-shaped text, and stops if it finds one. Every video frame is cropped to the page content (no
// sidebar, header or status bar, which name this machine and its folders), and the text in the cropped frames is read
// with tesseract and scanned the same way.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const REPO = resolve(import.meta.dir, "..");
const out = resolve(process.argv[2] ?? join(REPO, "assets", "demo"));
const ROOT = "/tmp/fleet-demo";
const HOME = join(ROOT, "home");
const SHOP = join(ROOT, "shop");
const BIN = join(ROOT, "bin");
const TASK = "P1.SS1.SH1.T1";

const { startCore } = await import("../dev/dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");

const which = (p: string): string =>
  spawnSync("sh", ["-c", `command -v ${p}`], { encoding: "utf8" })
    .stdout.split(/\r?\n/)[0]
    ?.trim() as string;
const hc = which("hc");
const app = findHerdrApp({ includeDefault: true }) as string;
const ffmpeg = which("ffmpeg");
if (!hc || !app || !ffmpeg) throw new Error("needs hc, herdr-app and ffmpeg");

// ---- the scratch Spacedock -------------------------------------------------------------------------------------
if (existsSync(ROOT)) rmSync(ROOT, { recursive: true, force: true });
mkdirSync(BIN, { recursive: true });
mkdirSync(HOME, { recursive: true });
mkdirSync(SHOP, { recursive: true });
const wrapper = join(BIN, "fleetctl");
writeFileSync(
  wrapper,
  `#!/bin/sh\nexec bun ${join(REPO, "src", "cli.ts")} "$@"\n`,
);
chmodSync(wrapper, 0o755);
// A name for the fleet that is not this machine's.
writeFileSync(
  join(HOME, "settings.json"),
  `${JSON.stringify(
    {
      schema_version: 1,
      fleet_name: "demo",
      name: "demo",
      starfleet_command: null,
      min_free_disk_gb: 1,
    },
    null,
    2,
  )}\n`,
);
const core = startCore(hc, HOME);
const env: Record<string, string | undefined> = {
  ...core.env,
  FLEET_HOME: HOME,
  PATH: `${BIN}:${process.env.PATH}`,
  FLEETCTL_NO_ALERTS: "1",
  GIT_AUTHOR_NAME: "demo",
  GIT_AUTHOR_EMAIL: "demo@example.com",
  GIT_COMMITTER_NAME: "demo",
  GIT_COMMITTER_EMAIL: "demo@example.com",
};
const sh = (cmd: string, cwd = SHOP): string => {
  const r = spawnSync("sh", ["-c", cmd], { cwd, env, encoding: "utf8" });
  return `${r.stdout}${r.stderr}`;
};
writeFileSync(
  join(SHOP, "cart.js"),
  "export function total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}\n",
);
writeFileSync(
  join(SHOP, "cart.test.js"),
  'import { expect, test } from "bun:test";\nimport { total } from "./cart.js";\n\ntest("an empty cart totals 0", () => {\n  expect(total([])).toBe(0);\n});\n\ntest("two of a 5.00 item add up to 10.00", () => {\n  expect(total([{ price: 5, qty: 2 }])).toBe(10);\n});\n',
);
writeFileSync(join(SHOP, "README.md"), "# Shop\n");
// Present from the start with the `test` and `check` scripts an agent's brief asks it to run, so the agent has no
// reason to change it (the merge guard refuses a branch that changes a package.json script its Task does not name).
writeFileSync(
  join(SHOP, "package.json"),
  `${JSON.stringify(
    {
      name: "shop",
      private: true,
      type: "module",
      scripts: { test: "bun test", check: "bun test" },
    },
    null,
    2,
  )}\n`,
);
sh("git init -q -b main && git add . && git commit -qm 'a small shop'");

// ---- the private FleetView window ------------------------------------------------------------------------------
const appHome = mkdtempSync(join(tmpdir(), "fh-demo-"));
const wenv = { ...env, HERDR_APP_HOME: appHome, HERDR_APP_PATH: app };
const wrun = (a: string[]) =>
  spawnSync(app, a, { env: wenv, encoding: "utf8", timeout: 30_000 });
const il: string[] = [];
const ic = runInstallCommand(["ui"], {
  out: (l: string) => il.push(l),
  err: (l: string) => il.push(l),
  herdrHome: appHome,
  env: wenv,
  srcDir: join(REPO, "src"),
  execPath: process.execPath,
  ask: () => false,
});
if (ic !== 0) throw new Error(`install ui: ${il.join("\n")}`);
writeFileSync(
  join(appHome, "shared.json"),
  JSON.stringify({ "frame.welcomed": "finished" }),
);
writeFileSync(
  join(appHome, "window.json"),
  JSON.stringify({ state: "windowed", bounds: [30000, 30000, 1600, 900] }),
);
const framesDir = mkdtempSync(join(tmpdir(), "fd-frames-"));
// A window reads its lists when it opens and a page keeps what it read, so a window opened before an event does not
// show it. The run opens a new window when the agent's question is waiting, and shows that page in the new one.
let kid: ReturnType<typeof spawn> | undefined;
const startWindow = async (): Promise<void> => {
  kid = spawn(app, [], { env: wenv, stdio: "ignore", detached: true });
  kid.unref();
  for (let i = 0; wrun(["status"]).status !== 0; i++) {
    if (i > 120) throw new Error("no window");
    await sleep(500);
  }
  wrun(["do", "layout.switch", "--name", "fleet-view"]);
  await sleep(8000);
};
const stopWindow = async (): Promise<void> => {
  wrun(["do", "app.quit"]);
  await sleep(1500);
  try {
    if (kid?.pid) process.kill(kid.pid);
  } catch {}
  kid = undefined;
};

// ---- the two records, on one clock -----------------------------------------------------------------------------
type Line = { t: number; k: "cmd" | "out"; s: string };
type Step = { t: number; id: string; label: string };
const lines: Line[] = [];
const steps: Step[] = [];
const frames: { t: number; file: string }[] = [];
let t0 = 0;
const now = (): number => Date.now() - t0;
let capturing = false;
let n = 0;
const shoot = (): void => {
  if (!capturing) return;
  const file = join(framesDir, `f${String(n++).padStart(5, "0")}.png`);
  const t = now();
  if (wrun(["shot", file]).status === 0) frames.push({ t, file });
};
// Each page FleetView shows is cropped to its content when the video is made: the sidebar tree, the header and the
// status bar name this machine and its folders, so they never reach the video. `box` is [x, y, width, height] in the
// 1600 x 900 window. A frame is kept only when the text read from its crop matches `must`: a page still loading,
// or showing a list that has not caught up, is not in the video. A page with no entry here is never in the video.
const CROPS: Record<
  string,
  { box: [number, number, number, number]; must: RegExp }
> = {
  "go:bugs": { box: [48, 0, 1530, 430], must: /reported/ },
  // The decision card alone: the line above it names this machine. Cut for the window without the sidebar; if the
  // sidebar shows, the machine name in it is found by the text scan and the run stops.
  "go:decisions": {
    box: [70, 285, 1490, 385],
    must: /waiting on p1|recommended/,
  },
};
const viewLog: { t: number; v: string }[] = [];
const view = (v: string): void => {
  viewLog.push({ t: t0 ? now() : -1, v });
  wrun(["do", `fleet-view.${v}`]);
};
// A page reads its list when it opens and does not follow changes, so each is opened afresh by way of the project's
// Overview (which is in no CROPS entry, so no frame of it reaches the video). Frames taken before the page has
// filled are left out of the video (SETTLE_MS).
const open = async (v: string): Promise<void> => {
  view("go:project:shop");
  await sleep(2500);
  view(v);
};

/** Runs one real command; every line it prints is recorded with the time it arrived. */
async function record(
  shown: string,
  cmd: string,
  cwd = SHOP,
  label?: { id: string; label: string },
): Promise<string> {
  if (label) steps.push({ t: now(), id: label.id, label: label.label });
  lines.push({ t: now(), k: "cmd", s: shown });
  await sleep(400);
  const kidp = spawn("sh", ["-c", cmd], { cwd, env });
  let buf = "";
  let all = "";
  const push = (chunk: Buffer): void => {
    buf += chunk.toString();
    all += chunk.toString();
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      lines.push({ t: now(), k: "out", s: buf.slice(0, i) });
      buf = buf.slice(i + 1);
    }
  };
  kidp.stdout.on("data", push);
  kidp.stderr.on("data", push);
  await new Promise((r) => kidp.on("close", r));
  if (buf) lines.push({ t: now(), k: "out", s: buf });
  await sleep(900);
  return all;
}
const quiet = (cmd: string): string => sh(cmd);

async function waitFor(
  what: string,
  test: () => RegExpMatchArray | null,
  seconds: number,
): Promise<RegExpMatchArray> {
  for (let i = 0; i < seconds * 2; i++) {
    const m = test();
    if (m) return m;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const timer = setInterval(shoot, 500);
let failure: unknown;
try {
  await startWindow();
  // The Spacedock is commissioned before the clock starts so the window already lists it.
  quiet("fleetctl commission .");
  writeFileSync(
    join(SHOP, ".fleet", "ops.toml"),
    'schema_version = 1\nland = { auto = false }\n\n[verify]\ncheck = "bun test"\n',
  );
  await open("go:bugs");
  await sleep(5000);

  t0 = Date.now();
  capturing = true;
  shoot();
  await sleep(1500);

  // 1. A bug is filed (it starts with an Intake Task: questions, spec and tickets).
  await record(
    'fleetctl bug add --project shop --title "Cart total ignores quantity" --happens "Two of a 5.00 item add up to 5.00" --should "Two of a 5.00 item add up to 10.00" --steps "Old carts hold items with no qty. This is a product choice (--category taste): ask the owner first whether such an item counts as 1 or 0." --severity high',
    'fleetctl bug add --project shop --title "Cart total ignores quantity" --happens "Two of a 5.00 item add up to 5.00" --should "Two of a 5.00 item add up to 10.00" --steps "Old carts hold items with no qty. This is a product choice (--category taste): ask the owner first whether such an item counts as 1 or 0." --severity high',
    SHOP,
    {
      id: "bug",
      label:
        "A bug is filed; its Intake starts with questions, a spec and tickets",
    },
  );
  await sleep(1000);
  await open("go:bugs"); // opened again to show the new bug
  await sleep(5500);

  // 2. The Intake Task is dispatched to a real agent.
  await record(
    `fleetctl dispatch ${TASK} --class claude-code --model haiku`,
    `fleetctl dispatch ${TASK} --class claude-code --model haiku --no-window`,
    SHOP,
    { id: "dispatch", label: "The Intake Task is dispatched to an agent" },
  );
  await open("go:bugs"); // the bug's Intake is now running

  // 3. The agent asks the bug's questions; the owner answers.
  const dm = await waitFor(
    "the agent's decision",
    () =>
      /P\d+\.SS\d+\.SH\d+\.T\d+\.D\d+/.exec(
        quiet("fleetctl status"),
      ) as RegExpMatchArray | null,
    240,
  );
  // If a small model filed the question as routine, pass it up so the owner sees it on the Decisions page.
  for (let hop = 0; hop < 4; hop++) {
    const st = quiet("fleetctl status");
    if (!new RegExp(`HELD BY .* ${dm[0].replace(/\./g, "\\.")}\\b`).test(st))
      break;
    quiet(
      `fleetctl hold up ${dm[0]} "Product choice for old carts: the owner decides."`,
    );
  }
  const fresh = stopWindow().then(startWindow); // the new window reads the waiting question as it opens
  await record("fleetctl status", "fleetctl status", SHOP, {
    id: "decision",
    label: "The agent stops to ask the bug's questions",
  });
  await fresh;
  await open("go:decisions");
  // screen fleet can take ~25s when other fleets are reachable; give the Decisions page time to render the card.
  await sleep(35000);
  await record(
    `fleetctl answer ${dm[0]} --option 1 --words "Count it as 1."`,
    `fleetctl answer ${dm[0]} --option 1 --words "Count it as 1."`,
  );

  // 4. The Intake finishes: it wrote the grill record, spec and backlog fix tickets (nothing is built yet).
  await waitFor(
    "the agent to finish",
    () => /\[review\]|done .*:/.exec(quiet("fleetctl status")),
    300,
  );
  await open("go:bugs");
  await sleep(1500);
  await record("fleetctl status", "fleetctl status", SHOP, {
    id: "done",
    label: "The Intake finishes its questions, spec and tickets",
  });
  await record("fleetctl plan list", "fleetctl plan list", SHOP, {
    id: "tickets",
    label: "The bug's fix tickets wait in the backlog",
  });
  await record(`fleetctl berth diff ${TASK}`, `fleetctl berth diff ${TASK}`);
  await sleep(1500);

  // 5. The bug stays open with its backlog fix Task waiting for the owner's go.
  await open("go:bugs");
  await record(
    "fleetctl bug show B1 --project shop",
    "fleetctl bug show B1 --project shop",
    SHOP,
    { id: "open", label: "The bug waits for the owner's go on its tickets" },
  );
  await sleep(8000);
} catch (e) {
  failure = e;
} finally {
  clearInterval(timer);
  capturing = false;
  await stopWindow();
  quiet(`fleetctl teardown ${TASK}`);
  core.stop();
  rmSync(appHome, { recursive: true, force: true, maxRetries: 5 });
}
if (failure) {
  rmSync(framesDir, { recursive: true, force: true });
  throw failure;
}
const total = now();

// ---- privacy scan of the lines ---------------------------------------------------------------------------------
const secretsLike = [
  /\bsk-[A-Za-z0-9_-]{8,}/,
  /\bghp_[A-Za-z0-9]{8,}/,
  /\bAKIA[A-Z0-9]{8,}/,
  /Bearer\s+\S{8,}/,
  /\$\s?\d/,
  /\bUSD\b/,
  /\bcost\b/i,
];
const names = [
  ...new Set(
    [
      hostname(),
      hostname().split(".")[0],
      userInfo().username,
      homedir(),
      "/Users/",
    ].filter((x): x is string => Boolean(x) && (x as string).length > 2),
  ),
];
const bad: string[] = [];
for (const l of lines) {
  for (const nme of names)
    if (l.s.toLowerCase().includes(nme.toLowerCase()))
      bad.push(`${nme}: ${l.s}`);
  for (const re of secretsLike) if (re.test(l.s)) bad.push(`${re}: ${l.s}`);
}
if (bad.length) {
  rmSync(framesDir, { recursive: true, force: true });
  throw new Error(`private text in the recording:\n${bad.join("\n")}`);
}

// ---- the video: frames on the shared clock, cropped to the page, kept only when the page shows -------------------
// A frame taken within SETTLE_MS of a page change may still show the page before it, which the new crop does not
// fit: it is left out and the last kept frame stays on screen.
const SETTLE_MS: Record<string, number> = {
  "go:bugs": 4000,
  "go:decisions": 5000,
};
const viewAt = (t: number): { v: string; since: number } => {
  let cur = { v: "", since: -1 };
  for (const e of viewLog) if (e.t <= t) cur = { v: e.v, since: e.t };
  return cur;
};
const tess = which("tesseract");
if (!tess)
  throw new Error(
    "needs tesseract: the video's text is read to keep only frames that show their page and to scan for private text",
  );
// Text of a cropped frame, read at twice its size (the type is small). Equal pictures are read once.
const readCache = new Map<string, string>();
const textOf = (file: string): string => {
  const key = createHash("md5").update(readFileSync(file)).digest("hex");
  const hit = readCache.get(key);
  if (hit !== undefined) return hit;
  const big = file.replace(/\.c\.png$/, ".big.png");
  const up = spawnSync(
    ffmpeg,
    ["-y", "-loglevel", "error", "-i", file, "-vf", "scale=iw*3:ih*3", big],
    { encoding: "utf8" },
  );
  if (up.status !== 0) throw new Error(`enlarge: ${up.stderr}`);
  const r = spawnSync(tess, [big, "-", "--psm", "11"], { encoding: "utf8" });
  const text = (r.stdout ?? "").toLowerCase();
  readCache.set(key, text);
  return text;
};
type Kept = { t: number; file: string; text: string; v: string };
const good: Kept[] = [];
for (const f of frames) {
  const { v, since } = viewAt(f.t);
  const spec = CROPS[v];
  if (!spec || (since >= 0 && f.t - since < (SETTLE_MS[v] ?? 5000))) continue;
  const [x, y, w, h] = spec.box;
  const file = f.file.replace(/\.png$/, ".c.png");
  const r = spawnSync(
    ffmpeg,
    [
      "-y",
      "-loglevel",
      "error",
      "-i",
      f.file,
      "-vf",
      `crop=${w}:${h}:${x}:${y},scale=1280:360:force_original_aspect_ratio=decrease,pad=1280:360:(ow-iw)/2:(oh-ih)/2:color=0xfafafa`,
      file,
    ],
    { encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`crop: ${r.stderr}`);
  const text = textOf(file);
  if (spec.must.test(text)) good.push({ t: f.t, file, text, v });
  else if (v === "go:decisions" && f.t % 2 < 1)
    // a look at what the page showed instead (kept in the scratch folder only, never in the output)
    copyFileSync(f.file, join(ROOT, `raw-${v.replace(/\W/g, "_")}-${f.t}.png`));
}
if (!good.length) throw new Error("no frame of the video showed its page");

// Long still stretches (an agent working) are shortened to HOLD_MS in the video. `warp` maps a time in the run to
// its place in the video, so the captions, and the steps in run.json, keep to the same real moments.
const HOLD_MS = 2000;
const shown: number[] = good.map((f, i) =>
  Math.min(
    (good[i + 1]?.t ?? total) - f.t,
    i === good.length - 1 ? 3000 : HOLD_MS,
  ),
);
const starts: number[] = [];
shown.reduce((acc, d, i) => {
  starts[i] = acc;
  return acc + d;
}, 0);
const videoTotal = (starts.at(-1) ?? 0) + (shown.at(-1) ?? 0);
const warp = (t: number): number => {
  let i = 0;
  for (let k = 0; k < good.length; k++) if ((good[k] as Kept).t <= t) i = k;
  const f = good[i] as Kept;
  return (
    (starts[i] as number) + Math.min(Math.max(t - f.t, 0), shown[i] as number)
  );
};

// ---- write run.json (each step also carries its time in the video, `v`) ----------------------------------------
mkdirSync(out, { recursive: true });
const vsteps = steps.map((s) => ({ ...s, v: Math.round(warp(s.t)) }));
writeFileSync(
  join(out, "run.json"),
  `${JSON.stringify({ version: 1, total_ms: total, video_ms: Math.round(videoTotal), steps: vsteps, lines }, null, 1)}\n`,
);

const list: string[] = [];
good.forEach((f, i) => {
  list.push(
    `file '${f.file}'`,
    `duration ${Math.max(0.05, (shown[i] as number) / 1000)}`,
  );
});
const last = good.at(-1) as Kept;
list.push(`file '${last.file}'`);
const listFile = join(framesDir, "list.txt");
writeFileSync(listFile, `${list.join("\n")}\n`);
const enc = spawnSync(
  ffmpeg,
  [
    "-y",
    "-loglevel",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    listFile,
    "-an",
    "-vf",
    "fps=10,format=yuv420p",
    "-c:v",
    "libx264",
    "-crf",
    "30",
    "-preset",
    "slow",
    "-movflags",
    "+faststart",
    join(out, "fleetview.mp4"),
  ],
  { encoding: "utf8" },
);
if (enc.status !== 0) throw new Error(`ffmpeg: ${enc.stderr}`);

// The poster: the decision card waiting, cropped the same way.
const posterFrame = good.find((f) => f.v === "go:decisions") ?? last;
const p = spawnSync(
  ffmpeg,
  [
    "-y",
    "-loglevel",
    "error",
    "-i",
    posterFrame.file,
    "-q:v",
    "5",
    join(out, "poster.jpg"),
  ],
  { encoding: "utf8" },
);
if (p.status !== 0) throw new Error(`poster: ${p.stderr}`);

// ---- captions: one cue per step, on the video's clock ---------------------------------------------------------
const stamp = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  const f = (v: number, w = 2): string => String(v).padStart(w, "0");
  return `${f(Math.floor(s / 3600))}:${f(Math.floor(s / 60) % 60)}:${f(s % 60)}.${f(Math.round(ms % 1000), 3)}`;
};
const cues = vsteps.map((s, i) => {
  // A cue ends where the next begins, so two never overlap.
  const end = vsteps[i + 1]
    ? (vsteps[i + 1] as { v: number }).v - 50
    : videoTotal;
  return `${i + 1}\n${stamp(s.v)} --> ${stamp(Math.max(end, s.v + 500))}\n${s.label}\n`;
});
writeFileSync(join(out, "captions.vtt"), `WEBVTT\n\n${cues.join("\n")}`);

// ---- scan of what the video shows: private words, and the pages it must have shown ---------------------------
const seen: string[] = [];
const expect: [string, RegExp][] = [
  ["the Bugs page with the bug open", /open 1/],
  ["the Bugs page with the bug's Intake running", /fixing 1/],
  ["the decision card waiting", /waiting on p1|recommended/],
];
const showed = new Set<string>();
for (const f of good) {
  for (const nme of names)
    if (f.text.includes(nme.toLowerCase())) seen.push(`${nme} at ${f.t} ms`);
  if (/\/users\/|\$\s?\d|\bsk-[a-z0-9]{8,}/.test(f.text))
    seen.push(`a path, money or key-shaped text at ${f.t} ms`);
  for (const [what, re] of expect) if (re.test(f.text)) showed.add(what);
}
for (const [what] of expect)
  if (!showed.has(what)) seen.push(`the video never shows ${what}`);

// Keep the cropped frames beside the build for a look, then clear the rest.
const keep = join(ROOT, "frames");
mkdirSync(keep, { recursive: true });
for (const f of good) copyFileSync(f.file, join(keep, basename(f.file)));
rmSync(framesDir, { recursive: true, force: true });
if (seen.length)
  throw new Error(`the video failed its scan:\n${seen.join("\n")}`);
console.log(
  `recorded ${lines.length} lines; video ${(videoTotal / 1000).toFixed(0)} s from ${good.length} of ${frames.length} frames (run ${(total / 1000).toFixed(0)} s) -> ${out}`,
);
