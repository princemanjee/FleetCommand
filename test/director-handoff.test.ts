// The Director's questions, the gaps the third review of task P28.SS1.SH1.T2 left (task P28.SS1.SH1.T3): a lost
// reply never sends a question twice, a lost questions.json leaves no old line behind, a question names its
// machine so any machine can answer it, and a new question wakes the First Mate at once.
import { afterEach, describe, expect, test } from "bun:test";
import {
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  makeStandinFleet,
  ownerCharter,
  type StandinFleet,
} from "../scripts/director-standin.ts";
import { launchAgent, type ShipClass } from "../src/adapters.ts";
import { machineInbox } from "../src/chain.ts";
import { runDirectorCommand } from "../src/director-cli.ts";
import {
  askAboutWaiting,
  DIRECTOR_QUESTION_CLOSED_KIND,
  DIRECTOR_SENDER,
  type DirectorQuestion,
  questionLine,
  questionsPath,
  readQuestions,
  type WaitingInput,
} from "../src/director-handoff.ts";
import { LABEL_ROLE } from "../src/dispatch.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { MachineView, Terminal } from "../src/herdr/types.ts";
import { inboxHistory, listInbox, runInboxCommand } from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { setItem } from "../src/plan-store.ts";
import {
  deliverWakes,
  enqueueWake,
  FIRST_MATE_ROLE,
  listPending,
  type WakeEntry,
  wakeFromRecord,
  wakeQueuePaths,
} from "../src/wake-queue.ts";
import { pollLedgers, runWatcher, watcherPaths } from "../src/watcher.ts";
import { findHc, startPrivateCore } from "./private-core.ts";

// What a real idle agent shows: its empty prompt.
const IDLE_SCREEN = "──────────────────────\n❯ \n──────────────────────";
const MIN = 60_000;
const T0 = Date.parse("2026-12-25T10:00:00Z");

const CHARTER = ownerCharter()
  .replace('fallback = "opencode"\n', "")
  .replace('fallback_model = "omniroute/qwen3-coder"\n', "");
const out = () => ({ "claude-code": false, antigravity: false });
const allOut = () => ({ mac: out(), rog: out(), pc: out() });
const quiet = { out: () => {}, err: () => {} };

/** A First Mate's idle terminal, as the Mac's core lists it. */
const firstMate = (machine: string): Terminal =>
  ({
    address: machine === "mac" ? "fm1" : `${machine}/fm1`,
    state: "live",
    status: { state: "idle" },
    labels: { [LABEL_ROLE]: FIRST_MATE_ROLE },
  }) as unknown as Terminal;

const fleets: StandinFleet[] = [];
afterEach(() => {
  for (const f of fleets.splice(0)) f.cleanup();
});

/** A fleet whose Tasks no machine can take: every login is out. */
async function stuck(tasks = 1): Promise<StandinFleet> {
  const f = await makeStandinFleet({
    tasks,
    charter: CHARTER,
    logins: allOut(),
  });
  fleets.push(f);
  return f;
}

async function at(f: StandinFleet, minutes: number) {
  f.deps.now = T0 + minutes * MIN;
  return f.pass();
}

const ids = (f: StandinFleet) =>
  readQuestions(f.fleetHome).map((q) => [q.id, q.state]);

/**
 * The PC as the Mac's Director reaches it: its own fleet home and project, with the real `fleetctl inbox` over
 * them. `lose` drops the reply of a command that did run there.
 */
async function pcBehind(mac: StandinFleet) {
  const pc = await stuck();
  const calls: string[][] = [];
  const link = { lose: false };
  mac.terminals.push(firstMate("pc"));
  mac.deps.rootOn = async () => ({ root: pc.repo });
  mac.deps.fleetctlOn = async (core, args) => {
    expect(core).toBe("pc");
    expect(args[0]).toBe("inbox");
    calls.push(args);
    const lines: string[] = [];
    const code = await runInboxCommand(args.slice(1), {
      out: (l) => void lines.push(l),
      err: (l) => void lines.push(l),
      core: async () => {
        throw new Error("no core in this test");
      },
    });
    return link.lose
      ? { code: null, out: "" }
      : { code, out: lines.join("\n") };
  };
  return { pc, calls, link };
}

describe("a question sent to another machine", () => {
  test("ten passes with lost replies put one line there, and the first reply that comes back ends it", async () => {
    const mac = await stuck();
    const { pc, calls, link } = await pcBehind(mac);
    link.lose = true;
    await at(mac, 0);
    for (let i = 1; i <= 10; i++) await at(mac, 30 + i);
    const there = () => inboxHistory(pc.repo, machineInbox("pc"));
    expect(calls.filter((c) => c[1] === "send")).toHaveLength(10);
    expect(there()).toHaveLength(1);
    expect(ids(mac)).toEqual([["DQ-mac-1", "open"]]);
    expect(readQuestions(mac.fleetHome)[0]?.told).toBeUndefined();
    link.lose = false;
    await at(mac, 50);
    await at(mac, 51);
    expect(there()).toHaveLength(1);
    expect(readQuestions(mac.fleetHome)[0]?.told).toMatchObject({
      machine: "pc",
      num: 1,
    });
    // One accepted record, so the First Mate there is woken once.
    expect(
      readLedger(ledgerPath(pc.repo)).records.filter(
        (r) => r.kind === "inbox.accepted",
      ),
    ).toHaveLength(1);
  });

  test("a line acknowledged there while the reply was lost is not sent again", async () => {
    const mac = await stuck();
    const { pc, link } = await pcBehind(mac);
    link.lose = true;
    await at(mac, 0);
    await at(mac, 31);
    await runInboxCommand(["ack", "mate-pc", "1", "--root", pc.repo], quiet);
    link.lose = false;
    await at(mac, 32);
    expect(inboxHistory(pc.repo, "mate-pc")).toHaveLength(1);
    expect(listInbox(pc.repo, "mate-pc")).toHaveLength(0);
  });

  test("a line whose reply was lost is cleared when its question closes before it was told", async () => {
    const mac = await stuck();
    const { pc, link } = await pcBehind(mac);
    link.lose = true;
    await at(mac, 0);
    await at(mac, 31);
    expect(listInbox(pc.repo, "mate-pc")).toHaveLength(1);
    link.lose = false;
    mac.logins.mac = { "claude-code": true, antigravity: true };
    await at(mac, 60);
    expect(ids(mac)).toEqual([["DQ-mac-1", "closed"]]);
    expect(listInbox(pc.repo, "mate-pc")).toHaveLength(0);
  });

  test("a First Mate that starts here takes over: the line there is cleared, one stays", async () => {
    const mac = await stuck();
    const { pc, link } = await pcBehind(mac);
    link.lose = true;
    await at(mac, 0);
    await at(mac, 31);
    link.lose = false;
    mac.terminals.push(firstMate("mac"));
    await at(mac, 32);
    expect(listInbox(mac.repo, "mate-mac")).toHaveLength(1);
    expect(listInbox(pc.repo, "mate-pc")).toHaveLength(0);
  });

  test("a machine that could not be written to at all keeps no claim on the question", async () => {
    const mac = await stuck();
    const { calls } = await pcBehind(mac);
    mac.deps.rootOn = async () => ({ error: "pc has no project standin" });
    await at(mac, 0);
    await at(mac, 31);
    expect(calls).toHaveLength(0);
    expect(readQuestions(mac.fleetHome)[0]?.tried ?? []).toEqual([]);
  });
});

describe("a lost questions.json", () => {
  test("the old question's line is cleared, and the new question's stays", async () => {
    const f = await stuck();
    f.terminals.push(firstMate("mac"));
    await at(f, 0);
    await at(f, 31);
    rmSync(questionsPath(f.fleetHome));
    await at(f, 32);
    const left = listInbox(f.repo, "mate-mac");
    expect(left).toHaveLength(1);
    expect(left[0]?.line).toContain("DQ-mac-2");
    expect(ids(f)).toEqual([
      ["DQ-mac-1", "closed"],
      ["DQ-mac-2", "open"],
    ]);
    expect(
      readLedger(ledgerPath(f.repo))
        .records.filter((r) => r.kind === DIRECTOR_QUESTION_CLOSED_KIND)
        .map((r) => r.data?.question),
    ).toEqual(["DQ-mac-1"]);
  });

  test("a damaged file counts as lost, and a clear that fails is tried again on a later pass", async () => {
    const mac = await stuck();
    const { pc, link } = await pcBehind(mac);
    await at(mac, 0);
    await at(mac, 31);
    writeFileSync(questionsPath(mac.fleetHome), "{ half");
    link.lose = true;
    await at(mac, 32);
    link.lose = false;
    await at(mac, 33);
    const left = listInbox(pc.repo, "mate-pc").map((m) => m.line);
    expect(left).toHaveLength(1);
    expect(left[0]).toContain("DQ-mac-2");
  });

  test("a line already cleared is not brought back", async () => {
    const f = await stuck();
    f.terminals.push(firstMate("mac"));
    await at(f, 0);
    await at(f, 31);
    f.logins.mac = { "claude-code": true, antigravity: true };
    await at(f, 60);
    rmSync(questionsPath(f.fleetHome));
    await at(f, 61);
    expect(ids(f)).toEqual([]);
  });
});

describe("the questions file and the covered guard", () => {
  test("a change is a new file put in place whole: the old one is never written into", async () => {
    const f = await stuck();
    await at(f, 0);
    await at(f, 31);
    const file = questionsPath(f.fleetHome);
    const before = readFileSync(file, "utf8");
    const old = join(f.fleetHome, "old-questions.json");
    linkSync(file, old);
    const io = { ...quiet, fleetHome: f.fleetHome };
    expect(await runDirectorCommand(["answer", "DQ-mac-1", "wait"], io)).toBe(
      0,
    );
    expect(readFileSync(file, "utf8")).toContain('"answered"');
    // A write in place would show through the second name of the old file.
    expect(readFileSync(old, "utf8")).toBe(before);
  });

  /** One pass over Tasks held back by the causes given, in that order. */
  const pass = (
    f: StandinFleet,
    minutes: number,
    causes: Record<string, string>,
  ) =>
    askAboutWaiting({
      fleetHome: f.fleetHome,
      machine: "mac",
      now: T0 + minutes * MIN,
      waitMinutes: 30,
      skips: Object.entries(causes).map(([id, cause]) => ({
        task: {
          spacedock: "standin",
          root: f.repo,
          id,
          title: id,
          priority: "normal",
        },
        why: cause,
        cause,
      })),
      roots: [f.repo],
      unread: [],
      dryRun: false,
      note: async () => {},
      tell: async () => ({ root: f.repo, inbox: "mate-mac", num: 1 }),
      clear: async () => {},
    } satisfies WaitingInput);

  const changed: Record<string, string>[] = [
    { T1: "machine:rog", T2: "login:claude-code" },
    { T2: "login:claude-code", T1: "machine:rog" },
  ];
  for (const now of changed)
    test(`a Task a question covers is not asked about again when only its cause changes (${Object.keys(now).join(" then ")})`, async () => {
      const f = await stuck();
      const same = { T1: "login:claude-code", T2: "login:claude-code" };
      await pass(f, 0, same);
      expect((await pass(f, 31, same)).asked).toHaveLength(1);
      for (const m of [32, 33, 90]) {
        const r = await pass(f, m, now);
        expect(r.asked).toEqual([]);
        expect(r.waiting.map((w) => w.question)).toEqual([
          "DQ-mac-1",
          "DQ-mac-1",
        ]);
      }
      expect(ids(f)).toEqual([["DQ-mac-1", "open"]]);
      // A Task no question covers, held back by that new cause, is still asked about.
      const third = { ...now, T3: "machine:rog" };
      await pass(f, 91, third);
      const r = await pass(f, 125, third);
      expect(ids(f).map((x) => x[0])).toEqual(["DQ-mac-1", "DQ-mac-2"]);
      expect(r.waiting.every((w) => w.question !== undefined)).toBe(true);
    });
});

describe("two Directors", () => {
  test("their questions never share an id, and the Mac's is answered from the PC", async () => {
    const mac = await stuck();
    const pc = await stuck();
    pc.deps.self = "pc";
    const view = pc.machines[1] as MachineView;
    pc.machines[1] = { ...view, host: "mac", id: "mac", name: "mac" };
    for (const f of [mac, pc]) {
      await at(f, 0);
      await at(f, 31);
    }
    expect(ids(mac)).toEqual([["DQ-mac-1", "open"]]);
    expect(ids(pc)).toEqual([["DQ-pc-1", "open"]]);

    const lines: string[] = [];
    const calls: string[][] = [];
    const onPc = {
      out: (l: string) => void lines.push(l),
      err: (l: string) => void lines.push(l),
      fleetHome: pc.fleetHome,
      deps: {
        self: "pc",
        fleetctlOn: async (core: string, args: string[]) => {
          expect(core).toBe("mac");
          calls.push(args);
          const there: string[] = [];
          const code = await runDirectorCommand(args.slice(1), {
            out: (l) => void there.push(l),
            err: (l) => void there.push(l),
            fleetHome: mac.fleetHome,
            deps: { self: "mac" },
          });
          return { code, out: there.join("\n") };
        },
      },
    };
    const answer = (id: string, ...words: string[]) =>
      runDirectorCommand(["answer", id, ...words], onPc);
    expect(await answer("dq-MAC-1", "sign", "in")).toBe(0);
    expect(readQuestions(mac.fleetHome)[0]).toMatchObject({
      state: "answered",
      answer: { words: "sign in" },
    });
    expect(ids(pc)).toEqual([["DQ-pc-1", "open"]]);
    expect(lines.join("\n")).toContain("DQ-mac-1 answered");
    // Its own is answered here; one the Mac does not have is refused there, never passed on.
    expect(await answer("DQ-pc-1", "ok")).toBe(0);
    expect(await answer("DQ-mac-9", "ok")).toBe(1);
    expect(calls).toHaveLength(2);
    expect(await answer("DQ-pc-9", "ok")).toBe(1);
    expect(calls).toHaveLength(2);
  });

  test("a machine that does not answer is said, and the answer is not called recorded", async () => {
    const pc = await stuck();
    const lines: string[] = [];
    const code = await runDirectorCommand(["answer", "DQ-mac-1", "x"], {
      out: (l) => void lines.push(l),
      err: (l) => void lines.push(l),
      fleetHome: pc.fleetHome,
      deps: { self: "pc", fleetctlOn: async () => ({ code: null, out: "" }) },
    });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("mac did not answer");
  });

  test("a question asked before ids named a machine is still answered, and the numbers go on from it", async () => {
    const f = await stuck();
    await at(f, 0);
    await at(f, 31);
    const file = questionsPath(f.fleetHome);
    const old = readFileSync(file, "utf8").replaceAll("DQ-mac-1", "DQ7");
    writeFileSync(file, old);
    const io = { ...quiet, fleetHome: f.fleetHome };
    expect(await runDirectorCommand(["answer", "DQ7", "ok"], io)).toBe(0);
    // It closes, and the same Task gets stuck again later.
    await setItem(f.repo, "T1", { status: "doing", assignee: "x" });
    await at(f, 60);
    await setItem(f.repo, "T1", { status: "todo", assignee: "" });
    await at(f, 80);
    await at(f, 120);
    expect(ids(f)).toEqual([
      ["DQ7", "closed"],
      ["DQ-mac-8", "open"],
    ]);
  });
});

describe("a new question wakes the First Mate", () => {
  /** What a machine's watcher does with its ledgers: every new record read, its wake queued. */
  const watch = (f: StandinFleet): WakeEntry[] => {
    mkdirSync(watcherPaths(f.fleetHome).dir, { recursive: true });
    const wakes = wakeQueuePaths(f.fleetHome);
    pollLedgers(watcherPaths(f.fleetHome), {
      fleetHome: f.fleetHome,
      onRecord: (name, r) => {
        const w = wakeFromRecord(name, r);
        if (w !== undefined) enqueueWake(wakes, w);
      },
    });
    return listPending(wakes);
  };

  test("the watcher queues it from the inbox record and an idle First Mate has it well within a minute", async () => {
    const f = await stuck();
    f.terminals.push(firstMate("mac"));
    await at(f, 0);
    expect(watch(f)).toEqual([]);
    await at(f, 31);
    const queued = watch(f);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      spacedock: "standin",
      actor: DIRECTOR_SENDER,
      state: "question",
      reason: "director-question",
    });
    const sent: string[] = [];
    const client = {
      call: (async (_method: string, p: { text?: string }) => {
        if (p.text !== undefined) sent.push(p.text);
        return { terminals: [firstMate("mac")], turn: 1, text: IDLE_SCREEN };
      }) as never,
    };
    let clock = 0;
    let after = -1;
    const o = { idle: {}, now: () => clock };
    for (; clock <= MIN && after < 0; clock += 1000) {
      const r = await deliverWakes(client, wakeQueuePaths(f.fleetHome), o);
      if ("delivered" in r) after = clock;
    }
    // Not the first second, which can be the gap between two turns; far inside the minute.
    expect(after).toBeGreaterThan(0);
    expect(after).toBeLessThan(MIN / 2);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(
      questionLine(readQuestions(f.fleetHome)[0] as DirectorQuestion),
    );
    // Told once: later passes queue nothing more.
    await at(f, 32);
    expect(watch(f)).toEqual([]);
  });

  test("on another machine that machine's watcher wakes its First Mate, once for ten lost replies", async () => {
    const mac = await stuck();
    const { pc, link } = await pcBehind(mac);
    link.lose = true;
    await at(mac, 0);
    for (let i = 1; i <= 10; i++) await at(mac, 30 + i);
    expect(watch(pc)).toHaveLength(1);
    expect(watch(mac)).toEqual([]);
  });

  test("other inbox messages wake nobody", () => {
    const woken = (actor: string, task: string) =>
      wakeFromRecord("p", {
        schema_version: 1,
        id: "x",
        ts: "2026-12-25T10:00:00Z",
        kind: "inbox.accepted",
        actor,
        data: { task, num: 1, request: "r", text: "hello" },
      } as never) !== undefined;
    expect(woken("first-mate", "T1")).toBe(false);
    expect(woken("first-mate", "mate-mac")).toBe(false);
    expect(woken("director", "T1")).toBe(false);
    expect(woken("director", "mate-mac")).toBe(true);
  });

  const hc = findHc();
  test.skipIf(hc === undefined)(
    "a real watcher types it into an idle First Mate's terminal within a minute, once (skipped without hc)",
    async () => {
      const f = await stuck();
      f.terminals.push(firstMate("mac"));
      await at(f, 0);
      const core = startPrivateCore(hc as string);
      const homeBefore = process.env.FLEET_HOME;
      process.env.FLEET_HOME = f.fleetHome;
      const stop = new AbortController();
      let watching: Promise<unknown> | undefined;
      try {
        const session = await core.connect(60_000);
        const client = createHcClient(session);
        await client.hello();
        const fake: ShipClass = {
          name: "fake",
          description: "test harness",
          program: process.execPath,
          args: [join(import.meta.dir, "fixtures", "fake-harness.mjs")],
          modelFlag: "--model",
          cheapModel: "none",
          trustPrompts: [],
        };
        const mate = await launchAgent(client, fake, {
          name: "mate",
          labels: { [LABEL_ROLE]: FIRST_MATE_ROLE },
          readyTimeoutMs: 40_000,
        });
        const turn = async () =>
          (await client.call("terminal.get", { terminal: mate.address }))
            .turn ?? 0;
        // The watcher as it ships, its own idle wait included; only its Director is off, which starts real agents.
        watching = runWatcher({
          fleetHome: f.fleetHome,
          directorMs: null,
          connect: { env: core.env },
          signal: stop.signal,
        });
        await sleep(2000);
        expect(await turn()).toBe(0);
        const asked = Date.now();
        expect((await at(f, 31)).asked).toHaveLength(1);
        while ((await turn()) < 1 && Date.now() - asked < MIN) await sleep(200);
        expect(await turn()).toBe(1);
        expect(Date.now() - asked).toBeLessThan(MIN);
        expect(listPending(wakeQueuePaths(f.fleetHome))).toEqual([]);
        await at(f, 32);
        await sleep(2000);
        expect(await turn()).toBe(1);
        session.close();
      } finally {
        stop.abort();
        await watching;
        core.stop();
        if (homeBefore === undefined) delete process.env.FLEET_HOME;
        else process.env.FLEET_HOME = homeBefore;
      }
    },
    240_000,
  );
});

describe("a question over two projects", () => {
  test("sent again, it goes to the project it was first sent to, though that project's Task has started", async () => {
    const f = await stuck();
    const sent: string[] = [];
    const pass = (minutes: number, docks: string[]) =>
      askAboutWaiting({
        fleetHome: f.fleetHome,
        machine: "mac",
        now: T0 + minutes * MIN,
        waitMinutes: 0,
        skips: docks.map((d) => ({
          task: {
            spacedock: d,
            root: `/${d}`,
            id: "T1",
            title: d,
            priority: "normal",
          },
          why: "out",
          cause: "login:claude-code",
        })),
        roots: [],
        unread: [],
        dryRun: false,
        note: async () => {},
        firstMate: { machine: "pc", core: "pc" },
        tell: async (to) => {
          sent.push(`${to.spacedock} ${to.root}`);
          throw new Error("no answer in time");
        },
        clear: async () => {},
      });
    await pass(0, ["one", "two"]);
    await pass(1, ["two"]);
    expect(sent).toEqual(["one /one", "one /one"]);
  });
});
