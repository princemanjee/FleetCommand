// Plan task 104: fleetctl ship launch|ls|show, the bridge log and the integration branch.
// Everything runs in throwaway repositories in a temporary folder with FLEET_HOME pointed at
// another one. The same command on macOS and Windows: bun test --timeout 120000 test/ship.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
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
import { getBerth, returnBerth } from "../src/berth.ts";
import {
  bridgeLogMirrorPath,
  bridgeLogPath,
  parseBridgeLog,
  readBridgeLog,
  validateBridgeLog,
} from "../src/bridge-log.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { readLedger } from "../src/ledger.ts";
import { ledgerPath } from "../src/ledger.ts";
import { addItem } from "../src/plan-store.ts";
import { branchClash, launchShip } from "../src/ship.ts";
import { parseToml } from "../src/toml.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-ship-")));
const fleetHome = join(base, "home");
process.env.FLEET_HOME = fleetHome;
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A commissioned repository with one commit and a plan: a Ship `s1` with `tasks` Tasks. */
async function sampleRepo(tasks = 2): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({
      title: "t",
      project: "p",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [],
    })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" });
  await addItem(dir, { level: "feature", id: "SS1", parent: "P1", title: "S" });
  await addItem(dir, {
    level: "sprint",
    id: "s1",
    parent: "SS1",
    title: "Ship",
  });
  for (let i = 1; i <= tasks; i++)
    await addItem(dir, {
      level: "task",
      id: `t${i}`,
      parent: "s1",
      title: `T${i}`,
    });
  return dir;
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

describe("bridge log schema", () => {
  const good = `schema_version = 1
sprint = "s1"
branch = "fleet/ship/sprint-s1"
base = "abc"
ship_class = "codex"
launched_at = "2026-01-01T00:00:00.000Z"
active_commanders = ["t1"]

[commanding_officer]
rank = "captain"

[budget]
shield_usd = 5
`;
  test("accepts a good log", () => {
    expect(parseBridgeLog(good).commanding_officer.rank).toBe("captain");
  });
  test("names each problem", () => {
    const bad = parseToml(
      good
        .replace('"fleet/ship/sprint-s1"', '"elsewhere"')
        .replace('"codex"', '"nope"')
        .replace('rank = "captain"', 'rank = "admiral"')
        .replace("shield_usd = 5", "shield_usd = 0\nextra = 1"),
    );
    const p = validateBridgeLog(bad).join("\n");
    expect(p).toContain("branch: expected fleet/ship/sprint-s1");
    expect(p).toContain("ship_class");
    expect(p).toContain("commanding_officer.rank");
    expect(p).toContain("budget.shield_usd");
    expect(p).toContain("budget.extra: unknown key");
  });
});

describe("branch clashes", () => {
  test("beneath, above and equal", () => {
    expect(
      branchClash(["fleet/ship/sprint-s1/x"], "fleet/ship/sprint-s1"),
    ).toBe("fleet/ship/sprint-s1/x");
    expect(branchClash(["fleet/ship"], "fleet/ship/sprint-s1")).toBe(
      "fleet/ship",
    );
    expect(branchClash(["fleet/ship/sprint-s1"], "fleet/ship/sprint-s1")).toBe(
      "fleet/ship/sprint-s1",
    );
    expect(
      branchClash(["fleet/ship/sprint-s10"], "fleet/ship/sprint-s1"),
    ).toBeUndefined();
  });
});

describe("fleetctl ship", () => {
  test("launch makes the branch and the log, leaves the tree clean, and berths start at the branch", async () => {
    const repo = await sampleRepo();
    const head = git(repo, "rev-parse", "main");
    const r = await cli([
      "ship",
      "launch",
      "s1",
      "--repo",
      repo,
      "--budget",
      "12.5",
    ]);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);

    expect(git(repo, "rev-parse", "fleet/ship/sprint-s1")).toBe(head);
    expect(git(repo, "symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(git(repo, "status", "--porcelain")).toBe("");

    const file = bridgeLogPath(repo, "s1");
    expect(existsSync(file)).toBe(true);
    const log = readBridgeLog(repo, "s1");
    expect(log?.branch).toBe("fleet/ship/sprint-s1");
    expect(log?.ship_class).toBe("claude-code");
    // Every Ship has a Captain, however few its Tasks (decision D18).
    expect(log?.commanding_officer).toEqual({ rank: "captain" });
    expect(log?.budget?.shield_usd).toBe(12.5);
    expect(log?.active_commanders).toEqual([]);
    expect(readFileSync(bridgeLogMirrorPath(repo, "s1"), "utf8")).toBe(
      readFileSync(file, "utf8"),
    );

    const ls = await cli(["ship", "ls", "--json", "--repo", repo]);
    const ships = JSON.parse(ls.out.join("\n"));
    expect(ships).toHaveLength(1);
    expect(ships[0]).toMatchObject({ sprint: "s1", status: "doing", head });
    const show = await cli(["ship", "show", "s1", "--json", "--repo", repo]);
    expect(JSON.parse(show.out.join("\n")).branch).toBe("fleet/ship/sprint-s1");

    // The Ship's branch moves on; a berth for one of its Tasks starts at the branch's commit.
    const berth = join(base, "tip");
    git(repo, "worktree", "add", "-q", berth, "fleet/ship/sprint-s1");
    writeFileSync(join(berth, "b.txt"), "b\n");
    git(berth, "add", "b.txt");
    git(berth, "commit", "-q", "-m", "ship work");
    const tip = git(repo, "rev-parse", "fleet/ship/sprint-s1");
    git(repo, "worktree", "remove", "--force", berth);
    expect(tip).not.toBe(head);

    const g = await cli(["berth", "get", "t1", "--repo", repo, "--json"]);
    expect(g.code).toBe(0);
    const got = JSON.parse(g.out.join("\n"));
    expect(got.berth.head).toBe(tip);
    expect(git(repo, "rev-parse", "fleet/cmd/t1")).toBe(tip);
    expect(readBridgeLog(repo, "s1")?.active_commanders).toEqual(["t1"]);
    expect(git(repo, "status", "--porcelain")).toBe("");
    const listed = JSON.parse(
      (await cli(["ship", "ls", "--json", "--repo", repo])).out.join(""),
    );
    expect(listed[0].active_commanders).toEqual(["t1"]);
    // Without --json the list is for people: one readable line, not JSON.
    const human = (await cli(["ship", "ls", "--repo", repo])).out.join("\n");
    expect(human.startsWith("[")).toBe(false);
    expect(human).toContain("s1");
    expect(human).toContain("Commanders: t1");

    // Returning the berth takes the Commander off the list.
    returnBerth(repo, "t1");
    expect(readBridgeLog(repo, "s1")?.active_commanders).toEqual([]);

    // The plan and the ledger.
    const plan = JSON.parse(
      readFileSync(join(repo, ".fleet", "ledger", "plan.json"), "utf8"),
    );
    expect(plan.items.find((i: { id: string }) => i.id === "s1").status).toBe(
      "doing",
    );
    const rec = readLedger(ledgerPath(repo)).records.find(
      (x) => x.kind === "ship.launch",
    );
    expect(rec?.data).toMatchObject({
      ship: "s1",
      branch: "fleet/ship/sprint-s1",
      base: head,
    });
  });

  test("a big Ship has a Captain; the class and the charter budget are honoured", async () => {
    const repo = await sampleRepo(3);
    const r = await launchShip(repo, "s1", { shipClass: "codex" });
    expect(r.log.commanding_officer).toEqual({ rank: "captain" });
    expect(r.log.ship_class).toBe("codex");
    expect(r.log.budget).toBeUndefined();
  });

  test("refuses a second launch, a non-Ship, an unknown class and an id with no plan item", async () => {
    const repo = await sampleRepo();
    expect((await cli(["ship", "launch", "t1", "--repo", repo])).code).toBe(1);
    expect((await cli(["ship", "launch", "nope", "--repo", repo])).code).toBe(
      1,
    );
    expect(
      (await cli(["ship", "launch", "s1", "--class", "x", "--repo", repo]))
        .code,
    ).toBe(1);
    expect(git(repo, "branch", "--list", "fleet/ship/*")).toBe("");
    expect((await cli(["ship", "launch", "s1", "--repo", repo])).code).toBe(0);
    const again = await cli(["ship", "launch", "s1", "--repo", repo]);
    expect(again.code).toBe(1);
    expect(again.err.join("\n")).toContain("already launched");
  });

  test("refuses an id whose branch sits beneath or above an existing branch", async () => {
    const above = await sampleRepo();
    git(above, "branch", "fleet/ship/sprint-s1/old");
    const a = await cli(["ship", "launch", "s1", "--repo", above]);
    expect(a.code).toBe(1);
    expect(a.err.join("\n")).toContain(
      "above the existing branch fleet/ship/sprint-s1/old",
    );

    const beneath = await sampleRepo();
    git(beneath, "branch", "fleet/ship");
    const b = await cli(["ship", "launch", "s1", "--repo", beneath]);
    expect(b.code).toBe(1);
    expect(b.err.join("\n")).toContain(
      "beneath the existing branch fleet/ship",
    );

    for (const repo of [above, beneath]) {
      expect(existsSync(bridgeLogPath(repo, "s1"))).toBe(false);
      const plan = JSON.parse(
        readFileSync(join(repo, ".fleet", "ledger", "plan.json"), "utf8"),
      );
      expect(plan.items.find((i: { id: string }) => i.id === "s1").status).toBe(
        "backlog",
      );
    }
  });

  test("a berth for a Ship that is not launched falls back to the default branch", async () => {
    const repo = await sampleRepo();
    const r = getBerth(repo, "t1", { ship: "s1" });
    expect(r.note).toContain("not launched");
    expect(r.berth.head).toBe(git(repo, "rev-parse", "main"));
    expect(existsSync(bridgeLogPath(repo, "s1"))).toBe(false);
  });

  test("two berths taken at once are both listed", async () => {
    const repo = await sampleRepo();
    await launchShip(repo, "s1");
    getBerth(repo, "t1", { ship: "s1" });
    getBerth(repo, "t2", { ship: "s1" });
    expect(readBridgeLog(repo, "s1")?.active_commanders).toEqual(["t1", "t2"]);
  });
});
