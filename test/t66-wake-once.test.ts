// Task P30.SS1.SH1.T66: the First Mate is woken once for one thing, whichever machine tells it, and not at all for a
// thing its ledger shows is over. Each machine here is a fleet home and a copy of the project with its own ledger and
// wake queue. The one First Mate runs on "pc"; "mac" reaches it as `pc/t1` and asks pc's list through the
// messages `fleetctl wake ask` and `wake told` take. No herdr-core and no network.
// The same command on macOS, Windows and Linux: bun test test/t66-wake-once.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { readSweep, setBaseline, watchedState } from "../src/change-check.ts";
import { commission } from "../src/commission.ts";
import type { Terminal } from "../src/herdr/types.ts";
import {
  type LedgerInput,
  type LedgerRecord,
  ledgerPath,
  makeRecord,
} from "../src/ledger.ts";
import { type Plan, planPath } from "../src/plan-store.ts";
import {
  CLAIM_MS,
  claimPending,
  type DeliveryResult,
  deliverWakes,
  enqueueWake,
  FIRST_MATE_ROLE,
  giveBackClaims,
  listPending,
  pendingCount,
  ROLE_LABEL,
  wakeFromRecord,
  wakeQueuePaths,
} from "../src/wake-queue.ts";
import {
  answerWakeAsk,
  answerWakeStands,
  answerWakeTold,
  createWakeGate,
  type Stands,
} from "../src/wake-told.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t66-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const T = "P1.SS1.SH1.T1";
const KEY = `dependency-regressed:${T}:P1.SS1.SH1.T9`;
let n = 0;

interface Machine {
  name: string;
  home: string;
  root: string;
  /** The First Mate's address as this machine's core lists it. */
  mate: string;
  /** How far its clock is off (ms). */
  clockOff: number;
}

function machine(fleet: string, name: string, mate: string): Machine {
  const home = join(base, fleet, name, "home");
  const root = join(base, fleet, name, "dock");
  mkdirSync(root, { recursive: true });
  if (spawnSync("git", ["init", "-q", "-b", "main", root]).status !== 0)
    throw new Error("git init failed");
  commission(root, { fleetHome: home });
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  return { name, home, root, mate, clockOff: 0 };
}

/** Two machines, and the lines their one First Mate was sent. */
function fleet() {
  const f = `f${++n}`;
  const pc = machine(f, "pc", "t1");
  const mac = machine(f, "mac", "pc/t1");
  const got: string[] = [];
  const o = { linked: true, failSend: false, asks: 0 };
  /** The ledger record, and the wake the watcher makes of it. */
  const record = async (m: Machine, input: LedgerInput) => {
    await sleep(3); // no two records in one millisecond
    const r = makeRecord(input, new Date(Date.now() + m.clockOff));
    copy(m, r);
    return r;
  };
  /** A record as it stands in a machine's ledger, made there or copied. */
  const copy = (m: Machine, r: LedgerRecord) => {
    appendFileSync(ledgerPath(m.root), `${JSON.stringify(r)}\n`);
    const w = wakeFromRecord("dock", r);
    if (w !== undefined) enqueueWake(wakeQueuePaths(m.home), w);
  };
  /** What `wake stands` answers on the machine that told a thing. */
  const stands: Stands = async (to, offers) => {
    if (!o.linked) throw new Error("no link");
    const m = [pc, mac].find((x) => x.name === to);
    return answerWakeStands(offers, { fleetHome: m?.home as string });
  };
  const onMachine = async (to: string, args: string[], input: string) => {
    expect(to).toBe("pc");
    o.asks++;
    if (!o.linked) throw new Error("no link");
    const there = { fleetHome: pc.home, machine: "pc", stands };
    if (args[1] === "ask")
      return `${JSON.stringify(await answerWakeAsk(JSON.parse(input), there))}\n`;
    await answerWakeTold(JSON.parse(input), there);
    return "";
  };
  const deliver = (m: Machine): Promise<DeliveryResult> => {
    const client = {
      call: (async (method: string, params: { text: string }) => {
        if (method === "terminal.list")
          return {
            terminals: [
              {
                address: m.mate,
                labels: { [ROLE_LABEL]: FIRST_MATE_ROLE },
                state: "live",
                status: { state: "idle" },
              } as unknown as Terminal,
            ],
          };
        if (o.failSend) throw new Error("refused");
        got.push(params.text);
        return { turn: 1 };
      }) as never,
    };
    return deliverWakes(client, wakeQueuePaths(m.home), {
      gate: createWakeGate(undefined, {
        fleetHome: m.home,
        machine: m.name,
        onMachine,
        stands,
      }),
    });
  };
  const report = (m: Machine, state: string, line: string, key?: string) =>
    record(m, {
      kind: "ship.report",
      actor: `cmd-${T}`,
      data: { state, line, ...(key === undefined ? {} : { key }) },
    });
  const finding = (m: Machine, open: boolean) =>
    record(m, {
      kind: "vice.finding",
      actor: "vice-admiral",
      data: open
        ? {
            key: KEY,
            item: T,
            state: "needs-decision",
            line: `Task ${T} is doing but its dependency P1.SS1.SH1.T9 is no longer done`,
            status: "open",
          }
        : {
            key: KEY,
            state: "resolved",
            line: `${KEY} no longer applies`,
            status: "resolved",
          },
    });
  const queued = (m: Machine) => pendingCount(wakeQueuePaths(m.home));
  return { pc, mac, got, o, record, copy, deliver, report, finding, queued };
}

function planWith(status: string): Plan {
  const up = (id: string, level: string, parent: string | null) => ({
    id,
    level,
    parent,
    title: id,
    status: "doing",
    desc: "",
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
      up("P1", "epic", null),
      up("P1.SS1", "feature", "P1"),
      up("P1.SS1.SH1", "sprint", "P1.SS1"),
      {
        ...up(T, "task", "P1.SS1.SH1"),
        status,
        ref: 1,
        after: [],
        priority: "high",
      },
    ],
  } as unknown as Plan;
}

const setPlan = (m: Machine, p: Plan) =>
  writeFileSync(planPath(m.root), `${JSON.stringify(p, null, 1)}\n`);

describe("the Task's Try it", () => {
  test("1. two ledgers with the same finding: one wake", async () => {
    const f = fleet();
    await f.finding(f.pc, true);
    await f.finding(f.mac, true);
    expect(await f.deliver(f.pc)).toEqual({ delivered: 1 });
    expect(await f.deliver(f.mac)).toEqual({ held: "nothing-queued" });
    expect(f.got).toHaveLength(1);
    expect(f.queued(f.mac)).toBe(0);
  });

  test("1b. the same when the other machine tells it first", async () => {
    const f = fleet();
    await f.finding(f.pc, true);
    await f.finding(f.mac, true);
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
    expect(await f.deliver(f.pc)).toEqual({ held: "nothing-queued" });
    expect(f.got).toHaveLength(1);
  });

  test("2. resolved before delivery: no wake from either", async () => {
    const f = fleet();
    for (const m of [f.pc, f.mac]) {
      await f.finding(m, true);
      await f.finding(m, false);
      await f.report(m, "blocked", "no key", "no-key");
      await f.report(m, "resolved", "here it is", "no-key");
    }
    expect(await f.deliver(f.pc)).toEqual({ held: "nothing-queued" });
    expect(await f.deliver(f.mac)).toEqual({ held: "nothing-queued" });
    expect(f.got).toEqual([]);
  });

  test("3. opened again: one more wake, whichever machine tells it", async () => {
    const f = fleet();
    for (const m of [f.pc, f.mac]) await f.finding(m, true);
    await f.deliver(f.pc);
    await f.deliver(f.mac);
    for (const m of [f.pc, f.mac]) await f.finding(m, false);
    for (const m of [f.pc, f.mac]) await f.finding(m, true);
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
    expect(await f.deliver(f.pc)).toEqual({ held: "nothing-queued" });
    expect(f.got).toHaveLength(2);
  });

  test("4. an open question on a machine that is offline arrives when it is back", async () => {
    const f = fleet();
    await f.report(f.mac, "needs-decision", "red or blue?", "colour");
    // Offline: the machine's core lists no First Mate.
    const client = { call: (async () => ({ terminals: [] })) as never };
    expect(
      await deliverWakes(client, wakeQueuePaths(f.mac.home), {
        gate: createWakeGate(undefined, { fleetHome: f.mac.home }),
      }),
    ).toEqual({ held: "no-first-mate" });
    // Meanwhile the First Mate is told of other things, and the Task is accepted and landed on its machine.
    await f.report(f.pc, "blocked", "something else", "else");
    await f.deliver(f.pc);
    await f.record(f.pc, { kind: "land.landed", data: { task: T } });
    expect(f.queued(f.mac)).toBe(1);
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
    expect(f.got.at(-1)).toContain("red or blue?");
  });
});

describe("a done Task", () => {
  test("landed after its report: no wake; a done after the landing: a wake", async () => {
    const f = fleet();
    await f.report(f.mac, "done", "built it");
    await f.record(f.mac, { kind: "ship.merge", data: { task: T } });
    expect(await f.deliver(f.mac)).toEqual({ held: "nothing-queued" });
    expect(f.got).toEqual([]);
    await f.report(f.mac, "done", "and one thing more");
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
  });

  test("accepted, so queued to land, after its first report: no wake; queued again after a later one: a wake", async () => {
    const f = fleet();
    await f.report(f.mac, "done", "built it");
    await f.record(f.mac, { kind: "land.queued", data: { task: T } });
    expect(await f.deliver(f.mac)).toEqual({ held: "nothing-queued" });
    await f.report(f.mac, "done", "and one thing more");
    await f.record(f.mac, { kind: "land.queued", data: { task: T } });
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
  });

  for (const kind of ["ship.dispatch", "ship.resume"])
    test(`second review 1: a done Task after a new ${kind} keeps plan status done, and its new done wakes`, async () => {
      for (const first of [true, false]) {
        const f = fleet();
        for (const m of [f.pc, f.mac]) setPlan(m, planWith("done"));
        if (first) {
          await f.report(f.mac, "done", "built it");
          await f.record(f.mac, { kind: "land.queued", data: { task: T } });
          await f.record(f.mac, { kind: "land.landed", data: { task: T } });
          await f.deliver(f.mac);
        }
        await f.record(f.mac, { kind, data: { task: T } });
        await f.report(f.mac, "done", "built it");
        expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
      }
    });

  for (const state of ["blocked", "failed", "needs-decision"])
    test(`review 1: ${state} after a done that was told still wakes when the Task is merged and accepted`, async () => {
      const f = fleet();
      await f.report(f.mac, "done", "built it");
      await f.deliver(f.mac);
      await f.report(f.mac, state, "a fault in it", "fault");
      await f.record(f.mac, { kind: "ship.merge", data: { task: T } });
      await f.record(f.mac, { kind: "land.landed", data: { task: T } });
      for (const m of [f.pc, f.mac]) setPlan(m, planWith("done"));
      expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
      expect(f.got.at(-1)).toContain("a fault in it");
    });

  test("a second done with other words is news", async () => {
    const f = fleet();
    await f.report(f.mac, "done", "built it");
    await f.deliver(f.mac);
    await f.report(f.mac, "done", "fixed what the check found");
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
  });
});

describe("nothing is lost", () => {
  test("the same record in both machines' ledgers is one wake, whichever tells it", async () => {
    for (const [one, two] of [
      ["pc", "mac"],
      ["mac", "pc"],
    ] as const) {
      const f = fleet();
      const r = await f.report(f[one], "blocked", "no shell", "no-shell");
      f.copy(f[two], r);
      expect(await f.deliver(f[one])).toEqual({ delivered: 1 });
      expect(await f.deliver(f[two])).toEqual({ held: "nothing-queued" });
    }
  });

  test("second review 2: the same words again wake, when the answer in between is in another machine's ledger", async () => {
    const f = fleet();
    await f.report(f.mac, "blocked", "no shell", "no-shell");
    await f.deliver(f.mac);
    await f.record(f.pc, { kind: "inbox.accepted", data: { task: T } });
    await f.report(f.mac, "blocked", "no shell", "no-shell");
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
  });

  test("second review 4: a keyed blocked sent again after an hour, still open: one wake more", async () => {
    const f = fleet();
    await f.report(f.mac, "blocked", "no shell", "no-shell");
    await f.deliver(f.mac);
    f.mac.clockOff = 3_600_000;
    await f.report(f.mac, "blocked", "no shell", "no-shell");
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
    expect(await f.deliver(f.mac)).toEqual({ held: "nothing-queued" });
  });

  test("second review 3: a wake claimed by a process that ended before the send is given back and sent once", async () => {
    const f = fleet();
    await f.report(f.mac, "blocked", "no shell", "no-shell");
    const claim = spawnSync(
      process.execPath,
      [
        "-e",
        `const q = await import(${JSON.stringify(pathToFileURL(join(import.meta.dir, "..", "src", "wake-queue.ts")).href)});
         console.log(q.claimPending(q.wakeQueuePaths(${JSON.stringify(f.mac.home)})).length);`,
      ],
      { encoding: "utf8" },
    );
    expect(claim.stdout.trim()).toBe("1");
    expect(f.queued(f.mac)).toBe(0);
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
    expect(await f.deliver(f.mac)).toEqual({ held: "nothing-queued" });
  });

  test("a claim of a live process stands, until it is far too old for a send", async () => {
    const f = fleet();
    const wakes = wakeQueuePaths(f.mac.home);
    await f.report(f.mac, "blocked", "no shell", "no-shell");
    expect(claimPending(wakes)).toHaveLength(1);
    expect(giveBackClaims(wakes)).toBe(0);
    expect(giveBackClaims(wakes, Date.now() + CLAIM_MS + 1000)).toBe(1);
    expect(f.queued(f.mac)).toBe(1);
  });

  test("the lessons cannot be read: the wake is back in the queue", async () => {
    const f = fleet();
    await f.report(f.pc, "blocked", "no shell", "no-shell");
    const mate = {
      address: "t1",
      labels: { [ROLE_LABEL]: FIRST_MATE_ROLE },
      state: "live",
      status: { state: "idle" },
    };
    await expect(
      deliverWakes(
        { call: (async () => ({ terminals: [mate] })) as never },
        wakeQueuePaths(f.pc.home),
        {
          lessons: async () => {
            throw new Error("no lessons");
          },
        },
      ),
    ).rejects.toThrow("no lessons");
    expect(f.queued(f.pc)).toBe(1);
  });

  test("review 2: the same key with new words wakes", async () => {
    const f = fleet();
    await f.report(f.mac, "blocked", "no shell", "no-shell");
    await f.deliver(f.mac);
    await f.report(f.mac, "blocked", "no shell, and no network", "no-shell");
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
    expect(f.got.at(-1)).toContain("no network");
  });

  test("review 2: two reports of one key with different words, both waiting: both are told", async () => {
    const f = fleet();
    await f.report(f.mac, "blocked", "no shell", "no-shell");
    await f.report(f.mac, "blocked", "no network", "no-shell");
    expect(await f.deliver(f.mac)).toEqual({ delivered: 2 });
  });

  for (const [what, input] of [
    [
      "a resolved",
      {
        kind: "ship.report",
        actor: `cmd-${T}`,
        data: { state: "resolved", line: "ok", key: "no-shell" },
      },
    ],
    ["a message to the Task", { kind: "inbox.accepted", data: { task: T } }],
    ["a new dispatch", { kind: "ship.dispatch", data: { task: T } }],
  ] as const)
    test(`the same words after ${what} wake again`, async () => {
      const f = fleet();
      await f.report(f.mac, "blocked", "no shell", "no-shell");
      await f.deliver(f.mac);
      await f.record(f.mac, input);
      await f.report(f.mac, "blocked", "no shell", "no-shell");
      expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
    });

  test("review 3: resolved and opened again on one machine while the other's stays open: a wake", async () => {
    for (const again of ["pc", "mac"] as const) {
      const f = fleet();
      for (const m of [f.pc, f.mac]) await f.finding(m, true);
      await f.deliver(f.pc);
      await f.deliver(f.mac);
      await f.finding(f[again], false);
      await f.finding(f[again], true);
      expect(await f.deliver(f[again])).toEqual({ delivered: 1 });
    }
  });

  test("review 3: told by one machine and resolved there, then opened on the other for the first time: a wake", async () => {
    for (const [teller, other] of [
      ["pc", "mac"],
      ["mac", "pc"],
    ] as const) {
      const f = fleet();
      await f.finding(f[teller], true);
      await f.deliver(f[teller]);
      await f.finding(f[teller], false);
      await f.finding(f[other], true);
      expect(await f.deliver(f[other])).toEqual({ delivered: 1 });
    }
  });

  test("the machine that told it cannot say whether it is still open: a wake", async () => {
    const f = fleet();
    await f.finding(f.mac, true);
    await f.deliver(f.mac);
    await f.finding(f.pc, true);
    f.o.linked = false;
    expect(await f.deliver(f.pc)).toEqual({ delivered: 1 });
  });

  for (const off of [-3_600_000, 3_600_000])
    test(`review 4: a clock ${off < 0 ? "behind" : "ahead"} by an hour changes nothing`, async () => {
      const f = fleet();
      f.mac.clockOff = off;
      for (const m of [f.pc, f.mac]) await f.finding(m, true);
      expect(await f.deliver(f.pc)).toEqual({ delivered: 1 });
      expect(await f.deliver(f.mac)).toEqual({ held: "nothing-queued" });
      await f.finding(f.mac, false);
      await f.finding(f.mac, true);
      expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
      // The other machine's ledger never ends this one's report: whose came first cannot be known.
      await f.report(f.mac, "blocked", "no key", "no-key");
      await f.report(f.pc, "resolved", "another matter", "no-key");
      expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
    });

  test("another key, or another Task's same key, is another thing", async () => {
    const f = fleet();
    await f.report(f.mac, "blocked", "a", "guard-refused");
    await f.deliver(f.mac);
    await f.report(f.mac, "blocked", "a", "other");
    await f.record(f.mac, {
      kind: "ship.report",
      actor: "cmd-P1.SS1.SH1.T2",
      data: { state: "blocked", line: "a", key: "guard-refused" },
    });
    expect(await f.deliver(f.mac)).toEqual({ delivered: 2 });
  });

  test("resolving one Task's key leaves another Task's same key open", async () => {
    const f = fleet();
    await f.report(f.mac, "blocked", "a", "guard-refused");
    await f.record(f.mac, {
      kind: "ship.report",
      actor: "cmd-P1.SS1.SH1.T2",
      data: { state: "resolved", line: "b", key: "guard-refused" },
    });
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
  });

  test("while one machine is sending, the other keeps its copy; the send fails and the other tells it", async () => {
    const f = fleet();
    await f.finding(f.pc, true);
    await f.finding(f.mac, true);
    const wakes = listPending(wakeQueuePaths(f.pc.home));
    const sending = await createWakeGate(undefined, {
      fleetHome: f.pc.home,
      machine: "pc",
    }).ask(wakes);
    expect(sending.tell).toHaveLength(1);
    // Another process asks: only the machine that reserved it may tell it now.
    const other = await answerWakeAsk(
      {
        by: "mac#1",
        machine: "mac",
        offers: [
          {
            id: "x",
            spacedock: "dock",
            kind: "vice.finding",
            state: "needs-decision",
            key: KEY,
            count: 0,
          },
        ],
      },
      { fleetHome: f.pc.home },
    );
    expect(other).toEqual({ x: "wait" });
    await sending.settle([]);
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
  });

  test("a wake another machine is telling stays queued", async () => {
    const f = fleet();
    await f.finding(f.mac, true);
    const wait = {
      ask: async () => ({ tell: [], drop: [], settle: async () => {} }),
    };
    const client = {
      call: (async () => ({
        terminals: [
          {
            address: "pc/t1",
            labels: { [ROLE_LABEL]: FIRST_MATE_ROLE },
            state: "live",
            status: { state: "idle" },
          },
        ],
      })) as never,
    };
    expect(
      await deliverWakes(client, wakeQueuePaths(f.mac.home), { gate: wait }),
    ).toEqual({ held: "told-elsewhere" });
    expect(f.queued(f.mac)).toBe(1);
  });

  test("a failed send is tried again and told once", async () => {
    const f = fleet();
    await f.finding(f.mac, true);
    f.o.failSend = true;
    await expect(f.deliver(f.mac)).rejects.toThrow("refused");
    f.o.failSend = false;
    expect(f.queued(f.mac)).toBe(1);
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
    expect(f.got).toHaveLength(1);
  });

  test("a First Mate's machine that cannot be asked: the wake is sent all the same", async () => {
    const f = fleet();
    await f.finding(f.mac, true);
    f.o.linked = false;
    expect(await f.deliver(f.mac)).toEqual({ delivered: 1 });
    expect(f.o.asks).toBeGreaterThan(0);
  });

  test("a wake of another kind is sent as before", async () => {
    const f = fleet();
    for (const id of ["a", "b"])
      enqueueWake(wakeQueuePaths(f.mac.home), {
        id,
        ts: "2026-12-25T15:00:00.000Z",
        spacedock: "fleet",
        state: "blocked",
        line: `alert ${id}`,
        reason: "machine",
      });
    expect(await f.deliver(f.mac)).toEqual({ delivered: 2 });
    expect(f.o.asks).toBe(0);
  });
});

test("a wake dropped from the queue is no change for the next sweep", async () => {
  const f = fleet();
  const wakes = wakeQueuePaths(f.pc.home);
  await f.finding(f.pc, true);
  setBaseline(f.pc.home, watchedState([], [], wakes));
  await f.finding(f.pc, false);
  await f.deliver(f.pc);
  expect(readSweep(f.pc.home)?.state).toEqual(watchedState([], [], wakes));
});

test("the installed command: `wake ask`, `wake told` and the Stop hook share one list", async () => {
  const f = fleet();
  const cli = (home: string, args: string[], input: string) =>
    spawnSync(
      process.execPath,
      [join(import.meta.dir, "..", "src", "cli.ts"), "wake", ...args],
      { env: { ...process.env, FLEET_HOME: home }, encoding: "utf8", input },
    );
  await f.finding(f.mac, true);
  const viaCli = createWakeGate(undefined, {
    fleetHome: f.mac.home,
    onMachine: async (_to, args, input) => {
      const r = cli(f.pc.home, args.slice(1), input);
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout;
    },
  });
  const wakes = listPending(wakeQueuePaths(f.mac.home));
  const asked = await viaCli.ask(wakes, "pc");
  expect(asked.tell).toHaveLength(1);
  await asked.settle(asked.tell);
  // Still open where it was told; not after it is resolved there.
  const open = JSON.stringify([
    {
      id: "x",
      spacedock: "dock",
      kind: "vice.finding",
      state: "needs-decision",
      key: KEY,
      count: 0,
    },
  ]);
  expect(JSON.parse(cli(f.mac.home, ["stands"], open).stdout)).toEqual(["x"]);
  await f.finding(f.mac, false);
  expect(JSON.parse(cli(f.mac.home, ["stands"], open).stdout)).toEqual([]);
  // The First Mate's own Stop hook: the finding was told, the open key was not.
  await f.finding(f.pc, true);
  await f.report(f.pc, "blocked", "needs a login", "login");
  const first = cli(f.pc.home, ["hook"], "{}");
  expect(JSON.parse(first.stdout).reason).toContain("1 item needs you");
  expect(JSON.parse(first.stdout).reason).toContain("needs a login");
  expect(cli(f.pc.home, ["hook"], "{}").stdout).toBe("");
});
