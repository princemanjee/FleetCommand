// Task P10.SS1.SH1.T121: a worker's needs-decision report reaches the Decisions page. On 18 Dec twelve
// `fleetctl report needs-decision` lines with options and keys (PRMLLMLibrary, P1.SS1.SH1.T13) went into the
// ledger and nowhere else: `hold sync` wrote 0 files, `hold list` said no open holds, so the page showed none.
// Each such report is now a hold on the worker's Task with its file in `.fleet-decisions/`, made when the report
// is made and, for reports already in a ledger, by `hold sync`; one already held (by hand too) is not held again;
// and the report and its decision close together. A throwaway repository with a berth stands in for the fleet.
import {
  afterAll,
  describe,
  expect,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { autoApproveSkip, DECISIONS_DIR } from "../src/decision-files.ts";
import { fallbackOptions } from "../src/decision-options.ts";
import { answerHold, holdTask, openHolds } from "../src/hold.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";
import { report } from "../src/report.ts";
import { holdReportedDecisions } from "../src/reported-decisions.ts";
import { openItems } from "../src/status.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-reported-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");

const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";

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
  const task = (id: string, ref: number, status: "doing" | "done") => ({
    id,
    level: "task" as const,
    parent: "P1.SS1.SH1",
    title: `Task ${id}`,
    status,
    desc: "",
    ref,
    after: [],
    priority: "normal" as const,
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
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl("P1.SS1.SH1", "sprint", "P1.SS1"),
      task(T1, 1, "doing"),
      task(T2, 2, "done"),
    ],
  };
}

let n = 0;
/** A commissioned repository with the plan and a berth for T1, as the dispatcher makes one. */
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

/** A needs-decision report as the worker's `fleetctl report` sends it. */
const ask = (
  berth: string,
  key: string,
  line = `Files or a database? (${key})`,
) =>
  report(
    { state: "needs-decision", line, key, options: OPTIONS, multi: false },
    { cwd: berth, push: false, transcripts: null, mirrorDir: null },
  );

/** A report written straight into the ledger, as one from before the fix sits there. */
const inLedger = (root: string, task: string, key: string, line: string) =>
  appendEvent(
    root,
    {
      kind: "ship.report",
      actor: `cmd-${task}`,
      data: {
        state: "needs-decision",
        line,
        key,
        options: OPTIONS,
        multi: false,
        status: "open",
      },
    },
    { mirrorDir: null },
  );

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

const reportsOf = (root: string) =>
  readLedger(ledgerPath(root)).records.filter(
    (r) => r.kind === "ship.report" && r.actor === `cmd-${T1}`,
  );

describe("a needs-decision report is a decision on the page", () => {
  test("a pass over reports already held reads the plan the same number of times however many there are", async () => {
    const planReads = async (count: number) => {
      const { root } = repo();
      for (let i = 1; i <= count; i++)
        await inLedger(root, T1, `k${i}`, `Question ${i}?`);
      expect((await holdReportedDecisions(root)).held).toHaveLength(count);
      const reads = spyOn(fs, "readFileSync");
      try {
        const again = await holdReportedDecisions(root);
        expect(again).toEqual({ held: [], closed: [], resolved: [] });
        return reads.mock.calls.filter((c) => c[0] === planPath(root)).length;
      } finally {
        reads.mockRestore();
      }
    };
    expect(await planReads(5)).toBe(await planReads(1));
  });

  test("the report holds it at once, with its file, and hold list shows it", async () => {
    const { root, berth } = repo();
    const r = await ask(berth, "store");
    expect(r.held).toEqual([`${T1}.D1`]);
    const holds = openHolds(root);
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({
      id: `${T1}.D1`,
      prompt: "Files or a database? (store)",
      gates: { id: T1 },
    });
    const file = join(root, DECISIONS_DIR, `${T1}.D1.json`);
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      origin: T1,
      state: "open",
      source: `report:cmd-${T1}#store`,
      options: OPTIONS,
    });
    const list = await run("hold", "list", "--root", root);
    expect(list.out).toContain(`${T1}.D1`);
  });

  test("hold sync holds reports already in the ledger, once, and never one held by hand", async () => {
    const { root } = repo();
    for (let i = 1; i <= 3; i++)
      await inLedger(
        root,
        T1,
        `rule-c${i}`,
        `Rule conflict C${i}: which wins?`,
      );
    // The First Mate held C3 by hand, with the report's line as the question.
    await holdTask(root, {
      origin: T1,
      prompt: "Rule conflict C3: which wins?",
      options: OPTIONS,
      reasons: "Simplest",
    });
    // A report on a done Task or on a Task not in this plan has nothing to gate.
    await inLedger(root, T2, "late", "Too late?");
    await inLedger(root, "P9.SS9.SH9.T9", "elsewhere", "Not here?");
    const first = await run("hold", "sync", "--root", root);
    expect(first.code).toBe(0);
    expect(first.out).toContain("synced: 2 files written");
    expect(first.out).toContain(
      `held from workers' reports: 2 (${T1}.D2, ${T1}.D3)`,
    );
    const prompts = openHolds(root)
      .map((h) => h.prompt)
      .sort();
    expect(prompts).toEqual([
      "Rule conflict C1: which wins?",
      "Rule conflict C2: which wins?",
      "Rule conflict C3: which wins?",
    ]);
    for (const id of [`${T1}.D2`, `${T1}.D3`])
      expect(existsSync(join(root, DECISIONS_DIR, `${id}.json`))).toBe(true);
    const again = await run("hold", "sync", "--root", root);
    expect(again.out).toContain("synced: 0 files written");
    expect(openHolds(root)).toHaveLength(3);
  });

  test("an answer on the page resolves the report; the worker's resolved report closes the decision", async () => {
    const { root, berth } = repo();
    await ask(berth, "store");
    await ask(berth, "cache", "Cache or no cache?");
    expect(openItems(reportsOf(root)).map((i) => i.key)).toEqual([
      "store",
      "cache",
    ]);
    // The owner answers the first on the page: its report closes with it.
    await answerHold(root, { id: `${T1}.D1`, option: "2", words: "Database" });
    expect(openItems(reportsOf(root)).map((i) => i.key)).toEqual(["cache"]);
    const closing = reportsOf(root).at(-1);
    expect(closing?.data).toMatchObject({
      state: "resolved",
      key: "store",
      line: "answered on the Decisions page: Database",
    });
    // The worker settles the second itself: the decision leaves the page.
    const r = await report(
      { state: "resolved", line: "found the answer in the ADR", key: "cache" },
      { cwd: berth, push: false, transcripts: null, mirrorDir: null },
    );
    expect(r.closed).toEqual([`${T1}.D2`]);
    expect(openHolds(root)).toHaveLength(0);
    const d2 = (readPlan(root) as Plan).items.find((i) => i.id === `${T1}.D2`);
    expect(d2?.hold?.answer?.words).toContain("found the answer in the ADR");
    expect(openItems(reportsOf(root))).toHaveLength(0);
    // Nothing is held or resolved twice.
    const sync = await run("hold", "sync", "--root", root);
    expect(sync.out).toContain("synced: 0 files written");
    expect(
      reportsOf(root).filter((x) => x.data?.state === "resolved"),
    ).toHaveLength(2);
  });

  test("a key asked again after it closed is a new decision", async () => {
    const { root, berth } = repo();
    await ask(berth, "store");
    await answerHold(root, { id: `${T1}.D1`, option: "1", words: "Files" });
    const r = await ask(berth, "store", "Files: JSON or YAML?");
    expect(r.held).toEqual([`${T1}.D2`]);
    expect(openHolds(root).map((h) => h.prompt)).toEqual([
      "Files: JSON or YAML?",
    ]);
  });

  test("a report with only the fallback options is approved by the same rule as fleetctl hold", () => {
    const hold = {
      options: fallbackOptions("task"),
      prompt: "Blocked on the build",
    };
    expect(autoApproveSkip(hold)).toBeUndefined();
    expect(
      autoApproveSkip({ ...hold, source: `report:cmd-${T1}#build` }),
    ).toBeUndefined();
    expect(autoApproveSkip({ ...hold, source: "docs/adr/1.md#status" })).toBe(
      "a document records it as the owner's",
    );
  });
});
