// Task P33.SS1.SH2.T9 proof: Start work NOW, Close for new Tasks and the dialog that splits a ticket, in the real Herdr window,
// never shown, on a throwaway fleet with one made-up project. The clicks and keys are real events for that one window
// (openPointerWindow of dev/p33-menu-window.ts), and the window runs the real fleetctl.
//   bun dev/p33-split-ticket-window.ts <out folder> now|split|press|agent
// "now": try-it steps 1, 2 and 8. "split": steps 3 to 7. "press": what a press soon after a Move opens. "agent": step 4 of
// P33.SS1.SH2.T3, the dialog on a ticket with an agent at work. One window at a time, each part
// under two minutes. The Director is the real one, asked as the watcher is asked, with stand-ins for what it would start
// and for what it reads of this machine: no agent is ever started. Mac only, as the pointer.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Terminal } from "../src/herdr/types.ts";
import { fsIsFile, resolveProgram } from "../src/paths.ts";
import type { PlanItem } from "../src/plan-store.ts";
import type { Capture } from "../src/window-check.ts";
import { unwritten } from "../src/window-check-buttons.ts";
import type { ReadLine } from "../src/window-check-proof.ts";
import { openPointerWindow, type PointerWindow } from "./p33-menu-window.ts";
import { pictureReader } from "./window-check-read.ts";

const WIDE = 1500;
const HIGH = 1000;
const LIMIT_MS = 115_000;
const began = Date.now();
const SHIP = "P1.SS1.SH1";
const T = (k: number) => `${SHIP}.T${k}`;
const DESC =
  "Draw the pier and its rail.\nIt is done when both are in the harbour.\n\nTry it:\n1. Run `bun test test/pier.test.ts`: it passes.\n2. The pier is drawn (by eye in the window).\n3. The rail is red (by eye in the window).\nFiles: src/pier.ts, src/rail.ts";
const ITEMS: [string, string, object?][] = [
  ["P1", "Harbour lights"],
  ["P2", "Boat house"],
  ["P3", "Tea room"],
  ["P1.SS1", "Moorings"],
  [SHIP, "First pier"],
  [T(1), "Draw the pier", { desc: DESC }],
  [T(2), "Paint the pier"],
  [T(3), "Sweep the pier"],
  [T(4), "Light the pier"],
  [T(5), "Close the gate"],
];
const LEVEL = ["epic", "feature", "sprint", "task"];

// The window is the owner's on a made-up fleet, also when an agent runs this: a split is refused to an agent.
for (const name of ["FLEET_COMMANDER_TASK", "HC_TERMINAL_ID"])
  delete process.env[name];
const part = process.argv[3] ?? "";
if (!["now", "split", "press", "agent"].includes(part))
  throw new Error("say: now, split, press or agent");
const out = resolve(process.argv[2] as string);
mkdirSync(out, { recursive: true });
const root = realpathSync(mkdtempSync(join(tmpdir(), "fc-p33-")));
const home = join(root, "home");
const appHome = join(root, "herdr");
const proj = join(root, "Harbour");
for (const d of [home, appHome, proj]) mkdirSync(d);
process.env.FLEET_HOME = home;
const { commission } = await import("../src/commission.ts");
const { startCore } = await import("./dev-gate.ts");
const { findHerdrApp, runInstallCommand } = await import("../src/install.ts");
const { createDirectorRuntime, runDirectorPass } = await import(
  "../src/director.ts"
);
const { answerOf, passAsked, writeAnswer } = await import(
  "../src/director-now.ts"
);
const { watcherPaths } = await import("../src/watcher.ts");
const { acceptItem, setItem, updatePlan } = await import(
  "../src/plan-store.ts"
);
const { CLASS_LABEL } = await import("../src/adapters.ts");
const { LABEL_ROLE, LABEL_SPACEDOCK, LABEL_TASK } = await import(
  "../src/dispatch.ts"
);

const git = (...a: string[]) => spawnSync("git", ["-C", proj, ...a]);
git("init", "-q", "-b", "main");
git(
  ...["-c", "user.email=p@x", "-c", "user.name=p", "commit", "-q"],
  ...["--allow-empty", "-m", "start"],
);
commission(proj);
writeFileSync(
  join(proj, ".fleet", "ops.toml"),
  `schema_version = 1
name = "Harbour"

[director]
start = false
classes = ["claude-code"]

[director.caps]
claude-code = 1

[[director.machines]]
name = "mac"
max_cloud = 1
max_local = 0
`,
);

let failed = 0;
const say = (ok: boolean, what: string, more = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok     " : "FAILED "} ${what}${more && ` (${more})`}`);
};
const reader = pictureReader(root);
if ("none" in reader) throw new Error(reader.none);
const hc = resolveProgram("hc", {
  platform: "darwin",
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile("darwin"),
});
if (hc === undefined) throw new Error("no hc on PATH");
const app = findHerdrApp({ includeDefault: true }) as string;
// The core and the window have a home of their own: the stand-in agent's conversation is looked for there, and the window guesses the
// fleet home from it until fleetctl has named it. With the real one it showed the real First Mate's messages.
const user = join(root, "user");
mkdirSync(user);
process.env.HOME = user;
const core = startCore(hc, home);
const env: Record<string, string | undefined> = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
};
const planFile = join(proj, ".fleet", "ledger", "plan.json");
let ref = 0;
const imported = join(root, "plan.json");
writeFileSync(
  imported,
  JSON.stringify({
    project: "Harbour",
    title: "Harbour",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: ITEMS.map(([id, title, more]) => {
      const level = LEVEL[id.split(".").length - 1];
      return {
        id,
        level,
        parent: id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null,
        title,
        status: "backlog",
        desc: `${title}.\nTry it:\n1. Look at it (by eye in the window).\nFiles: src/${id.toLowerCase()}.ts`,
        ...(level === "task" ? { ref: ++ref, after: [] } : {}),
        ...more,
      };
    }),
  }),
);
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
const made = spawnSync(
  process.execPath,
  [cli, "plan", "import", imported, "--root", proj],
  { cwd: root, encoding: "utf8", env: core.env, timeout: 60_000 },
);
if (made.status !== 0) throw new Error(`plan import: ${made.stderr}`);
const items = (): PlanItem[] =>
  JSON.parse(readFileSync(planFile, "utf8")).items;
const inPlan = (id: string) => items().find((x) => x.id === id) as PlanItem;

// ---- the Director: the real pass, on stand-ins for the machine, its logins and the start
const agents: Terminal[] = [];
const started: string[] = [];
const agent = (task: string) =>
  agents.push({
    address: `t${agents.length + 1}`,
    argv: ["stand-in"],
    cols: 80,
    rows: 24,
    created_ms: Date.now(),
    cwd: proj,
    state: "live",
    labels: {
      [CLASS_LABEL]: "claude-code",
      [LABEL_ROLE]: "commander",
      [LABEL_SPACEDOCK]: "Harbour",
      [LABEL_TASK]: task,
    },
  } as unknown as Terminal);
const runtime = createDirectorRuntime();
const pass = () =>
  runDirectorPass(runtime, {
    fleetHome: home,
    self: "mac",
    awaitLogins: true,
    list: async () => ({ terminals: [...agents], machines: [] }),
    freeGb: async () => 64,
    checkHere: async () => ({
      "claude-code": {
        signedIn: true,
        detail: "stand-in: signed in",
        at: new Date().toISOString(),
      },
    }),
    fleetctlOn: async () => ({ code: 127, out: "stand-in: none there" }),
    startTask: async (req) => {
      const id = req.start.task.id;
      started.push(id);
      agent(id);
      await setItem(proj, id, { status: "doing" });
      return { ok: true };
    },
  });
// The watcher's lock is held by this process, so fleetctl asks here instead of starting anything by itself.
const lock = watcherPaths(home);
mkdirSync(lock.dir, { recursive: true });
let answered = 0;
let passing = false;
const watching = setInterval(() => {
  writeFileSync(
    lock.pid,
    JSON.stringify({
      pid: process.pid,
      token: "stand-in",
      started: new Date(began).toISOString(),
    }),
  );
  if (passing || !passAsked(home, answered)) return;
  passing = true;
  answered = Date.now();
  const at = answered;
  pass()
    .then((r) => writeAnswer(home, at, true, answerOf(r)))
    .catch((e) => say(false, `the Director's pass: ${e}`))
    .finally(() => {
      passing = false;
    });
}, 200);

// ---- the window
const run = (...a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
let win: PointerWindow | undefined;
let logs = 0;
const inTime = () => {
  if (Date.now() - began > LIMIT_MS)
    throw new Error("two minutes are over: the window is closed");
};
async function openWindow() {
  win = openPointerWindow(
    {
      app,
      env,
      appHome,
      name: `fc-proof-p33-${part}-${process.pid}`,
      log: join(out, `window-${part}-${++logs}.log`),
    },
    root,
  );
  for (let i = 0; run("status").status !== 0; i++) {
    if (i > 60) throw new Error("no window");
    await sleep(500);
  }
  run("do", "layout.switch", "--name", "fleet-view");
  await sleep(3000);
  run("do", "fleet-view.go:project:Harbour@plan");
  for (let i = 0; i < 12; i++) {
    await sleep(1000);
    if (shows(await look(""), "Harbour lights")) break;
  }
  // The first Planet is open; the arrows before the two levels under it open them.
  // A Task's title stands on its card already: twice, once its row is there too.
  for (const [i, title] of ["Moorings", "First pier"].entries())
    if (all(now, i ? "Paint the pier" : "First pier").length <= i) {
      await click({ x: 328 + 16 * i, y: spot(title).y });
      await look("");
    }
}
type Spot = { x: number; y: number };
let now: ReadLine[] = [];
let shots = 0;
const shot = async (f: string): Promise<ReadLine[]> => {
  const r = run("shot", f);
  if (r.status !== 0) throw new Error(`no picture: ${r.stderr}`);
  const got = (await reader.read([f])).get(f);
  if (!got) throw new Error(`${f} could not be read`);
  const k = got.width / WIDE;
  return got.lines.map((l) => ({
    ...l,
    x: l.x / k,
    y: l.y / k,
    w: l.w / k,
    h: l.h / k,
  }));
};
/** The window once it stood still, kept under `name` ("" for one that is not kept), and every line of text in it. */
async function look(name: string) {
  inTime();
  for (let i = 0; i < 3; i++) {
    win?.draw();
    await sleep(120);
  }
  now = await shot(
    name
      ? join(out, `${part}-${String(++shots).padStart(2, "0")}-${name}.png`)
      : join(root, "seen.png"),
  );
  return now;
}
const all = (lines: ReadLine[], text: string | RegExp) =>
  lines.filter((l) =>
    typeof text === "string" ? l.text.includes(text) : text.test(l.text),
  );
const shows = (lines: ReadLine[], text: string | RegExp) =>
  all(lines, text).length > 0;
/** The middle of a text in the last picture: the one nearest to `by`, else the highest. */
function spot(text: string | RegExp, by?: Spot): Spot {
  const far = (p: Spot) => (by ? Math.hypot(p.x - by.x, p.y - by.y) : p.y);
  const [first] = all(now, text)
    .map((l) => ({
      x: Math.round(l.x + l.w / 2),
      y: Math.round(l.y + l.h / 2),
    }))
    .sort((a, b) => far(a) - far(b));
  if (!first) throw new Error(`"${text}" is not on the screen`);
  return first;
}
const send = async (...lines: string[]) => {
  inTime();
  for (const l of lines) await win?.send(l);
};
const right = (p: Spot) =>
  send(`move ${p.x} ${p.y}`, `rdown ${p.x} ${p.y}\nrup ${p.x} ${p.y}`);
const click = (p: Spot) =>
  send(`move ${p.x} ${p.y}`, `down ${p.x} ${p.y}\nup ${p.x} ${p.y}`);
const rest = async (p: Spot) => {
  await send(`move ${p.x - 4} ${p.y}`, `move ${p.x} ${p.y}`);
  await sleep(400);
};
const type = (words: string) =>
  send([...words].map((c) => `key ${c}`).join("\n"));
/** Opens the menu of the row with `title` and gives the picture. */
async function menuOn(title: string, name = "") {
  const at = spot(title);
  await right(at);
  await look(name);
  return at;
}
/** Looks until `text` is there, at most `s` seconds. */
async function until(text: string | RegExp, s: number, name: string) {
  const from = Date.now();
  while (Date.now() - from < s * 1000) {
    if (shows(await look(""), text)) break;
    await sleep(400);
  }
  await look(name);
  return Math.round((Date.now() - from) / 1000);
}
let asked = 0;
/** Every control on the screen has its line in the button check. */
async function written(what: string) {
  win?.draw();
  const tag = `s${++asked}`;
  run("do", `fleet-view.words:${tag}`);
  const f = join(appHome, "mods", "fleet-view", ".gen", "window-words.json");
  for (let i = 0; i < 30; i++) {
    await sleep(200);
    let got: { tag?: string; parts?: unknown } = {};
    try {
      got = JSON.parse(readFileSync(f, "utf8"));
    } catch {}
    if (got.tag !== tag) continue;
    const seen = got.parts as Capture["parts"];
    const no = unwritten("project-plan", [
      { parts: seen } as unknown as Capture,
    ]).filter((x) => /^(view|ticketsplit)/.test(x.part));
    say(
      no.length === 0,
      `every control of ${what} has its line in the button check`,
      no.map((x) => `${x.part}: ${x.control.name}`).join(", "),
    );
    return;
  }
  say(false, `the window does not say the words of ${what}`);
}

/** Steps 1, 2 and 8, and a press soon after a Move. */
async function startNow() {
  // A project with accepted work, as a running one has: a new one starts nothing before its spec is approved.
  await acceptItem(proj, T(2), "stand-in: accepted");
  await setItem(proj, T(2), { status: "done" });
  // One agent has the only place, and T3 was authorized before.
  agent(T(4));
  await setItem(proj, T(4), { status: "doing" });
  await updatePlan(proj, {}, (p) => ({
    plan: p && {
      ...p,
      items: p.items.map((i) =>
        i.id === T(3)
          ? { ...i, authorized: { at: "2026-12-31T08:00:00.000Z" } }
          : i,
      ),
    },
    result: null,
  }));
  await openWindow();
  const t1 = await menuOn("Draw the pier", "1-menu");
  await written("the Task's menu");
  await click(spot("Start work NOW", t1));
  const s = await until("First in line", 25, "1-first-in-line");
  say(
    shows(now, "First in line. Waits for"),
    `1. after ${s} s the row says it is first in line`,
  );
  say(started.length === 0, "1. and no agent starts");
  console.log(
    `        the plan says: ${JSON.stringify(inPlan(T(1)).authorized)}`,
  );

  agents.length = 0;
  await acceptItem(proj, T(4), "stand-in: accepted");
  await setItem(proj, T(4), { status: "done" });
  await pass();
  say(
    started.join() === T(1),
    "2. with a place free it starts, and not the one authorized before it",
    `started: ${started.join(", ")}; T3 is ${inPlan(T(3)).status}`,
  );
  // With no live store, as here, the page reads its plan again when it is told to.
  await click(spot("Refresh"));
  // The page drops a Refresh pressed while it still reads (planview.js reloadPlan): on a busy machine it takes a second one.
  if ((await until("Done 2", 6, "2-after-refresh")) >= 6) {
    console.log(
      "        the first Refresh brought nothing in 6 s: pressed again",
    );
    await click(spot("Refresh"));
  }
  await until("Done 2", 12, "2-started-before-the-other");
  say(!shows(now, "First in line"), "2. the row no longer says it waits");

  // With a place free the press starts it at once, and the row says so.
  agents.length = 0;
  const t5 = await menuOn("Close the gate");
  await click(spot("Start work NOW", t5));
  await until("Started", 15, "2-started");
  say(shows(now, /Started/), "a press with a place free: the row says Started");
  say(started.at(-1) === T(5), "and its agent was started");

  // 8.
  const p1 = await menuOn("Harbour lights");
  const line = spot("Close for new", p1);
  await rest(line);
  await look("8-planets");
  await written("the Planet's menu");
  // Beside the menu, not the Planet's own row.
  await click(spot("P2 Boat house", { x: line.x + 250, y: line.y }));
  await sleep(1500);
  await look("");
  say(
    (inPlan("P1").detail as { closed_next?: string })?.closed_next === "P2",
    "8. the plan has it",
  );
  await menuOn("Harbour lights");
  await rest(spot("Closed: new", p1));
  await look("8-open-again");
  say(shows(now, "Open again"), "8. the line now offers Open again");
  await send("key escape");
  await look("");
  await click(spot("Harbour lights"));
  await until("they go to P2", 8, "8-panel");
  say(shows(now, "they go to P2"), "8. its panel says where new Tasks go");
}

/**
 * What T1's proof saw: a press soon after a Move opened another ticket than the one that had moved there. The upper of the two last
 * Planets is moved down and 0.2 s later its place is pressed, with the window drawn once in between or not at all. Drawn, the
 * press must open the one that moved there; not drawn, the window still has the old rows, and their presses.
 */
async function pressAfterMove() {
  await openWindow();
  const names = ["Boat house", "Tea room"];
  /** Gives the window events and asks for no picture: a hidden window draws only when it is asked. */
  const quiet = (...lines: string[]) =>
    appendFileSync(join(root, "events.txt"), `${lines.join("\n")}\n`);
  const press = (p: Spot) =>
    quiet(`move ${p.x} ${p.y}`, `down ${p.x} ${p.y}`, `up ${p.x} ${p.y}`);
  const opened: Record<string, string[]> = { drawn: [], "not drawn": [] };
  const tries = 6;
  for (let i = 0; i < tries; i++) {
    const how = i % 2 ? "not drawn" : "drawn";
    const [upper = "", lower = ""] = [...names].sort(
      (a, b) => spot(a).y - spot(b).y,
    );
    const from = spot(upper);
    await right(from);
    await look("");
    await rest(spot(/^.{0,3}Move/, from));
    await look("");
    press(spot(/^.{0,3}Down$/, from));
    await sleep(200);
    if (how === "drawn") win?.draw();
    // Left of where the menu stood.
    press({ x: from.x - 60, y: from.y });
    await sleep(250);
    await look(`move-${i + 1}`);
    // The open item's title stands at the top of its panel.
    const got = names.find((n) => all(now, n).some((l) => l.y < 115));
    opened[how]?.push(got === lower ? "new" : got === upper ? "old" : "none");
    await send("key escape");
    await look("");
  }
  const [drawn, not] = [opened.drawn ?? [], opened["not drawn"] ?? []];
  say(
    drawn.every((x) => x === "new"),
    "0.2 s after a Move, once the window was drawn, a press opens the row that moved there",
    `${drawn.join(", ")}; with nothing drawn since the Move: ${not.join(", ")}`,
  );
}

/** Steps 3 to 7. */
async function splitOne() {
  await openWindow();
  const open = async (name: string) => {
    const at = await menuOn("Draw the pier");
    await click(spot(/Split/, at));
    await until("Ticket 2", 8, name);
  };
  await open("3-dialog");
  say(
    shows(now, "Split P1.SS1.SH1.T1") &&
      shows(now, "Ticket 1") &&
      shows(now, "Ticket 2") &&
      all(now, "Title of the new ticket").length === 2,
    "3. the ticket's details, and two empty tickets",
  );
  await written("the dialog");

  // 7. Half a split, a closed window.
  const [one] = all(now, "Title of the new ticket").sort((a, b) => a.y - b.y);
  if (!one) throw new Error("no title box");
  const first = { x: Math.round(one.x + 20), y: Math.round(one.y + 6) };
  await click(first);
  await type("deck");
  await look("7-half");
  await sleep(800);
  win?.close();
  await sleep(1500);
  await openWindow();
  await open("7-back");
  say(
    shows(now, /^deck$/i) && shows(now, "your words from before"),
    "7. in a new window the words are there again",
  );

  // 4. All but step 3.
  await click(spot("Title of the new ticket"));
  await type("rail");
  await look("");
  /** The line with `text` of the first (0) or the last new ticket: the left side of the dialog has the same words. */
  const lineIn = (k: number, text: string | RegExp) => {
    const x = first.x;
    const got = all(now, text)
      .filter((l) => l.x > x - 60)
      .sort((a, b) => a.y - b.y)
      .at(k ? -1 : 0);
    if (!got) throw new Error(`"${text}" is not on ticket ${k + 1}`);
    return { x: Math.round(got.x + 12), y: Math.round(got.y + got.h / 2) };
  };
  await click(lineIn(0, "1. Run"));
  await click(lineIn(0, "2. The pier"));
  await click(lineIn(0, "src/pier.ts"));
  await look("4-step-without-ticket");
  say(
    shows(now, "Step 3 has no ticket"),
    "4. it says which step has no ticket",
  );
  const before = readFileSync(planFile, "utf8");
  await click(spot(/Split into 2/));
  await look("");
  say(
    shows(now, "Ticket 2") && readFileSync(planFile, "utf8") === before,
    "4. a press on the greyed button does nothing",
  );

  // 5. The same file twice. The second ticket is further down.
  await send(`scroll ${first.x + 200} 500 -900`);
  await look("");
  await click(lineIn(1, "3. The rail"));
  await look("");
  const pier = /^.{0,3}src\/pier\.ts$/;
  await click(lineIn(1, pier));
  await look("5-same-file");
  say(
    shows(now, "will not run side"),
    "5. it says the two will not run side by side",
  );
  await click(lineIn(1, pier));
  await look("");
  // One line under the other file's: the text reader may miss the lower of the two "src/rail.ts" on the screen.
  const above = lineIn(1, pier);
  await click({ x: above.x, y: above.y + 27 });
  await look("6-filled");

  // 6.
  await click(spot(/Split into 2/));
  await until(/Split into P1/, 20, "6-split");
  say(!shows(now, "Ticket 2"), "6. the dialog closed");
  const was = inPlan(T(1));
  say(was.status === "done", "6. the original is closed", was.withdrawn?.why);
  const files = [T(6), T(7)].map(
    (id) => /^Files: (.*)$/m.exec(inPlan(id).desc ?? "")?.[1],
  );
  say(
    files.join() === "src/pier.ts,src/rail.ts",
    "6. each new one has the file it was given",
    files.join(" | "),
  );
  const y = (text: string | RegExp) => spot(text).y;
  say(
    y("Draw the pier") < y(/deck$/) &&
      y(/deck$/) < y(/rail$/) &&
      y(/rail$/) < y("Paint the pier"),
    "6. the two stand right after it",
  );
  say(shows(now, /Split into P1/), "6. the original says it was split");
}

/** A ticket an agent takes up while the dialog is open (task P33.SS1.SH2.T3, its step 4). One agent may run, so the others wait. */
async function splitAtWork() {
  await acceptItem(proj, T(2), "stand-in: accepted");

  // The agent: a program that only waits, in a terminal of the private core, with the records a start leaves.
  const { getBerth } = await import("../src/berth.ts");
  const { appendEvent } = await import("../src/ledger.ts");
  const { thisSector } = await import("../src/fleet-home.ts");
  const { berth } = getBerth(proj, T(1));
  const head = spawnSync("git", ["-C", proj, "rev-parse", "main"], {
    encoding: "utf8",
  }).stdout.trim();
  git("update-ref", `refs/remotes/origin/fleet/cmd/${T(1)}`, head);
  writeFileSync(join(berth.path, "pier.txt"), "not pushed\n");
  const talk = join(
    user,
    ".claude",
    "projects",
    berth.path.replace(/[^A-Za-z0-9]/g, "-"),
  );
  mkdirSync(talk, { recursive: true });
  const line = (type: string, text: string) =>
    JSON.stringify({
      type,
      uuid: type,
      message: { id: type, content: [{ type: "text", text }] },
    });
  const session = "11111111-2222-3333-4444-555555555555";
  writeFileSync(
    join(talk, `${session}.jsonl`),
    `${line("user", "Draw it.")}\n${line("assistant", "Yes.")}\n`,
  );
  const data = { task: T(1), class: "claude-code", berth: berth.path };
  const more = { session, sector: thisSector() };
  const log = { mirrorDir: null };
  await appendEvent(
    proj,
    { kind: "ship.session", data: { ...data, ...more } },
    log,
  );
  await appendEvent(proj, { kind: "ship.dispatch", data }, log);
  const ran = spawnSync(
    hc as string,
    [
      ...["run", "--bg", "--no-parent"],
      ...["--label", `${LABEL_TASK}=${T(1)}`],
      ...["--label", `${LABEL_SPACEDOCK}=Harbour`],
      ...["--label", `${LABEL_ROLE}=commander`],
      // A terminal without it is no agent to the window, whose bar then says "0 agents" (mods/fleet-view/crew.js).
      ...["--label", `${CLASS_LABEL}=claude-code`],
      ...["--", "sleep", "300"],
    ],
    { env: core.env, encoding: "utf8", timeout: 20_000 },
  );
  if (ran.status !== 0) throw new Error(`no stand-in agent: ${ran.stderr}`);
  agent(T(1));
  await setItem(proj, T(1), { status: "doing" });

  await openWindow();
  const at = await menuOn("Draw the pier");
  await look("agent-0-menu");
  say(
    !shows(now, /director|Earlier \(/),
    "the window shows nothing of the real fleet",
  );
  say(
    shows(now, /\b1 agent\b/),
    "4. the bar at the bottom counts the agent at work",
  );
  await click(spot(/Split/, at));
  await until(/Starts \d/, 10, "");
  const [one] = all(now, "Title of the new ticket").sort((a, b) => a.y - b.y);
  say(
    one !== undefined,
    "4. Split… opens the dialog on a ticket with an agent",
  );
  if (!one) throw new Error("no title box");
  await written("the dialog with an agent at work");
  const first = { x: Math.round(one.x + 20), y: Math.round(one.y + 6) };
  const lineIn = (k: number, text: string | RegExp) => {
    const got = all(now, text)
      .filter((l) => l.x > first.x - 60)
      .sort((a, b) => a.y - b.y)
      .at(k ? -1 : 0);
    if (!got) throw new Error(`"${text}" is not on ticket ${k + 1}`);
    return { x: Math.round(got.x + 12), y: Math.round(got.y + got.h / 2) };
  };
  const down = async () => {
    await send(`scroll ${first.x + 200} 400 -900`);
    await look("");
  };
  await click(first);
  await type("deck");
  await look("");
  await click(lineIn(0, "1. Run"));
  await click(lineIn(0, "2. The pier"));
  await click(lineIn(0, "src/pier.ts"));
  await down();
  await click(lineIn(1, "3. The rail"));
  // The words of the second ticket's title box stand above its steps.
  await send(`scroll ${first.x + 200} 400 250`);
  await look("");
  await click(spot("Title of the new ticket"));
  await type("rail");
  await look("");
  await click(lineIn(1, "Stays with the agent"));
  await look("");
  say(shows(now, /Ticket 2 . stays/), "4. a press leaves another one with it");
  await down();
  await click(spot("Add another"));
  await down();
  await click(spot("Title of the new ticket"));
  await type("lamp");
  await send(`scroll ${first.x + 200} 400 3000`);
  await look("");
  await click(lineIn(0, "Stays with the agent"));
  await look("agent-1-at-work");
  say(shows(now, "Starts 2 agents"), "4. it says how many agents it starts");
  say(
    shows(now, "not pushed yet"),
    "4. and what those agents start without, before anything is saved",
  );
  say(
    !shows(now, "cannot be copied") && shows(now, "on a copy of its"),
    "4. each new one starts on a copy of the conversation",
  );
  say(inPlan(T(6)) === undefined, "4. nothing is saved yet");
  say(
    shows(now, /Ticket 1 . stays/) && shows(now, "Stays with the agent"),
    "4. it shows which one stays with the agent",
  );
  await click(spot(/Split into 3/));
  for (let i = 0; i < 40 && inPlan(T(7)) === undefined; i++) await sleep(300);
  await pass(); // the Director's next look
  await until(/deck$/, 20, "agent-3-saved");
  say(shows(now, /deck$/), "4. the plan shows the pieces");
  say(
    !shows(now, "What happens to") && !shows(now, "Not split"),
    "4. the dialog closed",
  );
  say(
    inPlan(T(1)).status === "doing" && /^deck$/i.test(inPlan(T(1)).title),
    "4. the agent's ticket is the first piece and is still at work",
    inPlan(T(1)).title,
  );
  for (const k of [6, 7])
    say(
      inPlan(T(k))?.authorized?.waits !== undefined,
      `4. ${T(k)} says what it waits for`,
      inPlan(T(k))?.authorized?.waits,
    );
  say(started.length === 0, "4. and the one place being taken, none started");
}

try {
  const lines: string[] = [];
  const code = runInstallCommand(["ui"], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    herdrHome: appHome,
    env,
    srcDir: resolve(import.meta.dir, "..", "src"),
    execPath: process.execPath,
    ask: () => false,
  });
  if (code !== 0) throw new Error(`install ui: ${lines.join("\n")}`);
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "finished", "mp.windowCheck": true }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, WIDE, HIGH] }),
  );
  if (part === "now") await startNow();
  else if (part === "split") await splitOne();
  else if (part === "agent") await splitAtWork();
  else await pressAfterMove();
  for (let i = 1; i <= logs; i++) {
    const f = join(out, `window-${part}-${i}.log`);
    const cut = (existsSync(f) ? readFileSync(f, "utf8") : "")
      .split("\n")
      .filter((l) =>
        /could not be|interrupted|TypeError|ReferenceError/.test(l),
      );
    say(
      !cut.length,
      "the window's log has no failed draw",
      cut.slice(0, 3).join(" | "),
    );
  }
} catch (e) {
  say(false, String((e as Error).stack ?? e));
  try {
    run("shot", join(out, `${part}-where-it-ended.png`));
  } catch {}
} finally {
  clearInterval(watching);
  win?.close();
  core.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
console.log(
  `${failed ? "FAILED" : "no failure"}, ${Math.round((Date.now() - began) / 1000)} s`,
);
process.exit(failed ? 1 : 0);
