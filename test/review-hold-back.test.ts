// Who answered a decision on a Task decides whether it waits for the owner (task P30.SS1.SH1.T123): only the owner's
// own answer holds it back; a level below holds nothing back and is named.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitStartCount } from "../src/git-run.ts";
import type { Hold, Plan, PlanItem } from "../src/plan-store.ts";
import { branchTips, ownerWait, stackedOn } from "../src/review-hold-back.ts";

const root = mkdtempSync(join(tmpdir(), "fc-hold-back-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const AUTO = "approved by the standing order";

const task: PlanItem = {
  id: "P1.SS1.SH1.T1",
  level: "task",
  parent: "P1.SS1.SH1",
  title: "Build the screen",
  status: "review",
  desc: "",
};

type Answer = NonNullable<Hold["answer"]>;

function decision(
  id: string,
  answer: Partial<Answer> = {},
  hold: Partial<Hold> = {},
): PlanItem {
  return {
    ...task,
    id,
    title: "Which colour?",
    status: "done",
    hold: {
      origin: task.id,
      prompt: "Which colour?",
      options: ["Blue", "Green"],
      reasons: "",
      state: "answered",
      answer: {
        option: "Blue",
        words: "blue",
        at: "2026-01-01T00:00:00Z",
        ...answer,
      },
      ...hold,
    },
  };
}

function why(decisions: PlanItem[], t: PlanItem = task): string | undefined {
  const plan: Plan = {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [t, ...decisions],
  };
  return ownerWait({
    root,
    plan,
    task: t,
    bases: [],
    isAutomatic: (words) => words === AUTO,
  });
}

const OWNER = "the owner answered a decision on it";

describe("ownerWait goes by who answered", () => {
  test("the First Mate's answer holds nothing back", () => {
    expect(why([decision("D1", { by: "first-mate" })])).toBeUndefined();
  });

  test("the owner's answer holds the Task back", () => {
    expect(why([decision("D1", { by: "fleet-admiral" })])).toBe(OWNER);
  });

  test("an answer from before `by` was recorded is the owner's", () => {
    expect(why([decision("D1")])).toBe(OWNER);
  });

  test("an automatic approval holds nothing back", () => {
    expect(why([decision("D1", { words: AUTO })])).toBeUndefined();
  });

  test("the owner's words recorded by the First Mate are the owner's", () => {
    expect(why([decision("D1", { by: "first-mate", quoted: true })])).toBe(
      OWNER,
    );
  });

  test("a proof window's answer is no level's, so it still holds back", () => {
    expect(why([decision("D1", { by: "proof" })])).toBeDefined();
  });

  test("the owner's answer counts beside the First Mate's", () => {
    expect(
      why([
        decision("D1", { by: "first-mate" }),
        decision("D2", { by: "fleet-admiral" }),
      ]),
    ).toBe(OWNER);
  });

  test("a question only the owner answers is not settled by another", () => {
    expect(
      why([decision("D1", { by: "first-mate" }, { category: "money" })]),
    ).toBeDefined();
  });

  test("a copy of the owner's answer is the owner's", () => {
    const other = decision(
      "D0",
      { by: "fleet-admiral" },
      { origin: "P1.SS1.SH1.T9" },
    );
    const copy = decision("D1", { by: "first-mate" }, { copyOf: "D0" });
    expect(why([other, copy])).toBe(OWNER);
  });

  test("a copy of the First Mate's answer holds nothing back", () => {
    const other = decision(
      "D0",
      { by: "first-mate" },
      { origin: "P1.SS1.SH1.T9" },
    );
    const copy = decision("D1", { by: "first-mate" }, { copyOf: "D0" });
    expect(why([other, copy])).toBeUndefined();
  });

  test("a copy whose original is not here holds back", () => {
    expect(
      why([decision("D1", { by: "first-mate" }, { copyOf: "D0" })]),
    ).toBeDefined();
  });

  test("another reason names the level that answered, not the owner", () => {
    const t = { ...task, desc: "Never merge into main." };
    expect(why([decision("D1", { by: "first-mate" })], t)).toBe(
      "it never lands on main; the First Mate answered a decision on it",
    );
    expect(
      why([decision("D1", { by: "first-mate" }, { with: "captain" })], t),
    ).toBe("it never lands on main; the Captain answered a decision on it");
  });
});

// The Task another Task's work rides on (task P30.SS1.SH1.T90): the branches are listed once, not asked for one
// by one, and the answer is the one the old way gave.

const repo = mkdtempSync(join(tmpdir(), "fc-stacked-"));
afterAll(() => rmSync(repo, { recursive: true, force: true }));

function g(...args: string[]): string {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A new commit on `from`, on no branch. */
function commit(from: string, message: string): string {
  return g("commit-tree", `${from}^{tree}`, "-p", from, "-m", message);
}

const T = (n: number) => `P1.SS1.SH1.T${n}`;
const local = (id: string, sha: string) =>
  g("update-ref", `refs/heads/fleet/cmd/${id}`, sha);
const remote = (id: string, sha: string) =>
  g("update-ref", `refs/remotes/origin/fleet/cmd/${id}`, sha);

g("init", "-q", "-b", "main");
g("config", "user.name", "Test");
g("config", "user.email", "test@example.invalid");
writeFileSync(join(repo, "README.md"), "x\n");
g("add", "README.md");
g("commit", "-q", "-m", "start");
const start = g("rev-parse", "HEAD");
// Two base tips: main here and on origin, each ahead of the start in its own way.
const main = commit(start, "main moved");
const originMain = commit(start, "origin moved");
const bases = [main, originMain];

// T1's branch rides on a chain of work: T2 (local only), T3 (origin only), T4 (both, differing), T1.TG1 (its own
// part). T5's tip is in one base already. T6 has no branch. T7's branch is apart.
const t2 = commit(start, "two");
const t3 = commit(t2, "three");
const t4 = commit(t3, "four");
const t4Origin = commit(start, "four, as origin has it");
const own = commit(t4, "a part");
local(T(2), t2);
remote(T(3), t3);
local(T(4), t4);
remote(T(4), t4Origin);
local(`${T(1)}.TG1`, own);
local(T(5), originMain);
local(T(7), commit(start, "apart"));
local(T(1), commit(own, "one"));
remote(T(1), commit(originMain, "one, as origin has it"));
// T8 sits on T7 and names T2 in a commit message: the message is read first.
local(T(8), commit(g("rev-parse", `fleet/cmd/${T(7)}`), `after ${T(3)}`));
// T9 has only the start, which both bases hold.
local(T(9), commit(main, "nine"));

const item = (id: string, status: PlanItem["status"] = "doing"): PlanItem => ({
  ...task,
  id,
  status,
});

function planOfIds(ids: string[], done: string[] = []): Plan {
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
    items: ids.map((id) => item(id, done.includes(id) ? "done" : "doing")),
  };
}

// The made-up repo never changes, so each question the old way asks is put to git once.
const answers = new Map<string, unknown>();
function once<R>(key: string, ask: () => R): R {
  if (!answers.has(key)) answers.set(key, ask());
  return answers.get(key) as R;
}
const oldTips = (id: string) => once(`tips ${id}`, () => branchTips(repo, id));
const isAncestor = (a: string, b: string) =>
  once(
    `anc ${a} ${b}`,
    () =>
      spawnSync("git", ["merge-base", "--is-ancestor", a, b], { cwd: repo })
        .status === 0,
  );

/** The way it was done before, one question to git for each branch. */
function oldWay(plan: Plan, t: PlanItem, from: string[]): string | undefined {
  if (from.length === 0) return undefined;
  const tips = oldTips(t.id);
  if (tips.length === 0) return undefined;
  const open = plan.items
    .filter(
      (i) =>
        i.status !== "done" &&
        i.id !== t.id &&
        !i.id.startsWith(`${t.id}.`) &&
        !t.id.startsWith(`${i.id}.`),
    )
    .map((i) => i.id);
  const args = ["log", "--format=%B", ...tips, ...from.map((b) => `^${b}`)];
  const log = once(args.join(" "), () =>
    spawnSync("git", args, { cwd: repo, encoding: "utf8" }),
  );
  if (log.status === 0)
    for (const m of log.stdout.matchAll(/\b[A-Z]+\d+(?:\.[A-Z]+\d+)+\b/g))
      if (open.includes(m[0])) return m[0];
  for (const id of open)
    for (const other of oldTips(id)) {
      if (from.some((b) => isAncestor(other, b))) continue;
      if (tips.some((tip) => isAncestor(other, tip))) return id;
    }
  return undefined;
}

const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(T).concat(`${T(1)}.TG1`);

describe("stackedOn", () => {
  test("names the same Task as the old way, whichever order the Tasks stand in and whatever is done", () => {
    const named = new Set<string | undefined>();
    for (const ids of [ALL, [...ALL].reverse()])
      for (const done of [[], [T(2), T(3)], [T(2), T(3), T(4)]])
        for (const from of [bases, [main], [originMain], ["no-such-commit"]])
          for (const id of ALL) {
            const plan = planOfIds(ids, done);
            const t = item(id);
            const want = oldWay(plan, t, from);
            expect([id, done, from, stackedOn(repo, plan, t, from)]).toEqual([
              id,
              done,
              from,
              want,
            ]);
            named.add(want);
          }
    // The comparison covered real findings, not only silence.
    expect(named.size).toBeGreaterThan(4);
    expect(stackedOn(repo, planOfIds(ALL), item(T(1)), bases)).toBe(T(2));
    expect(stackedOn(repo, planOfIds(ALL), item(T(6)), bases)).toBeUndefined();
  }, 600_000);

  test("starts git the same number of times however many Tasks are open", () => {
    const starts = (ids: string[]) => {
      const before = gitStartCount();
      expect(
        stackedOn(repo, planOfIds(ids), item(T(7)), bases),
      ).toBeUndefined();
      return gitStartCount() - before;
    };
    const many = Array.from({ length: 40 }, (_, i) => T(100 + i));
    expect(starts([T(7)])).toBe(3);
    expect(starts([...ALL, ...many])).toBe(3);
  });
});
