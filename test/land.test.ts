// Task P2.SS1.SH1.T57 (decision D29): accepted work lands automatically. `fleetctl task accept` with
// `[land] auto = true` runs the spacedock's landing queue at once: merge under the charter's policy,
// done, teardown, push of the default branch (unless push = false), then the `[land] after` steps,
// each recorded in the ledger. One landing at a time per spacedock. A conflict or a default branch
// that moved on sends a catch-up worker, and the Task lands when it reports done. Throwaway
// repositories, a bare origin and a throwaway FLEET_HOME in a temporary folder; the terminals, the
// catch-up worker and the other Sectors are stand-ins, so no core, harness or machine is touched.
// The same command on macOS and Windows: bun test test/land.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCharter } from "../src/charter.ts";
import { commission, OPS_TOML } from "../src/commission.ts";
import { DISPATCH_EVENT } from "../src/dispatch.ts";
import {
  CATCHUP_BRIEF,
  cancelLanding,
  catchupReported,
  enqueueLanding,
  LAND_CANCELLED_EVENT,
  LAND_HANDED_EVENT,
  LAND_ICON_COMMAND,
  LAND_LOCK_FILE,
  LAND_PASSED_EVENT,
  LAND_RETRY_EVENT,
  LAND_RUN_LOG,
  LAND_STEP_EVENT,
  type LandOptions,
  landDir,
  landingWakes,
  landPass,
  landStatus,
  MAX_CATCHUPS,
  MAX_NOTE_RETRIES,
  notesOnly,
  readLandQueue,
  runLandQueue,
  startLandRun,
  waitedText,
  waitingLine,
} from "../src/land.ts";
import {
  addLandMachine,
  addLandTable,
  landTableFor,
  probePush,
  runLandCommand,
} from "../src/land-cli.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  acceptItem,
  addItem,
  findItem,
  requirePlan,
  setItem,
} from "../src/plan-store.ts";
import { REPORT_KIND, report } from "../src/report.ts";
import type { MergeResult } from "../src/ship-merge.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-land-")));
process.env.FLEET_HOME = join(base, "home");
// B43: the Linux containers have no git user.name or user.email, so every git commit this file
// makes (including the plain `git merge` calls and the landing's own merges) names its own identity.
const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@x.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@x.invalid",
};
const savedIdentity = Object.fromEntries(
  Object.keys(GIT_IDENTITY).map((k) => [k, process.env[k]]),
);
Object.assign(process.env, GIT_IDENTITY);
afterAll(() => {
  for (const [k, v] of Object.entries(savedIdentity)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/**
 * A commissioned repository with a bare origin, `land` as its `[land]` table, and accepted Tasks
 * `tasks` (each with a branch `fleet/cmd/<task>` adding `<task>.txt`).
 */
async function repo(
  land = "[land]\nauto = true\n",
  tasks: string[] = ["T1"],
): Promise<{ repo: string; origin: string }> {
  const dir = join(base, `r${n++}`);
  const origin = `${dir}-origin.git`;
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "shared.txt"), "base\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", "main");
  commission(dir);
  writeFileSync(
    join(dir, ".fleet", "ops.toml"),
    `schema_version = 1\n\n${land}`,
  );
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "P" });
  await addItem(dir, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(dir, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  for (const t of tasks) {
    await addItem(dir, { level: "task", id: t, parent: "S1", title: t });
    // Started before its commits (task P30.SS1.SH1.T67: only work since the start counts as merged).
    const planFile = join(dir, ".fleet", "ledger", "plan.json");
    const doc = JSON.parse(readFileSync(planFile, "utf8"));
    for (const i of doc.items)
      if (i.id === t) i.started = "2026-01-01T00:00:00Z";
    writeFileSync(planFile, `${JSON.stringify(doc)}\n`);
    commitOn(dir, t, { [`${t}.txt`]: `${t}\n` });
    await acceptItem(dir, t, "good work");
  }
  return { repo: dir, origin };
}

/** A commit on `fleet/cmd/<task>` (made from main when the branch is new) writing `files`. */
function commitOn(dir: string, task: string, files: Record<string, string>) {
  const branch = `fleet/cmd/${task}`;
  const wt = join(base, `wt${n++}`);
  const exists =
    spawnSync("git", ["rev-parse", "--verify", `refs/heads/${branch}`], {
      cwd: dir,
    }).status === 0;
  git(
    dir,
    "worktree",
    "add",
    "-q",
    ...(exists ? [wt, branch] : ["-b", branch, wt, "main"]),
  );
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(wt, f, ".."), { recursive: true });
    writeFileSync(join(wt, f), text);
  }
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", `work on ${task}`);
  git(dir, "worktree", "remove", "--force", wt);
}

/** A commit on main itself (the checked-out copy). */
function commitOnMain(dir: string, files: Record<string, string>) {
  for (const [f, text] of Object.entries(files))
    writeFileSync(join(dir, f), text);
  git(dir, "add", ...Object.keys(files));
  git(dir, "commit", "-q", "-m", "main moves on");
}

/** Stand-ins for the steps that reach terminals, a harness or other machines. */
function stubs(extra: LandOptions = {}): LandOptions & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    teardown: async (_root, task) => {
      calls.push(`teardown ${task}`);
      return "closed 1 terminal(s)";
    },
    dispatchCatchup: async (_root, task) => {
      calls.push(`catch-up ${task}`);
      return "a stand-in worker";
    },
    onSectors: async (_root, command) => {
      calls.push(`sectors ${command}`);
      return [{ sector: "windows", code: 0, output: "" }];
    },
    ...extra,
  };
}

const events = (dir: string, kind: string) =>
  readLedger(ledgerPath(dir)).records.filter((r) => r.kind === kind);
const head = (dir: string, ref = "main") => git(dir, "rev-parse", ref);

describe("the charter's [land] table", () => {
  test("commission turns landing on; absent means off, push on, no after steps", () => {
    expect(parseCharter(OPS_TOML).land).toEqual({
      auto: true,
      push: true,
      after: [],
    });
    expect(parseCharter("schema_version = 1\n").land).toEqual({
      auto: false,
      push: true,
      after: [],
    });
    const c = parseCharter(
      'schema_version = 1\n[land]\nauto = true\npush = false\nafter = ["bun run upgrade", "sectors: bun run upgrade"]\n',
    );
    expect(c.land).toEqual({
      auto: true,
      push: false,
      after: ["bun run upgrade", "sectors: bun run upgrade"],
    });
    expect(() =>
      parseCharter(
        'schema_version = 1\n[land]\nauto = "yes"\nafter = [""]\nwhen = 1\n',
      ),
    ).toThrow(/land\.auto.*\n.*land\.after\[0\]|land\.when/s);
  });

  test("land setup writes the land setting once, before any table: MemPalace never pushes, FleetCommand upgrades every Sector", () => {
    expect(landTableFor("MemPalace")).toBe(
      "land = { auto = true, push = false }",
    );
    expect(landTableFor("FleetCommand")).toBe(
      'land = { auto = true, after = ["sectors: git pull --ff-only && bun run upgrade"] }',
    );
    expect(landTableFor("wipEout")).toBe("land = { auto = true }");
    const file = join(base, `ops${n++}.toml`);
    writeFileSync(
      file,
      'schema_version = 1\nname = "MemPalace"\n[merge]\npolicy = "squash"\n',
    );
    expect(addLandTable(file, "MemPalace", true)).toBe("added");
    expect(readFileSync(file, "utf8")).not.toContain("land");
    expect(addLandTable(file, "MemPalace")).toBe("added");
    expect(readFileSync(file, "utf8")).toBe(
      'schema_version = 1\nname = "MemPalace"\nland = { auto = true, push = false }\n[merge]\npolicy = "squash"\n',
    );
    const c = parseCharter(readFileSync(file, "utf8"));
    expect(c.land).toEqual({ auto: true, push: false, after: [] });
    expect(c.merge.policy).toBe("squash");
    expect(addLandTable(file, "MemPalace")).toBe("present");
    const t = join(base, `ops${n++}.toml`);
    writeFileSync(t, "schema_version = 1\n[land]\nauto = false\n");
    expect(addLandTable(t, "x")).toBe("present");
    expect(addLandTable(join(base, "none.toml"), "x")).toBe("no charter");
  });

  test("a key added at the end of a commissioned charter stays top-level", () => {
    const c = parseCharter(`${OPS_TOML}name = "dock"\n`);
    expect(c.name).toBe("dock");
    expect(c.land.auto).toBe(true);
  });
});

describe("the landing queue", () => {
  test("lands each Task in order: merge, done, teardown, push, after steps, each in the ledger", async () => {
    const { repo: dir, origin } = await repo(
      '[merge]\npolicy = "merge-commit"\n[land]\nauto = true\nafter = ["echo landed>>after.log", "sectors: echo there"]\n',
      ["T1", "T2", "T3"],
    );
    const order: string[] = [];
    const s = stubs({
      merge: async (root, task) => {
        order.push(task);
        const { mergeTask } = await import("../src/ship-merge.ts");
        return mergeTask(root, task);
      },
    });
    for (const t of ["T1", "T2", "T3"]) await enqueueLanding(dir, t, s);
    const r = await runLandQueue(dir, s);
    expect(r).toEqual({
      busy: false,
      landed: ["T1", "T2", "T3"],
      stuck: [],
      catchingUp: [],
      passed: [],
    });
    expect(order).toEqual(["T1", "T2", "T3"]);
    for (const t of ["T1", "T2", "T3"]) {
      expect(existsSync(join(dir, `${t}.txt`))).toBe(true);
      expect(findItem(requirePlan(dir), t).status).toBe("done");
    }
    // Pushed: origin's main is the landed main.
    expect(head(origin)).toBe(head(dir));
    // The after steps ran in the repository after each landing, the sectors one on the other Sectors.
    expect(
      readFileSync(join(dir, "after.log"), "utf8").trim().split(/\r?\n/),
    ).toHaveLength(3);
    expect(s.calls).toEqual([
      "teardown T1",
      "sectors echo there",
      "teardown T2",
      "sectors echo there",
      "teardown T3",
      "sectors echo there",
    ]);
    const steps = events(dir, LAND_STEP_EVENT)
      .filter((e) => e.data?.task === "T2")
      .map((e) => e.data?.step);
    expect(steps).toEqual([
      "merge",
      "done",
      "teardown",
      "push",
      "branch-delete",
      "after:0",
      "after:1",
    ]);
    expect(landStatus(dir)).toEqual([]);
    expect(readLandQueue(dir).map((e) => e.state)).toEqual([
      "landed",
      "landed",
      "landed",
    ]);
  });

  test("land cancel during the merge check stops it: nothing merged, stuck or sent to a worker", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n");
    const flag = join(base, `checking${n++}`);
    commitOn(dir, "T1", {
      "package.json": JSON.stringify({ scripts: { check: "bun hang.js" } }),
      "hang.js": `require("node:fs").writeFileSync(${JSON.stringify(flag)}, "");\nsetInterval(() => {}, 1000);\n`,
    });
    const before = head(dir);
    const s = stubs({
      // The stand-in names the scripts change, which the merge guard would refuse before the check.
      merge: async (root, task) => {
        const { runRepoCheck } = await import("../src/merge-guard.ts");
        const c = await runRepoCheck(
          root,
          head(root, `fleet/cmd/${task}`),
          task,
        );
        if (c.ran && !c.ok)
          throw new Error(`fails the repository's check: ${c.output}`);
        throw new Error("the check should not have finished");
      },
    });
    await enqueueLanding(dir, "T1", s);
    const run = runLandQueue(dir, s);
    while (!existsSync(flag)) await Bun.sleep(100);
    expect((await cancelLanding(dir, "T1"))?.task).toBe("T1");
    const r = await run;
    expect(r.landed).toEqual([]);
    expect(r.stuck).toEqual([]);
    expect(r.catchingUp).toEqual([]);
    expect(s.calls).toEqual([]);
    expect(readLandQueue(dir)).toEqual([]);
    expect(head(dir)).toBe(before);
  });

  test("land retry lands a Task whose old merge-check folder a process still holds", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n");
    commitOn(dir, "T1", {
      "package.json": JSON.stringify({ scripts: { check: "bun ok.js" } }),
      "ok.js": "process.exit(0);\n",
    });
    const left = join(dir, ".fleet", "merge-check", "T1");
    mkdirSync(left, { recursive: true });
    // On Windows a process's working folder cannot be removed (EBUSY).
    const holder = spawn(
      process.execPath,
      ["-e", "console.log('up'); setInterval(() => {}, 1000)"],
      { cwd: left, stdio: ["ignore", "pipe", "ignore"] },
    );
    await new Promise((up) => holder.stdout?.once("data", up));
    try {
      let fail = true;
      // The merge guard refuses the changed scripts, so the stand-in runs the real check itself.
      const s = stubs({
        merge: async (root, task) => {
          if (fail) throw new Error("EBUSY: resource busy or locked, rm");
          const { runRepoCheck } = await import("../src/merge-guard.ts");
          const branch = `fleet/cmd/${task}`;
          const c = await runRepoCheck(root, head(root, branch), task);
          if (!c.ran || !c.ok) throw new Error(JSON.stringify(c));
          git(root, "merge", "-q", "--no-ff", "-m", `merge ${task}`, branch);
          return {
            outcome: "merged",
            branch: "main",
            head: head(root),
            warnings: [],
          } as unknown as MergeResult;
        },
      });
      await enqueueLanding(dir, "T1", s);
      expect((await runLandQueue(dir, s)).stuck.map((x) => x.task)).toEqual([
        "T1",
      ]);
      fail = false;
      const said: string[] = [];
      const say = (line: string) => said.push(line);
      const io = { land: s, out: say, err: say };
      const code = await runLandCommand(["retry", "T1", "--root", dir], io);
      expect({ code, said }).toMatchObject({ code: 0 });
      expect(findItem(requirePlan(dir), "T1").status).toBe("done");
    } finally {
      const gone = new Promise((done) => holder.once("close", done));
      holder.kill();
      await gone;
    }
  });

  test("B41: a machine the sectors: step could not run on is said in the step and the warnings", async () => {
    const { repo: dir } = await repo(
      '[merge]\npolicy = "merge-commit"\n[land]\nauto = true\npush = false\nafter = ["sectors: echo up"]\n',
      ["T1"],
    );
    const s = stubs({
      onSectors: async () => [
        { sector: "macos", code: 0, output: "" },
        {
          sector: "rog",
          code: 0,
          output: "fleetctl sector here exited 1: not found",
          skipped: true,
        },
      ],
    });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual(["T1"]);
    const detail = events(dir, LAND_STEP_EVENT).find(
      (e) => e.data?.step === "after:0",
    )?.data?.detail;
    expect(detail).toBe(
      "sectors: echo up: here: exit 0, macos: exit 0, rog: not run (fleetctl sector here exited 1: not found)",
    );
    expect(readLandQueue(dir)[0]?.warnings).toEqual([
      "sectors: echo up: not run on rog: fleetctl sector here exited 1: not found",
    ]);
  });

  test("T142: the machine update is asked for guarded; a machine it skipped is degraded with why, and the merge lands", async () => {
    const { repo: dir, origin } = await repo(
      '[merge]\npolicy = "merge-commit"\n[land]\nauto = true\nafter = ["sectors: echo up"]\n',
      ["T1"],
    );
    const asked: unknown[] = [];
    const s = stubs({
      onSectors: async (_root, command, opts) => {
        asked.push([command, opts]);
        return [
          {
            sector: "macos",
            code: 0,
            output:
              "degraded, not updated: ~/Code/GitHub/FleetCommand is on feat/kali-desktop, not main; ~/fc-release-check is not there; nothing was updated",
            skipped: true,
          },
        ];
      },
    });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual(["T1"]);
    expect(r.stuck).toEqual([]);
    expect(asked).toEqual([["echo up", { guard: true }]]);
    expect(head(origin)).toBe(head(dir));
    const [entry] = readLandQueue(dir);
    expect(entry?.state).toBe("landed");
    expect(entry?.warnings.join("\n")).toContain(
      "not run on macos: degraded, not updated: ~/Code/GitHub/FleetCommand is on feat/kali-desktop, not main",
    );
  });

  test("T142: a failed update on a machine, even one that printed nothing, is a readable warning and never leaves the merge stuck", async () => {
    const { repo: dir, origin } = await repo(
      '[merge]\npolicy = "merge-commit"\n[land]\nauto = true\nafter = ["sectors: echo up"]\n',
      ["T1"],
    );
    const s = stubs({
      onSectors: async () => [
        { sector: "macos", code: 1, output: "" },
        { sector: "rog", code: 2, output: "error: bun not found\n" },
      ],
    });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual(["T1"]);
    expect(head(origin)).toBe(head(dir));
    const step = events(dir, LAND_STEP_EVENT).find(
      (e) => e.data?.step === "after:0",
    );
    expect(step?.data?.ok).toBe(true);
    expect(String(step?.data?.detail)).toContain(
      "macos: degraded (exit 1), rog: degraded (exit 2)",
    );
    const w = readLandQueue(dir)[0]?.warnings ?? [];
    const mac = w.find((x) => x.includes("macos is degraded")) ?? "";
    expect(mac).toContain("(exit 1): it printed nothing (exit 1)");
    expect(mac.endsWith(": ")).toBe(false);
    expect(w.join("\n")).toContain(
      "rog is degraded: echo up failed there (exit 2): error: bun not found",
    );
  });

  test("T142: the update failing on this machine marks it degraded; the other machines are still updated", async () => {
    const { repo: dir } = await repo(
      '[merge]\npolicy = "merge-commit"\n[land]\nauto = true\npush = false\nafter = ["sectors: exit 4"]\n',
      ["T1"],
    );
    const s = stubs();
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual(["T1"]);
    expect(s.calls).toContain("sectors exit 4");
    const w = readLandQueue(dir)[0]?.warnings ?? [];
    expect(w.join("\n")).toContain(
      "this machine is degraded: exit 4 failed here (exit 4): it printed nothing (exit 4)",
    );
  });

  test("one landing at a time: a second run in this process, or a live holder, finds it busy", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n", [
      "T1",
      "T2",
    ]);
    let live = 0;
    let most = 0;
    // T1's merge goes on until the second run has looked, however long queueing T2 takes.
    let looked = () => {};
    const second = new Promise<void>((r) => {
      looked = r;
    });
    const s = stubs({
      merge: async (root, task): Promise<MergeResult> => {
        live++;
        most = Math.max(most, live);
        await second;
        // Really merged: since T163 a landing is done only once the branch is in main.
        git(root, "merge", "-q", "--no-ff", "-m", "m", `fleet/cmd/${task}`);
        live--;
        return {
          outcome: "up-to-date",
          ship: "S1",
          branch: "main",
          task,
          head: "",
          files: [],
          warnings: [],
        };
      },
    });
    await enqueueLanding(dir, "T1", s);
    const first = runLandQueue(dir, s);
    await new Promise((r) => setTimeout(r, 30));
    await enqueueLanding(dir, "T2", s);
    const busy = (await runLandQueue(dir, s)).busy;
    looked();
    expect(busy).toBe(true);
    const r = await first;
    // The run that held the lock landed what was queued behind it.
    expect(r.landed).toEqual(["T1", "T2"]);
    expect(most).toBe(1);

    // A lock held by another live process: nothing runs; a dead holder's lock is taken over.
    const sleeper = spawn(process.execPath, [
      "-e",
      "setTimeout(() => {}, 5000)",
    ]);
    try {
      writeFileSync(
        join(landDir(dir), LAND_LOCK_FILE),
        JSON.stringify({ pid: sleeper.pid, token: "x" }),
      );
      await enqueueLanding(dir, "T1", s);
      expect((await runLandQueue(dir, s)).busy).toBe(true);
    } finally {
      sleeper.kill();
    }
    await new Promise((r) => sleeper.once("exit", r));
    expect((await runLandQueue(dir, s)).landed).toEqual(["T1"]);
  });

  test("push = false: main is landed and never pushed", async () => {
    const { repo: dir, origin } = await repo(
      "[land]\nauto = true\npush = false\n",
    );
    const before = head(origin);
    const r = await runLandQueue(dir, {
      ...stubs(),
      ...(await enqueueLanding(dir, "T1"), {}),
    });
    expect(r.landed).toEqual(["T1"]);
    expect(existsSync(join(dir, "T1.txt"))).toBe(true);
    expect(head(origin)).toBe(before);
    const push = events(dir, LAND_STEP_EVENT).find(
      (e) => e.data?.step === "push",
    );
    expect(push?.data?.detail).toBe("not pushed: [land] push = false");
  });

  test("a failed after step stops the landing there; a retry resumes at that step", async () => {
    const { repo: dir } = await repo(
      '[land]\nauto = true\npush = false\nafter = ["echo one>>after.log", "exit 3", "echo three>>after.log"]\n',
    );
    const s = stubs();
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.stuck).toHaveLength(1);
    expect(r.stuck[0]?.step).toBe("after:1 (exit 3)");
    expect(r.stuck[0]?.reason).toContain("exit 3");
    const [w] = landStatus(dir);
    expect(w?.state).toBe("stuck");
    expect(w?.steps).toEqual(["merge", "done", "teardown", "push", "after:0"]);
    // Fixed in the charter, retried: the merge, teardown and the first step are not run again.
    writeFileSync(
      join(dir, ".fleet", "ops.toml"),
      'schema_version = 1\n[land]\nauto = true\npush = false\nafter = ["echo one>>after.log", "echo two>>after.log", "echo three>>after.log"]\n',
    );
    const out: string[] = [];
    const code = await runLandCommand(["retry", "T1", "--root", dir], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      land: s,
    });
    expect(code).toBe(0);
    expect(out).toContain("landed T1");
    expect(
      readFileSync(join(dir, "after.log"), "utf8").trim().split(/\r?\n/),
    ).toEqual(["one", "two", "three"]);
    expect(s.calls.filter((c) => c.startsWith("teardown"))).toHaveLength(1);
  });

  test("a conflict sends a catch-up worker, and the Task lands when the worker reports done", async () => {
    const { repo: dir, origin } = await repo("[land]\nauto = true\n");
    commitOn(dir, "T1", { "shared.txt": "branch side\n" });
    await acceptItem(dir, "T1", "good work");
    commitOnMain(dir, { "shared.txt": "main side\n" });
    const s = stubs({
      dispatchCatchup: async (root, task) => {
        s.calls.push(`catch-up ${task}`);
        await appendEvent(root, { kind: DISPATCH_EVENT, data: { task } });
        return "a stand-in worker";
      },
    });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual([]);
    expect(r.catchingUp.map((c) => c.task)).toEqual(["T1"]);
    expect(r.catchingUp[0]?.reason).toContain("has moved on");
    expect(s.calls).toEqual(["catch-up T1"]);
    const [w] = landStatus(dir);
    expect(w?.state).toBe("catching-up");
    expect(w?.catchups).toBe(1);
    // The worker has not reported: the watcher's next look changes nothing.
    expect((await runLandQueue(dir, s)).landed).toEqual([]);

    // The worker does its brief: merge main in, keeping both sides, and reports done.
    const wt = join(base, `wt${n++}`);
    git(dir, "worktree", "add", "-q", wt, "fleet/cmd/T1");
    spawnSync("git", ["merge", "-q", "main"], { cwd: wt });
    writeFileSync(join(wt, "shared.txt"), "main side\nbranch side\n");
    git(wt, "add", ".");
    git(wt, "commit", "-q", "-m", "merge main, keeping both sides");
    git(dir, "worktree", "remove", "--force", wt);
    await appendEvent(dir, {
      kind: REPORT_KIND,
      actor: "cmd-T1",
      data: { state: "done", line: "merged main in, check passes" },
    });
    const r2 = await runLandQueue(dir, s);
    expect(r2.landed).toEqual(["T1"]);
    // Git may check the file out with CRLF (core.autocrlf on Windows): compare line by line.
    expect(
      readFileSync(join(dir, "shared.txt"), "utf8").replace(/\r\n/g, "\n"),
    ).toBe("main side\nbranch side\n");
    expect(head(origin)).toBe(head(dir));
    expect(landStatus(dir)).toEqual([]);
  });

  test("merge-commit conflicts go to the catch-up worker too; one that reports failed leaves it stuck", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n");
    writeFileSync(
      join(dir, ".fleet", "ops.toml"),
      'schema_version = 1\n[merge]\npolicy = "merge-commit"\n[land]\nauto = true\npush = false\n',
    );
    commitOn(dir, "T1", { "shared.txt": "branch side\n" });
    await acceptItem(dir, "T1", "good work");
    commitOnMain(dir, { "shared.txt": "main side\n" });
    const s = stubs({
      dispatchCatchup: async (root, task) => {
        await appendEvent(root, { kind: DISPATCH_EVENT, data: { task } });
        return "a stand-in worker";
      },
    });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.catchingUp[0]?.reason).toBe("conflicts with main in shared.txt");
    await appendEvent(dir, {
      kind: REPORT_KIND,
      actor: "cmd-T1",
      data: { state: "failed", line: "cannot keep both sides" },
    });
    await runLandQueue(dir, s);
    const [w] = landStatus(dir);
    expect(w?.state).toBe("stuck");
    expect(w?.reason).toBe(
      "the catch-up worker reported failed: cannot keep both sides",
    );
  });

  test(`after ${MAX_CATCHUPS} catch-up workers the landing is left stuck, never looping`, async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n");
    commitOnMain(dir, { "other.txt": "x\n" });
    const s = stubs({
      dispatchCatchup: async (root, task) => {
        await appendEvent(root, { kind: DISPATCH_EVENT, data: { task } });
        // A worker that reports done without merging main in.
        await appendEvent(root, {
          kind: REPORT_KIND,
          actor: "cmd-T1",
          data: { state: "done", line: "done" },
        });
        return "a stand-in worker";
      },
    });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.stuck[0]?.reason).toContain(
      `${MAX_CATCHUPS} catch-up workers did not make it land`,
    );
    expect(landStatus(dir)[0]?.catchups).toBe(MAX_CATCHUPS);
  });

  // Bug B37: a landing waiting on its catch-up worker resumes when the worker reports, with nobody
  // running `fleetctl land run` and without waiting for the watcher.
  test("a catch-up worker's report done lands the Task with nobody running land run", async () => {
    const { repo: dir, origin } = await repo("[land]\nauto = true\n");
    commitOn(dir, "T1", { "shared.txt": "branch side\n" });
    await acceptItem(dir, "T1", "good work");
    commitOnMain(dir, { "shared.txt": "main side\n" });
    const s = stubs({
      dispatchCatchup: async (root, task) => {
        await appendEvent(root, { kind: DISPATCH_EVENT, data: { task } });
        return "a stand-in worker";
      },
    });
    await enqueueLanding(dir, "T1", s);
    expect((await runLandQueue(dir, s)).catchingUp).toHaveLength(1);
    expect(waitingLine(landStatus(dir)[0] as never)).toContain(
      "catch-up worker 1 of 3 working",
    );

    // The worker works in the Task's berth (its folder is named cmd-<task>) and merges main in.
    const wt = join(base, `b${n++}`, "cmd-T1");
    git(dir, "worktree", "add", "-q", wt, "fleet/cmd/T1");
    spawnSync("git", ["merge", "-q", "main"], { cwd: wt });
    writeFileSync(join(wt, "shared.txt"), "main side\nbranch side\n");
    git(wt, "add", ".");
    git(wt, "commit", "-q", "-m", "merge main, keeping both sides");

    // Its `fleetctl report done` takes the landing up; the queue runs in the run it starts.
    const seen: string[] = [];
    const r = await report(
      { state: "done", line: "merged main in, check passes" },
      {
        cwd: wt,
        push: false,
        land: {
          ...s,
          start: async (root) => {
            seen.push(waitingLine(landStatus(root)[0] as never));
            await runLandQueue(root, s);
          },
        },
      },
    );
    expect(r.landing).toBe("queued");
    // Shown at once, before the landing finished.
    expect(seen).toEqual([
      expect.stringContaining("worker reported done, landing"),
    ]);
    expect(landStatus(dir)).toEqual([]);
    expect(events(dir, "land.landed").map((e) => e.data?.task)).toEqual(["T1"]);
    expect(head(origin)).toBe(head(dir));
    expect(
      readFileSync(join(dir, "shared.txt"), "utf8").replace(/\r\n/g, "\n"),
    ).toBe("main side\nbranch side\n");
  });

  test("land status says the worker reported done before any queue run has taken it", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n");
    commitOnMain(dir, { "other.txt": "x\n" });
    const s = stubs({
      dispatchCatchup: async (root, task) => {
        await appendEvent(root, { kind: DISPATCH_EVENT, data: { task } });
        return "a stand-in worker";
      },
    });
    await enqueueLanding(dir, "T1", s);
    await runLandQueue(dir, s);
    await appendEvent(dir, {
      kind: REPORT_KIND,
      actor: "cmd-T1",
      data: { state: "done", line: "merged main in" },
    });
    const [w] = landStatus(dir);
    expect(w?.state).toBe("catching-up");
    expect(w?.worker).toBe("done");
    expect(waitingLine(w as never)).toContain(
      "catch-up worker 1 of 3: worker reported done, landing",
    );
    expect(waitingLine(w as never)).not.toContain("working");
  });

  test("a catch-up worker's report blocked leaves the landing stuck at once; other reports change nothing", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n");
    commitOnMain(dir, { "other.txt": "x\n" });
    const s = stubs({
      dispatchCatchup: async (root, task) => {
        await appendEvent(root, { kind: DISPATCH_EVENT, data: { task } });
        return "a stand-in worker";
      },
    });
    await enqueueLanding(dir, "T1", s);
    await runLandQueue(dir, s);
    const started: string[] = [];
    const start = (root: string) => {
      started.push(root);
    };
    // A Task with no landing waiting on a worker: nothing to take up.
    expect(await catchupReported(dir, "T2", { ...s, start })).toBeUndefined();
    await appendEvent(dir, {
      kind: REPORT_KIND,
      actor: "cmd-T1",
      data: { state: "blocked", line: "the check fails on main itself" },
    });
    expect(await catchupReported(dir, "T1", { ...s, start })).toBe("stuck");
    expect(started).toEqual([]);
    const [w] = landStatus(dir);
    expect(w?.reason).toBe(
      "the catch-up worker reported blocked: the check fails on main itself",
    );
    expect(events(dir, "land.stuck")).toHaveLength(1);
    // Taken once: a second look writes nothing more.
    expect(await catchupReported(dir, "T1", { ...s, start })).toBeUndefined();
    await runLandQueue(dir, s);
    expect(events(dir, "land.stuck")).toHaveLength(1);
  });

  test("startLandRun starts fleetctl land run as its own process", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n", []);
    const was = process.env.FLEETCTL_NO_AUTOLAND;
    delete process.env.FLEETCTL_NO_AUTOLAND;
    try {
      startLandRun(dir);
    } finally {
      process.env.FLEETCTL_NO_AUTOLAND = was;
    }
    const log = join(landDir(dir), LAND_RUN_LOG);
    const until = Date.now() + 60_000;
    while (
      Date.now() < until &&
      !(
        existsSync(log) && readFileSync(log, "utf8").includes("nothing to land")
      )
    )
      await new Promise((r) => setTimeout(r, 200));
    expect(readFileSync(log, "utf8")).toContain("nothing to land");
  });

  test("the catch-up worker's brief is the owner's fixed line, then the command that ends it", () => {
    expect(CATCHUP_BRIEF).toBe(
      'merge main into this branch, keep both sides, run the check, report done. The landing waits for that report, so end by running this one command: fleetctl report done "main merged in, the check passes"',
    );
  });
});

describe("task accept lands at once", () => {
  test("with [land] auto = true the accepted Task is merged, done, torn down and pushed", async () => {
    const { repo: dir, origin } = await repo("[land]\nauto = true\n", []);
    await addItem(dir, { level: "task", id: "T9", parent: "S1", title: "T9" });
    commitOn(dir, "T9", { "T9.txt": "nine\n" });
    const s = stubs();
    const out: string[] = [];
    const code = await runPlanCommand("task", ["accept", "T9", "ship", "it"], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      cwd: dir,
      callerRole: async () => undefined,
      land: s,
    });
    expect(code).toBe(0);
    expect(out).toContain('accepted T9: "ship it"');
    expect(out).toContain("landed T9");
    expect(findItem(requirePlan(dir), "T9").status).toBe("done");
    expect(head(origin)).toBe(head(dir));
    expect(s.calls).toEqual(["teardown T9"]);
  });

  test("with [land] auto off, accept only records the words", async () => {
    const { repo: dir, origin } = await repo("", []);
    await addItem(dir, { level: "task", id: "T9", parent: "S1", title: "T9" });
    commitOn(dir, "T9", { "T9.txt": "nine\n" });
    const before = head(dir);
    const out: string[] = [];
    await runPlanCommand("task", ["accept", "T9", "fine"], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      cwd: dir,
      callerRole: async () => undefined,
      land: stubs(),
    });
    expect(out).toEqual(['accepted T9: "fine"']);
    expect(head(dir)).toBe(before);
    expect(head(origin)).toBe(before);
  });
});

describe("land status and the First Mate's wake", () => {
  test("lists what waits, with how long; wakes once a Task has waited over 10 minutes", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n");
    const t0 = new Date("2026-12-03T05:00:00Z");
    await enqueueLanding(dir, "T1", { now: () => t0 });
    const at = (min: number) => ({
      now: () => new Date(t0.getTime() + min * 60_000),
    });
    const w5 = landStatus(dir, at(5));
    expect(w5.map((w) => [w.task, w.state, w.waited_ms])).toEqual([
      ["T1", "queued", 5 * 60_000],
    ]);
    expect(landingWakes("dock", w5)).toEqual([]);
    const w12 = landStatus(dir, at(12));
    const wakes = landingWakes("dock", w12);
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.id).toBe("land-dock-T1-2026-12-03T05:00:00.000Z");
    expect(wakes[0]?.line).toContain("T1  waited 12m  queued");
    expect(waitedText(3 * 3600_000 + 5 * 60_000)).toBe("3h 5m");
    expect(waitedText(50 * 3600_000)).toBe("2d 2h");

    const out: string[] = [];
    expect(
      await runLandCommand(["status", "--root", dir], {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
      }),
    ).toBe(0);
    expect(out[1]).toMatch(/^ {2}T1 {2}waited \d+[mhd].* {2}queued$/);
    const json: string[] = [];
    await runLandCommand(["status", "--root", dir, "--json"], {
      out: (l) => json.push(l),
      err: () => {},
    });
    const doc = JSON.parse(json.join("\n"));
    expect(doc.spacedocks[0].waiting[0].task).toBe("T1");
    expect(typeof doc.overdue).toBe("number");
  });
});

// Task P30.SS1.SH1.T20: a landing whose check is still running is not "accepted work not landed".
describe("no not-landed wake while a landing runs", () => {
  test("a 15 minute landing, and the one queued behind it, wake no one; once the run is gone they do", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n", [
      "T1",
      "T2",
    ]);
    const t0 = new Date("2026-12-03T05:00:00Z");
    await enqueueLanding(dir, "T1", { now: () => t0 });
    await enqueueLanding(dir, "T2", { now: () => t0 });
    const later = { now: () => new Date(t0.getTime() + 15 * 60_000) };
    // Another live process holds the run lock: its landing is running the check.
    const runner = spawn(process.execPath, [
      "-e",
      "setTimeout(() => {}, 60000)",
    ]);
    const lock = join(landDir(dir), LAND_LOCK_FILE);
    try {
      writeFileSync(lock, JSON.stringify({ pid: runner.pid, token: "x" }));
      expect(await landPass(dir, "dock", later)).toEqual([]);
    } finally {
      runner.kill();
      rmSync(lock, { force: true });
    }
    const wakes = landingWakes("dock", landStatus(dir, later));
    expect(wakes.map((w) => w.reason)).toEqual([
      "landing-overdue",
      "landing-overdue",
    ]);
  });
});

// Bug B36 (task P2.SS1.SH1.T62): with landing on at both machines, the Mac (which cannot push) queued
// a landing for work the PC had already landed, stuck at push and at the sectors step, and sent
// catch-up workers for work already on main. One machine now lands for a spacedock.
describe("one machine lands for a spacedock (bug B36)", () => {
  const owned = '[land]\nauto = true\nmachine = "windows"\n';
  const quiet = { out: () => {}, err: () => {} };

  test("the charter records the landing machine; a bad name is refused", () => {
    expect(parseCharter(`schema_version = 1\n${owned}`).land).toEqual({
      auto: true,
      push: true,
      after: [],
      machine: "windows",
    });
    expect(parseCharter("schema_version = 1\n").land.machine).toBeUndefined();
    expect(() =>
      parseCharter('schema_version = 1\n[land]\nmachine = "two words"\n'),
    ).toThrow(/land\.machine/);
  });

  test("accept on another machine records the words and queues nothing; on the landing machine it lands", async () => {
    const { repo: dir, origin } = await repo(owned, []);
    await addItem(dir, { level: "task", id: "T9", parent: "S1", title: "T9" });
    commitOn(dir, "T9", { "T9.txt": "nine\n" });
    const before = head(dir);
    const out: string[] = [];
    const s = stubs({ sector: "macos" });
    const accept = (land: LandOptions) =>
      runPlanCommand("task", ["accept", "T9", "ship", "it"], {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        cwd: dir,
        callerRole: async () => undefined,
        land,
      });
    expect(await accept(s)).toBe(0);
    expect(out).toEqual([
      'accepted T9: "ship it"',
      "landing: T9 is not queued here: windows lands for this spacedock, not this machine (macos); hand its branch to that machine to land, or land it there with fleetctl land retry",
    ]);
    expect(readLandQueue(dir)).toEqual([]);
    expect(head(dir)).toBe(before);
    expect(head(origin)).toBe(before);
    expect(s.calls).toEqual([]);

    out.length = 0;
    expect(await accept(stubs({ sector: "windows" }))).toBe(0);
    expect(out).toContain("landed T9");
    expect(head(origin)).toBe(head(dir));
  });

  test("another machine never runs its queue: no merge, no push, no catch-up worker, no wake", async () => {
    const { repo: dir, origin } = await repo(owned);
    const t0 = new Date("2026-12-03T05:00:00Z");
    await enqueueLanding(dir, "T1", { now: () => t0 });
    const before = head(dir);
    const s = stubs({
      sector: "macos",
      now: () => new Date(t0.getTime() + 60 * 60_000),
    });
    const r = await runLandQueue(dir, s);
    expect(r.elsewhere).toBe(
      "windows lands for this spacedock, not this machine (macos)",
    );
    expect(r.landed).toEqual([]);
    expect(readLandQueue(dir).map((e) => e.state)).toEqual(["queued"]);
    expect(await landPass(dir, "dock", s)).toEqual([]);
    expect(head(dir)).toBe(before);
    expect(head(origin)).toBe(before);
    expect(s.calls).toEqual([]);

    const err: string[] = [];
    const o = { out: () => {}, err: (l: string) => err.push(l), land: s };
    expect(await runLandCommand(["run", "--root", dir], o)).toBe(1);
    expect(await runLandCommand(["retry", "T1", "--root", dir], o)).toBe(1);
    expect(err[0]).toBe(
      "not landing here: windows lands for this spacedock, not this machine (macos); run it on that machine",
    );
    expect(err[1]).toContain("fleetctl land cancel T1");
    expect(head(dir)).toBe(before);
  });

  test("land cancel drops a Task's entry and says so; a second cancel finds nothing", async () => {
    const { repo: dir } = await repo(owned);
    await enqueueLanding(dir, "T1");
    const out: string[] = [];
    const err: string[] = [];
    const o = {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      land: { sector: "macos" },
    };
    expect(await runLandCommand(["cancel", "T1", "--root", dir], o)).toBe(0);
    expect(out).toEqual([
      "dropped T1 from the landing queue (it was queued); nothing was undone",
    ]);
    expect(readLandQueue(dir)).toEqual([]);
    expect(events(dir, LAND_CANCELLED_EVENT)).toHaveLength(1);
    expect(await runLandCommand(["cancel", "T1", "--root", dir], o)).toBe(1);
    expect(err).toEqual(["T1 is not on the landing queue here"]);
    expect(await cancelLanding(dir, "T1")).toBeUndefined();
  });

  test("probePush: a reachable origin can be pushed to; a missing one cannot", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\n");
    expect(probePush(dir).ok).toBe(true);
    git(dir, "remote", "set-url", "origin", join(base, "no-such-origin.git"));
    const p = probePush(dir);
    expect(p.ok).toBe(false);
    expect(p.reason).toMatch(/^git push --dry-run origin main: (fatal|error):/);
  });

  test("land setup records this machine when it can push, else the other paired Sector", async () => {
    const run = async (
      dir: string,
      ok: boolean,
      extra: string[] = [],
      sector = "macos",
    ) => {
      const out: string[] = [];
      const code = await runLandCommand(["setup", "--root", dir, ...extra], {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        land: { sector },
        sectors: ["windows", "macos"],
        canPush: () => ({ ok, reason: ok ? "can push main" : "denied" }),
      });
      return {
        code,
        out,
        ops: readFileSync(join(dir, ".fleet", "ops.toml"), "utf8"),
      };
    };
    // An inline land setting without a machine: this machine can push, so it is recorded.
    const a = (await repo("land = { auto = true }\n")).repo;
    const ra = await run(a, true);
    expect(ra.code).toBe(0);
    expect(ra.ops).toContain('land = { machine = "macos", auto = true }');
    expect(ra.out[0]).toContain('recorded machine = "macos" (can push main)');
    // A [land] table, on a machine that cannot push: the other paired Sector lands.
    const b = (await repo("[land]\nauto = true\n")).repo;
    const rb = await run(b, false);
    expect(rb.code).toBe(0);
    expect(parseCharter(rb.ops).land.machine).toBe("windows");
    expect(rb.out[0]).toContain("this machine (macos) cannot push: denied");
    // Already recorded: left alone, and a second run changes nothing.
    expect((await run(b, false)).out[0]).toContain(
      "already has a land setting; windows lands for it",
    );
    // Recorded as this machine, which cannot push: said, exit 1.
    const rc = await run(b, false, [], "windows");
    expect(rc.code).toBe(1);
    expect(rc.out[0]).toContain("this machine cannot push: denied");
    // --machine changes it.
    const rd = await run(b, false, ["--machine", "macos"]);
    expect(rd.out[0]).toContain(
      "changed the landing machine from windows to macos",
    );
    expect(parseCharter(rd.ops).land.machine).toBe("macos");
    // No land setting at all: written with the machine in it.
    const e = (await repo("")).repo;
    const re = await run(e, true);
    expect(re.ops).toContain('land = { auto = true, machine = "macos" }');
    // Cannot push, and no single other Sector: no machine recorded, exit 1.
    const f = (await repo("land = { auto = true }\n")).repo;
    const out: string[] = [];
    const code = await runLandCommand(["setup", "--root", f], {
      ...quiet,
      out: (l) => out.push(l),
      land: { sector: "macos" },
      sectors: ["windows", "macos", "linux"],
      canPush: () => ({ ok: false, reason: "denied" }),
    });
    expect(code).toBe(1);
    expect(out[0]).toContain("run fleetctl land setup --machine <sector>");
    expect(
      parseCharter(readFileSync(join(f, ".fleet", "ops.toml"), "utf8")).land
        .machine,
    ).toBeUndefined();
  });

  test("landTableFor and addLandMachine keep every form a valid charter", () => {
    expect(landTableFor("MemPalace", "windows")).toBe(
      'land = { auto = true, push = false, machine = "windows" }',
    );
    expect(landTableFor("FleetCommand", "windows")).toBe(
      'land = { auto = true, machine = "windows", after = ["sectors: git pull --ff-only && bun run upgrade"] }',
    );
    const file = join(base, `ops${n++}.toml`);
    writeFileSync(file, "schema_version = 1\nland = {}\n");
    expect(addLandMachine(file, "windows").result).toBe("added");
    expect(parseCharter(readFileSync(file, "utf8")).land.machine).toBe(
      "windows",
    );
    expect(addLandMachine(file, "macos")).toEqual({
      result: "present",
      machine: "windows",
    });
  });
});

describe("bug B48: every landing puts the insignia back on each machine's Herdr app", () => {
  test("the icon step runs here and on the other machines; its trouble is a warning, never stuck", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n");
    const ran: string[] = [];
    const s = stubs({
      icon: true,
      run: async (cmd, args) => {
        ran.push([cmd, ...args].join(" "));
        return { code: 0, output: "icon: herdr-app unchanged" };
      },
      onSectors: async (_root, command) => {
        ran.push(`sectors ${command}`);
        return [
          { sector: "macos", code: 0, output: "" },
          { sector: "rog", code: 1, output: "could not swap" },
          { sector: "ghost", code: 0, output: "unreachable", skipped: true },
        ];
      },
    });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual(["T1"]);
    expect(ran).toEqual([LAND_ICON_COMMAND, `sectors ${LAND_ICON_COMMAND}`]);
    const step = events(dir, LAND_STEP_EVENT).find(
      (e) => e.data?.step === "icon",
    );
    expect(step?.data?.ok).toBe(true);
    expect(String(step?.data?.detail)).toContain("macos: exit 0");
    expect(String(step?.data?.detail)).toContain("rog: exit 1");
    const [entry] = readLandQueue(dir);
    expect(entry?.steps).toContain("icon");
    expect(entry?.warnings.join("\n")).toContain("failed on rog");
    expect(entry?.warnings.join("\n")).toContain("not run on ghost");
  });
});

// Task P10.SS1.SH1.T95: the First Mate merges by hand and pushes main, so a landing meets a main
// that has moved: on origin, or under it while the merge's check runs.
describe("a landing takes origin's main first", () => {
  const charter =
    '[merge]\npolicy = "merge-commit"\n[land]\nauto = true\nafter = ["sectors: echo up"]\n';

  /** Commit `files` to origin's main from another clone, or merge `branch` there by hand. */
  function onOrigin(
    dir: string,
    origin: string,
    change: { files?: Record<string, string>; branch?: string },
  ): void {
    const other = join(base, `clone${n++}`);
    git(base, "clone", "-q", origin, other);
    if (change.branch !== undefined) {
      git(other, "fetch", "-q", dir, change.branch);
      git(other, "merge", "-q", "--no-ff", "-m", "by hand", "FETCH_HEAD");
    }
    if (change.files !== undefined) commitOnMain(other, change.files);
    git(other, "push", "-q", "origin", "main");
  }

  async function land(dir: string, s: ReturnType<typeof stubs>) {
    await enqueueLanding(dir, "T1", s);
    return runLandQueue(dir, s);
  }

  // Task P10.SS1.SH1.T179: a branch merged by hand and pushed leaves the queue quietly: done in the
  // plan, no merge, no teardown, no after steps, nothing pushed.
  test("a branch merged by hand and pushed: marked done, the queue is left, nothing else runs", async () => {
    const { repo: dir, origin } = await repo(charter);
    onOrigin(dir, origin, { branch: "fleet/cmd/T1" });
    const byHand = head(origin);
    const s = stubs();
    const r = await land(dir, s);
    expect(r.landed).toEqual([]);
    expect(r.passed.map((p) => p.task)).toEqual(["T1"]);
    expect(head(origin)).toBe(byHand);
    expect(findItem(requirePlan(dir), "T1").status).toBe("done");
    expect(readLandQueue(dir)).toEqual([]);
    expect(s.calls).toEqual([]);
  });

  test("origin and main have both moved on: origin's main is merged in, then the branch", async () => {
    const { repo: dir, origin } = await repo(charter);
    onOrigin(dir, origin, { files: { "theirs.txt": "pushed by hand\n" } });
    commitOnMain(dir, { "ours.txt": "local\n" });
    const s = stubs();
    expect((await land(dir, s)).landed).toEqual(["T1"]);
    for (const f of ["theirs.txt", "ours.txt", "T1.txt"])
      expect(existsSync(join(dir, f))).toBe(true);
    expect(head(origin)).toBe(head(dir));
    expect(git(dir, "status", "--porcelain", "--untracked-files=no")).toBe("");
  });

  test("main not checked out anywhere still takes origin's main", async () => {
    const { repo: dir, origin } = await repo(charter);
    onOrigin(dir, origin, { files: { "theirs.txt": "pushed by hand\n" } });
    git(dir, "checkout", "-q", "--detach");
    const s = stubs();
    expect((await land(dir, s)).landed).toEqual(["T1"]);
    expect(git(dir, "show", "main:theirs.txt")).toBe("pushed by hand");
    expect(head(origin)).toBe(head(dir));
  });

  test("a real conflict with origin's main stops, naming the file, and moves nothing", async () => {
    const { repo: dir, origin } = await repo(charter);
    onOrigin(dir, origin, { files: { "shared.txt": "theirs\n" } });
    commitOnMain(dir, { "shared.txt": "ours\n" });
    const before = [head(dir), head(origin)];
    const s = stubs();
    const r = await land(dir, s);
    expect(r.landed).toEqual([]);
    expect(r.stuck).toEqual([
      {
        task: "T1",
        step: "merge",
        reason:
          "main and origin's main conflict in shared.txt; merge origin/main into main by hand, then run fleetctl land retry T1",
      },
    ]);
    expect([head(dir), head(origin)]).toEqual(before);
    expect(s.calls).toEqual([]);
  });

  test("push = false never takes origin's main", async () => {
    const { repo: dir, origin } = await repo(
      '[merge]\npolicy = "merge-commit"\n[land]\nauto = true\npush = false\n',
    );
    onOrigin(dir, origin, { files: { "theirs.txt": "not ours to take\n" } });
    expect((await land(dir, stubs())).landed).toEqual(["T1"]);
    expect(existsSync(join(dir, "theirs.txt"))).toBe(false);
  });

  test("main moves by hand while the merge's check runs: the merge is run again", async () => {
    const script = join(base, `move${n++}.ts`);
    const dir0 = join(base, `r${n}`);
    writeFileSync(
      script,
      `import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
const dir = ${JSON.stringify(dir0)};
if (!existsSync(dir + "/hand.txt")) {
  writeFileSync(dir + "/hand.txt", "by hand\\n");
  for (const a of [["add", "hand.txt"], ["commit", "-q", "-m", "by hand"]])
    if (spawnSync("git", a, { cwd: dir }).status !== 0) process.exit(1);
}
`,
    );
    const { repo: dir, origin } = await repo(
      `[verify]\ncheck = 'bun ${script.replaceAll("\\", "/")}'\n${charter}`,
    );
    expect(dir).toBe(dir0);
    const s = stubs();
    const r = await land(dir, s);
    expect(r.stuck).toEqual([]);
    expect(r.landed).toEqual(["T1"]);
    for (const f of ["hand.txt", "T1.txt"])
      expect(existsSync(join(dir, f))).toBe(true);
    expect(head(origin)).toBe(head(dir));
    expect(s.calls).toContain("sectors echo up");
  });

  test("origin moves between the merge and the push: taken in, then pushed", async () => {
    const { repo: dir, origin } = await repo(charter);
    const s = stubs();
    s.teardown = async () => {
      onOrigin(dir, origin, { files: { "late.txt": "late\n" } });
      return "closed 1 terminal(s)";
    };
    const r = await land(dir, s);
    expect(r.stuck).toEqual([]);
    expect(r.landed).toEqual(["T1"]);
    expect(existsSync(join(dir, "late.txt"))).toBe(true);
    expect(head(origin)).toBe(head(dir));
    expect(s.calls).toContain("sectors echo up");
  });
});

// Task P10.SS1.SH1.T103: the Mac accepted and merged two Tasks; the PC's queue picked them up from the
// shared plan and failed every ten minutes on a branch only the Mac had. A Task is landed only on the
// machine that holds its branch, and one whose branch is already in origin's main is skipped.
describe("a Task is landed only on the machine that holds its branch", () => {
  const ff = '[land]\nauto = true\nafter = ["sectors: echo up"]\n';
  const pc = (extra: LandOptions = {}) => stubs({ sector: "pc", ...extra });

  /** The Mac merges `fleet/cmd/T1` from `dir` into origin's main and pushes it (`push` also pushes the branch). */
  function macLands(dir: string, origin: string, o: { ffwd?: boolean } = {}) {
    const mac = join(base, `mac${n++}`);
    git(base, "clone", "-q", origin, mac);
    git(mac, "fetch", "-q", dir, "fleet/cmd/T1:fleet/cmd/T1");
    if (o.ffwd) {
      git(mac, "merge", "-q", "--ff-only", "fleet/cmd/T1");
      git(mac, "push", "-q", "origin", "fleet/cmd/T1");
    } else
      git(
        mac,
        "merge",
        "-q",
        "--no-ff",
        "-m",
        "Merge branch 'fleet/cmd/T1'",
        "fleet/cmd/T1",
      );
    git(mac, "push", "-q", "origin", "main");
  }

  const queued = (dir: string) => readLandQueue(dir).map((e) => e.task);

  /** A Mac clone of origin holding `fleet/cmd/T1` from `dir`, with the same plan and charter. */
  function macHolds(dir: string, origin: string): string {
    const mac = join(base, `mac${n++}`);
    git(base, "clone", "-q", origin, mac);
    git(mac, "fetch", "-q", dir, "fleet/cmd/T1:fleet/cmd/T1");
    cpSync(join(dir, ".fleet"), join(mac, ".fleet"), { recursive: true });
    return mac;
  }

  // Task P10.SS1.SH1.T235: on 21 Dec the PC queued P10.SS1.SH1.T229, built on the Mac, then passed
  // it over because the plan named the Mac, and the Mac never lands for the spacedock: accepted work
  // sat nowhere. A branch the Mac pushed to origin is landed by the PC.
  test("a branch built on the Mac and pushed to origin: the PC takes it from origin and lands it", async () => {
    const { repo: dir, origin } = await repo(ff);
    await setItem(dir, "T1", { machine: "mac" });
    const mac = macHolds(dir, origin);
    git(mac, "push", "-q", "origin", "fleet/cmd/T1");
    git(dir, "branch", "-D", "fleet/cmd/T1");
    const s = pc();
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.passed).toEqual([]);
    expect(r.stuck).toEqual([]);
    expect(r.landed).toEqual(["T1"]);
    expect(existsSync(join(dir, "T1.txt"))).toBe(true);
    expect(head(origin)).toBe(head(dir));
    expect(findItem(requirePlan(dir), "T1").status).toBe("done");
  });

  test("a branch only on the Mac: the PC merges nothing and keeps it shown; once the Mac hands it over, the PC lands it", async () => {
    const { repo: dir, origin } = await repo(ff);
    await setItem(dir, "T1", { machine: "mac" });
    const mac = macHolds(dir, origin);
    git(dir, "branch", "-D", "fleet/cmd/T1");
    const before = [head(dir), head(origin)];
    const s = pc();
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual([]);
    expect(r.passed).toEqual([]);
    expect(r.stuck).toEqual([
      {
        task: "T1",
        step: "merge",
        reason:
          "fleet/cmd/T1 is on mac, not on origin and not on this machine (pc); it lands once mac pushes it",
      },
    ]);
    expect(queued(dir)).toEqual(["T1"]);
    expect([head(dir), head(origin)]).toEqual(before);
    expect(findItem(requirePlan(dir), "T1").status).not.toBe("done");
    expect(s.calls).toEqual([]);
    // The PC's next pass looks again and still waits: nothing merged, nothing dropped.
    await landPass(dir, "dock", s);
    expect(readLandQueue(dir)[0]?.state).toBe("stuck");

    // The Mac does not land for the spacedock: its pass hands the branch over to origin.
    writeFileSync(
      join(mac, ".fleet", "ops.toml"),
      `schema_version = 1\n\n${ff.replace("[land]\n", '[land]\nmachine = "pc"\n')}`,
    );
    const m = stubs({ sector: "mac" });
    expect(await landPass(mac, "dock", m)).toEqual([]);
    expect(events(mac, LAND_HANDED_EVENT).map((e) => e.data?.task)).toEqual([
      "T1",
    ]);
    expect(git(origin, "rev-parse", "fleet/cmd/T1")).toBe(
      head(mac, "fleet/cmd/T1"),
    );
    // A second pass pushes nothing new.
    await landPass(mac, "dock", m);
    expect(events(mac, LAND_HANDED_EVENT)).toHaveLength(1);

    // The PC's next pass takes it from origin and lands it.
    await landPass(dir, "dock", s);
    expect(readLandQueue(dir)[0]?.state).toBe("landed");
    expect(existsSync(join(dir, "T1.txt"))).toBe(true);
    expect(head(origin)).toBe(head(dir));
    expect(findItem(requirePlan(dir), "T1").status).toBe("done");
  });

  test("already merged on the Mac and pushed: skipped, done in the plan, no after steps run again", async () => {
    const { repo: dir, origin } = await repo(ff);
    await setItem(dir, "T1", { machine: "mac" });
    macLands(dir, origin);
    git(dir, "branch", "-D", "fleet/cmd/T1");
    const s = pc();
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual([]);
    expect(r.stuck).toEqual([]);
    expect(r.passed[0]?.reason).toBe(
      "fleet/cmd/T1 is not on this machine (pc) and is already in origin's main: another machine landed it",
    );
    expect(queued(dir)).toEqual([]);
    expect(findItem(requirePlan(dir), "T1").status).toBe("done");
    expect(s.calls).toEqual([]);
  });

  test("fast-forwarded into origin's main with no merge commit, and no machine named: not passed as landed elsewhere; taken from origin and landed here", async () => {
    const { repo: dir, origin } = await repo(ff);
    macLands(dir, origin, { ffwd: true });
    git(dir, "branch", "-D", "fleet/cmd/T1");
    const s = pc();
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    // Task P30.SS1.SH1.T67: a fast-forward leaves nothing in the commits to tell it from a branch moved up
    // to main, and this machine has no record of the work, so it is not passed as landed elsewhere. It
    // takes origin's branch and lands it itself: the merge finds it in main already, and the Task is done.
    expect(r.passed).toEqual([]);
    expect(r.stuck).toEqual([]);
    expect(r.landed).toEqual(["T1"]);
    expect(findItem(requirePlan(dir), "T1").status).toBe("done");
  });

  test("a branch name whose commits are not here (the commit-tree failure): not merged, kept shown until handed over", async () => {
    const { repo: dir, origin } = await repo(ff);
    git(dir, "branch", "-D", "fleet/cmd/T1");
    const ref = join(dir, ".git", "refs", "heads", "fleet", "cmd", "T1");
    mkdirSync(join(ref, ".."), { recursive: true });
    writeFileSync(ref, `${"1234567890".repeat(4)}\n`);
    const before = head(origin);
    const s = pc();
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.passed).toEqual([]);
    expect(r.stuck[0]?.reason).toBe(
      "fleet/cmd/T1 is named here but its commits are not on this machine (pc); the machine that built it lands it",
    );
    expect(readLandQueue(dir)[0]?.elsewhere).toBe(true);
    expect(head(origin)).toBe(before);
    expect(s.calls).toEqual([]);
  });

  // Task P10.SS1.SH1.T235: accepted work on another machine is never dropped from the queue; it stays
  // shown, and the First Mate is woken once it has waited 10 minutes.
  test("a stuck entry whose branch is on another machine stays on the queue and wakes the First Mate", async () => {
    const { repo: dir } = await repo(ff);
    await setItem(dir, "T1", { machine: "mac" });
    git(dir, "branch", "-D", "fleet/cmd/T1");
    const file = join(landDir(dir), "queue.json");
    const old = new Date(Date.now() - 3600_000).toISOString();
    mkdirSync(landDir(dir), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        schema_version: 1,
        entries: [
          {
            task: "T1",
            accepted_at: old,
            state: "stuck",
            steps: [],
            step: "merge",
            reason: "git commit-tree failed: fatal: not a valid object name",
            catchups: 0,
            warnings: [],
            updated_at: old,
          },
        ],
      }),
    );
    const s = pc();
    const wakes = await landPass(dir, "dock", s);
    expect(wakes.map((w) => w.line).join("\n")).toContain("T1");
    expect(queued(dir)).toEqual(["T1"]);
    expect(events(dir, LAND_PASSED_EVENT)).toEqual([]);
  });

  test("a stuck entry whose branch is already in origin's main is dropped by the watcher's pass, with no wake", async () => {
    const { repo: dir, origin } = await repo(ff);
    await setItem(dir, "T1", { machine: "mac" });
    macLands(dir, origin);
    git(dir, "branch", "-D", "fleet/cmd/T1");
    const file = join(landDir(dir), "queue.json");
    const old = new Date(Date.now() - 3600_000).toISOString();
    mkdirSync(landDir(dir), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        schema_version: 1,
        entries: [
          {
            task: "T1",
            accepted_at: old,
            state: "stuck",
            steps: [],
            step: "merge",
            reason: "git commit-tree failed: fatal: not a valid object name",
            catchups: 0,
            warnings: [],
            updated_at: old,
          },
        ],
      }),
    );
    const s = pc();
    expect(await landPass(dir, "dock", s)).toEqual([]);
    expect(queued(dir)).toEqual([]);
    expect(events(dir, LAND_PASSED_EVENT).map((e) => e.data?.task)).toEqual([
      "T1",
    ]);
  });

  test("the machine that holds the branch lands it, whatever machine the plan names", async () => {
    const { repo: dir, origin } = await repo(ff);
    await setItem(dir, "T1", { machine: "mac" });
    const s = pc();
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual(["T1"]);
    expect(r.passed).toEqual([]);
    expect(head(origin)).toBe(head(dir));
    expect(s.calls).toContain("sectors echo up");
  });
});

// Task P10.SS1.SH1.T163: on 19 Dec the PC landed P21.SS3.SH1.T2, built on the ROG with its branch pushed
// only to GitHub. It logged `no branch to merge`, marked the Task done, tore it down and pushed, and the
// branch, 7 commits ahead of origin's main, was never merged. Origin's Task branch is fetched before
// deciding: a branch only on origin lands here; a branch that exists nowhere is stuck, never done.
describe("a Task whose branch is only on origin lands; one whose branch is nowhere stays stuck", () => {
  const ff = '[land]\nauto = true\nafter = ["sectors: echo up"]\n';
  const pc = (extra: LandOptions = {}) => stubs({ sector: "pc", ...extra });

  /** The ROG pushed `fleet/cmd/T1` to origin; this machine has neither the branch nor its commits. */
  function onlyOnOrigin(dir: string, origin: string): string {
    const rog = join(base, `rog${n++}`);
    git(base, "clone", "-q", origin, rog);
    git(rog, "fetch", "-q", dir, "fleet/cmd/T1:fleet/cmd/T1");
    git(rog, "push", "-q", "origin", "fleet/cmd/T1");
    const tip = head(rog, "fleet/cmd/T1");
    forgetBranch(dir);
    return tip;
  }

  /** Delete `fleet/cmd/T1` here and drop its commits, as on a machine that never had them. */
  function forgetBranch(dir: string) {
    git(dir, "branch", "-D", "fleet/cmd/T1");
    git(dir, "reflog", "expire", "--expire=now", "--all");
    git(dir, "gc", "-q", "--prune=now");
  }

  for (const machine of [undefined, "pc"])
    test(`a branch only on origin (plan machine ${machine ?? "not set"}): the PC takes it, merges, marks done and pushes`, async () => {
      const { repo: dir, origin } = await repo(ff);
      if (machine !== undefined) await setItem(dir, "T1", { machine });
      const tip = onlyOnOrigin(dir, origin);
      expect(
        spawnSync("git", ["cat-file", "-e", `${tip}^{commit}`], { cwd: dir })
          .status,
      ).not.toBe(0);
      const s = pc();
      await enqueueLanding(dir, "T1", s);
      const r = await runLandQueue(dir, s);
      expect(r.stuck).toEqual([]);
      expect(r.passed).toEqual([]);
      expect(r.landed).toEqual(["T1"]);
      expect(git(dir, "merge-base", "--is-ancestor", tip, "main")).toBe("");
      expect(existsSync(join(dir, "T1.txt"))).toBe(true);
      expect(head(origin)).toBe(head(dir));
      expect(findItem(requirePlan(dir), "T1").status).toBe("done");
      const merge = events(dir, LAND_STEP_EVENT).find(
        (e) => e.data?.step === "merge",
      );
      expect(String(merge?.data?.detail)).toMatch(/^merged into main/);
      expect(s.calls).toEqual(["teardown T1", "sectors echo up"]);
    });

  test("a branch only on origin and [land] push = false: origin's branch is still fetched and landed", async () => {
    const { repo: dir, origin } = await repo(
      "[land]\nauto = true\npush = false\n",
    );
    const tip = onlyOnOrigin(dir, origin);
    const s = pc();
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual(["T1"]);
    expect(git(dir, "merge-base", "--is-ancestor", tip, "main")).toBe("");
    expect(findItem(requirePlan(dir), "T1").status).toBe("done");
  });

  // Task P10.SS1.SH1.T179: a branch that exists nowhere is dropped with one line, never retried.
  test("a branch that exists nowhere: dropped from the queue with one line, not done, not torn down, nothing pushed", async () => {
    const { repo: dir, origin } = await repo(ff);
    forgetBranch(dir);
    const before = [head(dir), head(origin)];
    const lines: string[] = [];
    const s = pc({ log: (l) => lines.push(l) });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual([]);
    expect(r.stuck).toEqual([]);
    expect(r.passed).toEqual([
      {
        task: "T1",
        reason:
          "fleet/cmd/T1 exists nowhere: not on this machine (pc) and not on origin; nothing was merged, so the Task is not done",
      },
    ]);
    expect(findItem(requirePlan(dir), "T1").status).not.toBe("done");
    expect([head(dir), head(origin)]).toEqual(before);
    expect(s.calls).toEqual([]);
    expect(readLandQueue(dir)).toEqual([]);
    expect(lines.filter((l) => l.includes("exists nowhere"))).toHaveLength(1);
  });

  test("a merge that says it is done but leaves the branch out of main is stuck, never done", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n");
    const s = pc({
      merge: async (_root, task): Promise<MergeResult> => ({
        outcome: "up-to-date",
        ship: "S1",
        branch: "main",
        task,
        head: "",
        files: [],
        warnings: [],
      }),
    });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual([]);
    expect(r.stuck[0]?.reason).toBe(
      "fleet/cmd/T1 is not in main after the merge (up-to-date); the Task is not done",
    );
    expect(findItem(requirePlan(dir), "T1").status).not.toBe("done");
    expect(s.calls).toEqual([]);
  });
});

// Task P10.SS1.SH1.T179: on 19 Dec the PC's queue held Tasks the First Mate had merged by hand; the
// worker had merged main into its branch afterwards, so the branch tip was no ancestor of main and
// repair workers re-ran the check for hours. Changes already in main leave the queue quietly.
describe("a Task whose changes are already in main leaves the queue; no repair worker on a degraded machine", () => {
  const ff = "[land]\nauto = true\npush = false\n";

  /** Merge T1 into main by hand, push, move main on, then merge main back into T1's branch. */
  function mergedByHandThenMainIntoBranch(dir: string) {
    git(dir, "merge", "--no-ff", "-q", "-m", "hand merge", "fleet/cmd/T1");
    commitOnMain(dir, { "other.txt": "x\n" });
    git(dir, "push", "-q", "origin", "main");
    const wt = join(base, `wt${n++}`);
    git(dir, "worktree", "add", "-q", wt, "fleet/cmd/T1");
    git(wt, "merge", "-q", "-m", "merge main", "main");
    git(dir, "worktree", "remove", "--force", wt);
  }

  test("merged by hand, then main merged into the branch: nothing runs, the Task is done and off the queue", async () => {
    const { repo: dir } = await repo(ff);
    mergedByHandThenMainIntoBranch(dir);
    // the branch tip is an ancestor of main only if main merged it: here it is not
    commitOnMain(dir, { "later.txt": "y\n" });
    git(dir, "push", "-q", "origin", "main");
    const mainBefore = head(dir);
    const s = stubs({
      sector: "pc",
      merge: async () => {
        throw new Error("the merge must not run");
      },
    });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual([]);
    expect(r.stuck).toEqual([]);
    expect(r.catchingUp).toEqual([]);
    expect(r.passed.map((p) => p.task)).toEqual(["T1"]);
    expect(findItem(requirePlan(dir), "T1").status).toBe("done");
    expect(readLandQueue(dir)).toEqual([]);
    expect(head(dir)).toBe(mainBefore);
    expect(s.calls).toEqual([]);
  });

  test("a branch with changes main lacks still lands", async () => {
    const { repo: dir } = await repo(ff);
    const s = stubs({ sector: "pc" });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual(["T1"]);
    expect(existsSync(join(dir, "T1.txt"))).toBe(true);
  });

  test("a conflicting landing on a machine marked degraded is stuck: no repair worker is sent", async () => {
    const { repo: dir } = await repo(ff);
    writeFileSync(
      join(dir, ".fleet", "ops.toml"),
      `${[
        "schema_version = 1",
        "[land]",
        "auto = true",
        "push = false",
        "[director]",
        "start = true",
        "[director.caps]",
        "claude-code = 1",
        "[[director.machines]]",
        'name = "pc"',
        "min_cloud = 1",
        "min_local = 1",
        'degraded = "disk is full"',
      ].join("\n")}\n`,
    );
    commitOn(dir, "T1", { "shared.txt": "branch side\n" });
    await acceptItem(dir, "T1", "good work");
    commitOnMain(dir, { "shared.txt": "main side\n" });
    const s = stubs({ sector: "pc" });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.catchingUp).toEqual([]);
    expect(r.stuck.map((x) => x.task)).toEqual(["T1"]);
    expect(r.stuck[0]?.reason).toContain("marked degraded: disk is full");
    expect(s.calls).not.toContain("catch-up T1");
    expect(readLandQueue(dir)[0]?.state).toBe("stuck");
  });
});

// Task P10.SS1.SH1.T235: a catch-up worker agent was started for a test timeout or a flaky test when
// the branch only added notes. A notes-only branch (markdown, .scratch/) never gets one: a failed
// check is run again, and a check that keeps failing, a conflict or a moved main leaves it stuck.
describe("a notes-only branch gets no catch-up worker", () => {
  const timeout =
    "the merged tree fails the repository's check at step `test` (exit 1):\ngroup 3 of 4 ran past its time limit";

  async function notesRepo(): Promise<string> {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n", []);
    await addItem(dir, { level: "task", id: "N1", parent: "S1", title: "N" });
    commitOn(dir, "N1", {
      "notes.md": "what we found\n",
      // The plan in git, as a copy that committed everything carries it.
      ".fleet-plan/plan.json": "{}\n",
    });
    await acceptItem(dir, "N1", "good notes");
    return dir;
  }

  /** A merge whose check times out `fails` times, then the real merge. */
  function flaky(fails: number) {
    let calls = 0;
    return {
      count: () => calls,
      merge: async (root: string, task: string): Promise<MergeResult> => {
        calls++;
        if (calls <= fails) throw new Error(timeout);
        const { mergeTask } = await import("../src/ship-merge.ts");
        return mergeTask(root, task, {});
      },
    };
  }

  test("a check that times out is run again and lands; no agent is started", async () => {
    const dir = await notesRepo();
    expect(notesOnly(dir, "N1")).toBe(true);
    const f = flaky(MAX_NOTE_RETRIES);
    const s = stubs({ merge: f.merge });
    await enqueueLanding(dir, "N1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual(["N1"]);
    expect(f.count()).toBe(MAX_NOTE_RETRIES + 1);
    expect(s.calls.some((c) => c.startsWith("catch-up"))).toBe(false);
    expect(events(dir, LAND_RETRY_EVENT).map((e) => e.data?.attempt)).toEqual([
      1, 2,
    ]);
    expect(events(dir, "land.catchup")).toEqual([]);
    expect(existsSync(join(dir, "notes.md"))).toBe(true);
  });

  test("a check that keeps failing is left stuck with no agent; land retry runs it again", async () => {
    const dir = await notesRepo();
    const f = flaky(99);
    const s = stubs({ merge: f.merge });
    await enqueueLanding(dir, "N1", s);
    const r = await runLandQueue(dir, s);
    expect(r.landed).toEqual([]);
    expect(r.catchingUp).toEqual([]);
    expect(r.stuck.map((x) => x.task)).toEqual(["N1"]);
    expect(r.stuck[0]?.reason).toContain("changes notes only");
    expect(r.stuck[0]?.reason).toContain("fleetctl land retry N1");
    expect(f.count()).toBe(MAX_NOTE_RETRIES + 1);
    expect(s.calls.some((c) => c.startsWith("catch-up"))).toBe(false);
    const [w] = landStatus(dir);
    expect(w?.state).toBe("stuck");
    expect(w?.catchups).toBe(0);
  });

  test("a conflict is stuck at once with no agent", async () => {
    const dir = await notesRepo();
    commitOnMain(dir, { "notes.md": "main's notes\n" });
    const s = stubs();
    await enqueueLanding(dir, "N1", s);
    const r = await runLandQueue(dir, s);
    expect(r.stuck[0]?.reason).toContain("changes notes only");
    expect(s.calls.some((c) => c.startsWith("catch-up"))).toBe(false);
    expect(events(dir, LAND_RETRY_EVENT)).toEqual([]);
  });

  test("a branch that changes code still gets its catch-up worker", async () => {
    const { repo: dir } = await repo("[land]\nauto = true\npush = false\n");
    commitOn(dir, "T1", { "notes.md": "and code\n" });
    expect(notesOnly(dir, "T1")).toBe(false);
    const s = stubs({
      merge: async () => {
        throw new Error(timeout);
      },
    });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.catchingUp.map((c) => c.task)).toEqual(["T1"]);
    expect(s.calls).toEqual(["catch-up T1"]);
  });
});

// Task P31.SS1.SH1.T32: a failed step is said at once, and only the failed test files run on main.
describe("a landing names the failed test at once and tries only its file on main", () => {
  /**
   * A repository checked by `bun test`: `a.test.ts` passes while `value.txt` says "good", `b.test.ts` always
   * passes, and each writes its name to `ran` when it runs. The branch of T1 makes `value.txt` bad.
   */
  async function checked(): Promise<{ dir: string; ran: string }> {
    const { repo: dir } = await repo(
      '[merge]\npolicy = "merge-commit"\n\n[land]\nauto = true\npush = false\n',
    );
    const ran = join(base, `ran${n++}.txt`);
    const file = (name: string, holds: string) =>
      `import { expect, test } from "bun:test";\nimport { appendFileSync, readFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(ran)}, "${name}\\n");\ntest("${name} holds", () => {\n  ${holds}\n});\n`;
    commitOnMain(dir, {
      "package.json": `${JSON.stringify({ scripts: { check: "bun run test", test: "bun test" } })}\n`,
      "value.txt": "good\n",
      "a.test.ts": file(
        "a",
        'expect(readFileSync("value.txt", "utf8").trim()).toBe("good");',
      ),
      "b.test.ts": file("b", "expect(1).toBe(1);"),
    });
    commitOn(dir, "T1", { "work.txt": "w\n" });
    const wt = join(base, `wt${n++}`);
    git(dir, "worktree", "add", "-q", wt, "fleet/cmd/T1");
    git(wt, "merge", "-q", "--no-edit", "main");
    writeFileSync(join(wt, "value.txt"), "bad\n");
    git(wt, "commit", "-q", "-am", "break a");
    git(dir, "worktree", "remove", "--force", wt);
    await acceptItem(dir, "T1", "good work");
    return { dir, ran };
  }
  const runs = (ran: string) => readFileSync(ran, "utf8").trim().split("\n");

  test("the status names the test while main is tried, and main runs that file alone", async () => {
    const { dir, ran } = await checked();
    const seen: string[] = [];
    const s = stubs({
      log: (l) => {
        if (l.includes("the check failed"))
          seen.push(...landStatus(dir).map(waitingLine));
      },
    });
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("`bun run test`");
    expect(seen[0]).toContain("a.test.ts: (fail) a holds");
    expect(seen[0]).toContain("trying only a.test.ts on main");
    // The merged tree ran both files; plain main the failed one, then, as it passed, the whole step.
    expect(runs(ran).slice(0, 2).sort()).toEqual(["a", "b"]);
    expect(runs(ran)[2]).toBe("a");
    expect(runs(ran).slice(3).sort()).toEqual(["a", "b"]);
    expect(r.catchingUp[0]?.reason).toContain("the merged tree fails");
    const entry = readLandQueue(dir)[0];
    expect(entry?.failed?.tests).toEqual(["a.test.ts: (fail) a holds"]);
    expect(entry?.failed?.output).toContain("a holds");
    const pending = join(base, "home", "watcher", "wake", "pending");
    const wakes = readdirSync(pending)
      .map((f) => JSON.parse(readFileSync(join(pending, f), "utf8")))
      .filter((w) => w.reason === "landing-step-failed");
    expect(wakes.map((w) => w.line)).toEqual([
      "landing of T1: the check failed at step `bun run test` (exit 1): a.test.ts: (fail) a holds; fleetctl land status",
    ]);
    const out: string[] = [];
    await runLandCommand(["status", "--root", dir], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      land: s,
      start: () => false,
    });
    expect(out.join("\n")).toContain("a holds");
    expect(out.some((l) => l.startsWith("    | "))).toBe(true);
  });

  test("main broken in the same test too: the refusal says main fails it as well", async () => {
    const { dir } = await checked();
    commitOnMain(dir, { "value.txt": "bad\n" });
    const s = stubs();
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.catchingUp).toEqual([]);
    expect(r.stuck[0]?.reason).toContain("fails the check at the same step");
    expect(r.stuck[0]?.reason).toContain("a holds");
    expect(waitingLine(landStatus(dir)[0] as never)).toContain(
      "a.test.ts: (fail) a holds",
    );
  });

  test("main has a test that fails only after another one: the landing says main is at fault", async () => {
    const { dir } = await checked();
    // Whichever of the two runs second fails, as Bun does not run files in name order (task P31.SS1.SH1.T44).
    const second = `import { expect, test } from "bun:test";\ntest("runs first", () => { const g = globalThis as { ran?: boolean }; const ran = g.ran; g.ran = true; expect(ran).toBeUndefined(); });\n`;
    commitOnMain(dir, { "a.test.ts": second, "b.test.ts": second });
    const s = stubs();
    await enqueueLanding(dir, "T1", s);
    const r = await runLandQueue(dir, s);
    expect(r.catchingUp).toEqual([]);
    expect(r.stuck[0]?.reason).toContain("not the branch");
    expect(r.stuck[0]?.reason).toContain("pass there alone");
  });
});
