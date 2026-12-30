// Plan task 109: the tactical board. The same command on macOS and Windows:
//   bun test --timeout 120000 test/tactical-board.test.ts
// The counts of ready Space Stations and done Targets equal `fleetctl plan health --json`, and a
// Target held by a Fighter that reports working shows as locked (the terminals come from a fake core).
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runBoardCommand } from "../src/board-cli.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { appendEvent } from "../src/ledger.ts";
import { acceptItem, addItem, moveItem, planPath } from "../src/plan-store.ts";
import { type Board, buildBoard, renderBoard } from "../src/tactical-board.ts";
import type { computeHealth } from "../src/vice-admiral.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-board-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let built: Promise<string> | undefined;
function sample(): Promise<string> {
  if (built === undefined) built = build();
  return built;
}
async function build(): Promise<string> {
  const dir = join(base, "repo");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Planet one" });
  await addItem(dir, {
    level: "feature",
    id: "SS1",
    parent: "P1",
    title: "Station one",
  });
  await addItem(dir, {
    level: "feature",
    id: "SS2",
    parent: "P1",
    title: "Station two",
  });
  for (const [id, ss] of [
    ["SH1", "SS1"],
    ["SH2", "SS2"],
    ["SH3", "SS2"],
  ] as const)
    await addItem(dir, {
      level: "sprint",
      id,
      parent: ss,
      title: `Ship ${id}`,
    });
  await addItem(dir, { level: "task", id: "T1", parent: "SH1", title: "t1" });
  await addItem(dir, { level: "task", id: "T2", parent: "SH2", title: "t2" });
  for (const [id, t] of [
    ["TG1", "T1"],
    ["TG3", "T2"],
  ] as const)
    await addItem(dir, { level: "item", id, parent: t, title: `Target ${id}` });
  await moveItem(dir, "TG1", "done");
  // The owner's acceptance comes first (working slice, ticket 10).
  await acceptItem(dir, "T1", "accepted for the test");
  await moveItem(dir, "T1", "done");
  // TG2 is added after T1 is done: a Task becoming done closes its open Targets (task P10.SS1.SH1.T84), so an
  // open Target under a done Task is one an older plan left open.
  await addItem(dir, {
    level: "item",
    id: "TG2",
    parent: "T1",
    title: "Target TG2",
  });
  await moveItem(dir, "SH1", "done");
  await appendEvent(dir, {
    kind: "ship.report",
    actor: "cmd-T1",
    data: { state: "done", line: "done" },
  });
  return dir;
}

/** A fake core that lists the given terminals. */
function fakeConnect(terminals: unknown[]) {
  return async (): Promise<HcSession> =>
    ({
      request: async (method: string) => {
        if (method === "hello") return { generation: 1 };
        if (method === "terminal.list") return { terminals };
        throw new Error(`unexpected ${method}`);
      },
      close: () => {},
    }) as unknown as HcSession;
}

const fighter = (target: string, word: string) => ({
  address: `t-${target}`,
  labels: {
    "fleet.target": target,
    "fleet.class": "codex",
    "fleet.role": "fighter",
  },
  state: "running",
  status: { state: word },
  cwd: ".",
});

describe("tactical board", () => {
  test("counts equal plan health; a Target held by a working Fighter is locked", async () => {
    const dir = await sample();
    const lines: string[] = [];
    expect(
      await main(["plan", "health", "--json", "--root", dir], (l) =>
        lines.push(l),
      ),
    ).toBe(0);
    const health = JSON.parse(lines.join("\n")) as ReturnType<
      typeof computeHealth
    >;

    const out: string[] = [];
    const code = await runBoardCommand(["--json", "--root", dir], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      connect: fakeConnect([
        fighter("TG2", "working"),
        fighter("TG3", "idle"),
        fighter("TG1", "working"),
      ]),
    });
    expect(code).toBe(0);
    const board = JSON.parse(out.join("\n")) as Board;

    expect(board.counts.readyStations).toBe(
      health.items.filter((i) => i.rank === "space-station" && i.ready).length,
    );
    expect(board.counts.readyStations).toBe(1);
    expect(board.counts.doneTargets).toBe(health.targets.done);
    expect(board.counts.doneTargets).toBe(1);
    expect(board.counts.targets).toBe(health.targets.total);

    const targets = board.planets.flatMap((p) =>
      p.stations.flatMap((s) => s.ships.flatMap((x) => x.targets)),
    );
    const state = (id: string) => targets.find((t) => t.id === id)?.state;
    expect(state("TG2")).toBe("locked"); // a working Fighter holds it
    expect(state("TG3")).toBe("open"); // its Fighter is idle
    expect(state("TG1")).toBe("done"); // done in the plan store, whatever a terminal says
    expect(board.counts.lockedTargets).toBe(1);
    expect(targets.find((t) => t.id === "TG2")?.holders).toEqual(["t-TG2"]);

    const sh1 = board.planets[0]?.stations[0]?.ships[0];
    expect(sh1?.velocity).toMatchObject({
      done: 1,
      total: 1,
      recent: 1,
      windowDays: 7,
    });
    expect(sh1?.velocity.perDay).toBe(0.14);
    expect(Object.keys(sh1?.gate ?? {})).toEqual([]); // no branch: no gate state

    const text = renderBoard(board).join("\n");
    expect(text).toContain("Space Station SS1 Station one: ready");
    expect(text).toContain("Target TG2 Target TG2: locked (held by t-TG2)");
  });

  test("a decision is no Task: a Ship's Tasks, done, open and per day, are counted as the plan counts them", async () => {
    const dir = await sample();
    const counts = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "counts.js"),
      ).href
    );
    const plan = JSON.parse(readFileSync(planPath(dir), "utf8"));
    const hold = (state: string) => ({
      state,
      prompt: "Which one?",
      reasons: "",
      origin: "P9.SS1.SH1.T1",
      options: ["This one"],
      ...(state === "answered"
        ? {
            answer: {
              option: "This one",
              words: "This one",
              at: "2026-12-29T10:00:00Z",
            },
          }
        : {}),
    });
    let ref = 0;
    const task = (id: string, status: string, more = {}) => ({
      id: `P9.SS1.SH1.${id}`,
      level: "task",
      ref: ++ref,
      desc: "",
      after: [],
      title: id,
      parent: "P9.SS1.SH1",
      status,
      ...more,
    });
    plan.items = [
      {
        id: "P9",
        level: "epic",
        title: "P",
        desc: "",
        parent: null,
        status: "doing",
      },
      {
        id: "P9.SS1",
        level: "feature",
        title: "S",
        desc: "",
        parent: "P9",
        status: "doing",
      },
      {
        id: "P9.SS1.SH1",
        level: "sprint",
        title: "H",
        desc: "",
        parent: "P9.SS1",
        status: "doing",
      },
      task("T1", "done"),
      task("T2", "todo"),
      // A Task that carries an answered question is still a Task.
      task("T3", "done", { hold: hold("answered") }),
      task("T1.D1", "done", { hold: hold("answered") }),
      task("T2.D1", "blocked", { hold: hold("open") }),
    ];
    const other = join(base, "decisions");
    mkdirSync(join(other, ".fleet", "ledger"), { recursive: true });
    writeFileSync(planPath(other), JSON.stringify(plan));
    // A done report of each, the decision's own too: only the Tasks' count for the speed.
    for (const id of ["T1", "T3", "T1.D1"])
      await appendEvent(other, {
        kind: "ship.report",
        actor: `cmd-P9.SS1.SH1.${id}`,
        data: { state: "done", line: "done" },
      });
    const v = buildBoard(other).planets[0]?.stations[0]?.ships[0]?.velocity;
    const tally = counts.taskTally(
      plan.items.filter((i: { level: string }) => i.level === "task"),
    );
    expect(v).toMatchObject({ done: 2, total: 3, recent: 2, perDay: 0.29 });
    expect([v?.done, (v?.total ?? 0) - (v?.done ?? 0)]).toEqual([
      tally.done,
      tally.open,
    ]);
  });

  test("with no core the board still draws and nothing is locked", async () => {
    const dir = await sample();
    const board = buildBoard(dir);
    expect(board.counts.lockedTargets).toBe(0);
    expect(board.counts.stations).toBe(2);
  });
});
