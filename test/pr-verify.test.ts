import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { main } from "../src/cli.ts";
import { parseCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import {
  guardSectors,
  readFacts,
  verifyItem,
  verifySpacedock,
  mergeRefusal,
} from "../src/pr-verify.ts";
import { findItem, type Plan, readPlan } from "../src/plan-store.ts";
import type { Exec } from "../src/verify-sectors.ts";
import { pairThisMachine } from "./sector-pair.ts";

setDefaultTimeout(120_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-prv-")));
const fleetHome = join(base, "home");
process.env.FLEET_HOME = fleetHome;
afterAll(() => rmSync(base, { recursive: true, force: true }));

const PR = "https://github.com/scratch/demo/pull/7";
const pair = pairThisMachine(fleetHome);
const localSector = pair.local;
const remoteSector = pair.remote;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function fakeGh(
  dir: string,
  exitCode = 0,
): { program: string; log: string; stdin: string } {
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "gh-args.txt");
  const stdin = join(dir, "gh-stdin.txt");
  const js = join(dir, "gh.js");
  writeFileSync(
    js,
    `const fs = require("node:fs");\n` +
      `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n` +
      `if (!process.stdin.isTTY) { try { fs.appendFileSync(${JSON.stringify(stdin)}, fs.readFileSync(0, "utf8")); } catch {} }\n` +
      (exitCode === 0
        ? ""
        : `console.error("gh rejected"); process.exit(${exitCode});\n`),
  );
  const exe = JSON.stringify(process.execPath);
  let program: string;
  if (process.platform === "win32") {
    program = join(dir, "gh.cmd");
    writeFileSync(program, `@echo off\r\n${exe} "${js}" %*\r\n`);
  } else {
    program = join(dir, "gh");
    writeFileSync(program, `#!/bin/sh\nexec ${exe} "${js}" "$@"\n`);
    chmodSync(program, 0o755);
  }
  return { program, log, stdin };
}

function ghCalls(log: string): string[][] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
}

let n = 0;
function scratch() {
  const dir = join(base, `s${++n}`);
  const work = join(dir, "work");
  mkdirSync(work, { recursive: true });
  git(work, "init", "-b", "main");
  git(work, "config", "user.email", "t@example.invalid");
  git(work, "config", "user.name", "t");
  writeFileSync(join(work, "a.txt"), "a\n");
  git(work, "add", "a.txt");
  git(work, "commit", "-m", "first");
  commission(work);
  writeFileSync(
    join(work, ".fleet", "ops.toml"),
    'schema_version = 1\n[merge]\npolicy = "squash"\n[verify]\ncheck = "step-one && step-two"\n',
  );
  git(work, "branch", "fleet/cmd/P1.SS1.SH1.T1");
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
    items: [
      {
        id: "P1",
        level: "epic",
        parent: null,
        title: "E",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1",
        level: "feature",
        parent: "P1",
        title: "F",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        title: "S",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1.SH1.T1",
        level: "task",
        parent: "P1.SS1.SH1",
        title: "Do it",
        status: "review",
        desc: "",
        ref: 1,
        after: [],
        priority: "normal",
        pr: PR,
      },
    ],
  };
  writeFileSync(
    join(work, ".fleet", "ledger", "plan.json"),
    JSON.stringify(plan),
  );
  return work;
}

/** git runs for real; the check steps and `hc` answer as the test says. */
function stub(o: { local?: number; remote?: number; reach?: number }) {
  const calls: string[] = [];
  const exec: Exec = async (cmd, args, opts) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    if (cmd === "git") {
      const r = spawnSync("git", args, { cwd: opts?.cwd, encoding: "utf8" });
      return { code: r.status ?? 1, output: `${r.stdout}${r.stderr}` };
    }
    if (cmd === "hc") {
      const probe = args.includes("--version");
      return probe
        ? { code: o.reach ?? 0, output: "" }
        : { code: o.remote ?? 0, output: "remote\n" };
    }
    return { code: o.local ?? 0, output: "local\n" };
  };
  return { exec, calls };
}

const cfg = { machine: "peer", remotePath: "~/FleetCommand" };
const T = "P1.SS1.SH1.T1";

async function cli(args: string[], gh?: string) {
  const out: string[] = [];
  const err: string[] = [];
  if (gh !== undefined) process.env.FLEETCTL_GH = gh;
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

function verdicts(work: string) {
  const head = git(work, "rev-parse", `refs/heads/fleet/cmd/${T}`);
  return readFacts(work, PR, head);
}

describe("charter key", () => {
  test("verify.check is read and checked", () => {
    expect(
      parseCharter('schema_version = 1\n[verify]\ncheck = "a && b"\n').verify
        .check,
    ).toBe("a && b");
    expect(parseCharter("schema_version = 1\n").verify.check).toBeUndefined();
    expect(() =>
      parseCharter('schema_version = 1\n[verify]\ncheck = "a &&"\n'),
    ).toThrow(/verify.check/);
    expect(() =>
      parseCharter("schema_version = 1\n[verify]\nnope = 1\n"),
    ).toThrow(/verify.nope/);
  });
});

describe("verification", () => {
  test("writes a result for each machine, using the charter's check steps", async () => {
    const work = scratch();
    const s = stub({});
    const item = findItem(readPlan(work) as Plan, T);
    await verifyItem(work, item, { exec: s.exec, config: cfg });
    expect(verdicts(work).verdicts).toEqual({
      [localSector]: "pass",
      [remoteSector]: "pass",
    });
    expect(s.calls.some((c) => c.trim() === "step-one")).toBe(true);
    expect(
      s.calls.some((c) => c.startsWith("hc exec") && c.includes("step-two")),
    ).toBe(true);
    // Verified once: a second pass over the same head does nothing.
    const again = await verifyItem(work, item, { exec: s.exec, config: cfg });
    expect(again.skipped).toBe("already verified");
    // The worktree used for the check is gone.
    expect(git(work, "worktree", "list").split("\n")).toHaveLength(1);
  });

  test("a failed check is a fail; an unreachable machine is not run, never a pass", async () => {
    const work = scratch();
    const item = findItem(readPlan(work) as Plan, T);
    await verifyItem(work, item, {
      exec: stub({ local: 1, reach: 1 }).exec,
      config: cfg,
    });
    expect(verdicts(work).verdicts[localSector]).toBe("fail");
    expect(verdicts(work).verdicts[remoteSector]).toBe("not-run");
    // Still unreachable: no second not-run record.
    const before = readLedger(ledgerPath(work)).records.length;
    await verifyItem(work, item, {
      exec: stub({ local: 1, reach: 1 }).exec,
      config: cfg,
    });
    expect(readLedger(ledgerPath(work)).records.length).toBe(before);
    // Reachable now: the machine is tried again; a local fail is final.
    await verifyItem(work, item, {
      exec: stub({ local: 0 }).exec,
      config: cfg,
    });
    expect(verdicts(work).verdicts).toEqual({
      [localSector]: "fail",
      [remoteSector]: "pass",
    });
  });

  test("a charter without verify.check runs nothing", async () => {
    const work = scratch();
    writeFileSync(
      join(work, ".fleet", "ops.toml"),
      'schema_version = 1\n[merge]\npolicy = "squash"\n',
    );
    const s = stub({});
    const item = findItem(readPlan(work) as Plan, T);
    const r = await verifyItem(work, item, { exec: s.exec, config: cfg });
    expect(r.skipped).toMatch(/no verify\.check/);
    expect(s.calls).toEqual([]);
    expect(verdicts(work).verdicts[localSector]).toBeUndefined();
  });

  test("no paired machine configured means not run", async () => {
    const work = scratch();
    const item = findItem(readPlan(work) as Plan, T);
    await verifyItem(work, item, { exec: stub({}).exec });
    expect(verdicts(work).verdicts[remoteSector]).toBe("not-run");
    expect(verdicts(work).verdicts[localSector]).toBe("pass");
  });

  // G1 of the Linux parity inventory (ADR 0003): a Linux Sector wrote not-run for both machines.
  test("a Linux Sector in paired_sectors is checked here and gates the merge", async () => {
    const work = scratch();
    const lin = join(base, `lin-home-${n}`);
    mkdirSync(lin, { recursive: true });
    writeFileSync(
      join(lin, "settings.json"),
      JSON.stringify({
        schema_version: 1,
        fleet_name: "fc-ubuntu",
        sector: "fc-ubuntu",
        paired_sectors: ["fc-ubuntu", "macos"],
      }),
    );
    const s = stub({});
    const item = findItem(readPlan(work) as Plan, T);
    const r = await verifyItem(work, item, {
      exec: s.exec,
      config: cfg,
      fleetHome: lin,
    });
    expect(r.outcomes.map((o) => [o.sector, o.result])).toEqual([
      ["fc-ubuntu", "pass"],
      ["macos", "pass"],
    ]);
    expect(verdicts(work).verdicts).toEqual({
      "fc-ubuntu": "pass",
      macos: "pass",
    });
    const hc = s.calls.filter((c) => c.startsWith("hc exec --on peer"));
    expect(hc.some((c) => c.includes(" zsh -lc "))).toBe(true);
    const facts = verdicts(work);
    // The fleet's list gates the merge: only the approval is missing.
    expect(mergeRefusal(facts, guardSectors({ fleetHome: lin }))).toMatch(
      /no approval/,
    );
    // The default list would still want windows.
    expect(mergeRefusal(facts)).toMatch(/windows \(no result\)/);
  });

  test("the watcher job needs the charter key", async () => {
    const work = scratch();
    const s = stub({});
    const r = await verifySpacedock(work, { exec: s.exec });
    expect(r).toHaveLength(1);
    expect(r[0]?.outcomes.map((o) => o.sector)).toEqual(pair.sectors);
    writeFileSync(join(work, ".fleet", "ops.toml"), "schema_version = 1\n");
    const w2 = scratch();
    writeFileSync(join(w2, ".fleet", "ops.toml"), "schema_version = 1\n");
    expect(await verifySpacedock(w2, { exec: s.exec })).toHaveLength(0);
  });
});

describe("fleetctl pr approve and merge", () => {
  test("approves through the forge review interface and merges with passes on both machines; refuses without either", async () => {
    const work = scratch();
    const gh = fakeGh(join(base, `gh${n}`));
    const item = findItem(readPlan(work) as Plan, T);
    const head = git(work, "rev-parse", `refs/heads/fleet/cmd/${T}`);

    // Nothing recorded: refused, and gh is never called.
    let r = await cli(["pr", "merge", "--task", T, "--root", work], gh.program);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toMatch(/no recorded pass/);
    expect(ghCalls(gh.log)).toEqual([]);

    // Approval submits an approving review via gh and writes pr.approve; merge still refuses without passes.
    r = await cli(["pr", "approve", "--task", T, "--root", work], gh.program);
    expect(r.code).toBe(0);
    expect(ghCalls(gh.log)).toEqual([["pr", "review", PR, "--approve"]]);
    r = await cli(["pr", "merge", "--task", T, "--root", work], gh.program);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toMatch(/no recorded pass/);

    // A pass on one machine only: merge is still refused, no merge call sent to gh.
    await verifyItem(work, item, {
      exec: stub({ reach: 1 }).exec,
      config: cfg,
    });
    r = await cli(["pr", "merge", "--task", T, "--root", work], gh.program);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain(remoteSector);
    expect(ghCalls(gh.log)).toEqual([["pr", "review", PR, "--approve"]]);

    // Both pass: merged.
    await verifyItem(work, item, { exec: stub({}).exec, config: cfg });
    r = await cli(["pr", "merge", "--task", T, "--root", work], gh.program);
    expect(r.code).toBe(0);
    expect(r.out.join("\n")).toContain(PR);
    expect(ghCalls(gh.log)).toEqual([
      ["pr", "review", PR, "--approve"],
      ["pr", "merge", PR, "--squash", "--match-head-commit", head],
    ]);
    const kinds = readLedger(ledgerPath(work)).records.map((x) => x.kind);
    expect(kinds).toContain("pr.approve");
    expect(kinds).toContain("pr.merge");
    // A second merge is refused without calling gh again.
    const again = await cli(
      ["pr", "merge", "--task", T, "--root", work],
      gh.program,
    );
    expect(again.code).toBe(1);
    expect(again.err.join("\n")).toMatch(/already merged/);
    expect(ghCalls(gh.log)).toHaveLength(2);
    // The First Mate is woken.
    const pending = join(fleetHome, "watcher", "wake", "pending");
    expect(readdirSync(pending).length).toBe(1);
  });

  test("pr approve passes an optional body on stdin and writes nothing when gh or the forge refuses", async () => {
    const work = scratch();
    const okGh = fakeGh(join(base, `gh-body-${n}`));
    const ok = await cli(
      ["pr", "approve", "--task", T, "--body", "Looks good", "--root", work],
      okGh.program,
    );
    expect(ok.code).toBe(0);
    expect(ghCalls(okGh.log)).toEqual([
      ["pr", "review", PR, "--approve", "--body-file", "-"],
    ]);
    expect(readFileSync(okGh.stdin, "utf8")).toBe("Looks good");

    const badWork = scratch();
    const failGh = fakeGh(join(base, `gh-fail-${n}`), 1);
    const failed = await cli(
      ["pr", "approve", "--task", T, "--root", badWork],
      failGh.program,
    );
    expect(failed.code).toBe(1);
    expect(failed.err.join("\n")).toMatch(/gh pr review failed/);
    expect(existsSync(ledgerPath(badWork))).toBe(false);

    // Unsupported forge URL: refused before calling gh and nothing recorded.
    const gitlabWork = scratch();
    const planFile = join(gitlabWork, ".fleet", "ledger", "plan.json");
    const plan = JSON.parse(readFileSync(planFile, "utf8")) as Plan;
    const taskItem = plan.items.find((i) => i.id === T);
    if (taskItem) taskItem.pr = "https://gitlab.com/o/r/-/merge_requests/3";
    writeFileSync(planFile, JSON.stringify(plan));
    const untouchedGh = fakeGh(join(base, `gh-gl-${n}`));
    const gl = await cli(
      ["pr", "approve", "--task", T, "--root", gitlabWork],
      untouchedGh.program,
    );
    expect(gl.code).toBe(1);
    expect(gl.err.join("\n")).toMatch(/not supported/);
    expect(ghCalls(untouchedGh.log)).toEqual([]);
    expect(existsSync(ledgerPath(gitlabWork))).toBe(false);
  });

  test("refuses with passes but no approval", async () => {
    const work = scratch();
    const gh = fakeGh(join(base, `gh${n}`));
    await verifyItem(work, findItem(readPlan(work) as Plan, T), {
      exec: stub({}).exec,
      config: cfg,
    });
    const r = await cli(
      ["pr", "merge", "--task", T, "--root", work],
      gh.program,
    );
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toMatch(/no approval/);
    expect(existsSync(gh.log)).toBe(false);
  });

  test("a pass for an earlier head commit does not count after the branch moves", async () => {
    const work = scratch();
    const gh = fakeGh(join(base, `gh${n}`));
    await verifyItem(work, findItem(readPlan(work) as Plan, T), {
      exec: stub({}).exec,
      config: cfg,
    });
    await cli(["pr", "approve", "--task", T, "--root", work], gh.program);
    // Move the branch to a new commit.
    git(work, "checkout", "-q", `fleet/cmd/${T}`);
    writeFileSync(join(work, "b.txt"), "b\n");
    git(work, "add", "b.txt");
    git(work, "commit", "-m", "second");
    git(work, "checkout", "-q", "main");
    const r = await cli(
      ["pr", "merge", "--task", T, "--root", work],
      gh.program,
    );
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toMatch(/no recorded pass/);
    expect(ghCalls(gh.log)).toEqual([["pr", "review", PR, "--approve"]]);
  });

  test("the rule itself", () => {
    expect(
      mergeRefusal({
        verdicts: { windows: "pass", macos: "pass" },
        approved: true,
      }),
    ).toBeUndefined();
    expect(
      mergeRefusal({
        verdicts: { windows: "pass", macos: "pass" },
        approved: true,
        merged: true,
      }),
    ).toMatch(/already merged/);
    expect(
      mergeRefusal({
        verdicts: { windows: "pass", macos: "not-run" },
        approved: true,
      }),
    ).toMatch(/macos/);
    expect(
      mergeRefusal({
        verdicts: { windows: "pass", macos: "pass" },
        approved: false,
      }),
    ).toMatch(/approval/);
  });
});
