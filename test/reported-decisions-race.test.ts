// One keyed needs-decision report holds one decision, and `fleetctl hold close --as-copy-of` closes a duplicate
// (task P10.SS1.SH1.T160). On 19 Dec two reports sent back to back, with a hold sync running beside them, were each
// held twice: the sync read the plan, saw no hold, and made one after the report's own hold had already been made.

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
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { answerHold, openHolds } from "../src/hold.ts";
import { appendEvent } from "../src/ledger.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";
import { holdReportedDecisions } from "../src/reported-decisions.ts";
import { report } from "../src/report.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-rep-race-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");
const T1 = "P1.SS1.SH1.T1";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function plan(): Plan {
  const lvl = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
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
      {
        id: T1,
        level: "task" as const,
        parent: "P1.SS1.SH1",
        title: `Task ${T1}`,
        status: "doing" as const,
        desc: "",
        ref: 1,
        after: [],
        priority: "normal" as const,
      },
    ],
  };
}

let n = 0;
function repo(): { root: string; berth: string } {
  const root = join(base, `r${n++}`);
  mkdirSync(root, { recursive: true });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  writeFileSync(join(root, "README.md"), "x\n");
  git(root, "add", "README.md");
  git(root, "commit", "-q", "-m", "start");
  commission(root, { fleetHome });
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(root), `${JSON.stringify(plan(), null, 1)}\n`);
  const berth = join(root, ".fleet", "spacedock", `cmd-${T1}`);
  git(root, "worktree", "add", "-q", "-b", `fleet/cmd/${T1}`, berth);
  return { root, berth };
}

const OPTIONS = [
  { text: "Files", recommended: true, reason: "Simplest" },
  { text: "Database", recommended: false, reason: "Queryable" },
];

const ask = (berth: string, key: string) =>
  report(
    {
      state: "needs-decision",
      line: `Which way? (${key})`,
      key,
      options: OPTIONS,
      multi: false,
    },
    { cwd: berth, push: false, transcripts: null, mirrorDir: null },
  );

const holdsOf = (root: string) =>
  (readPlan(root)?.items ?? []).filter((i) => i.hold !== undefined);

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("one report holds one decision", () => {
  test("two back-to-back keyed reports with a concurrent hold sync hold exactly two", async () => {
    const { root, berth } = repo();
    const sync = () => holdReportedDecisions(root, { mirrorDir: null });
    // Sync passes start before, between and after the two reports, all in flight together.
    await Promise.all([
      sync(),
      ask(berth, "site-sections"),
      sync(),
      ask(berth, "site-cta"),
      sync(),
      sync(),
    ]);
    await sync();
    const holds = holdsOf(root);
    expect(holds.map((i) => i.hold?.source).sort()).toEqual([
      `report:cmd-${T1}#site-cta`,
      `report:cmd-${T1}#site-sections`,
    ]);
    expect(openHolds(root)).toHaveLength(2);
  });

  test("a hold made the moment the sync read the plan is not made twice", async () => {
    const { root, berth } = repo();
    // The report's own hold lands after the sync read its (empty) plan: written straight to the ledger first.
    await appendEvent(
      root,
      {
        kind: "ship.report",
        actor: `cmd-${T1}`,
        data: {
          state: "needs-decision",
          line: "Which way? (k)",
          key: "k",
          options: OPTIONS,
          multi: false,
          status: "open",
        },
      },
      { mirrorDir: null },
    );
    const [a, b] = await Promise.all([
      holdReportedDecisions(root, { mirrorDir: null }),
      holdReportedDecisions(root, { mirrorDir: null }),
    ]);
    expect([...a.held, ...b.held]).toHaveLength(1);
    expect(holdsOf(root)).toHaveLength(1);
    void berth;
  });
});

describe("separate processes", () => {
  test("hold syncs running side by side in other processes hold each report once", async () => {
    const { root } = repo();
    for (const key of ["site-sections", "site-cta"])
      await appendEvent(
        root,
        {
          kind: "ship.report",
          actor: `cmd-${T1}`,
          data: {
            state: "needs-decision",
            line: `Which way? (${key})`,
            key,
            options: OPTIONS,
            multi: false,
            status: "open",
          },
        },
        { mirrorDir: null },
      );
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const kids = Array.from({ length: 6 }, () =>
      Bun.spawn([process.execPath, cli, "hold", "sync", "--root", root], {
        env: { ...process.env },
        stdout: "pipe",
        stderr: "pipe",
      }),
    );
    await Promise.all(kids.map((k) => k.exited));
    expect(
      holdsOf(root)
        .map((i) => i.hold?.source)
        .sort(),
    ).toEqual([`report:cmd-${T1}#site-cta`, `report:cmd-${T1}#site-sections`]);
  });
});

// Task P10.SS1.SH1.T175: the containers' docs questions (P3.SS1.SH1.T2.D16, D17) have no answered copy to name, so
// close gets a path of its own: not needed, answered by the First Mate in its own words, nothing chosen.
describe("fleetctl hold close --not-needed", () => {
  test("closes a decision that has no copy, choosing nothing", async () => {
    const { root } = repo();
    const { holdTask } = await import("../src/hold.ts");
    const a = await holdTask(
      root,
      {
        origin: T1,
        prompt: "The manuals changed: publish the docs update?",
        options: OPTIONS,
        reasons: "r",
        noAuto: true,
      },
      { mirrorDir: null } as never,
    );
    const r = await run(
      "hold",
      "close",
      a.id,
      "--not-needed",
      "no publish from a container",
      "--root",
      root,
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`closed ${a.id} as not needed`);
    expect(openHolds(root)).toEqual([]);
    const h = readPlan(root)?.items.find((i) => i.id === a.id)?.hold;
    expect(h?.answer).toMatchObject({
      option: "custom",
      chosen: [],
      by: "first-mate",
      words: "closed as not needed: no publish from a container",
    });
  });

  test("takes one of --as-copy-of or --not-needed, not both or neither", async () => {
    const { root } = repo();
    const neither = await run("hold", "close", "X.D1", "--root", root);
    expect(neither.code).toBe(1);
    expect(neither.err).toContain("--not-needed");
    const both = await run(
      "hold",
      "close",
      "X.D1",
      "--as-copy-of",
      "X.D2",
      "--not-needed",
      "why",
      "--root",
      root,
    );
    expect(both.code).toBe(1);
  });
});

describe("fleetctl hold close --as-copy-of", () => {
  test("closes a duplicate and copies the answer when it arrives", async () => {
    const { root } = repo();
    // Two decisions on one Task with the same question, as the race left them.
    const { holdTask } = await import("../src/hold.ts");
    const mk = () =>
      holdTask(
        root,
        {
          origin: T1,
          prompt: "Which way? (dup)",
          options: OPTIONS,
          reasons: "r",
          noAuto: true,
        },
        { mirrorDir: null } as never,
      );
    const a = await mk();
    const b = await mk();
    expect(openHolds(root)).toHaveLength(2);
    const r = await run(
      "hold",
      "close",
      b.id,
      "--as-copy-of",
      a.id,
      "--root",
      root,
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("when it arrives");
    expect(openHolds(root).map((h) => h.id)).toEqual([a.id]);
    await answerHold(root, { id: a.id, option: "Database", words: "Database" });
    const dup = readPlan(root)?.items.find((i) => i.id === b.id);
    expect(dup?.hold?.copyOf).toBe(a.id);
    expect(dup?.hold?.answer?.option).toBe("Database");
    expect(dup?.hold?.answer?.words).toBe("Database");
  });

  test("copies an answer that is already there", async () => {
    const { root } = repo();
    const { holdTask } = await import("../src/hold.ts");
    const mk = () =>
      holdTask(
        root,
        {
          origin: T1,
          prompt: "Q?",
          options: OPTIONS,
          reasons: "r",
          noAuto: true,
        },
        { mirrorDir: null } as never,
      );
    const a = await mk();
    const b = await mk();
    await answerHold(root, {
      id: a.id,
      option: "Files",
      words: "Files please",
    });
    const r = await run(
      "hold",
      "close",
      b.id,
      "--as-copy-of",
      a.id,
      "--root",
      root,
    );
    expect(r.code).toBe(0);
    const dup = readPlan(root)?.items.find((i) => i.id === b.id);
    expect(dup?.hold?.answer).toMatchObject({
      option: "Files",
      words: "Files please",
    });
  });

  test("refuses itself, an unknown id, and a berth", async () => {
    const { root, berth } = repo();
    const self = await run(
      "hold",
      "close",
      "X.D1",
      "--as-copy-of",
      "X.D1",
      "--root",
      root,
    );
    expect(self.code).toBe(1);
    const none = await run(
      "hold",
      "close",
      "X.D1",
      "--as-copy-of",
      "X.D2",
      "--root",
      root,
    );
    expect(none.code).toBe(1);
    const inBerth = await run(
      "hold",
      "close",
      "X.D1",
      "--as-copy-of",
      "X.D2",
      "--root",
      berth,
    );
    expect(inBerth.code).toBe(1);
  });
});
