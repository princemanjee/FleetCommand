// Task P30.SS2.SH5.T1: a Task that reports done, blocked or failed stays on one list until something happened to it. The
// First Mate is told again once, then it is raised on the Decisions page and in the team chat; handled, it leaves.
// Every record here is written by the functions the program writes it with, in a throwaway fleet home and repository.
// The same command everywhere: bun test --timeout 120000 test/p30-sh5-t1-unhandled.test.ts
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
import { setTimeout as sleep } from "node:timers/promises";
import { commission } from "../src/commission.ts";
import {
  DISPATCH_EVENT,
  LABEL_SPACEDOCK,
  LABEL_TASK,
} from "../src/dispatch.ts";
import {
  readSpacedockRegistry,
  spacedockMirrorDir,
  thisSector,
} from "../src/fleet-home.ts";
import { answerHold, holdTask } from "../src/hold.ts";
import { sendInbox } from "../src/inbox.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { ADMIRAL, acknowledge, SAY_KIND, say } from "../src/mailbox.ts";
import {
  acceptItem,
  addItem,
  findItem,
  markReady,
  noteItem,
  type PlanItem,
  readPlan,
  requirePlan,
  setItem,
  setLandsWith,
} from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";
import {
  ASK_FRESH_MS,
  createSupervisorRuntime,
  scanChatNudges,
} from "../src/supervisor.ts";
import {
  agoText,
  createUnhandledRuntime,
  UNHANDLED_RAISE_MS,
  UNHANDLED_REASON,
  UNHANDLED_TELL_MS,
  unhandledPass,
} from "../src/unhandled-work.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-unhandled-")));
const savedHome = process.env.FLEET_HOME;
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const MIN = 60_000;
let n = 0;

async function fleet(tasks = ["T1", "T2"]) {
  const root = join(base, `f${n++}`);
  const home = join(root, "home");
  const repo = join(root, "shop");
  mkdirSync(home, { recursive: true });
  mkdirSync(repo);
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  git("commit", "-q", "--allow-empty", "-m", "init");
  process.env.FLEET_HOME = home;
  commission(repo, { fleetHome: home });
  writeFileSync(
    join(repo, ".fleet", "ledger", "plan.json"),
    JSON.stringify({
      title: "Shop",
      project: "shop",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [],
    }),
  );
  await addItem(repo, { level: "epic", id: "P1", title: "P" });
  await addItem(repo, {
    level: "feature",
    id: "SS1",
    parent: "P1",
    title: "S",
  });
  await addItem(repo, {
    level: "sprint",
    id: "SH1",
    parent: "SS1",
    title: "H",
  });
  for (const id of tasks)
    await addItem(repo, {
      level: "task",
      id,
      parent: "SH1",
      title: `Work ${id}`,
      status: "doing",
    });
  const name = readSpacedockRegistry(home)[0]?.name as string;
  const wakes = wakeQueuePaths(home);
  let rt = createUnhandledRuntime();
  const log: string[] = [];
  const start = Date.now();
  const f = {
    home,
    repo,
    git,
    name,
    log,
    /** A new watcher on the same records. */
    restart: () => {
      rt = createUnhandledRuntime();
    },
    dispatch: (task: string, more: Record<string, unknown> = {}) =>
      appendEvent(repo, {
        kind: DISPATCH_EVENT,
        data: {
          task,
          class: "claude-code",
          kind: "build",
          machine: thisSector({ fleetHome: home }),
          ...more,
        },
      }),
    report: async (
      task: string,
      state: string,
      more: Record<string, unknown> = {},
    ) => {
      const r = await appendEvent(repo, {
        kind: REPORT_KIND,
        actor: `cmd-${task}`,
        data: { state, line: `${state} it`, ...more },
      });
      if (state === "done") await markReady(repo, task);
      return r.record.id;
    },
    /** One look, `min` minutes after the start, and 3 seconds: the reports are written a moment after it. */
    at: async (min: number) => {
      await unhandledPass(rt, {
        fleetHome: home,
        wakes,
        now: start + min * MIN + 3_000,
        log: (l) => log.push(l),
      });
    },
    /** A note on the Task, written `min` minutes after the start. */
    note: (task: string, by: string, min: number) =>
      noteItem(repo, task, "checking it", by, {
        once: new Date(start + min * MIN).toISOString(),
      }),
    item: (id: string): PlanItem => findItem(requirePlan(repo), id),
    listed: () =>
      (readPlan(repo)?.items ?? [])
        .filter((i) => i.unhandled !== undefined)
        .map((i) => i.id),
    told: () => listPending(wakes).filter((w) => w.reason === UNHANDLED_REASON),
    raised: () =>
      (readPlan(repo)?.items ?? []).filter((i) =>
        i.hold?.source?.startsWith("unhandled:"),
      ),
    open: () => f.raised().filter((i) => i.hold?.state === "open"),
    chat: () =>
      readLedger(ledgerPath(repo))
        .records.filter((r) => r.kind === SAY_KIND && r.actor === "director")
        .map((r) => String(r.data?.text)),
  };
  return f;
}

describe("a report nobody handled", () => {
  test("is told again once after 30 minutes and raised once after 2 hours, over restarts", async () => {
    expect([UNHANDLED_TELL_MS, UNHANDLED_RAISE_MS]).toEqual([
      30 * MIN,
      120 * MIN,
    ]);
    const f = await fleet();
    await f.dispatch("T1");
    await f.report("T1", "done");
    await f.at(1);
    expect(f.listed()).toEqual(["T1"]);
    expect(f.told()).toEqual([]);
    await f.at(29);
    expect(f.told()).toEqual([]);

    await f.at(31);
    expect(f.told()).toHaveLength(1);
    expect(f.told()[0]?.line).toContain(
      'T1 "Work T1" reported done 31 min ago',
    );
    f.restart();
    await f.at(60);
    expect(f.told()).toHaveLength(1);
    await f.at(119);
    expect(f.raised()).toEqual([]);
    expect(f.chat()).toEqual([]);

    await f.at(122);
    expect(f.open()).toHaveLength(1);
    // It waits for the owner, not for the First Mate that did nothing with it.
    expect(f.open()[0]?.hold?.with).toBeUndefined();
    expect(f.open()[0]?.hold?.origin).toBe("T1");
    expect(f.chat()).toEqual([
      'T1 "Work T1" reported done 2 h 2 min ago and nobody has looked at it. It is on the Decisions page now.',
    ]);
    f.restart();
    for (const m of [123, 200, 5000]) await f.at(m);
    expect(f.raised()).toHaveLength(1);
    expect(f.chat()).toHaveLength(1);
    expect(f.told()).toHaveLength(1);
    expect(f.log.filter((l) => l.startsWith("unhandled"))).toEqual([]);
  });

  test("a watcher that lost its mark on the way does not raise it twice", async () => {
    const f = await fleet();
    await f.dispatch("T1");
    await f.report("T1", "done");
    await f.at(31);
    await f.at(122);
    // As if it had ended between raising it and writing that down.
    const { updatePlan } = await import("../src/plan-store.ts");
    await updatePlan(f.repo, {}, (p) => ({
      plan: {
        ...(p as NonNullable<typeof p>),
        items: (p?.items ?? []).map(({ unhandled: _, ...i }) => i),
      },
      result: null,
    }));
    f.restart();
    await f.at(123);
    await f.at(400);
    expect(f.raised()).toHaveLength(1);
    expect(f.chat()).toHaveLength(1);
  });

  test("blocked and failed are listed too; working, paused and a quiet loop run are not", async () => {
    const f = await fleet(["T1", "T2", "T3", "T4", "T5"]);
    for (const t of ["T1", "T2", "T3", "T4", "T5"]) await f.dispatch(t);
    await f.report("T1", "blocked", { key: "k" });
    await f.report("T2", "failed");
    await f.report("T3", "working");
    await f.report("T4", "paused", { key: "p" });
    await appendEvent(f.repo, {
      kind: REPORT_KIND,
      actor: "cmd-T5",
      data: { state: "done", line: "quiet: nothing found" },
    });
    await f.at(1);
    expect(f.listed()).toEqual(["T1", "T2"]);
    expect(f.item("T1").unhandled?.[0]?.kind).toBe("blocked");
    // Its agent closed the report itself.
    await f.report("T1", "resolved", { key: "k" });
    await f.at(2);
    expect(f.listed()).toEqual(["T2"]);
  });

  test("a First Mate told late still has its time before the owner is asked", async () => {
    const f = await fleet();
    await f.dispatch("T1");
    await f.report("T1", "done");
    await f.at(600); // no watcher ran for 10 hours
    expect(f.told()).toHaveLength(1);
    expect(f.raised()).toEqual([]);
    await f.at(689);
    expect(f.raised()).toEqual([]);
    await f.at(691);
    expect(f.open()).toHaveLength(1);
  });

  test("the times come from the fleet's settings", async () => {
    const f = await fleet();
    writeFileSync(
      join(f.home, "settings.json"),
      JSON.stringify({
        unhandled_tell_minutes: 1,
        unhandled_raise_minutes: 2.5,
      }),
    );
    await f.dispatch("T1");
    await f.report("T1", "done");
    await f.at(1.1);
    expect(f.told()).toHaveLength(1);
    await f.at(2.4);
    expect(f.raised()).toEqual([]);
    await f.at(2.7);
    expect(f.open()).toHaveLength(1);
  });

  test("a First Mate's question that is open does not hide it; the owner's does", async () => {
    const f = await fleet();
    await f.dispatch("T1");
    await f.dispatch("T2");
    await f.report("T1", "blocked");
    await f.report("T2", "blocked");
    const ask = (origin: string, levels?: { with: "orchestrator" }) =>
      holdTask(f.repo, {
        origin,
        prompt: "Which one?",
        options: [
          { text: "a", recommended: true, reason: "r" },
          { text: "b", recommended: false, reason: "r" },
        ],
        reasons: "r",
        noAuto: true,
        ...(levels === undefined ? {} : { levels }),
      });
    await ask("T1", { with: "orchestrator" });
    await ask("T2");
    await f.at(1);
    expect(f.listed()).toEqual(["T1"]);
  });
});

describe("a done report somebody looked at", () => {
  async function done() {
    const f = await fleet();
    await f.dispatch("T1");
    await f.report("T1", "done");
    return f;
  }

  test("a note by the First Mate: nothing for 4 hours, then the reminder, and only then the question", async () => {
    const f = await done();
    await f.note("T1", "first-mate", 20);
    for (const m of [31, 122, 259]) await f.at(m);
    expect([f.told().length, f.raised().length, f.chat().length]).toEqual([
      0, 0, 0,
    ]);
    await f.at(261);
    expect(f.told()).toHaveLength(1);
    expect(f.told()[0]?.line).toContain("was last looked at 4 h 1 min ago");
    expect(f.told()[0]?.line).not.toContain("nobody has looked");
    f.restart();
    await f.at(350);
    expect(f.raised()).toEqual([]);
    await f.at(352);
    expect(f.open()).toHaveLength(1);
    expect(f.chat()).toHaveLength(1);
  });

  test("a later note starts the 4 hours again and takes back a reminder that waits", async () => {
    const f = await done();
    await f.at(31);
    expect(f.told()).toHaveLength(1);
    await f.note("T1", "orchestrator", 40);
    await f.at(41);
    expect(f.told()).toEqual([]);
    await f.note("T1", "first-mate", 200);
    await f.at(281);
    expect(f.told()).toEqual([]);
    await f.at(441);
    expect(f.told()).toHaveLength(1);
  });

  test("the owner's note closes the question; it comes back only if the work stays", async () => {
    const f = await done();
    await f.at(31);
    await f.at(122);
    expect(f.open()).toHaveLength(1);
    await f.note("T1", "admiral", 123);
    for (const m of [124, 200, 362]) await f.at(m);
    expect(f.open()).toEqual([]);
    expect(f.told()).toEqual([]);
    expect(f.listed()).toEqual(["T1"]);
    expect(f.chat()).toHaveLength(2);
    expect(f.chat()[1]).toContain("was looked at");
    await f.at(364);
    expect(f.told()).toHaveLength(1);
    await f.at(455);
    expect(f.open()).toHaveLength(1);
    expect(f.raised()).toHaveLength(2);
    expect(f.chat()).toHaveLength(3);
    await acceptItem(f.repo, "T1", "good");
    await f.at(456);
    expect([f.listed().length, f.open().length]).toEqual([0, 0]);
  });

  test("a question the owner answered stays answered after a later note", async () => {
    const f = await done();
    await f.at(31);
    await f.at(122);
    await answerHold(f.repo, {
      id: f.open()[0]?.id as string,
      option: "2",
      words: "leave it",
      by: "fleet-admiral",
    });
    await f.at(123);
    await f.note("T1", "first-mate", 124);
    for (const m of [125, 400, 900]) await f.at(m);
    expect(f.listed()).toEqual([]);
    expect(f.raised()).toHaveLength(1);
    expect(f.told()).toEqual([]);
  });

  test("a note by the Task's own agent, the watcher or before the report does not count", async () => {
    const f = await done();
    await f.note("T1", "first-mate", -5);
    await f.note("T1", "cmd-T1", 10);
    await f.note("T1", "watcher", 11);
    await f.note("T1", "system", 12);
    await f.at(31);
    expect(f.told()).toHaveLength(1);
    expect(f.told()[0]?.line).toContain("nobody has looked at it");
  });
});

describe("handled", () => {
  /** T1 raised, on all three. */
  async function raised() {
    const f = await fleet();
    await f.dispatch("T1");
    await f.report("T1", "done");
    await f.at(31);
    await f.at(122);
    expect([f.listed(), f.open().length, f.chat().length]).toEqual([
      ["T1"],
      1,
      1,
    ]);
    return f;
  }

  test("accepted: it leaves the list and the Decisions page, and one line says how", async () => {
    const f = await raised();
    await acceptItem(f.repo, "T1", "good");
    for (const m of [123, 124, 900]) await f.at(m);
    f.restart();
    await f.at(901);
    expect(f.listed()).toEqual([]);
    expect(f.open()).toEqual([]);
    expect(f.told()).toEqual([]);
    expect(f.chat().slice(1)).toEqual([
      'T1 "Work T1" is handled: it was accepted.',
    ]);
    // Nothing the owner did not say is recorded as the owner's.
    expect(f.raised()[0]?.hold?.answer?.by).toBe("first-mate");
  });

  test("answered by the owner: the same, and it is not raised again", async () => {
    const f = await raised();
    await answerHold(f.repo, {
      id: f.open()[0]?.id as string,
      option: "2",
      words: "leave it",
      by: "fleet-admiral",
    });
    for (const m of [123, 900]) await f.at(m);
    expect(f.listed()).toEqual([]);
    expect(f.raised()).toHaveLength(1);
    expect(f.chat()).toHaveLength(2);
  });

  test("a new order after the report, not the watcher's own lines", async () => {
    const f = await fleet();
    await f.dispatch("T1");
    await f.report("T1", "done");
    await sendInbox(f.repo, "T1", "commit your work", { from: "watcher" });
    await f.at(1);
    expect(f.listed()).toEqual(["T1"]);
    await sendInbox(f.repo, "T1", "now do the other half", {});
    await f.at(2);
    expect(f.listed()).toEqual([]);
    // Its next report counts from then.
    await f.report("T1", "done");
    await f.at(3);
    expect(f.listed()).toEqual(["T1"]);
  });

  test("a detail line after the done report does not hide it; work on a new order does", async () => {
    const f = await fleet();
    await f.dispatch("T1");
    const done = await f.report("T1", "done");
    await f.report("T1", "working");
    await f.at(1);
    expect(f.item("T1").unhandled?.map((m) => [m.kind, m.id])).toEqual([
      ["done", done],
    ]);
    await sendInbox(f.repo, "T1", "one more thing", {});
    await f.report("T1", "working");
    await f.at(2);
    expect(f.listed()).toEqual([]);
  });

  test("started again, put aside, or finished", async () => {
    const f = await fleet(["T1", "T2", "T3"]);
    for (const t of ["T1", "T2", "T3"]) {
      await f.dispatch(t);
      await f.report(t, "failed");
    }
    await f.at(1);
    expect(f.listed()).toEqual(["T1", "T2", "T3"]);
    await f.dispatch("T1");
    await setItem(f.repo, "T2", { status: "backlog" });
    await acceptItem(f.repo, "T3", "fine");
    await f.at(2);
    expect(f.listed()).toEqual([]);
  });

  test("a Task tied to one that still has to land is not listed; one left over when that landed is", async () => {
    const f = await fleet();
    await f.dispatch("T1");
    await f.report("T1", "done");
    await setLandsWith(f.repo, "T1", "T2");
    await f.at(1);
    expect(f.listed()).toEqual([]);
    await acceptItem(f.repo, "T2", "good");
    await setItem(f.repo, "T2", { status: "done" });
    await f.at(2);
    expect(f.listed()).toEqual(["T1"]);
  });

  test("a Task whose commit is in an accepted Task's branch lands with it; one with no work of its own does not count", async () => {
    const f = await fleet(["T1", "T2", "T3"]);
    const start = f.git("rev-parse", "HEAD");
    f.git("checkout", "-q", "-b", "fleet/cmd/T1");
    f.git("commit", "-q", "--allow-empty", "-m", "work of T1");
    const sha = f.git("rev-parse", "HEAD");
    f.git("checkout", "-q", "-b", "fleet/cmd/T2", "main");
    f.git("merge", "-q", "--no-ff", "-m", "T1 into T2", "fleet/cmd/T1");
    f.git("checkout", "-q", "main");
    await f.dispatch("T1", { commit: start });
    await f.dispatch("T3", { commit: start });
    await f.report("T1", "done", { sha, changed: 1 });
    await f.report("T3", "done", { sha: start, changed: 0 }); // an audit: its commit is main's
    await f.at(1);
    expect(f.listed()).toEqual(["T1", "T3"]);
    await acceptItem(f.repo, "T2", "good");
    await f.at(2);
    expect(f.listed()).toEqual(["T3"]);
    f.git("merge", "-q", "--no-ff", "-m", "land T2", "fleet/cmd/T2");
    await setItem(f.repo, "T2", { status: "done" });
    f.restart();
    await f.at(3);
    expect(f.listed()).toEqual(["T3"]);
  });

  test("a machine that does not hold the report leaves the mark alone", async () => {
    const f = await fleet();
    const mark = {
      kind: "done" as const,
      id: "of-another-machine",
      at: new Date().toISOString(),
    };
    const { updatePlan } = await import("../src/plan-store.ts");
    await updatePlan(f.repo, {}, (p) => ({
      plan: {
        ...(p as NonNullable<typeof p>),
        items: (p?.items ?? []).map((i) =>
          i.id === "T1" ? { ...i, unhandled: [mark] } : i,
        ),
      },
      result: null,
    }));
    await f.at(500);
    expect(f.item("T1").unhandled).toEqual([mark]);
    expect(f.told()).toEqual([]);
    expect(f.raised()).toEqual([]);
  });
});

describe("a chat line its busy agent did not get", () => {
  async function dropped() {
    const f = await fleet();
    await f.dispatch("T1");
    const mirror = {
      mirrorDir: spacedockMirrorDir(f.repo, { fleetHome: f.home }),
    };
    const client = {
      call: (async (method: string) =>
        method === "terminal.list"
          ? {
              terminals: [
                {
                  address: "t1",
                  labels: { [LABEL_SPACEDOCK]: f.name, [LABEL_TASK]: "T1" },
                  state: "live",
                  status: { state: "working" },
                },
              ],
              machines: [],
            }
          : {}) as never,
    };
    const rt = createSupervisorRuntime(0);
    const now = Date.now();
    const scan = (t: number) =>
      scanChatNudges(client, rt, { fleetHome: f.home, now: t });
    await scan(now);
    const line = await say(f.repo, ADMIRAL, "T1", "use the blue one", mirror);
    await scan(now + 1);
    expect(f.listed()).toEqual([]);
    await scan(now + ASK_FRESH_MS + 2);
    return { ...f, line };
  }

  test("is on the list of its Task, told and raised like finished work", async () => {
    const f = await dropped();
    expect(f.item("T1").unhandled?.[0]).toMatchObject({
      kind: "message",
      id: f.line.id,
    });
    await f.at(31);
    expect(f.told()[0]?.line).toContain(
      "chat line that its busy agent did not get",
    );
    await f.at(122);
    expect(f.open()).toHaveLength(1);
    expect(f.chat()).toHaveLength(1);
    await acknowledge(f.repo, "T1", [f.line.id]);
    await f.at(123);
    expect(f.listed()).toEqual([]);
    expect(f.open()).toEqual([]);
    expect(f.chat()[1]).toContain("its agent read the line");
  });
});

test("the watcher marks a report by itself, without a core", async () => {
  const f = await fleet();
  await f.dispatch("T1");
  await f.report("T1", "done");
  const stop = new AbortController();
  const run = runWatcher({
    fleetHome: f.home,
    connect: null,
    pollMs: 50,
    unhandledMs: 50,
    landMs: null,
    verifyMs: null,
    monitorMs: null,
    unblockMs: null,
    servicesMs: null,
    clonesMs: null,
    providerMs: null,
    macSecurityMs: null,
    kernelMs: null,
    memoryMs: null,
    berthPushMs: null,
    homePullMs: null,
    fleetMainMs: null,
    rosterMs: null,
    presenceMs: null,
    signal: stop.signal,
  });
  try {
    for (let i = 0; i < 200 && f.listed().length === 0; i++) await sleep(50);
    expect(f.listed()).toEqual(["T1"]);
  } finally {
    stop.abort();
    await run;
  }
});

test("how long ago, in words", () => {
  expect(
    [0, 59, 60, 125, 47 * 60, 72 * 60].map((m) => agoText(m * MIN)),
  ).toEqual(["0 min", "59 min", "1 h", "2 h 5 min", "47 h", "3 days"]);
});
