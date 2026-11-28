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
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { appendEvent } from "../src/ledger.ts";
import type { Plan } from "../src/plan-store.ts";
import { listPullRequests } from "../src/pr-list.ts";
import { readBridgeLog, writeBridgeLog } from "../src/bridge-log.ts";
import { launchShip } from "../src/ship.ts";
import { shipReport } from "../src/ship-report.ts";
import { otherSector, sectorOf } from "../src/verify-sectors.ts";

setDefaultTimeout(120_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-prl-")));
const fleetHome = join(base, "home");
process.env.FLEET_HOME = fleetHome;
afterAll(() => rmSync(base, { recursive: true, force: true }));

const PR = "https://github.com/scratch/demo/pull/7";
const localSector = sectorOf(process.platform) as "windows" | "macos";
const remoteSector = otherSector(localSector);

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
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

const T = "P1.SS1.SH1.T1";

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

describe("pr list", () => {
  test("lists an open pull request with no result recorded yet", () => {
    const work = scratch();
    const rows = listPullRequests(work);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      item: T,
      url: PR,
      branch: `fleet/cmd/${T}`,
      approved: false,
      verification: { windows: "none", macos: "none" },
    });
    expect(rows[0]?.head).toBe(
      git(work, "rev-parse", `refs/heads/fleet/cmd/${T}`),
    );
  });

  test("shows the verification result from each machine, and approval", async () => {
    const work = scratch();
    const head = git(work, "rev-parse", `refs/heads/fleet/cmd/${T}`);
    const rec = (sector: string, result: string) =>
      appendEvent(work, {
        kind: "pr.verify",
        actor: "watcher",
        data: { pr: PR, item: T, head, sector, result, detail: "" },
      });
    await rec(localSector, "pass");
    await rec(remoteSector, "not-run");
    await appendEvent(work, {
      kind: "pr.approve",
      actor: "fleet-admiral",
      data: { pr: PR, item: T },
    });
    const row = listPullRequests(work)[0];
    expect(row?.verification[localSector]).toBe("pass");
    expect(row?.verification[remoteSector]).toBe("not-run");
    expect(row?.approved).toBe(true);
    // A result for an older head commit does not count.
    await appendEvent(work, {
      kind: "pr.verify",
      actor: "watcher",
      data: {
        pr: PR,
        item: T,
        head: "0".repeat(40),
        sector: remoteSector,
        result: "fail",
        detail: "",
      },
    });
    expect(listPullRequests(work)[0]?.verification[remoteSector]).toBe(
      "not-run",
    );
  });

  test("a missing branch gives no head commit", () => {
    const work = scratch();
    git(work, "branch", "-D", `fleet/cmd/${T}`);
    expect(listPullRequests(work)[0]?.head).toBeNull();
  });

  test("--json prints the rows and the command rejects bad arguments", async () => {
    const work = scratch();
    const r = await cli(["pr", "list", "--json", "--root", work]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out.join("\n"))[0].item).toBe(T);
    const text = await cli(["pr", "list", "--root", work]);
    expect(text.out[0]).toContain(PR);
    const bad = await cli(["pr", "list", "--nope"]);
    expect(bad.code).toBe(1);
    expect(bad.err[0]).toContain("unexpected argument");
  });

  test("reports the commanding officer's sign-off for a Captain and for a Commander, and merged state", async () => {
    // Big Ship: Captain signs off via `ship report done`.
    const bigRepo = scratch();
    await launchShip(bigRepo, "P1.SS1.SH1", { captain: true });
    expect(listPullRequests(bigRepo)[0]?.signoff).toEqual({
      ship: "P1.SS1.SH1",
      officer: "captain",
      signed_off: false,
    });
    await shipReport(
      { state: "done", line: "all checks green", ship: "P1.SS1.SH1" },
      { cwd: bigRepo },
    );
    expect(listPullRequests(bigRepo)[0]?.signoff).toMatchObject({
      ship: "P1.SS1.SH1",
      officer: "captain",
      signed_off: true,
      line: "all checks green",
      actor: "captain-P1.SS1.SH1",
    });
    // Closing a keyed alert does not clear the sign-off.
    await shipReport(
      { state: "resolved", line: "closed note", key: "k1", ship: "P1.SS1.SH1" },
      { cwd: bigRepo },
    );
    expect(listPullRequests(bigRepo)[0]?.signoff.signed_off).toBe(true);
    // Moving back to working clears signed_off until the officer signs off again.
    await shipReport(
      { state: "working", line: "reopened", ship: "P1.SS1.SH1" },
      { cwd: bigRepo },
    );
    expect(listPullRequests(bigRepo)[0]?.signoff.signed_off).toBe(false);

    // Small Ship: commanding Commander signs off from its berth.
    const smallRepo = scratch();
    git(smallRepo, "branch", "-D", `fleet/cmd/${T}`);
    await launchShip(smallRepo, "P1.SS1.SH1");
    // A Ship launched before decision D18, when a small Ship had no Captain: a Commander commands it.
    {
      const old = readBridgeLog(smallRepo, "P1.SS1.SH1");
      if (old === undefined) throw new Error("no log");
      writeBridgeLog(smallRepo, {
        ...old,
        commanding_officer: { rank: "commander" },
      });
    }
    const berth = getBerth(smallRepo, T, { ship: "P1.SS1.SH1" }).berth.path;
    expect(listPullRequests(smallRepo)[0]?.signoff).toEqual({
      ship: "P1.SS1.SH1",
      officer: "commander",
      task: T,
      signed_off: false,
    });
    await shipReport({ state: "done", line: "ready to land" }, { cwd: berth });
    expect(listPullRequests(smallRepo)[0]?.signoff).toMatchObject({
      ship: "P1.SS1.SH1",
      officer: "commander",
      task: T,
      signed_off: true,
      line: "ready to land",
    });

    // Recording pr.merge marks the row as merged.
    const head = git(smallRepo, "rev-parse", `refs/heads/fleet/cmd/${T}`);
    await appendEvent(smallRepo, {
      kind: "pr.merge",
      actor: "fleetctl",
      data: { pr: PR, item: T, head },
    });
    expect(listPullRequests(smallRepo)[0]?.merged).toBe(true);
  });
});
