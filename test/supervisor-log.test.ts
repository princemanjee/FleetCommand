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
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { SUPERVISOR_CONTRACT } from "../src/supervisor-contract.generated.ts";
import {
  SUPERVISOR_CHECKED_KIND,
  SUPERVISOR_LEFT_FOR_OWNER_KIND,
  SUPERVISOR_NOTE_VERBS,
  SUPERVISOR_NUDGED_KIND,
  SUPERVISOR_RETRIED_KIND,
  SUPERVISOR_SKIPPED_KIND,
} from "../src/supervisor-log.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-suplog-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const gitEnv = { ...process.env, GIT_CONFIG_COUNT: "0" };
function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
function sampleRepo(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  commission(dir, { fleetHome: join(base, "fleet-home") });
  return dir;
}

async function runCli(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

describe("fleetctl supervisor note", () => {
  test("appends all five supervisor note ledger kinds with task, why, sent and rule", async () => {
    const root = sampleRepo();

    const cases = [
      {
        verb: "checked",
        kind: SUPERVISOR_CHECKED_KIND,
        task: "P15.SS1.SH1.T2",
        why: "tests running and branch clean",
      },
      {
        verb: "nudged",
        kind: SUPERVISOR_NUDGED_KIND,
        task: "P15.SS1.SH1.T2",
        why: "stopped after lint failure",
        sent: "run bun run format and continue",
        rule: "L-12",
      },
      {
        verb: "retried",
        kind: SUPERVISOR_RETRIED_KIND,
        task: "P15.SS1.SH1.T3",
        why: "terminal exited mid-build",
      },
      {
        verb: "left_for_owner",
        kind: SUPERVISOR_LEFT_FOR_OWNER_KIND,
        task: "P15.SS1.SH1.T4",
        why: "needs production credential",
        rule: "L-3",
      },
      {
        verb: "skipped",
        kind: SUPERVISOR_SKIPPED_KIND,
        task: "P15.SS1.SH1.T5",
        why: "waiting on P15.SS1.SH1.T4",
      },
    ];

    for (const c of cases) {
      const args = [
        "supervisor",
        "note",
        c.verb,
        c.task,
        "--why",
        c.why,
        ...(c.sent === undefined ? [] : ["--sent", c.sent]),
        ...(c.rule === undefined ? [] : ["--rule", c.rule]),
        "--root",
        root,
      ];
      const r = await runCli(args);
      expect(r.err).toEqual([]);
      expect(r.code).toBe(0);
      expect(r.out[0]).toContain(`noted ${c.kind} for ${c.task}:`);
    }

    const { records, invalid } = readLedger(ledgerPath(root));
    expect(invalid).toEqual([]);
    const notes = records.filter((rec) => rec.kind.startsWith("supervisor."));
    expect(notes).toHaveLength(5);
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i]!;
      const rec = notes[i]!;
      expect(rec.kind).toBe(c.kind);
      expect(rec.actor).toBe("first-mate");
      expect(rec.data?.task).toBe(c.task);
      expect(rec.data?.why).toBe(c.why);
      expect(rec.data?.sent).toBe(c.sent);
      expect(rec.data?.rule).toBe(c.rule);
    }
  });

  test("supports --flag=value, left-for-owner alias, --json, and running from a berth worktree", async () => {
    const root = sampleRepo();
    writeFileSync(join(root, "f.txt"), "hi");
    git(root, "add", "f.txt");
    git(
      root,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-qm",
      "init",
    );
    const berth = join(base, `berth${n++}`);
    git(root, "worktree", "add", "-q", "-b", "fleet/cmd/T9", berth);

    const r = await runCli([
      "supervisor",
      "note",
      "left-for-owner",
      "P15.SS1.SH1.T9",
      "--why=needs approval to delete bucket",
      "--rule=R-7",
      "--root",
      berth,
      "--json",
    ]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    const parsed = JSON.parse(r.out.join("\n"));
    expect(parsed.kind).toBe(SUPERVISOR_LEFT_FOR_OWNER_KIND);
    expect(parsed.actor).toBe("first-mate");
    expect(parsed.data).toEqual({
      task: "P15.SS1.SH1.T9",
      why: "needs approval to delete bucket",
      rule: "R-7",
    });

    const { records } = readLedger(ledgerPath(root));
    expect(records.some((x) => x.id === parsed.id)).toBe(true);
  });

  test("refuses missing --why, unknown note kind, bad task name, multiline text, and non-note subcommands (decision D3)", async () => {
    const root = sampleRepo();

    // No reading command like `fleetctl supervisor log` (decision D3).
    const logCmd = await runCli(["supervisor", "log", "--root", root]);
    expect(logCmd.code).toBe(1);
    expect(logCmd.err.join("\n")).toContain("Usage: fleetctl supervisor note");

    const noWhy = await runCli([
      "supervisor",
      "note",
      "checked",
      "P15.SS1.SH1.T2",
      "--root",
      root,
    ]);
    expect(noWhy.code).toBe(1);
    expect(noWhy.err.join("\n")).toContain("--why");

    const badKind = await runCli([
      "supervisor",
      "note",
      "teleported",
      "P15.SS1.SH1.T2",
      "--why",
      "reason",
      "--root",
      root,
    ]);
    expect(badKind.code).toBe(1);
    expect(badKind.err.join("\n")).toContain("unknown supervisor note kind");

    const badTask = await runCli([
      "supervisor",
      "note",
      "checked",
      "../escape",
      "--why",
      "reason",
      "--root",
      root,
    ]);
    expect(badTask.code).toBe(1);
    expect(badTask.err.join("\n")).toContain("invalid task name");

    const multi = await runCli([
      "supervisor",
      "note",
      "checked",
      "P15.SS1.SH1.T2",
      "--why",
      "line one\nline two",
      "--root",
      root,
    ]);
    expect(multi.code).toBe(1);
    expect(multi.err.join("\n")).toContain("single line");

    const emptyWhy = await runCli([
      "supervisor",
      "note",
      "checked",
      "P15.SS1.SH1.T2",
      "--why",
      "   ",
      "--root",
      root,
    ]);
    expect(emptyWhy.code).toBe(1);
    expect(emptyWhy.err.join("\n")).toContain("must not be empty");
  });

  test("the compiled supervisor contract tells the First Mate to note every check, nudge, retry, hand-off and skip", () => {
    expect(SUPERVISOR_CONTRACT).toContain("fleetctl supervisor note");
    for (const verb of SUPERVISOR_NOTE_VERBS) {
      expect(SUPERVISOR_CONTRACT).toContain(`\`${verb}\``);
    }
    expect(SUPERVISOR_CONTRACT).toContain("Ship's Log");
  });
});
