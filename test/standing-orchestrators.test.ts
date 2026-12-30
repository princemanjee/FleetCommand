// Task P28.SS3.SH1.T2: the watcher asks for an orchestrator at every active level. Everything runs in made-up fleet homes
// with a scripted core: nothing here starts an agent, and no test reaches the core in use.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { admiralLabels } from "../src/admiral.ts";
import { captainLabels } from "../src/captain.ts";
import { charterFile, loadCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import { commodoreLabels } from "../src/commodore.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import type { MachineView, Terminal } from "../src/herdr/types.ts";
import { setPlanHome } from "../src/plan-home.ts";
import { type Plan, planPath, type Status } from "../src/plan-store.ts";
import {
  deliverStanding,
  passText,
  type StandingPass,
  standingOrchestrators,
  standingPass,
  standingQueuePaths,
} from "../src/standing-orchestrators.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatchCommand } from "../src/watch-cli.ts";
import { runWatcher } from "../src/watcher.ts";
import { findHc, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-standing-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const SS = "P1.SS1";
const SHIP = "P1.SS1.SH1";
const TASK = "P1.SS1.SH1.T1";

/** P1 with two Space Stations of one Ship each, one Task in each Ship. */
function plan(first: Status, second: Status = "todo"): Plan {
  const above = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({
    id,
    level,
    parent,
    title: `${id} title`,
    status: "backlog",
    desc: "",
  });
  const task = (id: string, parent: string, status: Status, ref: number) => ({
    id,
    level: "task",
    parent,
    title: `${id} title`,
    status,
    desc: "",
    ref,
    after: [],
    priority: "normal",
  });
  return {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      above("P1", "epic", null),
      above(SS, "feature", "P1"),
      above(SHIP, "sprint", SS),
      task(TASK, SHIP, first, 1),
      above("P1.SS2", "feature", "P1"),
      above("P1.SS2.SH1", "sprint", "P1.SS2"),
      task("P1.SS2.SH1.T1", "P1.SS2.SH1", second, 2),
    ],
  } as Plan;
}

const DIRECTOR = (start: boolean) =>
  `\n[director]\nstart = ${start}\nclasses = ["claude-code"]\n\n[director.caps]\nclaude-code = 1\n\n[[director.machines]]\nname = "here"\n`;

let n = 0;
function setup(start: boolean | null = true) {
  n++;
  const fleetHome = join(base, `home${n}`);
  const name = `proj${n}`;
  const root = join(base, name);
  mkdirSync(root);
  if (spawnSync("git", ["init", "-q", "-b", "main", root]).status !== 0)
    throw new Error("git init failed");
  commission(root, { fleetHome });
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  if (start !== null)
    writeFileSync(
      charterFile(root),
      `schema_version = 1\nname = "${name}"\n${DIRECTOR(start)}`,
    );
  loadCharter(root);
  let ms = Date.parse("2026-12-27T12:00:00Z");
  const set = (p: Plan) =>
    writeFileSync(planPath(root), `${JSON.stringify(p, null, 1)}\n`);
  const pass = (
    terminals: Terminal[] = [],
    machines: Partial<MachineView>[] = [],
  ): Promise<StandingPass> => {
    ms += 60_000;
    return standingPass({
      fleetHome,
      spacedocks: [{ name, path: root }],
      terminals,
      machines: machines as MachineView[],
      now: () => ms,
    });
  };
  const at = (address: string, labels: Record<string, string>, word = "idle") =>
    ({
      address,
      state: "live",
      labels,
      status: { state: word, app: "claude-code" },
    }) as unknown as Terminal;
  return {
    fleetHome,
    root,
    name,
    set,
    pass,
    admiral: (word?: string) =>
      at("t1", admiralLabels({ planet: "P1", spacedock: name }), word),
    commodore: (word?: string) =>
      at("t2", commodoreLabels({ station: SS, spacedock: name }), word),
    captain: (address = "t3") =>
      at(address, captainLabels({ ship: SHIP, spacedock: name })),
    mate: () => queueLines(wakeQueuePaths(fleetHome)),
    orch: () => queueLines(standingQueuePaths(fleetHome)),
  };
}
const queueLines = (p: ReturnType<typeof wakeQueuePaths>) =>
  listPending(p).map((e) => e.line);

const said = (r: StandingPass) =>
  r.wakes.map((w) => [w.action, w.level, w.item, w.to.rank, w.to.item]);

/** A core that answers terminal.list and keeps what was typed. */
function core(terminals: Terminal[]) {
  const sent: { terminal: string; text: string }[] = [];
  const client = {
    call: async (method: string, params: Record<string, unknown>) => {
      if (method === "terminal.list") return { terminals, machines: [] };
      // What a real idle agent shows: its empty prompt.
      if (method === "terminal.read")
        return { text: "──────────────────────\n❯ \n──────────────────────" };
      if (method === "terminal.send") {
        sent.push(params as { terminal: string; text: string });
        return {};
      }
      throw new Error(`unexpected ${method}`);
    },
  } as unknown as Pick<HcClient, "call">;
  return { client, sent };
}

describe("standingOrchestrators", () => {
  const ids = (p: Plan) =>
    standingOrchestrators(p).map((s) => `${s.level} ${s.item}`);

  test.each(["doing", "review", "blocked"] as const)(
    "a Task in %s needs an Admiral, a Commodore and a Captain, and an idle Space Station needs none",
    (status) => {
      expect(ids(plan(status))).toEqual([
        "admiral P1",
        `commodore ${SS}`,
        `captain ${SHIP}`,
      ]);
    },
  );

  test("a Task not started, or done, needs nobody", () => {
    expect(ids(plan("todo"))).toEqual([]);
    expect(ids(plan("backlog"))).toEqual([]);
    expect(ids(plan("done", "done"))).toEqual([]);
  });

  test("a done Ship needs no Captain, also when a stale Task was left in flight below it", () => {
    const p = plan("doing", "doing");
    const ship = p.items.find((i) => i.id === SHIP);
    if (ship) ship.status = "done";
    expect(ids(p)).not.toContain(`captain ${SHIP}`);
    expect(ids(p)).toContain("captain P1.SS2.SH1");
  });
});

describe("the pass", () => {
  test("with nobody running, all three levels go to the First Mate, each naming whose it was", async () => {
    const f = setup();
    f.set(plan("doing"));
    const r = await f.pass();
    expect(said(r)).toEqual([
      ["start", "admiral", "P1", "machine", undefined],
      ["start", "commodore", SS, "machine", undefined],
      ["start", "captain", SHIP, "machine", undefined],
    ]);
    expect(r.wakes.map((w) => [w.above.rank, w.above.item])).toEqual([
      ["machine", undefined],
      ["admiral", "P1"],
      ["commodore", SS],
    ]);
    expect(f.mate()).toHaveLength(3);
    expect(f.orch()).toEqual([]);
    expect(passText(r).join("\n")).toContain(
      `start the Captain of ${SHIP}: wakes the First Mate, in place of the Commodore of ${SS}, which does not run`,
    );
  });

  test("each goes to the level above when that runs, and to the next one that does otherwise", async () => {
    const f = setup();
    f.set(plan("doing"));
    expect(said(await f.pass([f.admiral(), f.commodore()]))).toEqual([
      ["start", "captain", SHIP, "commodore", SS],
    ]);
    const g = setup();
    g.set(plan("doing"));
    expect(said(await g.pass([g.admiral()]))).toEqual([
      ["start", "commodore", SS, "admiral", "P1"],
      ["start", "captain", SHIP, "admiral", "P1"],
    ]);
    expect(g.mate()).toEqual([]);
    expect(g.orch()).toHaveLength(2);
  });

  test("a second pass with nothing changed queues nothing", async () => {
    const f = setup();
    f.set(plan("doing"));
    await f.pass();
    expect((await f.pass()).wakes).toEqual([]);
    expect((await f.pass()).wakes).toEqual([]);
    expect(f.mate()).toHaveLength(3);
  });

  test("the Task done: the wakes say they may stop, and the start wakes nobody read yet are gone", async () => {
    const f = setup();
    f.set(plan("doing"));
    await f.pass();
    f.set(plan("done"));
    const r = await f.pass();
    expect(said(r).map((w) => w.slice(0, 3))).toEqual([
      ["stop", "admiral", "P1"],
      ["stop", "commodore", SS],
      ["stop", "captain", SHIP],
    ]);
    // Told from the bottom up, the order to stop them in.
    expect(f.mate().map((l) => l.split(" may stop")[0])).toEqual([
      `the Captain of ${SHIP}`,
      `the Commodore of ${SS}`,
      "the Admiral of P1",
    ]);
    // None of them ever ran: nothing is left to ask, and nothing is asked again.
    expect((await f.pass()).wakes).toEqual([]);
    expect(f.mate()).toEqual([]);
  });

  test("a running one whose work ended is asked about once, until it stops", async () => {
    const f = setup();
    f.set(plan("doing"));
    const all = [f.admiral(), f.commodore(), f.captain()];
    expect((await f.pass(all)).wakes).toEqual([]);
    f.set(plan("done"));
    expect(said(await f.pass(all))).toEqual([
      ["stop", "admiral", "P1", "machine", undefined],
      ["stop", "commodore", SS, "admiral", "P1"],
      ["stop", "captain", SHIP, "commodore", SS],
    ]);
    expect((await f.pass(all)).wakes).toEqual([]);
    expect((await f.pass()).wakes).toEqual([]);
  });

  test("started, then lost: that is a new change, asked again", async () => {
    const f = setup();
    f.set(plan("doing"));
    const two = [f.admiral(), f.commodore()];
    expect((await f.pass(two)).wakes).toHaveLength(1);
    expect((await f.pass([...two, f.captain()])).wakes).toEqual([]);
    expect(f.orch()).toEqual([]); // it started: nobody has to be told any more
    expect(said(await f.pass(two))).toEqual([
      ["start", "captain", SHIP, "commodore", SS],
    ]);
  });

  test("one on a machine whose link is down still counts as running", async () => {
    const f = setup();
    f.set(plan("doing"));
    const two = [f.admiral(), f.commodore()];
    const link = (state: string) => [{ name: "rog", state }];
    await f.pass([...two, f.captain("rog/t3")], link("connected"));
    expect((await f.pass(two, link("unreachable"))).wakes).toEqual([]);
    expect((await f.pass(two, link("connected"))).wakes).toHaveLength(1);
  });

  test.each([false, null])(
    "with start = %p no wake asks for a start and the output says so; a stop is still asked",
    async (start) => {
      const f = setup(start);
      f.set(plan("doing"));
      const r = await f.pass([f.captain()]);
      expect(r.wakes).toEqual([]);
      expect(r.withheld.map((w) => w.item)).toEqual(["P1", SS]);
      expect(passText(r).join("\n")).toMatch(
        /no wake to start.*P1.*start = true/s,
      );
      f.set(plan("done"));
      expect(said(await f.pass([f.captain()]))).toEqual([
        ["stop", "captain", SHIP, "machine", undefined],
      ]);
    },
  );

  test("only the plan home asks, and a paused project is left alone", async () => {
    const f = setup();
    f.set(plan("doing"));
    const paused = await standingPass({
      fleetHome: f.fleetHome,
      spacedocks: [{ name: f.name, path: f.root, status: "paused" }],
      terminals: [],
      machines: [],
    });
    expect(paused.wakes).toEqual([]);
    setPlanHome("another-machine", { fleetHome: f.fleetHome });
    const r = await f.pass();
    expect(r.wakes).toEqual([]);
    expect(passText(r).join("\n")).toContain("another-machine");
  });
});

describe("delivery to an orchestrator", () => {
  test("an idle one gets all its wakes in one line, once; a working one is left alone", async () => {
    const f = setup();
    f.set(plan("doing", "doing"));
    await f.pass([f.admiral()]);
    const busy = core([f.admiral("working")]);
    await deliverStanding(busy.client, f.fleetHome);
    expect(busy.sent).toEqual([]);
    const idle = core([f.admiral()]);
    await deliverStanding(idle.client, f.fleetHome);
    await deliverStanding(idle.client, f.fleetHome);
    expect(idle.sent).toHaveLength(1);
    expect(idle.sent[0]?.terminal).toBe("t1");
    const text = idle.sent[0]?.text ?? "";
    expect(text).not.toContain("\n");
    for (const id of [SS, SHIP, "P1.SS2", "P1.SS2.SH1"])
      expect(text).toContain(id);
    // Its shell may not start an agent: it is told whom to ask.
    expect(text).toContain("fleetctl admiral send P1");
  });

  for (const held of ["t1", "t2"])
    test(`one that must not be typed to (${held}) does not keep the others from theirs (P30.SS2.SH5.T19)`, async () => {
      const f = setup();
      f.set(plan("doing", "doing"));
      const both = [f.admiral(), f.commodore()];
      await f.pass(both);
      const { client, sent } = core(both);
      const call = client.call.bind(client);
      const guarded = {
        call: ((method: string, params: { terminal?: string }) =>
          method === "terminal.read" && params.terminal === held
            ? Promise.resolve({ text: "" })
            : call(method as never, params as never)) as never,
      };
      await deliverStanding(guarded, f.fleetHome);
      expect(sent.map((s) => s.terminal)).toEqual([
        held === "t1" ? "t2" : "t1",
      ]);
    });

  test("one that ended before it was told: the next level up gets it, at the end the First Mate", async () => {
    const f = setup();
    f.set(plan("doing"));
    await f.pass([f.admiral(), f.commodore()]);
    const none = core([]);
    await deliverStanding(none.client, f.fleetHome);
    expect(none.sent).toEqual([]);
    expect(f.orch()).toEqual([]);
    expect(f.mate()).toHaveLength(1);
    expect(f.mate()[0]).toContain(`fleetctl captain start ${SHIP}`);
  });
});

describe.skipIf(findHc() === undefined)("on a private core", () => {
  test("the watcher types the wake into the running Admiral's terminal, once, and starts nobody", async () => {
    const f = setup();
    f.set(plan("doing"));
    const hc = startPrivateCore(findHc() as string);
    try {
      const session = await hc.connect();
      const client = createHcClient(session);
      await client.hello();
      const { address } = await client.call("terminal.run", {
        argv: [
          process.execPath,
          join(import.meta.dir, "fixtures", "echo-commander.mjs"),
        ],
        name: "adm-p1",
        labels: admiralLabels({ planet: "P1", spacedock: f.name }),
      });
      const screen = async () =>
        (await createTerminalOps(client).read(address)).text;
      const stop = new AbortController();
      const run = runWatcher({
        fleetHome: f.fleetHome,
        connect: { env: hc.env },
        pollMs: 50,
        standingMs: 300,
        directorMs: null,
        supervisorMs: null,
        firstMateMs: null,
        signal: stop.signal,
      });
      const until = Date.now() + 30_000;
      while (!(await screen()).includes("GOT") && Date.now() < until)
        await Bun.sleep(200);
      await Bun.sleep(6_000); // one more delivery round: nothing is typed twice
      stop.abort();
      await run;
      const text = (await screen()).replace(/\s+/g, "");
      expect(text.split("GOTFleetwake:")).toHaveLength(2);
      expect(text).toContain(`starttheCommodoreof${SS}`);
      expect(text).toContain(`starttheCaptainof${SHIP}`);
      const { terminals } = await client.call("terminal.list", {});
      expect(terminals.map((t) => t.name)).toEqual(["adm-p1"]);
      expect(f.mate()).toEqual([]);
      session.close();
    } finally {
      hc.stop();
    }
  });
});

describe("the command and the watcher", () => {
  const run = async (args: string[], f: ReturnType<typeof setup>) => {
    const out: string[] = [];
    const err: string[] = [];
    const was = process.env.FLEET_HOME;
    process.env.FLEET_HOME = f.fleetHome;
    try {
      const code = await runWatchCommand(args, {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        standingCore: async () => ({ terminals: [], machines: [] }),
      });
      return { code, out: out.join("\n"), err: err.join("\n") };
    } finally {
      if (was === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = was;
    }
  };

  test("watch pass --once prints the wakes, and --json gives them", async () => {
    const f = setup();
    f.set(plan("doing"));
    const first = await run(["pass", "--once"], f);
    expect(first.code).toBe(0);
    expect(first.out).toContain("start the Admiral of P1");
    f.set(plan("done"));
    const second = await run(["pass", "--once", "--json"], f);
    const wakes = JSON.parse(second.out).wakes as { action: string }[];
    expect(wakes.map((w) => w.action)).toEqual(["stop", "stop", "stop"]);
    expect((await run(["pass", "--once"], f)).out).toContain("no wake queued");
    expect((await run(["pass"], f)).code).toBe(2);
  });

  test("the watcher runs the pass by itself", async () => {
    const f = setup();
    f.set(plan("doing"));
    const stop = new AbortController();
    const end = setTimeout(() => stop.abort(), 20_000);
    await runWatcher({
      fleetHome: f.fleetHome,
      connect: null,
      pollMs: 20,
      standingMs: 50,
      standingCore: async () => ({ terminals: [], machines: [] }),
      signal: stop.signal,
      onPass: () => {
        if (f.mate().length === 3) stop.abort();
      },
    });
    clearTimeout(end);
    expect(f.mate()).toHaveLength(3);
  });
});
