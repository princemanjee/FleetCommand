// Task P10.SS1.SH1.T108: on 16 Dec, in GambitFighters, the watcher on the PC and the watcher on the Mac each held
// and auto-approved the same decision (P18.SS4.SH1.T7.D1, T4.D1) seconds apart, each with its own timestamp, so
// every push from the Mac met an add/add conflict in .fleet-decisions/ and was refused. Now only the plan home
// writes an automatic approval, and a push that meets the same answer on origin treats the two as one.
// A bare origin and two clones stand in for the PC and the Mac.
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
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
import { autoApproveHere } from "../src/auto-approve-home.ts";
import { type AutoUnblockDeps, autoUnblockPass } from "../src/auto-unblock.ts";
import { commission } from "../src/commission.ts";
import {
  AUTO_WORDS,
  commitDecisions,
  type DecisionRecord,
  readDecisionFiles,
} from "../src/decision-files.ts";
import { fallbackOptions } from "../src/decision-options.ts";
import { pushDecisions, sameAnswer } from "../src/decision-push.ts";
import { FLEET_HOME_ENV } from "../src/fleet-home.ts";
import { addHold, holdBlockedTasks } from "../src/hold.ts";
import { setPlanHome } from "../src/plan-home.ts";
import {
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
} from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t108-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const T1 = "P1.SS1.SH1.T1";
const D1 = `${T1}.D1`;
/** A plan home no test machine is: the Mac, the PC and a Linux box all read as "not the home". */
const FAR = "some-far-machine";

const kept = {
  auto: process.env.FLEETCTL_NO_AUTO_APPROVE,
  shared: process.env.FLEETCTL_NO_SHARED_PLAN,
  home: process.env[FLEET_HOME_ENV],
};
let fleetHome = "";
let n = 0;
beforeEach(() => {
  delete process.env.FLEETCTL_NO_AUTO_APPROVE;
  fleetHome = join(base, `home${++n}`);
  mkdirSync(fleetHome, { recursive: true });
  process.env[FLEET_HOME_ENV] = fleetHome;
});
afterEach(() => {
  for (const [k, v] of [
    ["FLEETCTL_NO_AUTO_APPROVE", kept.auto],
    ["FLEETCTL_NO_SHARED_PLAN", kept.shared],
    [FLEET_HOME_ENV, kept.home],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function plan(status: PlanItem["status"] = "blocked"): Plan {
  const lvl = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
  return {
    title: "t",
    project: "t",
    labels: {
      epic: "Epic",
      feature: "Feature",
      sprint: "Sprint",
      task: "Task",
      item: "Item",
    },
    items: [
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl("P1.SS1.SH1", "sprint", "P1.SS1"),
      {
        id: T1,
        level: "task",
        parent: "P1.SS1.SH1",
        title: "Tidy the level loader",
        status,
        desc: "",
        ref: 1,
        after: [],
        priority: "high",
        started: "2026-12-16T06:00:00.000Z",
      },
    ],
  } as unknown as Plan;
}

function repo(p: Plan = plan()): string {
  const root = join(base, `repo${++n}`);
  mkdirSync(root);
  git(base, "init", "-q", "-b", "main", root);
  commission(root, { fleetHome });
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(root), `${JSON.stringify(p, null, 1)}\n`);
  return root;
}

const noDeps: AutoUnblockDeps = {
  hasBerth: () => false,
  steer: async () => "none",
  dispatch: async () => {},
  firstMate: () => {},
};

describe("only the plan home writes an automatic approval", () => {
  test("with no plan home set, every machine is its own home, as before", () => {
    expect(autoApproveHere({ fleetHome })).toBe(true);
  });

  test("on a machine that is not the plan home, a blocked task gets no decision", async () => {
    setPlanHome(FAR, { fleetHome });
    expect(autoApproveHere({ fleetHome })).toBe(false);
    const root = repo();
    expect(await holdBlockedTasks(root)).toEqual([]);
    expect(readDecisionFiles(root).size).toBe(0);
    expect(readPlan(root)?.items.find((i) => i.id === T1)?.status).toBe(
      "blocked",
    );
  });

  test("on the plan home the same blocked task is held, approved and reopened", async () => {
    setPlanHome(undefined, { fleetHome });
    const root = repo();
    const [held] = await holdBlockedTasks(root);
    expect(held?.hold?.answer?.words).toBe(AUTO_WORDS);
    expect(readDecisionFiles(root).get(D1)?.state).toBe("answered");
    expect(readPlan(root)?.items.find((i) => i.id === T1)?.status).toBe(
      "doing",
    );
  });

  test("the watcher on a machine that is not the plan home leaves an open fallback decision for the home", async () => {
    setPlanHome(FAR, { fleetHome });
    const root = repo(plan("doing"));
    const { plan: next } = addHold(readPlan(root) as Plan, {
      origin: T1,
      prompt: "Blocked in the plan",
      options: fallbackOptions("task"),
      reasons: "r",
    });
    writeFileSync(planPath(root), `${JSON.stringify(next, null, 1)}\n`);
    await autoUnblockPass(root, noDeps);
    expect(readPlan(root)?.items.find((i) => i.id === D1)?.hold?.state).toBe(
      "open",
    );
    // The same pass on the plan home answers it.
    setPlanHome(undefined, { fleetHome });
    await autoUnblockPass(root, noDeps);
    expect(
      readPlan(root)?.items.find((i) => i.id === D1)?.hold?.answer?.words,
    ).toBe(AUTO_WORDS);
  });
});

describe("two identical answers are one", () => {
  const rec = (at: string, option: string, held_on: string) =>
    ({
      id: D1,
      origin: T1,
      origin_title: "Tidy the level loader",
      title: "Decision",
      prompt: "Blocked in the plan",
      options: fallbackOptions("task"),
      reasons: "r",
      state: "answered",
      answer: { option, words: AUTO_WORDS, at, chosen: [option] },
      held_on,
    }) as DecisionRecord;
  const unblock = fallbackOptions("task")[0]?.text as string;
  const keep = fallbackOptions("task")[1]?.text as string;

  test("the same choice in the same words, at two times on two machines", () => {
    expect(
      sameAnswer(
        rec("2026-12-16T09:00:01.000Z", unblock, "PC"),
        rec("2026-12-16T09:00:04.000Z", unblock, "Mac"),
      ),
    ).toBe(true);
    expect(
      sameAnswer(
        rec("2026-12-16T09:00:01.000Z", unblock, "PC"),
        rec("2026-12-16T09:00:04.000Z", keep, "Mac"),
      ),
    ).toBe(false);
  });

  test("the GambitFighters case: both machines approved D1, the Mac's push goes through and origin's answer stands", async () => {
    // Both machines acting as before this task (no plan home), each making D1 on its own.
    process.env.FLEETCTL_NO_SHARED_PLAN = "1";
    const dir = join(base, `f${++n}`);
    const origin = join(dir, "origin.git");
    const pc = join(dir, "pc");
    const mac = join(dir, "mac");
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "--bare", "-b", "main", origin);
    const clone = (path: string) => {
      git(dir, "clone", "-q", origin, path);
      git(path, "config", "user.name", "t");
      git(path, "config", "user.email", "t@t");
      git(path, "config", "core.autocrlf", "false");
    };
    clone(pc);
    writeFileSync(join(pc, "README.md"), "r\n");
    git(pc, "add", "README.md");
    git(pc, "commit", "-q", "-m", "init");
    git(pc, "push", "-q", "-u", "origin", "main");
    clone(mac);
    for (const root of [pc, mac]) {
      commission(root, { fleetHome });
      mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
      writeFileSync(planPath(root), `${JSON.stringify(plan(), null, 1)}\n`);
    }
    await holdBlockedTasks(pc, { machine: "PC" });
    await Bun.sleep(20); // a later timestamp on the Mac
    await holdBlockedTasks(mac, { machine: "Mac" });
    const file = join(".fleet-decisions", `${D1}.json`);
    const pcText = readFileSync(join(pc, file), "utf8");
    expect(readFileSync(join(mac, file), "utf8")).not.toBe(pcText);

    expect(commitDecisions(pc).committed).toBe(true);
    git(pc, "push", "-q", "origin", "main");
    expect(commitDecisions(mac).committed).toBe(true);
    const r = pushDecisions(mac);
    expect(r.line).toBe("not pushed: nothing to push");
    // The Mac follows origin: its branch is origin's, with the PC's file, and nothing is left to commit.
    expect(git(mac, "rev-parse", "HEAD")).toBe(git(pc, "rev-parse", "HEAD"));
    expect(readFileSync(join(mac, file), "utf8")).toBe(pcText);
    expect(git(mac, "status", "--porcelain", "--", ".fleet-decisions")).toBe(
      "",
    );
    // Origin keeps the PC's file as it was: the Mac's same answer carried nothing.
    git(pc, "pull", "-q", "--ff-only");
    expect(readFileSync(join(pc, file), "utf8")).toBe(pcText);
  });
});
