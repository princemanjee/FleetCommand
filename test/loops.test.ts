// Loops (task P19.SS1.SH1.T1): the schedule, the `[[loops]]` charter entries, `fleetctl loop`, and the
// watcher's pass. Everything runs in a throwaway fleet home and temporary repositories; no worker starts.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CharterError, parseCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { runLoopCommand } from "../src/loop-cli.ts";
import { isDue, parseSchedule, ScheduleError } from "../src/loop-schedule.ts";
import {
  LOOP_HELD_KIND,
  LOOP_RUN_KIND,
  type LoopPassDeps,
  loopPass,
  runOutcome,
  settleQuietRuns,
} from "../src/loops.ts";
import { requirePlan } from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";
import { reportedDecisions } from "../src/reported-decisions.ts";
import { wakeFromRecord } from "../src/wake-queue.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-loops-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

let n = 0;
function registeredRepo(): string {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  const git = (...a: string[]) =>
    spawnSync("git", a, { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@x.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  commission(repo);
  return repo;
}

async function loopCmd(
  args: string[],
  repo: string,
  role: string | undefined = undefined,
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runLoopCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd: repo,
    callerRole: async () => role,
  });
  return { code, out, err };
}

describe("schedule", () => {
  test("every N minutes, hours, days and cron lines parse; nonsense is refused", () => {
    expect(parseSchedule("every minute")).toEqual({
      kind: "every",
      ms: 60_000,
    });
    expect(parseSchedule("every 5 minutes")).toEqual({
      kind: "every",
      ms: 300_000,
    });
    expect(parseSchedule("@every 2h")).toEqual({
      kind: "every",
      ms: 7_200_000,
    });
    expect(parseSchedule("*/15 9-17 * * 1-5").kind).toBe("cron");
    for (const bad of [
      "",
      "sometimes",
      "every 0 minutes",
      "61 * * * *",
      "every 3 weeks",
    ])
      expect(() => parseSchedule(bad)).toThrow(ScheduleError);
  });

  test("an interval loop is due at once, then one interval after its last run", () => {
    const s = parseSchedule("every minute");
    const t = Date.parse("2026-12-18T10:00:30Z");
    expect(isDue(s, undefined, t)).toBe(true);
    expect(isDue(s, t, t + 59_000)).toBe(false);
    expect(isDue(s, t, t + 60_000)).toBe(true);
  });

  test("a cron loop is due once after a matching minute, never for each missed one", () => {
    const s = parseSchedule("0 * * * *");
    const ran = Date.parse("2026-12-18T10:00:10Z");
    expect(isDue(s, ran, Date.parse("2026-12-18T10:59:00Z"))).toBe(false);
    expect(isDue(s, ran, Date.parse("2026-12-18T11:00:05Z"))).toBe(true);
  });
});

describe("the charter", () => {
  test("[[loops]] entries are read; a bad schedule, class or budget names its key", () => {
    const ok = parseCharter(
      `schema_version = 1\n[[loops]]\nid = "a"\nschedule = "every minute"\ntask = "look"\nship_class = "claude-code"\nmodel = "sonnet"\nbudget_usd = 2.5\n`,
    );
    expect(ok.loops).toEqual([
      {
        id: "a",
        schedule: "every minute",
        task: "look",
        ship_class: "claude-code",
        model: "sonnet",
        budget_usd: 2.5,
      },
    ]);
    let problems: string[] = [];
    try {
      parseCharter(
        `schema_version = 1\n[[loops]]\nid = "a"\nschedule = "never"\ntask = "t"\nship_class = "x"\nbudget_usd = -1\n[[loops]]\nid = "a"\nschedule = "every minute"\ntask = "t"\n`,
      );
    } catch (e) {
      problems = (e as CharterError).problems;
    }
    const all = problems.join("\n");
    expect(all).toContain("loops[0].schedule");
    expect(all).toContain("loops[0].ship_class");
    expect(all).toContain("loops[0].budget_usd");
    expect(all).toContain("loops[1].id");
  });

  test("a charter with no loops has none", () => {
    expect(parseCharter("schema_version = 1\n").loops).toEqual([]);
  });
});

describe("fleetctl loop", () => {
  test("the owner adds, lists and removes a loop", async () => {
    const repo = registeredRepo();
    const add = await loopCmd(
      [
        "add",
        "every 5 minutes",
        "Check the build",
        "--id",
        "build",
        "--budget",
        "3",
        "--model",
        "haiku",
      ],
      repo,
    );
    expect(add.err).toEqual([]);
    expect(add.code).toBe(0);
    const list = await loopCmd(["list"], repo);
    expect(list.out.join("\n")).toContain("build  every 5 minutes");
    expect(list.out.join("\n")).toContain("$3/day");
    expect(readFileSync(join(repo, ".fleet", "ops.toml"), "utf8")).toContain(
      "[[loops]]",
    );
    expect(
      (await loopCmd(["add", "every minute", "dup", "--id", "build"], repo))
        .code,
    ).toBe(1);
    expect(
      (await loopCmd(["add", "whenever", "x"], repo)).err.join(""),
    ).toContain("schedule");
    expect((await loopCmd(["rm", "build"], repo)).code).toBe(0);
    expect((await loopCmd(["list"], repo)).out).toEqual(["no loops"]);
    expect((await loopCmd(["rm", "build"], repo)).code).toBe(1);
  });

  test("a Commander's attempt to add or remove a loop is refused and changes nothing", async () => {
    const repo = registeredRepo();
    const before = readFileSync(join(repo, ".fleet", "ops.toml"), "utf8");
    for (const role of ["commander", "fighter", "captain"]) {
      const r = await loopCmd(
        ["add", "every minute", "spend money"],
        repo,
        role,
      );
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toContain(
        "only the owner or the supervisor adds loops",
      );
    }
    expect((await loopCmd(["rm", "x"], repo, "commander")).code).toBe(1);
    expect(readFileSync(join(repo, ".fleet", "ops.toml"), "utf8")).toBe(before);
    // The First Mate's terminal carries no agent role, so it may add on the owner's order.
    expect(
      (await loopCmd(["add", "every minute", "ok"], repo, "first-mate")).code,
    ).toBe(0);
  });

  test("from an agent's isolated copy it is refused", async () => {
    const repo = registeredRepo();
    const berth = join(repo, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T1");
    spawnSync("git", ["worktree", "add", "-q", "-b", "b1", berth], {
      cwd: repo,
    });
    const r = await loopCmd(["add", "every minute", "x"], berth);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("isolated copy");
  });
});

describe("the watcher's pass", () => {
  function deps(over: Partial<LoopPassDeps> & { clock: { t: number } }) {
    const started: string[] = [];
    const d: LoopPassDeps = {
      now: () => over.clock.t,
      spent: over.spent ?? (async () => 0),
      dispatch: async (_root, task) => {
        started.push(task);
      },
    };
    return { d, started };
  }

  test("a loop set to every minute dispatches on schedule and records loop.run", async () => {
    const repo = registeredRepo();
    await loopCmd(
      ["add", "every minute", "Check the queue", "--id", "q"],
      repo,
    );
    const clock = { t: Date.parse("2026-12-18T10:00:00Z") };
    const { d, started } = deps({ clock });
    expect((await loopPass(repo, d)).ran).toEqual(["q"]);
    expect((await loopPass(repo, d)).ran).toEqual([]); // same minute
    clock.t += 60_000;
    expect((await loopPass(repo, d)).ran).toEqual(["q"]);
    expect(started).toHaveLength(2);
    const runs = readLedger(ledgerPath(repo)).records.filter(
      (r) => r.kind === LOOP_RUN_KIND,
    );
    expect(runs.map((r) => r.data?.loop)).toEqual(["q", "q"]);
    // Each run is a Task in the standing Loops Ship, holding the template and the reporting rule.
    const plan = requirePlan(repo);
    const ship = plan.items.find(
      (i) => i.level === "sprint" && i.title === "Loops",
    );
    const task = plan.items.find((i) => i.id === started[0]);
    expect(task?.parent).toBe(ship?.id as string);
    expect(task?.desc).toContain("Check the queue");
    expect(task?.desc).toContain("quiet:");
  });

  test("a loop over its budget is held, once, and nothing starts", async () => {
    const repo = registeredRepo();
    await loopCmd(
      ["add", "every minute", "Costly", "--id", "c", "--budget", "1"],
      repo,
    );
    const clock = { t: Date.parse("2026-12-18T10:00:00Z") };
    let spent = 0;
    const { d, started } = deps({ clock, spent: async () => spent });
    expect((await loopPass(repo, d)).ran).toEqual(["c"]); // first run, nothing spent yet
    spent = 1.2;
    clock.t += 60_000;
    expect((await loopPass(repo, d)).held).toEqual(["c"]);
    clock.t += 60_000;
    expect((await loopPass(repo, d)).held).toEqual(["c"]);
    expect(started).toHaveLength(1);
    const held = readLedger(ledgerPath(repo)).records.filter(
      (r) => r.kind === LOOP_HELD_KIND,
    );
    expect(held).toHaveLength(1);
    expect(held[0]?.data).toMatchObject({
      loop: "c",
      reason: "budget",
      budget_usd: 1,
    });
    // Once the spend falls out of the window the loop runs again.
    spent = 0;
    clock.t += 60_000;
    expect((await loopPass(repo, d)).ran).toEqual(["c"]);
  });

  test("a dispatch that fails is recorded and does not stop the other loops", async () => {
    const repo = registeredRepo();
    await loopCmd(["add", "every minute", "A", "--id", "a"], repo);
    await loopCmd(["add", "every minute", "B", "--id", "b"], repo);
    const started: string[] = [];
    const r = await loopPass(repo, {
      now: () => Date.parse("2026-12-18T10:00:00Z"),
      spent: async () => 0,
      dispatch: async (_root, task, def) => {
        if (def.id === "a") throw new Error("no core");
        started.push(task);
      },
    });
    expect(r.failed).toEqual(["a"]);
    expect(r.ran).toEqual(["b"]);
  });

  async function report(
    repo: string,
    task: string,
    data: Record<string, unknown>,
  ) {
    await appendEvent(repo, { kind: REPORT_KIND, actor: `cmd-${task}`, data });
  }

  test("a quiet run adds nothing to the Decisions page and wakes no one; a finding does", async () => {
    const repo = registeredRepo();
    await loopCmd(["add", "every minute", "Look", "--id", "l"], repo);
    const clock = { t: Date.parse("2026-12-18T10:00:00Z") };
    const { d, started } = deps({ clock });
    await loopPass(repo, d);
    clock.t += 60_000;
    await loopPass(repo, d);
    const [quiet, finding] = started as [string, string];

    await report(repo, quiet, { state: "done", line: "quiet: queue empty" });
    let records = readLedger(ledgerPath(repo)).records;
    expect(runOutcome(records, quiet)).toBe("quiet");
    expect(reportedDecisions(records)).toEqual([]);
    const quietRecord = records.find((r) => r.kind === REPORT_KIND);
    expect(wakeFromRecord("x", quietRecord as never)).toBeUndefined();
    const logs: string[] = [];
    expect(
      await settleQuietRuns(repo, { log: (l) => logs.push(l) }),
      logs.join(),
    ).toEqual([quiet]);
    expect(requirePlan(repo).items.find((i) => i.id === quiet)?.status).toBe(
      "done",
    );

    await report(repo, finding, {
      state: "needs-decision",
      line: "The queue has 40 stuck jobs",
      key: "stuck",
      options: [
        { text: "Clear them", reason: "frees the queue", recommended: true },
        {
          text: "Leave them",
          reason: "keeps the evidence",
          recommended: false,
        },
      ],
    });
    await report(repo, finding, {
      state: "done",
      line: "found: 40 stuck jobs",
    });
    records = readLedger(ledgerPath(repo)).records;
    expect(runOutcome(records, finding)).toBe("finding");
    const decisions = reportedDecisions(records);
    expect(decisions.map((x) => x.task)).toEqual([finding]);
    expect(await settleQuietRuns(repo, {})).toEqual([]); // a finding is never closed here
    expect(
      requirePlan(repo).items.find((i) => i.id === finding)?.status,
    ).not.toBe("done");
  });
});
