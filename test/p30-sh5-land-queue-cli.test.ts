// Task P30.SS2.SH5.T14: `fleetctl land queue` puts an accepted Task on the landing queue and returns, `land show`
// says where it stands, and an open or landed entry is answered as it stands. A throwaway repository and
// FLEET_HOME; no landing run is started.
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
import { commission } from "../src/commission.ts";
import { catchupReported, landDir, readLandQueue } from "../src/land.ts";
import { runLandCommand } from "../src/land-cli.ts";
import { acceptItem, addItem, moveItem } from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const prevFleetHome = process.env.FLEET_HOME;
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-land-queue-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => {
  if (prevFleetHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevFleetHome;
  rmSync(base, { recursive: true, force: true });
});

let seq = 0;
/** A repository with one Task t1 in Review, and what runs `fleetctl land` on it. */
async function repoWithTask() {
  const repo = join(base, `repo${seq++}`);
  const git = (...args: string[]) =>
    spawnSync("git", args, { cwd: repo, encoding: "utf8" }).stdout.trim();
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
  await addItem(repo, { level: "task", id: "t1", parent: "s1", title: "T" });

  const land = async (args: string[], start: boolean = true) => {
    const out: string[] = [];
    const err: string[] = [];
    let started = 0;
    const code = await runLandCommand([...args, "--root", repo], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      env: {},
      callerRole: undefined,
      start: () => {
        started++;
        return start;
      },
    });
    return { code, out, err: err.join("\n"), started };
  };
  const show = async () =>
    JSON.parse((await land(["show", "t1", "--json"])).out[0] as string);
  /** The queue's one entry, changed as a landing run would. */
  const entry = (more: Record<string, unknown>) => {
    const file = join(landDir(repo), "queue.json");
    const q = JSON.parse(readFileSync(file, "utf8"));
    Object.assign(q.entries[0], more);
    writeFileSync(file, JSON.stringify(q));
  };
  return { repo, git, land, show, entry };
}

describe("fleetctl land queue and land show", () => {
  test("refuses a Task not accepted; queues an accepted one without landing it", async () => {
    const t = await repoWithTask();
    const refused = await t.land(["queue", "t1"]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("t1 is not merged:");
    expect(readLandQueue(t.repo)).toEqual([]);
    expect((await t.show()).state).toBe("none");

    await acceptItem(t.repo, "t1", "accepted for the test");
    const queued = await t.land(["queue", "t1"]);
    expect(queued.err).toBe("");
    expect(queued.out).toEqual(["queued t1; it is landing"]);
    expect(queued.started).toBe(1);
    expect(await t.show()).toMatchObject({ state: "queued", merged: false });
  });

  test("an entry being landed is answered as it stands: not set back, no gate asked", async () => {
    const t = await repoWithTask();
    await acceptItem(t.repo, "t1", "ok");
    await t.land(["queue", "t1"]);
    t.entry({ state: "landing", steps: ["merge"] });
    const before = readFileSync(join(landDir(t.repo), "queue.json"), "utf8");
    const again = await t.land(["queue", "t1"]);
    expect(again.code).toBe(0);
    expect(again.out).toEqual(["t1 is on the landing queue already: landing"]);
    expect(readFileSync(join(landDir(t.repo), "queue.json"), "utf8")).toBe(
      before,
    );
  });

  test("a queued entry whose last runner died is not called stopped", async () => {
    const t = await repoWithTask();
    await acceptItem(t.repo, "t1", "ok");
    await t.land(["queue", "t1"]);
    writeFileSync(
      join(landDir(t.repo), "run.lock"),
      JSON.stringify({ pid: 2 ** 22 + 12345, token: "x" }),
    );
    expect((await t.show()).runner_died).toBe(false);
    t.entry({ state: "landing" });
    expect((await t.show()).runner_died).toBe(true);
  });

  test("done is landed only with the queue's entry or the branch in main", async () => {
    const t = await repoWithTask();
    t.git("checkout", "-q", "-b", "fleet/cmd/t1");
    writeFileSync(join(t.repo, "b.txt"), "b\n");
    t.git("add", "b.txt");
    t.git("commit", "-q", "-m", "work");
    t.git("checkout", "-q", "main");
    await acceptItem(t.repo, "t1", "ok");
    await moveItem(t.repo, "t1", "done");
    expect((await t.show()).state).toBe("none");
    t.git("merge", "-q", "--no-ff", "-m", "m", "fleet/cmd/t1");
    expect((await t.show()).state).toBe("landed");
    // And a press from a window that has not seen it queues nothing.
    const late = await t.land(["queue", "t1"]);
    expect(late.out).toEqual(["t1 has landed already; nothing was queued"]);
    expect(late.started).toBe(0);
    expect(readLandQueue(t.repo)).toEqual([]);
  });

  test("a run that cannot be started is an error, not a wait", async () => {
    const t = await repoWithTask();
    await acceptItem(t.repo, "t1", "ok");
    const r = await t.land(["queue", "t1"], false);
    expect(r.code).toBe(1);
    expect(r.err).toContain("no landing run could be started");
    expect(r.out).toEqual([]);
  });

  test("with [land] auto off, a catch-up worker's done is taken up", async () => {
    const t = await repoWithTask();
    await acceptItem(t.repo, "t1", "ok");
    await t.land(["queue", "t1"]);
    t.entry({ state: "catching-up", catchup_at: new Date().toISOString() });
    expect(
      await catchupReported(t.repo, "t1", { start: () => true }),
    ).toBeDefined();
  });
});
