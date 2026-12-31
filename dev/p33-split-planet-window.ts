// Task P33.SS1.SH2.T6 proof: the dialog that splits a Planet, in the real Herdr window, never shown, on a throwaway fleet with one
// made-up project. The drags, clicks and keys are real events for that one window (openPointerWindow of dev/p33-menu-window.ts),
// and the window runs the real fleetctl.
//   bun dev/p33-split-planet-window.ts <out folder> [drag|draft|agent|levels]
// "drag": try-it steps 1 to 9. "draft": 10 and 11. "agent": 12 and 13. "levels": a Space Station and a Ship. With none named one runs after the other, each with a window
// and a fleet of its own, at most two minutes each: never are two windows open. The made-up titles have no p, g or q, which the picture
// reader takes for other letters. It says "ok" or "FAILED" for each thing it looked at, keeps a picture of each step in the out folder
// and ends with 1 when something failed. Mac only, as the pointer.
import { spawnSync } from "node:child_process";
import {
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
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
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
const PARTS = ["drag", "draft", "agent", "levels"];
const part = process.argv[3];
if (part === undefined) {
  let bad = 0;
  for (const p of PARTS) {
    const args = [import.meta.path, process.argv[2] as string, p];
    const r = spawnSync(process.execPath, args, { stdio: "inherit" });
    if (r.status !== 0) bad++;
  }
  console.log(bad ? "FAILED" : "no failure in any part");
  process.exit(bad ? 1 : 0);
}
if (!PARTS.includes(part)) throw new Error(`say: ${PARTS.join(" or ")}`);

const FIRST = "P1.SS1.SH1";
const SECOND = "P1.SS1.SH2";
const ITEMS: [string, string][] = [
  ["P1", "Harbour walls"],
  ["P1.SS1", "Cabins"],
  [FIRST, "First shore"],
  [`${FIRST}.T1`, "Draw the coast"],
  [`${FIRST}.T2`, "Clean the rail"],
  [`${FIRST}.T3`, "Wash the deck"],
  [`${FIRST}.T4`, "Fix the lantern"],
  [`${FIRST}.T5`, "Close the door"],
  [SECOND, "Second shore"],
  [`${SECOND}.T1`, "Mend the nets"],
  [`${SECOND}.T2`, "Coil the chain"],
  ["P2", "Tea room"],
  ["P2.SS1", "Kitchen"],
  ["P2.SS1.SH1", "Stove"],
  ["P2.SS1.SH1.T1", "Boil the water"],
  ["P2.SS1.SH1.T2", "Bake the bread"],
];
const LEVEL = ["epic", "feature", "sprint", "task"];
const idOf = (title: string) =>
  ITEMS.find(([, t]) => t === title)?.[0] as string;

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

const git = (...a: string[]) => spawnSync("git", ["-C", proj, ...a]);
git("init", "-q", "-b", "main");
git(
  ...["-c", "user.email=p@x", "-c", "user.name=p", "commit", "-q"],
  ...["--allow-empty", "-m", "start"],
);
commission(proj);
writeFileSync(
  join(proj, ".fleet", "ops.toml"),
  'schema_version = 1\nname = "Harbour"\n',
);

let failed = 0;
const say = (ok: boolean, what: string, more = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok     " : "FAILED "} ${what}${more && ` (${more})`}`);
};
const found = pictureReader(root);
if ("none" in found) throw new Error(found.none);
const reader = found;
const program = resolveProgram("hc", {
  platform: process.platform as Platform,
  pathEnv: process.env.PATH ?? "",
  isFile: fsIsFile(process.platform as Platform),
});
if (!program) throw new Error("hc is not on the PATH");
const hc: string = program;
const app = findHerdrApp({ includeDefault: true }) as string;
const core = startCore(hc, home);
const env: Record<string, string | undefined> = {
  ...core.env,
  HERDR_APP_HOME: appHome,
  HERDR_APP_PATH: app,
};
const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
/** fleetctl on the throwaway project, as from a terminal. */
function fleetctl(...a: string[]): string {
  const r = spawnSync(process.execPath, [cli, ...a, "--root", proj], {
    cwd: root,
    encoding: "utf8",
    env: core.env,
    timeout: 60_000,
  });
  if (r.status !== 0) throw new Error(`${a.join(" ")}: ${r.stderr}`);
  return r.stdout;
}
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
    items: ITEMS.map(([id, title], i) => ({
      id,
      level: LEVEL[id.split(".").length - 1],
      parent: id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null,
      title,
      status: "backlog",
      desc: `${title}.\nTry it:\n1. Look at it (by eye in the window).\nFiles: src/${id.toLowerCase()}.ts`,
      ...(id.split(".").length === 4 ? { ref: i, after: [] } : {}),
    })),
  }),
);
const planFile = join(proj, ".fleet", "ledger", "plan.json");
const items = (): PlanItem[] =>
  JSON.parse(readFileSync(planFile, "utf8")).items;
const inPlan = (id: string) => items().find((x) => x.id === id) as PlanItem;
/** Where an item stands in the plan, by titles: "Lighthouse / Cabins / First shore". */
function placeIn(id: string): string {
  const all = items();
  const up: string[] = [];
  for (let x = inPlan(id)?.parent; x; ) {
    const p = all.find((y) => y.id === x);
    if (!p) break;
    up.unshift(p.title);
    x = p.parent;
  }
  return up.join(" / ");
}

// ---- the window
const run = (...a: string[]) =>
  spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
let win: PointerWindow | undefined;
let logs = 0;
const inTime = () => {
  if (Date.now() - began > LIMIT_MS)
    throw new Error("two minutes are over: the window is closed");
};
type Spot = { x: number; y: number };
let now: ReadLine[] = [];
let shots = 0;
/** The window once it stood still, kept under `name` ("" for one that is not kept), and every line of text in it. */
async function look(name: string) {
  inTime();
  for (let i = 0; i < 2; i++) {
    win?.draw();
    await sleep(100);
  }
  const f = name
    ? join(out, `${part}-${String(++shots).padStart(2, "0")}-${name}.png`)
    : join(root, "seen.png");
  const r = run("shot", f);
  if (r.status !== 0) throw new Error(`no picture: ${r.stderr}`);
  const got = (await reader.read([f])).get(f);
  if (!got) throw new Error(`${f} could not be read`);
  const k = got.width / WIDE;
  now = got.lines.map((l) => ({
    ...l,
    x: l.x / k,
    y: l.y / k,
    w: l.w / k,
    h: l.h / k,
  }));
  return now;
}
type Text = string | RegExp;
const all = (text: Text) =>
  now.filter((l) =>
    typeof text === "string" ? l.text.includes(text) : text.test(l.text),
  );
const shows = (text: Text) => all(text).length > 0;
const mid = (l: ReadLine): Spot => ({
  x: Math.round(l.x + l.w / 2),
  y: Math.round(l.y + l.h / 2),
});
/** The middle of a text in the last picture: the one nearest to `by`, else the highest. */
function spot(text: Text, by?: Spot): Spot {
  const far = (p: Spot) => (by ? Math.hypot(p.x - by.x, p.y - by.y) : p.y);
  const [first] = all(text)
    .map(mid)
    .sort((a, b) => far(a) - far(b));
  if (!first) throw new Error(`"${text}" is not on the screen`);
  return first;
}
/** Where the second column begins: at the words of its head. */
let second = WIDE;
/** The lines of a column of the dialog, under its head. */
const column = (i: 0 | 1) =>
  now.filter(
    (l) => l.y > 200 && l.y < 860 && (i ? l.x > second - 20 : l.x < second),
  );
/** Whether a title stands in a column, and in which row of it. */
const inCol = (i: 0 | 1, title: string) =>
  column(i).some((l) => l.text.includes(title));
function rowOf(i: 0 | 1, title: string): Spot {
  const l = column(i).find((x) => x.text.includes(title));
  if (!l) throw new Error(`"${title}" is not in column ${i + 1}`);
  return mid(l);
}
const send = async (...lines: string[]) => {
  inTime();
  for (const l of lines) await win?.send(l);
};
const click = (p: Spot, cmd = "") =>
  send(
    `move ${p.x} ${p.y}`,
    `down ${p.x} ${p.y}${cmd}\nup ${p.x} ${p.y}${cmd}`,
  );
/** Carries what is at `from` to `to`, looks at it on the way (`name`), and lets it go there. */
async function drag(from: Spot, to: Spot, name = "") {
  const half = { x: (from.x + to.x) >> 1, y: (from.y + to.y) >> 1 };
  await send(
    `move ${from.x} ${from.y}\ndown ${from.x} ${from.y}`,
    `drag ${from.x + 9} ${from.y + 3}\ndrag ${half.x} ${half.y}`,
    `drag ${to.x - 3} ${to.y}\ndrag ${to.x} ${to.y}`,
  );
  if (name) await look(name);
  await send(`up ${to.x} ${to.y}`);
}
const type = (words: string) =>
  send([...words].map((c) => `key ${c}`).join("\n"));
/** Looks until `text` is there, at most `s` seconds, and keeps that picture. */
async function until(text: Text, s: number, name: string) {
  for (const end = Date.now() + s * 1000; Date.now() < end; ) {
    await look("");
    if (shows(text)) break;
    await sleep(250);
  }
  if (name) await look(name);
}
/** After a save: the dialog has closed, and the page behind it has drawn the new Planet. At most 20 seconds. */
async function onThePage(name: string) {
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(250)) {
    await look("");
    if (!shows("Undo all") && shows("tower")) break;
  }
  await look(name);
}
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
  await sleep(2500);
  run("do", "fleet-view.go:project:Harbour@plan");
  await until("Tea room", 15, "");
}
/** Right-clicks the Planet's row and picks Split…. */
async function openDialog(planet: string, name: string) {
  const at = spot(planet);
  await send(
    `move ${at.x} ${at.y}`,
    `rdown ${at.x} ${at.y}\nrup ${at.x} ${at.y}`,
  );
  await look("");
  await click(spot(/Split/, at));
  await until("Undo all", 10, name);
}
/** Adds a Planet with that title; its column is the second. */
async function addPlanet(title: string, name = "", what = "Planet") {
  await click(spot(`Add a ${what}`));
  await look("");
  await type(title);
  await send("key enter");
  await look(name);
  const [head] = all(`New ${what} 1`);
  if (!head) throw new Error(`no column "New ${what} 1"`);
  second = head.x;
}
let asked = 0;
/** Every control on the screen has its line in the button check. */
async function written(what: string) {
  win?.draw();
  const tag = `s${++asked}`;
  run("do", `fleet-view.words:${tag}`);
  const f = join(appHome, "mods", "fleet-view", ".gen", "window-words.json");
  for (let i = 0; i < 30; i++) {
    await sleep(150);
    let got: { tag?: string; parts?: unknown } = {};
    try {
      got = JSON.parse(readFileSync(f, "utf8"));
    } catch {}
    if (got.tag !== tag) continue;
    const no = unwritten("project-plan", [
      { parts: got.parts } as unknown as Capture,
    ]).filter((x) => /^planetsplit/.test(x.part));
    say(
      no.length === 0,
      `every control of ${what} has its line in the button check`,
      no.map((x) => x.control.name).join(", "),
    );
    return;
  }
  say(false, `the window does not say the words of ${what}`);
}

/** Steps 1 to 9. */
async function dragging() {
  await openWindow();
  await openDialog("Harbour walls", "1-dialog");
  say(
    ["Cabins", "First shore", "Draw the coast", "Second shore"].every((x) =>
      inCol(0, x),
    ) && shows(/1 Space Station . 2 Ships . 7 tickets/),
    "1. one column with its Space Station, Ships and tickets",
  );
  await written("the dialog");

  await addPlanet("tower", "2-new-planet");
  say(
    shows("New Planet 1") && shows("tower"),
    "2. a second, empty column stands beside it",
  );
  const empty = { x: Math.round(second + 200), y: 700 };

  await drag(rowOf(0, "Draw the coast"), empty, "3-one-on-its-way");
  await look("3-one-ticket");
  say(
    ["Cabins", "First shore", "Draw the coast"].every((x) => inCol(1, x)),
    "3. it stands under a Space Station and a Ship named as its own",
  );
  say(shows("1 change not saved"), "3. the foot says 1 change not saved");

  for (const [i, x] of [
    "Clean the rail",
    "Wash the deck",
    "Fix the lantern",
  ].entries())
    await click(rowOf(0, x), i ? " cmd" : "");
  await look("4-three-chosen");
  say(shows("3 chosen"), "4. three are chosen");
  await drag(rowOf(0, "Wash the deck"), empty, "4-three-on-their-way");
  say(shows("3 tickets"), "4. the pointer says 3 tickets");
  await look("4-three-moved");
  say(
    ["Clean the rail", "Wash the deck", "Fix the lantern"].every(
      (x) => inCol(1, x) && !inCol(0, x),
    ),
    "4. all three moved",
  );

  await drag(rowOf(0, "Second shore"), empty);
  await look("5-a-ship");
  const ship = ["Second shore", "Mend the nets", "Coil the chain"];
  say(
    ship.every((x) => inCol(1, x) && !inCol(0, x)),
    "5. the Ship moved with every ticket in it",
  );
  await written("the dialog with changes");

  const undo = spot(/^Undo$/);
  const left = (): string =>
    ["Draw the coast", "Clean the rail", "Second shore"]
      .map((x) => (inCol(1, x) ? "new" : "old"))
      .join(" ");
  const seen: string[] = [];
  for (let i = 0; i < 3; i++) {
    await click(undo);
    await look("");
    seen.push(left());
  }
  await click(spot(/^Redo$/));
  await look("6-undo-and-redo");
  seen.push(left());
  say(
    seen.join(" | ") ===
      "new new old | new old old | old old old | new old old",
    "6. back three steps and forward one, one step at a time",
    seen.join(" | "),
  );

  const count = all(/not saved/)[0]?.text;
  await drag(
    rowOf(0, "Clean the rail"),
    rowOf(0, "Fix the lantern"),
    "7-ticket-on-ticket",
  );
  say(shows("A ticket goes into a Ship"), "7. it says no, and why");
  await send("move 330 720"); // off the rows: a title under the pointer shows in full over the next row
  await sleep(300);
  await look("7-nothing-moved");
  say(
    inCol(0, "Clean the rail") && all(/not saved/)[0]?.text === count,
    "7. nothing moved",
  );

  await click(rowOf(0, "Clean the rail"));
  await click(rowOf(0, "Close the door"), " cmd");
  await send("key right");
  await look("8-keyboard-on-the-column");
  const [here] = all("Move here")
    .filter((l) => l.x > second)
    .sort((a, b) => a.y - b.y);
  if (!here) throw new Error("no Move here on the new column");
  await click(mid(here));
  await look("8-moved-with-no-drag");
  say(
    ["Clean the rail", "Close the door"].every((x) => inCol(1, x)),
    "8. Move here moved both",
  );

  await drag(rowOf(0, "Second shore"), empty);
  await click(spot(/^Save$/));
  await onThePage("9-saved");
  say(!shows("Undo all"), "9. the dialog closed");
  say(shows("tower"), "9. the page shows the new Planet");
  const moved = ["Draw the coast", "Clean the rail", "Close the door"];
  say(
    [...moved, ...ship].every(
      (x) =>
        inPlan(idOf(x)).title === x &&
        placeIn(idOf(x)).startsWith("tower / Cabins"),
    ) && items().filter((x) => x.level === "task").length === 9,
    "9. every moved ticket has the id it had, in the new Planet",
    moved.map((x) => `${idOf(x)} in ${placeIn(idOf(x))}`).join("; "),
  );
}

/** Split… on a Space Station and on a Ship, a whole Space Station dragged, and the message after Save. */
async function levels() {
  await openWindow();
  const empty = () => ({ x: Math.round(second + 200), y: 700 });

  // A Space Station: its Ships are moved to a new one beside it.
  await openDialog("Cabins", "a-space-station");
  say(
    shows("Split P1.SS1") && inCol(0, "First shore") && inCol(0, "Coil"),
    "Split… on a Space Station shows its Ships and tickets",
  );
  await addPlanet("annex", "", "Space Station");
  await drag(rowOf(0, "Second shore"), empty());
  await look("a-ship-to-a-new-space-station");
  say(
    inCol(1, "Second shore") && inCol(1, "Mend the nets"),
    "a Ship goes to the new Space Station with its tickets",
  );
  await written("the dialog of a Space Station");
  await click(spot("Undo all"));
  await look("");
  await click(spot("Cancel"));
  await sleep(500);

  // A Ship: its row is there once its Space Station is opened.
  await look("");
  await click({ x: 328, y: spot("Cabins").y }); // the arrow before it, which the reader does not see
  await until("First shore", 8, "its-ships");
  await openDialog("First shore", "a-ship");
  say(
    shows("Split P1.SS1.SH1") &&
      column(0).some((l) => /Clean the/.test(l.text)),
    "Split… on a Ship shows its tickets",
  );
  await addPlanet("cove", "", "Ship");
  await drag(rowOf(0, "Clean the rail"), empty());
  await look("a-ticket-to-a-new-ship");
  say(inCol(1, "Clean the rail"), "a ticket goes to the new Ship");
  await written("the dialog of a Ship");
  await click(spot("Undo all"));
  await look("");
  await click(spot("Cancel"));
  await sleep(500);

  // A whole Space Station to a new Planet, saved.
  await look("");
  await openDialog("Harbour walls", "");
  await addPlanet("tower");
  await drag(rowOf(0, "Cabins"), empty(), "a-space-station-on-its-way");
  await look("a-space-station-moved");
  say(
    ["Cabins", "First shore", "Coil the chain"].every(
      (x) => inCol(1, x) && !inCol(0, x),
    ),
    "a Space Station goes to the new Planet with all in it",
  );
  await click(spot(/^Save$/));
  await until("Split saved", 15, "the-message-after-save");
  say(
    shows("Split saved") && shows(/1 Space Station and 1 new Planet .P3/),
    "the message after Save is whole",
    all(/Split saved|new Planet/)
      .map((l) => l.text)
      .join(" / "),
  );
  say(
    placeIn("P1.SS1") === "tower" &&
      placeIn(`${FIRST}.T1`) === "tower / Cabins / First shore",
    "the Space Station has its id, in the new Planet",
  );
  await onThePage("the-page-after-save");
  say(shows("tower"), "the page shows the new Planet with the Space Station");
}

/** Steps 10 and 11. */
async function drafts() {
  await openWindow();
  await openDialog("Harbour walls", "");
  await addPlanet("tower");
  const empty = { x: Math.round(second + 200), y: 700 };
  await drag(rowOf(0, "Draw the coast"), empty);
  await look("");
  await drag(rowOf(0, "Second shore"), empty);
  await look("10-before-the-window-closes");
  await sleep(700); // a draft is written a moment after the last change
  win?.close();
  await sleep(1000);
  await openWindow();
  await openDialog("Harbour walls", "10-offered-again");
  say(
    shows("2 changes from before") &&
      inCol(1, "Draw the coast") &&
      inCol(1, "Second shore"),
    "10. in a new window the dialog offers the changes again",
  );
  await click(spot("Go on"));

  // 11.
  await look("");
  fleetctl("task", "set", idOf("Draw the coast"), "--status", "todo");
  const before = readFileSync(planFile, "utf8");
  await click(spot(/^Save$/));
  await until("the plan changed meanwhile", 15, "11-changed-meanwhile");
  say(
    shows("the plan changed meanwhile") &&
      readFileSync(planFile, "utf8") === before,
    "11. nothing is saved, and it says what changed",
  );
  await written("the dialog on a plan that changed");
  await click(spot("Read the plan again"));
  await until(/^1 change not saved/, 10, "11-read-again");
  say(
    inCol(1, "Second shore") && inCol(0, "Draw the coast"),
    "11. the other change is kept",
  );
}

/** Steps 12 and 13. */
async function agents() {
  // A stand-in for an agent on "Fix the lantern": a program that waits, in a terminal with the labels of one.
  const lamp = idOf("Fix the lantern");
  const labels = {
    "fleet.role": "commander",
    "fleet.class": "claude-code",
    "fleet.spacedock": "Harbour",
    "fleet.task": lamp,
    "fleet.ship": FIRST,
  };
  const started = spawnSync(
    hc,
    [
      ...["run", "--json", "--bg", "--no-parent", "--name", "lantern-crew"],
      ...["--cwd", proj],
      ...Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]),
      ...["--", "sleep", "300"],
    ],
    { env: core.env, encoding: "utf8", timeout: 30_000 },
  );
  if (started.status !== 0) throw new Error(`stand-in: ${started.stderr}`);
  /** The live terminals on that ticket that carry this Ship's label: their addresses. */
  const agent = (ship: string): string => {
    const r = spawnSync(
      hc,
      [
        ...["ls", "--json", "--label", `fleet.task=${lamp}`],
        ...["--label", `fleet.ship=${ship}`],
      ],
      { env: core.env, encoding: "utf8", timeout: 30_000 },
    );
    const list: { address: string; state: string }[] =
      JSON.parse(r.stdout).terminals ?? [];
    return list
      .filter((t) => t.state === "live")
      .map((t) => t.address)
      .join(" ");
  };
  const was = agent(FIRST);
  if (!was) throw new Error("the stand-in does not run");

  await openWindow();
  await openDialog("Harbour walls", "");
  await addPlanet("tower");

  // 12.
  await drag(rowOf(0, "Fix the lantern"), {
    x: Math.round(second + 200),
    y: 700,
  });
  await look("12-agent-ticket-moved");
  await click(spot(/^Save$/));
  await onThePage("12-saved");
  const at = String(inPlan(lamp)?.parent);
  say(
    placeIn(lamp) === "tower / Cabins / First shore",
    "12. the ticket stands in the new Planet",
    `${lamp} in ${placeIn(lamp)}`,
  );
  say(
    agent(at) === was && agent(FIRST) === "",
    "12. its agent goes on in the same terminal, under its new Ship",
    `${was}: ${at}`,
  );
  // The Map names no Ship of a plan: it draws the agent, whose card opens its ticket, and that says where it stands.
  run("do", "fleet-view.go:map");
  await until("lantern-crew", 15, "12-map");
  const { x, y } = spot("lantern-crew"); // its ship is drawn over its name
  await click({ x, y: y - 30 });
  await until("Fix the lantern", 10, "12-map-card");
  await click(spot("Fix the lantern"));
  await sleep(1500);
  await look("12-its-ticket-from-the-map");
  say(shows("P3 tower"), "12. opened from the Map, it is in the new Planet");
  run("do", "fleet-view.go:project:Harbour@plan");
  await until("Tea room", 10, "");

  // 13.
  fleetctl("plan", "set", "P2", "--closed", "P1");
  second = WIDE;
  await openDialog("Tea room", "13-closed-planet");
  say(
    shows("Closed for new Tasks: they go to P1"),
    "13. its head says that it is closed",
  );
  await click(spot(/Bring in a Planet/));
  await look("13-planets-to-bring-in");
  await click(spot("Harbour walls", { x: 1300, y: 400 }));
  await look("");
  second = (all(/^P1$/).at(-1) ?? { x: 590 }).x;
  await drag(
    rowOf(1, "Wash the deck"),
    { x: 300, y: 700 },
    "13-it-takes-no-ticket",
  );
  say(
    shows("P2 is closed for new Tasks"),
    "13. a ticket over it: no, with the reason",
  );
  await look("");
  say(inCol(1, "Wash the deck"), "13. and it stays where it was");
  await drag(rowOf(0, "Boil the water"), {
    x: Math.round(second + 200),
    y: 760,
  });
  await look("13-and-gives-freely");
  say(
    inCol(1, "Boil the water") && !inCol(0, "Boil the water"),
    "13. a ticket leaves it freely",
  );
}

try {
  fleetctl("plan", "import", imported);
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
  await { drag: dragging, draft: drafts, agent: agents, levels }[
    part as "drag"
  ]();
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
  win?.close();
  core.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
console.log(
  `${part}: ${failed ? "FAILED" : "no failure"}, ${Math.round((Date.now() - began) / 1000)} s`,
);
process.exit(failed ? 1 : 0);
