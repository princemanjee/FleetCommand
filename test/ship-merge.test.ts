// Plan task 105: fleetctl ship merge. Throwaway repositories in a temporary folder.
// The same command on macOS and Windows: bun test --timeout 120000 test/ship-merge.test.ts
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
import { getBerth } from "../src/berth.ts";
import { readBridgeLog } from "../src/bridge-log.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { listInbox } from "../src/inbox.ts";
import { addItem } from "../src/plan-store.ts";
import { launchShip } from "../src/ship.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-merge-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

async function cli(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

/** Make a commit on the task's berth branch that writes `files`. */
function work(repo: string, task: string, files: Record<string, string>) {
  const { berth } = getBerth(repo, task, { ship: "s1" });
  for (const [f, text] of Object.entries(files))
    writeFileSync(join(berth.path, f), text);
  git(berth.path, "add", ...Object.keys(files));
  git(berth.path, "commit", "-q", "-m", `work ${task}`);
}

describe("ship merge", () => {
  test("lands two clean branches and refuses a conflicting one", async () => {
    const repo = join(base, "repo");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "t@example.invalid");
    git(repo, "config", "user.name", "t");
    writeFileSync(join(repo, "a.txt"), "a\n");
    writeFileSync(join(repo, "b.txt"), "b\n");
    git(repo, "add", "a.txt", "b.txt");
    git(repo, "commit", "-q", "-m", "init");
    commission(repo);
    writeFileSync(
      join(repo, ".fleet", "ledger", "plan.json"),
      `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
    );
    await addItem(repo, { level: "epic", id: "P1", title: "Planet" });
    await addItem(repo, {
      level: "feature",
      id: "SS1",
      parent: "P1",
      title: "S",
    });
    await addItem(repo, {
      level: "sprint",
      id: "s1",
      parent: "SS1",
      title: "Ship",
    });
    for (const t of ["t1", "t2", "t3"])
      await addItem(repo, { level: "task", id: t, parent: "s1", title: t });
    await launchShip(repo, "s1");

    work(repo, "t1", { "one.txt": "1\n", "a.txt": "a1\n" });
    work(repo, "t2", { "two.txt": "2\n" });
    work(repo, "t3", { "a.txt": "a3\n" });

    const r1 = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(r1.code).toBe(0);
    const r2 = await cli(["ship", "merge", "t2", "--repo", repo]);
    expect(r2.code).toBe(0);
    const ship = "fleet/ship/sprint-s1";
    const files = git(repo, "ls-tree", "-r", "--name-only", ship).split(
      /\r?\n/,
    );
    expect(files).toContain("one.txt");
    expect(files).toContain("two.txt");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");

    const before = git(repo, "rev-parse", ship);
    const r3 = await cli(["ship", "merge", "t3", "--repo", repo]);
    expect(r3.code).toBe(1);
    expect(r3.err.join("\n")).toContain("a.txt");
    expect(git(repo, "rev-parse", ship)).toBe(before);
    expect(git(repo, "status", "--porcelain")).toBe("");

    // a second run changes nothing
    const again = await cli(["ship", "merge", "t1", "--repo", repo]);
    expect(again.code).toBe(0);
    expect(git(repo, "rev-parse", ship)).toBe(before);

    expect(readBridgeLog(repo, "s1")?.merged_tasks).toEqual(["t1", "t2"]);
    const kinds = readLedger(ledgerPath(repo)).records.map((r) => r.kind);
    expect(kinds.filter((k) => k === "ship.merge").length).toBe(2);
    expect(kinds).toContain("ship.merge-refused");
    const co = readBridgeLog(repo, "s1")?.commanding_officer;
    const inbox = listInbox(repo, co?.task ?? "sprint-s1")
      .map((m) => m.line)
      .join("\n");
    expect(inbox).toContain("a.txt");
    expect(readFileSync(ledgerPath(repo), "utf8")).toContain("ship.merge");
  });
});
