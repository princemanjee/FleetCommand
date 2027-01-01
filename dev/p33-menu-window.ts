// Task P33.SS1.SH2.T1 proof: the menu of a right press on a plan, in the real Herdr window, never shown, on a throwaway fleet
// with one made-up project. The right button, the clicks and the keys are real events, given to that one window by
// dev/proof-pointer.m; where a text stands is read from the window's picture (dev/window-check-read.ts). The owner's window,
// plan and pointer are not touched.
//   bun dev/p33-menu-window.ts <out folder>
// It says one line for each thing it looked at, "ok" or "FAILED", keeps a picture of each step in the out folder, and ends
// with 1 when something failed. Mac only: the pointer is the Mac's (on Windows it is dev/hidden-input.ps1).
//
// Another proof that needs a real pointer opens its window with `openPointerWindow` from here.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fsIsFile, resolveProgram } from "../src/paths.ts";
import type { Capture, Part } from "../src/window-check.ts";
import { unwritten } from "../src/window-check-buttons.ts";
import type { ReadLine } from "../src/window-check-proof.ts";
import {
  openProofWindow,
  type ProofWindow,
  type ProofWindowOptions,
} from "./proof-window.ts";
import { pictureReader } from "./window-check-read.ts";

/** dev/proof-pointer.m as a library, made once for each state of it and of the helper it stands on. */
function pointerHelper(): string {
  const source = resolve(import.meta.dir, "proof-pointer.m");
  const of = createHash("sha256");
  for (const f of [source, resolve(import.meta.dir, "proof-window-helper.m")])
    of.update(readFileSync(f));
  const dir = join(tmpdir(), "fleetctl-proof-window");
  const name = `pointer-${of.digest("hex").slice(0, 16)}-${process.arch}.dylib`;
  const file = join(dir, name);
  if (existsSync(file)) return file;
  mkdirSync(dir, { recursive: true });
  const mine = `${file}.${process.pid}`;
  const r = spawnSync(
    "clang",
    [
      "-dynamiclib",
      "-framework",
      "AppKit",
      "-framework",
      "CoreGraphics",
      "-o",
      mine,
      source,
    ],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (r.status !== 0)
    throw new Error(`dev/proof-pointer.m could not be made: ${r.stderr}`);
  renameSync(mine, file);
  return file;
}

export interface PointerWindow extends ProofWindow {
  /** Gives the window one event (the lines of dev/proof-pointer.m), and lets it draw. */
  send: (line: string) => Promise<void>;
  /** Asks for a picture: a window nobody sees draws only then. */
  draw: () => void;
}
/** A hidden window (openProofWindow) that takes a real pointer and keys. `folder` holds its events and what became of them. */
export function openPointerWindow(
  o: ProofWindowOptions,
  folder: string,
): PointerWindow {
  if (process.platform !== "darwin")
    throw new Error("dev/proof-pointer.m is the Mac's pointer");
  const events = join(folder, "events.txt");
  writeFileSync(events, "");
  const env = {
    ...o.env,
    HERDR_PROOF_EVENTS: events,
    HERDR_PROOF_SAID: join(folder, "events-sent.txt"),
  };
  const isIn = (f: string) => {
    try {
      return readFileSync(f, "utf8") === "in";
    } catch {
      return false;
    }
  };
  const win = openProofWindow({
    ...o,
    env,
    helper: { file: pointerHelper(), isIn },
  });
  const draw = () =>
    void spawnSync(o.app, ["shot", join(folder, "drawn.png")], {
      env,
      timeout: 30_000,
    });
  return {
    ...win,
    draw,
    async send(line) {
      appendFileSync(events, `${line}\n`);
      await sleep(200);
      draw();
      await sleep(120);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
const WIDE = 1500;
const HIGH = 1000;
const SHIP = "P1.SS1.SH1";
const TITLES: Record<string, string> = {
  P1: "Harbour lights",
  P2: "Boat house",
  P3: "Tea room",
  "P1.SS1": "Moorings",
  [SHIP]: "First pier",
  [`${SHIP}.T1`]: "Draw the pier",
  [`${SHIP}.T2`]: "Paint the pier",
  [`${SHIP}.T3`]: "Sweep the pier",
  [`${SHIP}.T4`]: "Light the pier",
};
const LEVEL = ["epic", "feature", "sprint", "task"];
const LABELS = {
  epic: "Planet",
  feature: "Space Station",
  sprint: "Ship",
  task: "Task",
  item: "Target",
};

/** One half of the steps in a window of its own: "pointer" (steps 1 to 5 and 7) or "keys" (the rest, 6 and 8). */
async function half(part: string): Promise<number> {
  const out = resolve(process.argv[2] ?? "p33-menu-shots");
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
  git("init", "-q");
  git(
    ...["-c", "user.email=p@x", "-c", "user.name=p", "commit", "-q"],
    ...["--allow-empty", "-m", "start"],
  );
  commission(proj);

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
  const core = startCore(hc, home);
  const env: Record<string, string | undefined> = {
    ...core.env,
    HERDR_APP_HOME: appHome,
    HERDR_APP_PATH: app,
  };
  const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
  const fleetctl = (...a: string[]) => {
    const r = spawnSync(process.execPath, [cli, ...a, "--root", proj], {
      cwd: root,
      encoding: "utf8",
      env: core.env,
      timeout: 60_000,
    });
    if (r.status !== 0)
      throw new Error(`fleetctl ${a.join(" ")}: ${r.stdout}${r.stderr}`);
  };
  let ref = 0;
  const file = join(root, "plan.json");
  writeFileSync(
    file,
    JSON.stringify({
      project: "Harbour",
      title: "Harbour",
      labels: LABELS,
      items: Object.entries(TITLES).map(([id, title]) => {
        const level = LEVEL[id.split(".").length - 1];
        return {
          id,
          level,
          parent: id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null,
          title,
          status: id.endsWith("T2") ? "done" : "backlog",
          desc: `${title}: what it is.`,
          ...(level === "task" ? { ref: ++ref, after: [] } : {}),
        };
      }),
    }),
  );
  fleetctl("plan", "import", file);
  const inPlan = (id: string) =>
    JSON.parse(
      readFileSync(join(proj, ".fleet", "ledger", "plan.json"), "utf8"),
    ).items.find((x: { id: string }) => x.id === id) as Record<string, unknown>;

  const run = (...a: string[]) =>
    spawnSync(app, a, { env, encoding: "utf8", timeout: 30_000 });
  let win: PointerWindow | undefined;
  const send = async (...lines: string[]) => {
    for (const l of lines) await win?.send(l);
  };
  /** The window as it is once it stood still: its picture under `name`, and every line of text in it, in the window's points. */
  let shots = 0;
  const look = async (name: string): Promise<ReadLine[]> => {
    for (let i = 0; i < 3; i++) {
      win?.draw();
      await sleep(150);
    }
    const f = join(
      out,
      `${part}-${String(++shots).padStart(2, "0")}-${name}.png`,
    );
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
  type Spot = { x: number; y: number };
  const all = (lines: ReadLine[], text: string | RegExp) =>
    lines.filter((l) =>
      typeof text === "string" ? l.text.includes(text) : text.test(l.text),
    );
  /** The middle of a text on the screen; the one nearest to `by` where it stands there more than once. */
  const spot = (lines: ReadLine[], text: string | RegExp, by?: Spot): Spot => {
    const mid = all(lines, text).map((l) => ({
      x: Math.round(l.x + l.w / 2),
      y: Math.round(l.y + l.h / 2),
    }));
    const far = (p: Spot) => (by ? Math.hypot(p.x - by.x, p.y - by.y) : p.y);
    const [first] = mid.sort((a, b) => far(a) - far(b));
    if (!first) throw new Error(`"${text}" is not on the screen`);
    return first;
  };
  const shows = (lines: ReadLine[], text: string | RegExp) =>
    all(lines, text).length > 0;
  const right = (p: Spot) =>
    send(`move ${p.x} ${p.y}`, `rdown ${p.x} ${p.y}\nrup ${p.x} ${p.y}`);
  const click = (p: Spot) =>
    send(`move ${p.x} ${p.y}`, `down ${p.x} ${p.y}\nup ${p.x} ${p.y}`);
  /** The pointer comes to a line and rests on it, as a hand does. */
  const rest = async (p: Spot, ms = 500) => {
    await send(`move ${p.x - 4} ${p.y}`, `move ${p.x} ${p.y}`);
    await sleep(ms);
  };
  const MENU = "Change priority"; // a text no page has while no menu is open
  let asked = 0;
  /** What the window says it draws: its words and controls (mods/fleet-view/words.js). */
  const parts = async (): Promise<Part[]> => {
    win?.draw();
    const tag = `w${++asked}`;
    run("do", `fleet-view.words:${tag}`);
    const f = join(appHome, "mods", "fleet-view", ".gen", "window-words.json");
    for (let i = 0; i < 40; i++) {
      try {
        const got = JSON.parse(readFileSync(f, "utf8"));
        if (got.tag === tag) return got.parts;
      } catch {}
      await sleep(200);
    }
    throw new Error("the window does not say its words");
  };
  /** Every control of the page has its line in the button check. */
  const written = async (page: string, what: string) => {
    const shot = { parts: await parts() } as unknown as Capture;
    const no = unwritten(page, [shot]).filter((x) => x.part.startsWith("view"));
    say(
      no.length === 0,
      `every control of ${what} has its line in the button check`,
      no.map((x) => x.control.name).join(", "),
    );
  };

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
    win = openPointerWindow(
      {
        app,
        env,
        appHome,
        name: `fc-proof-p33-${part}-${process.pid}`,
        log: join(out, `window-${part}.log`),
      },
      root,
    );
    for (let i = 0; run("status").status !== 0; i++) {
      if (i > 120) throw new Error("no window");
      await sleep(500);
    }
    run("do", "layout.switch", "--name", "fleet-view");
    await sleep(4000);
    run("do", "fleet-view.go:project:Harbour@plan");
    let now: ReadLine[] = [];
    for (let i = 0; i < 12 && !shows(now, TITLES.P1 as string); i++) {
      await sleep(1500);
      now = await look("plan");
      if (!shows(now, TITLES.P1 as string)) shots--;
    }

    // The first Planet is open already; the two levels under it are opened by the arrows before them. (A click on the row
    // itself opens its panel, which covers the rows in a window this wide.)
    for (const [i, id] of ["P1.SS1", SHIP].entries()) {
      await click({ x: 328 + 16 * i, y: spot(now, TITLES[id] as string).y });
      now = await look("opened");
      shots--;
    }
    now = await look("tree-open");
    // Where each row stands, noted while no menu covers one: a menu moves nothing.
    let places: Record<string, Spot> = {};
    const note = (ids = Object.keys(TITLES)) => {
      places = Object.fromEntries(
        ids.map((id) => [id, spot(now, TITLES[id] as string)]),
      );
    };
    const row = (id: string) => places[id] as Spot;
    note();

    if (part === "pointer") {
      // 1. The right button on a ticket.
      const draw1 = row(`${SHIP}.T1`);
      await right(draw1);
      now = await look("1-menu");
      const names = [
        "Open",
        "Start work",
        "Take back",
        MENU,
        "Change status",
        "Move",
        "Edit",
      ];
      const missing = names.filter((x) => !shows(now, x));
      say(
        !missing.length,
        "1. a ticket's menu has its lines",
        missing.join(", "),
      );
      const open = spot(now, /^.{0,3}Open$/, draw1);
      say(
        Math.abs(open.x - draw1.x) < 80 &&
          open.y > draw1.y &&
          open.y < draw1.y + 40,
        "1. it stands at the pointer",
        `pointer ${draw1.x},${draw1.y}; Open ${open.x},${open.y}`,
      );
      await written("project-plan", "the Plan tab with its menu open");

      // 2. The roll-out of priorities.
      const prio = spot(now, MENU, draw1);
      await rest(prio);
      now = await look("2-priorities");
      say(
        ["Urgent", "High", "Low", "Same as"].every((x) => shows(now, x)),
        "2. the priorities open beside it",
      );
      const high = spot(now, /^.{0,3}High$/, { x: prio.x + 200, y: prio.y });
      say(high.x > prio.x + 90, "2. they stand on the right of the menu");
      await written("project-plan", "the menu with its roll-out open");

      // 3. High.
      await rest(high, 200);
      await click(high);
      now = await look("3-high");
      say(!shows(now, MENU), "3. the menu closed");
      say(inPlan(`${SHIP}.T1`).priority === "high", "3. the plan has High");
      const near = (id: string, text: string) =>
        all(now, text).some((l) => Math.abs(l.y + l.h / 2 - row(id).y) < 14);
      say(near(`${SHIP}.T1`, "High"), "3. the row's chip says High");
      say(near(`${SHIP}.T1`, "Saved"), "3. the row says Saved");

      // 4. A ticket that is done.
      await right(row(`${SHIP}.T2`));
      now = await look("4-done");
      const start = spot(now, "Start work", row(`${SHIP}.T2`));
      await rest(start, 1500);
      now = await look("4-done-why");
      say(shows(now, "It is done"), "4. pointing at Start work says why not");
      await click(start);
      now = await look("4-done-pressed");
      say(
        shows(now, MENU) && inPlan(`${SHIP}.T2`).authorized === undefined,
        "4. a press on the greyed line does nothing",
      );

      // 7. Esc, and a press beside the menu.
      await send("key escape");
      now = await look("7-escape");
      say(!shows(now, MENU), "7. Esc closes it");
      const before = JSON.stringify(Object.keys(TITLES).map(inPlan));
      await right(row("P2"));
      now = await look("7-planet-with-nothing");
      say(shows(now, MENU), "7. it opens again");
      await click(row(`${SHIP}.T4`));
      now = await look("7-beside");
      say(!shows(now, MENU), "7. a click beside it closes it");
      say(
        !shows(now, "Details") &&
          JSON.stringify(Object.keys(TITLES).map(inPlan)) === before,
        "7. and changes nothing: no row was opened, the plan is as it was",
      );

      // 5. A Planet.
      await right(row("P1"));
      now = await look("5-planet");
      say(
        shows(now, "Start work on 3 Tasks"),
        "5. a Planet starts its 3 Tasks",
      );
      say(!shows(now, "Change status"), "5. it has no Change status");
      // Over to another item with the right button: the first menu goes, the other comes.
      await right(row("P3"));
      now = await look("5-another");
      say(
        all(now, MENU).length === 1 && !shows(now, "Start work on"),
        "5. the right button on another row moves the menu there",
      );
      await send("key escape");

      // The owner's word, given and taken back.
      await right(row(`${SHIP}.T3`));
      now = await look("start-1");
      shots--;
      await click(spot(now, "Start work", row(`${SHIP}.T3`)));
      now = await look("started");
      say(
        Boolean((inPlan(`${SHIP}.T3`).authorized as { at?: string })?.at),
        "Start work writes the owner's word",
      );
      await right(row(`${SHIP}.T3`));
      now = await look("authorized");
      say(shows(now, "Authorized"), "the line then says Authorized, and when");
      await click(spot(now, "Take back", row(`${SHIP}.T3`)));
      now = await look("taken-back");
      say(
        (inPlan(`${SHIP}.T3`).authorized as { off?: boolean })?.off === true,
        "Take back takes it back",
      );

      // Task P33.SS1.SH2.T4: Activate. This project's automatic starts are off, and the words say who starts it.
      const t4 = `${SHIP}.T4`;
      await right(row(t4));
      now = await look("activate-menu");
      const act = spot(now, "Activate", row(t4));
      await rest(act, 1500);
      now = await look("activate-words");
      say(
        shows(now, "First Mate") && !shows(now, "starts in its turn, after"),
        "Activate says that the First Mate starts it",
      );
      await click(act);
      now = await look("activated");
      say(inPlan(t4).status === "todo", "Activate puts the ticket in To do");
      say(shows(now, "is ready"), "and says it is ready");
      await right(row(t4));
      // The greyed line's faint word is not read from the picture: it stands where it stood.
      await rest(act, 1500);
      now = await look("activate-again");
      say(
        shows(now, "already To do"),
        "the next time Activate is greyed, and says why",
      );
      await send("key escape");
      await right(row("P1"));
      now = await look("activate-planet");
      say(shows(now, "Activate 2 Tasks"), "a Planet names its 2 Backlog Tasks");
      await click(spot(now, "Activate 2 Tasks", row("P1")));
      now = await look("activated-planet");
      say(
        [1, 3, 4].every((n) => inPlan(`${SHIP}.T${n}`).status === "todo") &&
          inPlan(`${SHIP}.T2`).status === "done",
        "each of its Backlog Tasks says To do",
      );
    } else {
      // A press beside a menu, on the row that is moved next: nothing of it may be left when that row has gone elsewhere.
      await right(row("P2"));
      await click(row(`${SHIP}.T4`));
      // Move and status, by the pointer.
      for (const [line, pick, holds] of [
        [
          "Change status",
          "To Do",
          () => inPlan(`${SHIP}.T4`).status === "todo",
        ],
        [
          "Move",
          "To top",
          () =>
            Number(inPlan(`${SHIP}.T4`).order) <
            Number(inPlan(`${SHIP}.T1`).order ?? Number.POSITIVE_INFINITY),
        ],
      ] as [string, string, () => boolean][]) {
        const at = row(`${SHIP}.T4`);
        await right(at);
        now = await look("roll");
        shots--;
        const l = spot(now, new RegExp(`^.{0,3}${line}`), at);
        await rest(l);
        now = await look(`rolled-${line.replace(" ", "-").toLowerCase()}`);
        const p = spot(now, new RegExp(`^.{0,3}${pick}$`), {
          x: l.x + 200,
          y: l.y,
        });
        await rest(p, 200);
        await click(p);
        now = await look(`picked-${pick.replace(" ", "-").toLowerCase()}`);
        say(holds(), `${line}, ${pick}: the plan has it`);
        note();
      }

      // 8. The keyboard: a press puts it on a row, then the menu and a priority without the pointer. The rows have just moved:
      // the press must reach the ticket that stands there now.
      await click(row(`${SHIP}.T3`));
      now = await look("8-pressed");
      say(
        shows(now, TITLES[`${SHIP}.T3`] as string) && shows(now, "Details"),
        "8. after a move a press opens the ticket that stands there",
      );
      await send("key escape", "move 5 5", "key f10 shift");
      now = await look("8-shift-f10");
      say(shows(now, MENU), "8. Shift+F10 opens it on the keyboard's row");
      // Open, Activate, Start work, Start work NOW, Take back, Change priority.
      await send(...Array(5).fill("key down"), "key right");
      now = await look("8-right");
      say(shows(now, "Same as"), "8. Right opens the priorities");
      await send("key enter");
      now = await look("8-enter");
      say(
        inPlan(`${SHIP}.T3`).priority === "urgent" && !shows(now, MENU),
        "8. Enter picks the first, Urgent",
      );
      // A Mac has no Menu key, and macOS gives Herdr none: test/plan-menu.test.ts holds that one.
      await send("key f10 shift");
      // Edit… stands above Split…, the last line.
      await send("key end", "key up", "key enter");
      now = await look("8-edit");
      say(
        shows(now, "Save") && shows(now, "Cancel"),
        "8. Edit… opens the form",
      );
      // Esc drops the edit, and once more closes the panel over the plan.
      await send("key escape", "key escape");

      // 6. A card of the board, and a row under Artifacts.
      now = await look("6-board");
      // The lowest of the title's places is the card: the tree stands over the board.
      const card = all(now, TITLES[`${SHIP}.T4`] as string)
        .map((l) => ({ x: Math.round(l.x + l.w / 2), y: Math.round(l.y + 6) }))
        .sort((a, b) => b.y - a.y)[0];
      if (!card) throw new Error("no card on the screen");
      await right(card);
      now = await look("6-card");
      say(shows(now, "Change status"), "6. a card opens the same menu");
      await written("project-plan", "the board with its menu open");
      await rest(spot(now, MENU, card));
      now = await look("6-card-priorities");
      say(shows(now, "Same as"), "6. and its priorities");
      await send("key escape");

      run("do", `fleet-view.plan-open:${SHIP}`);
      for (let i = 0; i < 8; i++) {
        await sleep(1500);
        now = await look("6-artifacts");
        if (shows(now, TITLES[`${SHIP}.T1`] as string)) break;
        shots--;
      }
      note([`${SHIP}.T1`]);
      await right(row(`${SHIP}.T1`));
      now = await look("6-artifacts-menu");
      say(shows(now, "Change status"), "6. a row under Artifacts opens it");
      await written("plan-tree", "Artifacts with its menu open");
      await rest(spot(now, MENU, row(`${SHIP}.T1`)));
      now = await look("6-artifacts-priorities");
      say(shows(now, "Same as"), "6. and its priorities");
      await send("key escape");
    }

    const log = existsSync(join(out, `window-${part}.log`))
      ? readFileSync(join(out, `window-${part}.log`), "utf8")
      : "";
    const cut = log
      .split("\n")
      .filter((l) =>
        /could not be|interrupted|TypeError|ReferenceError/.test(l),
      );
    say(
      !cut.length,
      "the window's log has no failed draw",
      cut.slice(0, 3).join(" | "),
    );
  } catch (e) {
    say(false, String((e as Error).stack ?? e));
    try {
      await look("where-it-ended");
    } catch {}
  } finally {
    const sent = join(root, "events-sent.txt");
    if (existsSync(sent))
      writeFileSync(join(out, `events-sent-${part}.txt`), readFileSync(sent));
    win?.close();
    core.stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  return failed;
}

/** Both halves at once, each in a process, with a window and a fleet of its own. */
async function main(): Promise<number> {
  const at = process.argv.indexOf("--half");
  if (at > 0) return (await half(process.argv[at + 1] as string)) ? 1 : 0;
  const parts = ["pointer", "keys"].map((part) =>
    Bun.spawn(
      [
        process.execPath,
        import.meta.path,
        process.argv[2] ?? "p33-menu-shots",
        "--half",
        part,
      ],
      { stdout: "pipe", stderr: "inherit" },
    ),
  );
  let bad = 0;
  for (const p of parts) {
    process.stdout.write(await new Response(p.stdout).text());
    if ((await p.exited) !== 0) bad++;
  }
  console.log(bad ? "FAILED" : "no failure");
  return bad ? 1 : 0;
}

if (import.meta.main) process.exit(await main());
