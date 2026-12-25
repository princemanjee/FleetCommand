// Task P10.SS1.SH1.T129: an answer on the Decisions page wakes the First Mate. On 18 Dec the owner answered two
// decisions (cloudroom P1.SS1.SH1.T2.D1, PRMLLMLibrary P1.SS1.SH1.T13.D9) and the First Mate did not see them for
// two hours: nothing told it. Now the watcher queues a wake for every answer the owner gives, in any project,
// with the decision id, the project and his words; an automatic answer queues none.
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
import {
  answerWakePass,
  answerWakesState,
  isOwnerAnswer,
} from "../src/answer-wakes.ts";
import { commission } from "../src/commission.ts";
import { AUTO_WORDS, writeDecisionFile } from "../src/decision-files.ts";
import { addHold, answerHold, runAnswerCommand } from "../src/hold.ts";
import { setPlanHome } from "../src/plan-home.ts";
import {
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
} from "../src/plan-store.ts";
import {
  claimPending,
  formatWakeMessage,
  listPending,
  type WakeEntry,
  wakeQueuePaths,
} from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-answer-wakes-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const T = "P1.SS1.SH1.T2";
const OWNER =
  "All 22, in the review's order, use opus or carbon to make a plan";

function plan(): Plan {
  const lvl = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
  const task: PlanItem = {
    id: T,
    level: "task",
    parent: "P1.SS1.SH1",
    title: "Owner chooses which cloudroom ideas FleetCommand builds",
    status: "blocked",
    desc: "",
    ref: 1,
    after: [],
    priority: "high",
    started: "2026-12-18T06:00:00.000Z",
  };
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
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl("P1.SS1.SH1", "sprint", "P1.SS1"),
      task,
    ],
  };
}

let n = 0;
function setup(name = "cloudroom"): { root: string; fleetHome: string } {
  n++;
  const fleetHome = join(base, `home${n}`);
  const root = join(base, `${name}${n}`);
  mkdirSync(root);
  if (spawnSync("git", ["init", "-q", "-b", "main", root]).status !== 0)
    throw new Error("git init failed");
  commission(root, { fleetHome });
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(root), `${JSON.stringify(plan(), null, 1)}\n`);
  return { root, fleetHome };
}

function hold(root: string): string {
  const { plan: next, item } = addHold(readPlan(root) as Plan, {
    origin: T,
    prompt: "Cloudroom review: 22 of its 35 features. Which should be built?",
    options: [
      { text: "The first five", recommended: true, reason: "gaps first" },
      {
        text: "All 22, in the review's order",
        recommended: false,
        reason: "all",
      },
    ],
    reasons: "r",
  });
  writeFileSync(planPath(root), `${JSON.stringify(next, null, 1)}\n`);
  return item.id;
}

const answered = (root: string, id: string, words: string) =>
  answerHold(root, {
    id,
    option: "2",
    words,
    own: words,
    by: "fleet-admiral",
  });

const pending = (fleetHome: string): WakeEntry[] =>
  listPending(wakeQueuePaths(fleetHome));

describe("the owner's answer", () => {
  test("isOwnerAnswer tells his words from an automatic approval", () => {
    expect(isOwnerAnswer(OWNER)).toBe(true);
    expect(isOwnerAnswer(AUTO_WORDS)).toBe(false);
    expect(isOwnerAnswer("")).toBe(false);
  });

  test("an answer given after the watcher began queues one wake with the id, the project and his words", async () => {
    const { root, fleetHome } = setup();
    const start = new Date("2026-12-18T13:00:00.000Z");
    const id = hold(root);
    answerWakePass(fleetHome, [{ name: "cloudroom", path: root }], {
      now: () => start,
    });
    expect(pending(fleetHome)).toEqual([]);
    await answered(root, id, OWNER);
    const queued = answerWakePass(
      fleetHome,
      [{ name: "cloudroom", path: root }],
      {
        now: () => new Date(),
      },
    );
    expect(queued.length).toBe(1);
    const got = pending(fleetHome);
    expect(got.length).toBe(1);
    const w = got[0] as WakeEntry;
    expect(w.spacedock).toBe("cloudroom");
    expect(w.state).toBe("answered");
    expect(w.reason).toBe("owner-answer");
    expect(w.line).toContain(id);
    expect(w.line).toContain(OWNER);
    const msg = formatWakeMessage(got);
    expect(msg).toContain("cloudroom");
    expect(msg).toContain(id);
    expect(msg).toContain(OWNER);
    // Told once: the next pass queues nothing more.
    expect(
      answerWakePass(fleetHome, [{ name: "cloudroom", path: root }]).length,
    ).toBe(0);
    expect(pending(fleetHome).length).toBe(1);
  });

  test("an automatic approval queues no wake", async () => {
    const { root, fleetHome } = setup();
    const id = hold(root);
    answerWakePass(fleetHome, [{ name: "cloudroom", path: root }], {
      now: () => new Date("2026-12-18T13:00:00.000Z"),
    });
    await answered(root, id, AUTO_WORDS);
    expect(
      answerWakePass(fleetHome, [{ name: "cloudroom", path: root }]),
    ).toEqual([]);
    expect(pending(fleetHome)).toEqual([]);
  });

  // Task P10.SS1.SH1.T134: on 18 Dec the First Mate elected an option with `fleetctl answer --option 1` and the wake
  // told it the Fleet Admiral had answered, and the record named him as the answerer.
  test("fleetctl answer records the First Mate by default, and the Fleet Admiral only with --by fleet-admiral", async () => {
    const { root, fleetHome } = setup();
    const a = hold(root);
    const b = hold(root);
    const run = async (id: string, extra: string[]) => {
      const errs: string[] = [];
      const code = await runAnswerCommand(
        ["--root", root, id, "--option", "1", ...extra],
        { out: () => {}, err: (l) => errs.push(l), home: fleetHome },
      );
      return { code, errs };
    };
    expect((await run(a, [])).code).toBe(0);
    expect((await run(b, ["--by", "fleet-admiral"])).code).toBe(0);
    const by = (id: string) =>
      readPlan(root)?.items.find((i) => i.id === id)?.hold?.answer?.by;
    expect(by(a)).toBe("first-mate");
    expect(by(b)).toBe("fleet-admiral");
    expect((await run(hold(root), ["--by", "nobody"])).code).not.toBe(0);
  });

  test("the First Mate's own answer queues no wake as the Fleet Admiral's; only his does", async () => {
    const { root, fleetHome } = setup();
    const id1 = hold(root);
    const id2 = hold(root);
    answerWakePass(fleetHome, [{ name: "cloudroom", path: root }], {
      now: () => new Date("2026-12-18T13:00:00.000Z"),
    });
    await answerHold(root, {
      id: id1,
      option: "1",
      words: "The first five",
      by: "first-mate",
    });
    expect(
      answerWakePass(fleetHome, [{ name: "cloudroom", path: root }]),
    ).toEqual([]);
    await answered(root, id2, OWNER);
    const q = answerWakePass(fleetHome, [{ name: "cloudroom", path: root }]);
    expect(q.map((w) => w.id)).toEqual([`answer-cloudroom-${id2}`]);
    expect(isOwnerAnswer(OWNER, "first-mate")).toBe(false);
    expect(isOwnerAnswer(OWNER, "fleet-admiral")).toBe(true);
    expect(isOwnerAnswer(OWNER)).toBe(true);
  });

  // Task P10.SS1.SH1.T138: on 18 Dec four answers, already acted on, came back in at least four wakes. An answer is
  // told once, however the queue is replayed: cleared, the project named differently, or a second pass after delivery.
  test("a replayed queue tells an answer once: delivered, cleared or renamed, it never comes back", async () => {
    const { root, fleetHome } = setup();
    const id = hold(root);
    const dock = [{ name: "cloudroom", path: root }];
    answerWakePass(fleetHome, dock, {
      now: () => new Date("2026-12-18T13:00:00.000Z"),
    });
    await answered(root, id, OWNER);
    expect(answerWakePass(fleetHome, dock).length).toBe(1);
    // The First Mate is woken with it: the wake leaves the queue for sent/.
    const paths = wakeQueuePaths(fleetHome);
    expect(claimPending(paths).length).toBe(1);
    expect(answerWakePass(fleetHome, dock)).toEqual([]);
    // The sent record is lost (queue cleared), and the pass starts cold (nothing seen): still not told again.
    rmSync(paths.dir, { recursive: true, force: true });
    expect(answerWakePass(fleetHome, dock, { seen: new Map() })).toEqual([]);
    // The same project under another name: the wake's own file name would differ, the answer is the same one.
    expect(
      answerWakePass(fleetHome, [{ name: "FleetCommand", path: root }], {
        seen: new Map(),
      }),
    ).toEqual([]);
    expect(pending(fleetHome)).toEqual([]);
    // A new answer is still told.
    const id2 = hold(root);
    await answered(root, id2, OWNER);
    expect(answerWakePass(fleetHome, dock).map((w) => w.id)).toEqual([
      `answer-cloudroom-${id2}`,
    ]);
  });

  test("an answer the First Mate gave itself is never told, on any later pass", async () => {
    const { root, fleetHome } = setup();
    const id = hold(root);
    const dock = [{ name: "cloudroom", path: root }];
    answerWakePass(fleetHome, dock, {
      now: () => new Date("2026-12-18T13:00:00.000Z"),
    });
    await answerHold(root, {
      id,
      option: "1",
      words: "The first five",
      by: "first-mate",
    });
    for (let i = 0; i < 3; i++)
      expect(answerWakePass(fleetHome, dock, { seen: new Map() })).toEqual([]);
    expect(pending(fleetHome)).toEqual([]);
  });

  test("answers made before the first pass ever are not told (no flood on the first start)", async () => {
    const { root, fleetHome } = setup();
    const id = hold(root);
    await answered(root, id, OWNER);
    // A second later: an answer in the same millisecond as the first pass counts as made since it.
    expect(
      answerWakePass(fleetHome, [{ name: "cloudroom", path: root }], {
        now: () => new Date(Date.now() + 1000),
      }),
    ).toEqual([]);
    const state = JSON.parse(
      readFileSync(answerWakesState(fleetHome), "utf8"),
    ) as { since: string };
    expect(typeof state.since).toBe("string");
  });

  test("an answer made on another machine (only its decision file is here) wakes too", () => {
    const { root, fleetHome } = setup("PRMLLMLibrary");
    answerWakePass(fleetHome, [{ name: "PRMLLMLibrary", path: root }], {
      now: () => new Date("2026-12-18T13:00:00.000Z"),
    });
    writeDecisionFile(root, {
      id: "P1.SS1.SH1.T13.D9",
      origin: "P1.SS1.SH1.T13",
      origin_title: "Rule pack",
      title: "Decision: rule conflict 9",
      prompt: "Taste questions: you or the First Mate?",
      options: [{ text: "Me", recommended: true, reason: "r" }],
      reasons: "r",
      state: "answered",
      answer: {
        option: "Me",
        words: "the first mate decides",
        at: "2026-12-18T13:16:00.000Z",
        chosen: ["Me"],
      },
      held_on: "macstudios-mac-studio",
    });
    answerWakePass(fleetHome, [{ name: "PRMLLMLibrary", path: root }], {
      now: () => new Date("2026-12-18T13:17:00.000Z"),
    });
    const got = pending(fleetHome);
    expect(got.map((w) => w.spacedock)).toEqual(["PRMLLMLibrary"]);
    expect(got[0]?.line).toContain("P1.SS1.SH1.T13.D9");
    expect(got[0]?.line).toContain("the first mate decides");
  });

  test("a backlog summary still lists each answer with his words", () => {
    const others: WakeEntry[] = Array.from({ length: 6 }, (_, i) => ({
      id: `r${i}`,
      ts: `2026-12-18T10:0${i}:00.000Z`,
      spacedock: "FleetCommand",
      state: "done",
      line: `task ${i} done`,
      reason: "terminal-verb",
    }));
    const answer: WakeEntry = {
      id: "answer-x",
      ts: "2026-12-18T13:21:49.485Z",
      spacedock: "cloudroom",
      state: "answered",
      line: `the Fleet Admiral answered P1.SS1.SH1.T2.D1: ${OWNER}`,
      reason: "owner-answer",
    };
    const msg = formatWakeMessage([...others, answer]);
    expect(msg).toContain("7 items");
    expect(msg).toContain(OWNER);
    expect(msg).toContain("cloudroom");
  });
});

describe("the watcher runs it", () => {
  test("a running watcher wakes the First Mate when the owner answers in a registered spacedock", async () => {
    const { root, fleetHome } = setup();
    const id = hold(root);
    const stop = new AbortController();
    const until = Date.now() + 20_000;
    let answeredYet = false;
    let passes = 0;
    await runWatcher({
      fleetHome,
      connect: null,
      pollMs: 50,
      verifyMs: null,
      landMs: null,
      monitorMs: null,
      clonesMs: null,
      rosterMs: null,
      presenceMs: null,
      berthPushMs: null,
      providerMs: null,
      routeMs: null,
      memoryMs: null,
      kernelMs: null,
      brandMs: null,
      budgetCheckMs: null,
      supervisorMs: null,
      nudgePollMs: null,
      chatPollMs: null,
      unblockMs: null,
      homePullMs: null,
      answerMs: 50,
      signal: stop.signal,
      onPass: () => {
        passes++;
        if (passes === 5 && !answeredYet) {
          answeredYet = true;
          void answered(root, id, OWNER);
        }
        if (pending(fleetHome).length > 0 || Date.now() > until) stop.abort();
      },
    });
    const got = pending(fleetHome);
    expect(got.length).toBe(1);
    expect(got[0]?.line).toContain(OWNER);
  });

  // Task P10.SS1.SH1.T144: on 18 Dec the PC and the Mac each queued the same two answers (the Mac 9 and 27 seconds after
  // the PC) and each told its own First Mate. Only the plan home tells; another machine queues nothing and keeps no state.
  test("a machine that is not the plan home tells no answer, even one already sent on the home", async () => {
    const { root, fleetHome } = setup();
    const id = hold(root);
    const dock = [{ name: "cloudroom", path: root }];
    answerWakePass(fleetHome, dock, {
      now: () => new Date("2026-12-18T13:00:00.000Z"),
    });
    await answered(root, id, OWNER);
    setPlanHome("some-other-sector", { fleetHome });
    expect(answerWakePass(fleetHome, dock)).toEqual([]);
    expect(pending(fleetHome)).toEqual([]);
    // The home itself tells it once, and a wake already sent is not told again by either machine.
    setPlanHome(undefined, { fleetHome });
    expect(answerWakePass(fleetHome, dock).length).toBe(1);
    expect(claimPending(wakeQueuePaths(fleetHome)).length).toBe(1);
    expect(answerWakePass(fleetHome, dock, { seen: new Map() })).toEqual([]);
    setPlanHome("some-other-sector", { fleetHome });
    expect(answerWakePass(fleetHome, dock, { seen: new Map() })).toEqual([]);
    expect(pending(fleetHome)).toEqual([]);
  });

  test("the plan home tells an answer when its own sector is the home", async () => {
    const { root, fleetHome } = setup();
    const id = hold(root);
    const dock = [{ name: "cloudroom", path: root }];
    answerWakePass(fleetHome, dock, {
      now: () => new Date("2026-12-18T13:00:00.000Z"),
    });
    await answered(root, id, OWNER);
    expect(answerWakePass(fleetHome, dock, { isHome: false })).toEqual([]);
    expect(answerWakePass(fleetHome, dock, { isHome: true }).length).toBe(1);
  });
});
