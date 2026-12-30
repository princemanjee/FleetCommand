// Task P30.SS2.SH5.T14: `fleetctl land queue` puts an accepted Task on the landing queue and returns, and
// `land show` says where it stands. A throwaway repository and FLEET_HOME; no landing run is started.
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
import { commission } from "../src/commission.ts";
import { readLandQueue } from "../src/land.ts";
import { runLandCommand } from "../src/land-cli.ts";
import { acceptItem, addItem } from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const prevFleetHome = process.env.FLEET_HOME;
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-land-queue-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => {
  if (prevFleetHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevFleetHome;
  rmSync(base, { recursive: true, force: true });
});

const repo = join(base, "repo");
const git = (...args: string[]) =>
  spawnSync("git", args, { cwd: repo, encoding: "utf8" });

async function land(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const started: string[] = [];
  const code = await runLandCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env: {},
    callerRole: undefined,
    start: (root) => {
      started.push(root);
      return true;
    },
  });
  return { code, out, err, started };
}

describe("fleetctl land queue and land show", () => {
  test("refuses a Task not accepted; queues an accepted one without landing it", async () => {
    mkdirSync(repo);
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.invalid");
    git("config", "user.name", "t");
    writeFileSync(join(repo, "a.txt"), "a\n");
    git("add", "a.txt");
    git("commit", "-q", "-m", "init");
    commission(repo);
    writeFileSync(
      join(repo, ".fleet", "ledger", "plan.json"),
      `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
    );
    await addItem(repo, { level: "epic", id: "P1", title: "P" });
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
      title: "Sh",
    });
    await addItem(repo, {
      level: "task",
      id: "t1",
      parent: "s1",
      title: "T",
    });

    const show = async () =>
      JSON.parse(
        (await land(["show", "t1", "--root", repo, "--json"])).out[0] as string,
      );
    const refused = await land(["queue", "t1", "--root", repo]);
    expect(refused.code).toBe(1);
    expect(refused.err.join("\n")).toContain("t1 is not merged:");
    expect(readLandQueue(repo)).toEqual([]);
    expect((await show()).state).toBe("none");

    await acceptItem(repo, "t1", "accepted for the test");
    const queued = await land(["queue", "t1", "--root", repo]);
    expect(queued.err).toEqual([]);
    expect(queued.out).toEqual(["queued t1; it is landing"]);
    expect(queued.started.length).toBe(1);
    expect(readLandQueue(repo).map((e) => e.state)).toEqual(["queued"]);
    expect(await show()).toMatchObject({ state: "queued", merged: false });
  });
});
