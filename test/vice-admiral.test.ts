// Plan task 106: the Vice Admiral monitors in throwaway repositories. The same command on macOS and
// Windows: bun test --timeout 120000 test/vice-admiral.test.ts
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
import { registerSpacedock } from "../src/fleet-home.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { acceptItem, addItem, moveItem, setItem } from "../src/plan-store.ts";
import { launchShip } from "../src/ship.ts";
import {
  computeHealth,
  monitorSpacedock,
  VICE_FINDING_KIND,
  VICE_READY_KIND,
} from "../src/vice-admiral.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-vice-")));
const home = join(base, "home");
process.env.FLEET_HOME = home;
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function commit(dir: string, file: string, text: string, msg: string) {
  writeFileSync(join(dir, file), text);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", msg);
}

let n = 0;
async function sample(): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  commit(dir, "a.txt", "a\n", "init");
  commission(dir);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" });
  await addItem(dir, { level: "feature", id: "SS1", parent: "P1", title: "S" });
  for (const id of ["s1", "s2"])
    await addItem(dir, { level: "sprint", id, parent: "SS1", title: id });
  return dir;
}

async function healthJson(dir: string) {
  const lines: string[] = [];
  const code = await main(["plan", "health", "--json", "--root", dir], (l) =>
    lines.push(l),
  );
  expect(code).toBe(0);
  return JSON.parse(lines.join("\n")) as ReturnType<typeof computeHealth>;
}

describe("readiness", () => {
  test("completing the last Ship turns the Space Station and Planet ready", async () => {
    const dir = await sample();
    let h = await healthJson(dir);
    expect(h.items.map((i) => [i.id, i.ready])).toEqual([
      ["P1", false],
      ["SS1", false],
      ["s1", false],
      ["s2", false],
    ]);
    await moveItem(dir, "s1", "done");
    h = await healthJson(dir);
    expect(h.items.find((i) => i.id === "SS1")?.ready).toBe(false);
    await moveItem(dir, "s2", "done");
    h = await healthJson(dir);
    expect(h.items.find((i) => i.id === "SS1")?.ready).toBe(true);
    expect(h.items.find((i) => i.id === "P1")?.ready).toBe(true);

    const r = await monitorSpacedock(dir);
    expect(r.ready.map((x) => x.id).sort()).toEqual(["P1", "SS1", "s1", "s2"]);
    expect((await monitorSpacedock(dir)).ready).toEqual([]);
    await setItem(dir, "s2", { status: "doing" });
    expect((await monitorSpacedock(dir)).ready).toContainEqual({
      id: "SS1",
      ready: false,
    });
    const recs = readLedger(ledgerPath(dir)).records.filter(
      (x) => x.kind === VICE_READY_KIND,
    );
    expect(recs.length).toBe(4 + 3);
  });
});

describe("drift and wakes", () => {
  test("a conflicting Ship branch gives exactly one wake; nothing changing gives none", async () => {
    const dir = await sample();
    commit(dir, "c.txt", "base\n", "add c");
    await launchShip(dir, "s1");
    git(dir, "checkout", "-q", "fleet/ship/sprint-s1");
    commit(dir, "c.txt", "ship side\n", "ship edit");
    git(dir, "checkout", "-q", "main");
    registerSpacedock({ fleetHome: home, spacedock: { name: "v", path: dir } });
    const wakes = wakeQueuePaths(home);
    const watch = async () => {
      const stop = new AbortController();
      // Wait for passes of the loop, not for time: pass 1 runs the monitor, pass 2 classifies
      // what it wrote, pass 3 proves nothing more follows.
      let passes = 0;
      let reached = () => {};
      const enough = new Promise<void>((r) => {
        reached = r;
      });
      const done = runWatcher({
        fleetHome: home,
        connect: null,
        verifyMs: null,
        monitorMs: 1,
        pollMs: 20,
        signal: stop.signal,
        onPass: () => {
          if (++passes >= 4) reached();
        },
      });
      await enough;
      stop.abort();
      await done;
    };
    await watch();
    expect(listPending(wakes)).toHaveLength(0);

    // The default branch now changes the same file: a conflict.
    commit(dir, "c.txt", "main side\n", "main edit");
    await watch();
    const first = listPending(wakes);
    expect(first).toHaveLength(1);
    expect(first[0]?.ship).toBe("s1");
    expect(first[0]?.state).toBe("needs-decision");

    // Nothing changes: another pass over the same fleet adds no record and no wake.
    const before = readLedger(ledgerPath(dir)).records.length;
    await watch();
    expect(readLedger(ledgerPath(dir)).records.length).toBe(before);
    expect(listPending(wakes)).toHaveLength(1);
    const h = computeHealth(dir);
    expect(h.items.find((i) => i.id === "s1")?.drift?.conflicts).toBe(true);
  });

  test("a Ship that is only behind is recorded and absorbed, and clears when caught up", async () => {
    const dir = await sample();
    await launchShip(dir, "s1");
    commit(dir, "d.txt", "d\n", "main moves");
    const r = await monitorSpacedock(dir);
    expect(r.opened.map((f) => f.kind)).toEqual(["behind"]);
    const wakes = wakeQueuePaths(join(base, "nohome"));
    expect(listPending(wakes)).toHaveLength(0);
    git(dir, "branch", "-f", "fleet/ship/sprint-s1", "main");
    expect((await monitorSpacedock(dir)).cleared).toEqual(["behind:s1"]);
    const recs = readLedger(ledgerPath(dir)).records.filter(
      (x) => x.kind === VICE_FINDING_KIND,
    );
    expect(recs.map((x) => x.data?.status)).toEqual(["open", "resolved"]);
  });

  test("a task whose dependency went back from done is a finding that needs a call", async () => {
    const dir = await sample();
    await addItem(dir, { level: "task", id: "T1", parent: "s1", title: "a" });
    await addItem(dir, {
      level: "task",
      id: "T2",
      parent: "s1",
      title: "b",
      after: ["T1"],
    });
    // The owner's acceptance comes first (working slice, ticket 10).
    await acceptItem(dir, "T1", "accepted for the test");
    await moveItem(dir, "T1", "done");
    await moveItem(dir, "T2", "start");
    expect(computeHealth(dir).findings).toEqual([]);
    await setItem(dir, "T1", { status: "doing" });
    const f = computeHealth(dir).findings;
    expect(f.map((x) => [x.kind, x.state])).toEqual([
      ["dependency-regressed", "needs-decision"],
    ]);
  });
});

describe("gate state", () => {
  test("shows the latest verification of each machine for the branch head", async () => {
    const dir = await sample();
    await launchShip(dir, "s1");
    const head = git(dir, "rev-parse", "fleet/ship/sprint-s1");
    const { appendEvent } = await import("../src/ledger.ts");
    for (const [sector, result] of [
      ["macos", "pass"],
      ["windows", "fail"],
    ])
      await appendEvent(dir, {
        kind: "pr.verify",
        actor: "watcher",
        data: { pr: "x", item: "s1", head, sector, result, detail: "" },
      });
    const s1 = (await healthJson(dir)).items.find((i) => i.id === "s1");
    expect(s1?.gate).toEqual({ windows: "fail", macos: "pass" });
    expect(computeHealth(dir).findings.map((f) => f.kind)).toContain(
      "verify-failed",
    );
  });
});
