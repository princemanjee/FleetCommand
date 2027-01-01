// Task P32.SS1.SH2.T1: ordered work that stands still is told to the owner once, with the reason the program holds, and the
// First Mate is woken or started again. Throwaway fleet homes and repositories; no core and no agent is started.
// The same command everywhere: bun test test/standstill-alarm.test.ts
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { QUIET_ENV } from "../dev/standstill-watcher.ts";
import {
  makeStandinFleet,
  ownerCharter,
  STANDIN_SPACEDOCK,
  type StandinFleet,
} from "../scripts/director-standin.ts";
import { LABEL_ROLE, LABEL_SPACEDOCK, LABEL_TASK } from "../src/dispatch.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { addHold } from "../src/hold.ts";
import { firstMateLabels } from "../src/hq.ts";
import {
  appendEvent,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "../src/ledger.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { connectNats, kvGet } from "../src/livestore-nats.ts";
import { SAY_KIND } from "../src/mailbox.ts";
import { pullFromHome, syncHomeSoon, throwawayHome } from "../src/plan-home.ts";
import { runHomeSync } from "../src/plan-home-cli.ts";
import {
  type Authorization,
  authorizeItems,
  type Plan,
  setItem,
  updatePlan,
} from "../src/plan-store.ts";
import {
  createStandstillRuntime,
  noteMove,
  readBeats,
  type StandstillOptions,
  standstillPass,
} from "../src/standstill-alarm.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";
import { findHc, startPrivateCore } from "./private-core.ts";
import { freePort } from "./two-stores.ts";

setDefaultTimeout(60_000);
const MIN = 60_000;
let fleet: StandinFleet | undefined;
afterEach(() => {
  fleet?.cleanup();
  fleet = undefined;
});

/** A fleet of `n` Tasks, of which T1 has the owner's go since minute 0. */
async function setup(n = 1, over: Partial<StandstillOptions> = {}) {
  const f = await makeStandinFleet({
    tasks: n,
    charter: ownerCharter().replace("start = true", "start = false"),
  });
  fleet = f;
  await authorizeItems(f.repo, "T1", true);
  const T0 = Date.now();
  const lock = join(f.base, "test.lock");
  let rt = createStandstillRuntime();
  const terminals: Terminal[] = [];
  const starts: number[] = [];
  const wakes = wakeQueuePaths(f.fleetHome);
  const settings = join(f.fleetHome, "settings.json");
  const said = () =>
    readLedger(ledgerPath(f.repo))
      .records.filter((r) => r.kind === SAY_KIND)
      .map((r) => String(r.data?.text));
  const look = async (minutes: number) => {
    await standstillPass(rt, {
      fleetHome: f.fleetHome,
      wakes,
      now: T0 + minutes * MIN,
      lock,
      children: () => [],
      list: async () => terminals,
      startMate: async () => {
        starts.push(minutes);
        return undefined;
      },
      ...over,
    });
    return said();
  };
  return {
    f,
    T0,
    lock,
    terminals,
    starts,
    said,
    look,
    /** Looks once a minute, as a watcher that never stops does. */
    until: async (from: number, to: number) => {
      for (let m = from; m <= to; m++) await look(m);
      return said();
    },
    wakes: () => listPending(wakes),
    restart: () => {
      rt = createStandstillRuntime();
    },
    move: (kind: string, minutes: number, data: Record<string, unknown> = {}) =>
      noteMove(rt, {
        v: 1,
        id: `r${minutes}`,
        ts: new Date(T0 + minutes * MIN).toISOString(),
        kind,
        data,
      } as LedgerRecord),
    /** Changes what the plan holds of a Task's go. */
    go: (id: string, change: Partial<Authorization>) =>
      updatePlan(f.repo, {}, (p) => ({
        plan: p && {
          ...p,
          items: p.items.map((i) =>
            i.id === id && i.authorized !== undefined
              ? { ...i, authorized: { ...i.authorized, ...change } }
              : i,
          ),
        },
        result: undefined,
      })),
    set: (change: Record<string, unknown>) => {
      let had: Record<string, unknown> = {};
      try {
        had = JSON.parse(readFileSync(settings, "utf8"));
      } catch {
        // none yet
      }
      writeFileSync(settings, JSON.stringify({ ...had, ...change }));
    },
  };
}

function terminal(over: Partial<Terminal>): Terminal {
  return {
    address: "t1",
    argv: ["claude"],
    cols: 80,
    created_ms: 0,
    cwd: "/",
    labels: {},
    rows: 24,
    screen: "exact",
    state: "live",
    status: { state: "idle" },
    ...over,
  };
}
const mate = (over: Partial<Terminal> = {}) =>
  terminal({ address: "t9", labels: firstMateLabels(), ...over });
const agent = (at: number, state: string, address = "t2") =>
  terminal({
    address,
    labels: {
      [LABEL_ROLE]: "commander",
      [LABEL_SPACEDOCK]: STANDIN_SPACEDOCK,
      [LABEL_TASK]: "T1",
    },
    status: { state },
    status_ms: at,
  });

describe("work with the owner's go and nothing moves", () => {
  test("is said once after 30 minutes, with the Task and the reason the program holds", async () => {
    const s = await setup();
    await s.go("T1", { waits: "its file list (waiting 12 min)" });
    expect(await s.until(0, 29)).toEqual([]);
    const lines = await s.until(30, 32);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('T1 "Stand-in task 1"');
    expect(lines[0]).toContain("its file list");
    expect(lines[0]).not.toContain("waiting 12 min");
    // Not again however long it lasts, nor by a watcher started anew.
    s.restart();
    expect(await s.until(33, 100)).toHaveLength(1);
  });

  test("nothing is said of work without the go, or of work that is done", async () => {
    const s = await setup(2);
    await s.f.finish("T1");
    expect(await s.until(0, 40)).toEqual([]);
  });

  test("a second standstill, after work moved, is said again", async () => {
    const s = await setup();
    await s.until(0, 31);
    expect(s.wakes()).toHaveLength(1);
    s.move("usage.tokens", 40, { task: "T1" });
    // Minutes 32 to 40 were not looked at: a gap too long to count from.
    expect(await s.until(41, 69)).toHaveLength(1);
    expect(s.wakes()).toEqual([]); // the first alarm's wake is taken back
    expect(await s.until(70, 80)).toHaveLength(2);
  });

  test("a Task given the go later is said for itself, once its own time is up", async () => {
    const s = await setup(2);
    await s.until(0, 31);
    await authorizeItems(s.f.repo, "T2", true);
    await s.go("T2", { at: new Date(s.T0 + 35 * MIN).toISOString() });
    expect(await s.until(32, 64)).toHaveLength(1);
    const lines = await s.until(65, 70);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("T2");
    expect(lines[1]).not.toContain("T1 ");
  });

  test("a machine that slept starts its count again", async () => {
    const s = await setup();
    await s.until(0, 5);
    expect(await s.look(300)).toEqual([]);
    expect(await s.until(301, 329)).toEqual([]);
    expect(await s.until(330, 330)).toHaveLength(1);
  });

  test("a line of the program itself is no move", async () => {
    const s = await setup();
    await s.until(0, 20);
    s.move("supervisor.nudge", 20);
    s.move("message.say", 20);
    s.move("land.queued", 20);
    expect(await s.until(21, 31)).toHaveLength(1);
  });

  test("a landing that is stuck gives its reason", async () => {
    const s = await setup();
    await setItem(s.f.repo, "T1", { status: "review" }, { byHand: true });
    const dir = join(s.f.repo, ".fleet", "land");
    mkdirSync(dir, { recursive: true });
    const at = new Date(s.T0).toISOString();
    writeFileSync(
      join(dir, "queue.json"),
      JSON.stringify({
        schema_version: 1,
        entries: [
          {
            task: "T1",
            accepted_at: at,
            state: "stuck",
            step: "merge",
            reason: "it needs a new proof\nand more",
            steps: [],
            catchups: 0,
            warnings: [],
            updated_at: at,
          },
        ],
      }),
    );
    const lines = await s.until(0, 31);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("it needs a new proof");
  });

  test("an agent's own blocked report gives the reason", async () => {
    const s = await setup();
    await setItem(s.f.repo, "T1", { status: "doing" }, { byHand: true });
    await appendEvent(s.f.repo, {
      kind: "ship.dispatch",
      actor: "fleetctl",
      data: { task: "T1", berth: "cmd-T1" },
    });
    await appendEvent(s.f.repo, {
      kind: "ship.report",
      actor: "cmd-T1",
      data: { state: "blocked", line: "no key for the shop", key: "k" },
    });
    const lines = await s.until(0, 31);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("blocked: no key for the shop");
  });

  test("0 in the settings turns it off, and another number is the limit", async () => {
    const s = await setup();
    s.set({ standstill_minutes: 0 });
    expect(await s.until(0, 60)).toEqual([]);
    s.set({ standstill_minutes: 1 });
    expect(await s.until(61, 64)).toHaveLength(1);
  });

  test("many Tasks fit in one line, the rest counted", async () => {
    const s = await setup(9);
    for (let i = 2; i <= 9; i++) await authorizeItems(s.f.repo, `T${i}`, true);
    for (let i = 1; i <= 9; i++)
      await s.go(`T${i}`, {
        at: new Date(s.T0).toISOString(),
        waits: "a very long reason ".repeat(20),
      });
    const lines = await s.until(0, 31);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/and \d more/);
  });
});

describe("a long step that runs", () => {
  test("is no standstill until it passes the limit from its last run", async () => {
    const s = await setup();
    const run = (from: number) =>
      writeFileSync(
        s.lock,
        JSON.stringify({
          pid: process.pid,
          cwd: s.f.repo,
          task: "T1",
          kind: "agent",
          started: new Date(s.T0 + from * MIN).toISOString(),
        }),
      );
    run(0);
    expect(await s.until(0, 50)).toEqual([]);
    rmSync(s.lock);
    await s.look(51);
    // The last run took 50 minutes: this one may take 75.
    run(52);
    expect(await s.until(52, 126)).toEqual([]);
    const lines = await s.until(127, 140);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("T1");
  });

  test("an agent at work is no standstill; one that stopped 30 minutes ago is", async () => {
    const s = await setup();
    await setItem(s.f.repo, "T1", { status: "doing" }, { byHand: true });
    s.terminals.push(mate(), agent(s.T0, "working"));
    expect(await s.until(0, 60)).toEqual([]);
    s.terminals[1] = agent(s.T0 + 60 * MIN, "idle");
    expect(await s.until(61, 89)).toEqual([]);
    expect(await s.until(90, 95)).toHaveLength(1);
  });
});

describe("the supervisor", () => {
  test("is woken when its program lives", async () => {
    const s = await setup();
    s.terminals.push(mate());
    const lines = await s.until(0, 35);
    expect(s.starts).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("The First Mate is being woken");
    expect(s.wakes()).toHaveLength(1);
    expect(s.wakes()[0]?.reason).toBe("standstill");
    expect(s.wakes()[0]?.line).toContain("T1");
  });

  test("is started again when it is gone, and when only a shell is left of it", async () => {
    const s = await setup();
    const lines = await s.until(0, 35);
    expect(s.starts[0]).toBe(30);
    expect(lines[0]).toContain(
      "The First Mate was not running: it was started",
    );
    s.starts.length = 0;
    s.move("usage.tokens", 36);
    s.terminals.push(
      mate({
        argv: ["/bin/zsh", "-l"],
        foreground: { argv: ["/bin/zsh", "-l"], cwd: "/", name: "zsh", pid: 7 },
        pid: 7,
      }),
    );
    expect(await s.until(36, 70)).toHaveLength(2);
    expect(s.starts).toEqual([66]);
  });

  test("a start that failed is said in the one line, and tried again each 30 minutes", async () => {
    const tries: number[] = [];
    const s = await setup(1, {
      startMate: async () => {
        tries.push(1);
        return "claude is not signed in";
      },
    });
    const lines = await s.until(0, 59);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("claude is not signed in");
    expect(tries).toHaveLength(1);
    expect(await s.until(60, 61)).toHaveLength(1);
    expect(tries).toHaveLength(2);
  });

  test("on another machine it is that machine's watcher that tells", async () => {
    const s = await setup();
    s.terminals.push(mate({ address: "pc/t9" }));
    expect(await s.until(0, 40)).toEqual([]);
    expect(s.starts).toEqual([]);
  });

  test("with no First Mate anywhere, only the plan home tells", async () => {
    const s = await setup();
    s.set({ plan_home_sector: "elsewhere" });
    expect(await s.until(0, 40)).toEqual([]);
    expect(s.starts).toEqual([]);
  });

  test("a core that does not answer is no reason to stay silent", async () => {
    const s = await setup(1, {
      list: async () => {
        throw new Error("no core");
      },
    });
    expect(await s.until(0, 35)).toHaveLength(1);
    expect(s.starts).toEqual([30]);
  });
});

describe("a Task the First Mate dispatched, with no press of Start", () => {
  const HOUR = 60 * MIN;
  /** T1 without the go, at work since `hours` before minute 0. */
  async function dispatched(status: "doing" | "review", hours = 1) {
    const s = await setup();
    await setItem(s.f.repo, "T1", { status }, { byHand: true });
    await updatePlan(s.f.repo, {}, (p) => ({
      plan: p && {
        ...p,
        items: p.items.map((i) => {
          if (i.id !== "T1") return i;
          const { authorized: _, ...rest } = i;
          const at = new Date(s.T0 - hours * HOUR).toISOString();
          return { ...rest, started: at };
        }),
      },
      result: undefined,
    }));
    return s;
  }
  /** A decision under T1, held for the owner or for the level named. */
  const hold = (s: Awaited<ReturnType<typeof setup>>, level?: "captain") =>
    updatePlan(s.f.repo, {}, (p) => {
      const { plan } = addHold(p as Plan, {
        origin: "T1",
        prompt: "Which colour?",
        options: ["Red", "Blue"],
        reasons: "taste",
      });
      return {
        plan: {
          ...plan,
          items: plan.items.map((i) =>
            i.hold === undefined
              ? i
              : { ...i, hold: { ...i.hold, with: level ?? "owner" } },
          ),
        },
        result: plan.items.find((i) => i.id === "T1")?.status,
      };
    });

  test("counts in doing and in review", async () => {
    for (const status of ["doing", "review"] as const) {
      const s = await dispatched(status);
      const lines = await s.until(0, 31);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("T1");
      s.f.cleanup();
    }
  });

  test("does not count before it is dispatched", async () => {
    const s = await dispatched("doing");
    await setItem(s.f.repo, "T1", { status: "todo" }, { byHand: true });
    expect(await s.until(0, 40)).toEqual([]);
  });

  test("does not count while a decision under it is held for the owner", async () => {
    const s = await dispatched("doing");
    expect(await hold(s)).toBe("doing");
    expect(await s.until(0, 40)).toEqual([]);
  });

  test("counts while a level below the owner holds the decision", async () => {
    const s = await dispatched("doing");
    expect(await hold(s, "captain")).toBe("doing");
    expect(await s.until(0, 31)).toHaveLength(1);
  });

  test("does not count when nothing of it moved for 24 hours before", async () => {
    const s = await dispatched("review", 25);
    expect(await s.until(0, 40)).toEqual([]);
  });

  test("counts when it began long ago and moved within the 24 hours, by the ledger", async () => {
    const s = await dispatched("doing", 90);
    await appendEvent(s.f.repo, {
      kind: "berth.push",
      actor: "cmd-T1",
      data: { task: "T1" },
    });
    expect(await s.until(0, 31)).toHaveLength(1);
  });
});

describe("the watcher of the machine that should tell", () => {
  /** This machine is `me`; the First Mate is on the Mac and the plan home is the PC. */
  async function away(me: string, ages: Record<string, number | null>) {
    let minute = 0;
    const s = await setup(1, {
      beats: async () => ({
        self: me,
        now: minute * MIN,
        // An age that is null is a watcher that runs.
        machines: Object.entries(ages).map(([name, stopped]) => ({
          name,
          at: (stopped === null ? minute : Math.min(minute, stopped)) * MIN,
        })),
      }),
    });
    s.set({ plan_home_sector: "pc" });
    s.terminals.push(mate({ address: "mac/t9" }));
    return {
      ...s,
      run: async (from: number, to: number) => {
        for (minute = from; minute <= to; minute++) await s.look(minute);
        return s.said();
      },
    };
  }

  test("runs: the others say nothing", async () => {
    const s = await away("pc", { mac: null, pc: null, rog: null });
    expect(await s.run(0, 90)).toEqual([]);
  });

  test("gave no beat for the limit: the next machine says so once, with the command", async () => {
    const s = await away("pc", { mac: 10, pc: null, rog: null });
    expect(await s.run(0, 39)).toEqual([]);
    const lines = await s.run(40, 120);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("on mac");
    expect(lines[0]).toContain("fleetctl watch --terminal");
    expect(lines[0]).toContain("T1");
    // Another machine whose turn comes later finds it said, in the shared plan.
    rmSync(join(s.f.fleetHome, "director"), { recursive: true });
    s.restart();
    expect(await s.run(121, 160)).toHaveLength(1);
  });

  test("gave no beat: a machine that is not the next one says nothing", async () => {
    const s = await away("rog", { mac: 10, pc: null, rog: null });
    expect(await s.run(0, 90)).toEqual([]);
  });

  test("and the next one both gave none: the third says so, and names both", async () => {
    const s = await away("rog", { mac: 10, pc: 5, rog: null });
    const lines = await s.run(0, 90);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("on mac");
    expect(lines[0]).toContain("pc");
  });

  test("gave no beat, and no ordered work waits: nothing is said", async () => {
    const s = await away("pc", { mac: 0, pc: null });
    await s.f.finish("T1");
    expect(await s.run(0, 90)).toEqual([]);
  });

  test("a machine that knows of no beats says nothing", async () => {
    const s = await setup(1, { beats: async () => undefined });
    s.terminals.push(mate({ address: "mac/t9" }));
    expect(await s.until(0, 90)).toEqual([]);
  });

  test("a store that does not answer for the limit is said once, and again only after it answered", async () => {
    let answers = false;
    const s = await setup(1, {
      beats: async () =>
        answers ? { self: "pc", now: 0, machines: [] } : null,
    });
    s.set({ plan_home_sector: "pc" });
    s.terminals.push(mate({ address: "mac/t9" }));
    expect(await s.until(0, 29)).toEqual([]);
    const lines = await s.until(30, 90);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("can no longer see the other machines");
    expect(lines[0]).toContain("on mac");
    expect(lines[0]).toContain("T1");
    s.restart();
    expect(await s.until(91, 120)).toHaveLength(1);
    answers = true;
    await s.until(121, 130);
    answers = false;
    expect(await s.until(131, 150)).toHaveLength(1);
    expect(await s.until(151, 170)).toHaveLength(2);
  });

  test("the store's reader tells a store that does not answer from a machine that never joined", async () => {
    const s = await setup();
    const password = async () => "pw";
    expect(
      await readBeats(s.f.fleetHome, ["standin"], password),
    ).toBeUndefined();
    writeJoin(s.f.fleetHome, joinRecord("pc", await freePort()));
    expect(await readBeats(s.f.fleetHome, ["standin"], password)).toBeNull();
  });
});

const NATS_IMAGE = "nats:2.15.4-alpine";
/** Only with Docker and the store's image already here: nothing is pulled. */
const hasStore =
  spawnSync("docker", ["image", "inspect", NATS_IMAGE], { timeout: 20_000 })
    .status === 0;

const joinRecord = (machine: string, tcpPort: number) => ({
  machine,
  hub: "mac",
  host: "127.0.0.1",
  tcpPort,
  wsPort: 1,
  joinedAt: new Date().toISOString(),
});

/**
 * Two throwaway fleet homes, `mac` (the plan home, so the one that should tell) and `pc`, each with its watcher in a
 * program of its own, both feeding one throwaway store in a container. Resolves once both have beaten.
 */
async function twoHomes() {
  const port = await freePort();
  const container = `fleet-live-store-standstill-test-${port}`;
  const homes: StandinFleet[] = [];
  const watchers: ReturnType<typeof Bun.spawn>[] = [];
  const removeStore = () => {
    spawnSync("docker", ["rm", "-f", container], { timeout: 30_000 });
  };
  const cleanup = () => {
    for (const w of watchers) w.kill();
    removeStore();
    for (const h of homes) h.cleanup();
  };
  try {
    const run = spawnSync(
      "docker",
      [
        "run",
        "-d",
        "--name",
        container,
        "-p",
        `127.0.0.1:${port}:4222`,
        NATS_IMAGE,
        "-js",
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    if (run.status !== 0) throw new Error(run.stderr);
    for (const name of ["mac", "pc"]) {
      const f = await makeStandinFleet({
        tasks: 1,
        charter: ownerCharter().replace("start = true", "start = false"),
      });
      homes.push(f);
      await authorizeItems(f.repo, "T1", true);
      writeFileSync(
        join(f.fleetHome, "settings.json"),
        JSON.stringify({
          sector: name,
          plan_home_sector: "mac",
          standstill_minutes: 0.2,
        }),
      );
      writeJoin(f.fleetHome, joinRecord(name, port));
      watchers.push(
        Bun.spawn(
          [
            process.execPath,
            join(import.meta.dir, "..", "dev", "standstill-watcher.ts"),
            f.fleetHome,
            "pw",
          ],
          {
            env: { ...process.env, ...QUIET_ENV, FLEET_HOME: f.fleetHome },
            stdout: "ignore",
            stderr: "inherit",
          },
        ),
      );
    }
    const [mac, pc] = homes as [StandinFleet, StandinFleet];
    const seen = async () => {
      const c = await connectNats(`nats://127.0.0.1:${port}`, {
        user: "look",
        pass: "pw",
      });
      try {
        for (const key of ["mac._.machine", "pc._.machine"])
          if ((await kvGet(c, "fleet", key)) === null) return false;
        return (await kvGet(c, "spacedocks", "mac.standin.listing")) !== null;
      } finally {
        c.close();
      }
    };
    const until = Date.now() + 45_000;
    while (!(await seen().catch(() => false))) {
      if (Date.now() > until) throw new Error("the watchers gave no beat");
      await Bun.sleep(200);
    }
    const said = () =>
      readLedger(ledgerPath(pc.repo))
        .records.filter((r) => r.kind === SAY_KIND)
        .map((r) => String(r.data?.text));
    return {
      mac,
      pc,
      said,
      removeStore,
      /** Stops the watcher of the machine that should tell. */
      stopTeller: async () => {
        watchers[0]?.kill();
        await watchers[0]?.exited;
      },
      /** Waits for the first line on `pc`. */
      first: async () => {
        const end = Date.now() + 60_000;
        while (said().length === 0 && Date.now() < end) await Bun.sleep(200);
        return said();
      },
      cleanup,
    };
  } catch (e) {
    cleanup();
    throw e;
  }
}

describe.skipIf(!hasStore)("two throwaway homes and a throwaway store", () => {
  test("the watcher that should tell is stopped: the other says so once, with the machine and the command", async () => {
    const t = await twoHomes();
    try {
      // While it runs, nothing is said however long past the limit.
      await Bun.sleep(16_000);
      expect(t.said()).toEqual([]);
      await t.stopTeller();
      const lines = await t.first();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("The fleet watcher on mac has not run");
      expect(lines[0]).toContain("fleetctl watch --terminal");
      expect(lines[0]).toContain("T1");
      await Bun.sleep(26_000); // two further limits
      expect(t.said()).toHaveLength(1);
    } finally {
      t.cleanup();
    }
  }, 150_000);

  test("the store does not answer either: the watcher that still runs says it can no longer see, once", async () => {
    const t = await twoHomes();
    try {
      await t.stopTeller();
      t.removeStore();
      const lines = await t.first();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("can no longer see the other machines");
      expect(lines[0]).toContain("on mac");
      await Bun.sleep(26_000);
      expect(t.said()).toHaveLength(1);
    } finally {
      t.cleanup();
    }
  }, 150_000);
});

test("the trial script says the alarm once in a throwaway home", () => {
  const r = spawnSync(
    process.execPath,
    [
      join(import.meta.dir, "..", "dev", "try-standstill.ts"),
      "--minutes",
      "0.05",
    ],
    { encoding: "utf8", timeout: 90_000 },
  );
  expect(r.stdout).toContain("Ordered work stands still: T1");
  expect(r.stdout).toContain("OK: said once");
  expect(r.status).toBe(0);
}, 100_000);

describe("a throwaway fleet home and the plan home", () => {
  /** A project on a throwaway machine whose plan home is another one. */
  async function away() {
    const s = await setup();
    s.set({ plan_home_sector: "elsewhere" });
    return s;
  }
  const withSharing = async (run: () => Promise<void>) => {
    const names = [
      "FLEETCTL_NO_SHARED_PLAN",
      "FLEETCTL_NO_HOME_SYNC",
      "FLEETCTL_NO_HOME_PULL",
    ];
    const saved = names.map((n) => [n, process.env[n]] as const);
    for (const n of names) delete process.env[n];
    try {
      await run();
    } finally {
      for (const [n, v] of saved) if (v !== undefined) process.env[n] = v;
    }
  };

  test("starts no sync, pulls nothing and `plan sync --home` reaches no core", async () => {
    const s = await away();
    const o = { fleetHome: s.f.fleetHome };
    await withSharing(async () => {
      expect(syncHomeSoon(s.f.repo, o)).toBe(false);
      expect(existsSync(join(s.f.repo, ".fleet", "home-sync-pending"))).toBe(
        false,
      );
      const pull = await pullFromHome(s.f.repo, o);
      expect(pull.state).toBe("skipped");
      expect(pull.line).toContain("throwaway fleet home");
    });
    const out: string[] = [];
    const code = await runHomeSync(
      s.f.repo,
      { json: false },
      {
        ...o,
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        env: {},
      },
    );
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("throwaway fleet home");
  });

  test("a fleet home that is not in a temporary folder is not held back", () => {
    expect(
      throwawayHome({ fleetHome: join(import.meta.dir, "..") }),
    ).toBeUndefined();
  });
});
test("the watcher says it by itself, once", async () => {
  const s = await setup();
  s.set({ standstill_minutes: 0.02 }); // 1.2 s
  const stop = new AbortController();
  const log: string[] = [];
  const run = runWatcher({
    fleetHome: s.f.fleetHome,
    connect: null,
    pollMs: 50,
    standstillMs: 100,
    log: (l) => log.push(l),
    signal: stop.signal,
  });
  const ours = () => s.said().filter((l) => l.startsWith("Ordered work"));
  const until = Date.now() + 20_000;
  while (ours().length === 0 && Date.now() < until) await Bun.sleep(100);
  await Bun.sleep(3000); // more than two further limits
  stop.abort();
  await run;
  expect(ours()).toHaveLength(1);
  expect(ours()[0]).toContain('T1 "Stand-in task 1"');
  expect(log.filter((l) => l.startsWith("standstill: Ordered"))).toHaveLength(
    1,
  );
});

const hc = findHc();
test.skipIf(hc === undefined)(
  "in a private core with no First Mate, the watcher starts one and says so",
  async () => {
    const s = await setup();
    s.set({ standstill_minutes: 0.02 });
    const saved = process.env.FLEET_HOME;
    process.env.FLEET_HOME = s.f.fleetHome;
    const core = startPrivateCore(hc as string);
    const stop = new AbortController();
    const log: string[] = [];
    const run = runWatcher({
      fleetHome: s.f.fleetHome,
      connect: { env: core.env },
      pollMs: 50,
      standstillMs: 100,
      // Only the alarm may start it here.
      firstMateMs: null,
      directorMs: null,
      firstMateDeps: {
        home: s.f.base,
        harness: {
          program: process.execPath,
          args: [join(import.meta.dir, "fixtures", "fake-harness.mjs")],
        },
      },
      log: (l) => log.push(l),
      signal: stop.signal,
    });
    try {
      const ours = () => s.said().filter((l) => l.startsWith("Ordered work"));
      const until = Date.now() + 45_000;
      while (ours().length === 0 && Date.now() < until) await Bun.sleep(100);
      expect(
        log.filter((l) => l.startsWith("standstill:")).join("\n"),
      ).toContain("the First Mate was not running and was started");
      expect(ours()[0]).toContain("it was started again");
      const c = await core.connect();
      try {
        const { terminals } = await createHcClient(c).call("terminal.list", {
          labels: { [LABEL_ROLE]: "first-mate" },
        });
        expect(terminals.filter((t) => t.state !== "finished")).toHaveLength(1);
      } finally {
        c.close();
      }
    } finally {
      stop.abort();
      await run;
      core.stop();
      if (saved === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = saved;
    }
  },
);
