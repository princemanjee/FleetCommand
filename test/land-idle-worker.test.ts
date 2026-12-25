// Task P30.SS1.SH1.T46: on 25 Dec 2026 two DeskCam catch-up workers merged main, passed the check and
// pushed, then stood idle without reporting, and their landings waited until somebody wrote to them.
// Real git in throwaway repositories; the terminals and the catch-up worker are stand-ins, so no core,
// harness or live install is touched. With a real agent on a private core: bun dev/p30-t46-idle-worker-proof.ts
// The same command on macOS and Windows: bun test test/land-idle-worker.test.ts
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
import { DISPATCH_EVENT } from "../src/dispatch.ts";
import { listInbox } from "../src/inbox.ts";
import {
  CATCHUP_BRIEF,
  CATCHUP_REPORT,
  enqueueLanding,
  type LandOptions,
  landPass,
  landStatus,
  readLandQueue,
  runLandQueue,
  waitingLine,
} from "../src/land.ts";
import { runLandCommand } from "../src/land-cli.ts";
import type { WorkerLook } from "../src/land-worker.ts";
import { appendEvent } from "../src/ledger.ts";
import { acceptItem, addItem } from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-land-idle-")));
process.env.FLEET_HOME = join(base, "home");
const IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@x.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@x.invalid",
};
const saved = Object.fromEntries(
  Object.keys(IDENTITY).map((k) => [k, process.env[k]]),
);
Object.assign(process.env, IDENTITY);
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const ops = (land: string) =>
  `schema_version = 1\n\n[merge]\npolicy = "merge-commit"\n\n[land]\nauto = true\n${land}`;

let n = 0;
/** The Task's branch in its isolated copy, with main's merge begun. */
function workerCopy(dir: string): string {
  const wt = join(base, `w${n++}`, "cmd-T1");
  git(dir, "worktree", "add", "-q", wt, "fleet/cmd/T1");
  spawnSync("git", ["merge", "-q", "main"], { cwd: wt });
  return wt;
}

/** The worker's work: both sides kept, committed. */
function mergeDone(wt: string, text = "both\n"): void {
  writeFileSync(join(wt, "shared.txt"), text);
  git(wt, "add", ".");
  git(wt, "commit", "-q", "-m", "merge main, keeping both sides");
}

function commitOnMain(dir: string, text: string): void {
  writeFileSync(join(dir, "shared.txt"), text);
  git(dir, "add", "-f", "shared.txt");
  git(dir, "commit", "-q", "-m", "main moves on");
}

const push = (dir: string) => git(dir, "push", "-q", "origin", "fleet/cmd/T1");

const stubs = (extra: LandOptions = {}): LandOptions => ({
  teardown: async () => "closed 1 terminal(s)",
  dispatchCatchup: async (root, task) => {
    await appendEvent(root, { kind: DISPATCH_EVENT, data: { task } });
    return "a stand-in worker";
  },
  onSectors: async () => [],
  icon: false,
  ...extra,
});

let look: WorkerLook = "prompt";
/** A minute after the worker was sent, with what its terminal shows. */
const later = (extra: LandOptions = {}): LandOptions =>
  stubs({
    now: () => new Date(Date.now() + 60_000),
    workerAt: async () => look,
    ...extra,
  });

/** An accepted Task T1 that conflicts with main and waits on its catch-up worker. */
async function catchingUp(land = ""): Promise<string> {
  look = "prompt";
  const dir = join(base, `r${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "shared.txt"), "base\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(base, "init", "-q", "--bare", "-b", "main", `${dir}-origin.git`);
  git(dir, "remote", "add", "origin", `${dir}-origin.git`);
  git(dir, "push", "-q", "origin", "main");
  commission(dir);
  writeFileSync(join(dir, ".fleet", "ops.toml"), ops(land));
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "P" });
  await addItem(dir, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(dir, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(dir, { level: "task", id: "T1", parent: "S1", title: "T1" });
  git(dir, "branch", "fleet/cmd/T1");
  const wt = workerCopy(dir);
  mergeDone(wt, "branch side\n");
  git(dir, "worktree", "remove", "--force", wt);
  await acceptItem(dir, "T1", "good work");
  commitOnMain(dir, "main side\n");
  await enqueueLanding(dir, "T1", stubs());
  expect((await runLandQueue(dir, stubs())).catchingUp).toHaveLength(1);
  return dir;
}

const line = (dir: string) => waitingLine(landStatus(dir)[0] as never);
const told = (dir: string) => listInbox(dir, "T1").map((m) => m.line);

/** `fleetctl land status`; the run it starts is the real queue with stand-in steps. */
async function status(dir: string, s: LandOptions) {
  const lines: string[] = [];
  let started = 0;
  await runLandCommand(["status", "--root", dir], {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    land: s,
    start: async (root) => {
      started++;
      await runLandQueue(root, s);
      return true;
    },
  });
  return { text: lines.join("\n"), started };
}

test("the worker's instructions end with the one command it must run", () => {
  expect(CATCHUP_REPORT).toStartWith("fleetctl report done ");
  expect(CATCHUP_BRIEF).toEndWith(CATCHUP_REPORT);
});

describe("a worker idle at its prompt without a report", () => {
  test("merged and pushed: the watcher's next pass lands it, no message sent", async () => {
    const dir = await catchingUp();
    mergeDone(workerCopy(dir));
    push(dir);
    expect(await landPass(dir, "dock", later())).toEqual([]);
    expect(readLandQueue(dir)[0]?.state).toBe("landed");
    expect(git(dir, "show", "main:shared.txt")).toBe("both");
    expect(told(dir)).toEqual([]);
  });

  test("land status says idle and takes the landing up", async () => {
    const dir = await catchingUp();
    mergeDone(workerCopy(dir));
    push(dir);
    const s = await status(dir, later());
    expect(s.text).toContain("catch-up worker 1 of 3 idle without a report");
    expect(s.text).not.toContain("working");
    expect(s.started).toBe(1);
    expect(readLandQueue(dir)[0]?.state).toBe("landed");
  });

  test("a conflict left: told once, land status says so, and it lands once put right", async () => {
    const dir = await catchingUp();
    const wt = workerCopy(dir);
    push(dir);

    await landPass(dir, "dock", later());
    await landPass(dir, "dock", later());
    expect(told(dir)).toHaveLength(1);
    expect(told(dir)[0]).toContain("still in conflict: shared.txt");
    expect(told(dir)[0]).toContain("main is not merged into the branch");
    expect(told(dir)[0]).toEndWith(CATCHUP_REPORT);
    const s = await status(dir, later());
    expect(s.text).toContain("idle, told once what is missing");
    expect(s.text).toContain("still in conflict: shared.txt");
    expect(s.started).toBe(0);

    look = "busy";
    expect((await status(dir, later())).text).toContain("1 of 3 working");

    mergeDone(wt);
    push(dir);
    look = "prompt";
    await landPass(dir, "dock", later());
    expect(readLandQueue(dir)[0]?.state).toBe("landed");
    expect(told(dir)).toHaveLength(1);
  });

  test("merged with work not committed and nothing pushed: told that", async () => {
    const dir = await catchingUp();
    const wt = workerCopy(dir);
    mergeDone(wt);
    writeFileSync(join(wt, "half.txt"), "x\n");
    await landPass(dir, "dock", later());
    expect(told(dir)[0]).toContain("not committed: half.txt");
    expect(told(dir)[0]).toContain("not pushed to origin");
    expect(told(dir)[0]).not.toContain("not merged");
  });

  test("[land] push = false: a branch that is not on origin lacks nothing", async () => {
    const dir = await catchingUp("push = false\n");
    mergeDone(workerCopy(dir));
    await landPass(dir, "dock", later());
    expect(readLandQueue(dir)[0]?.state).toBe("landed");
  });

  test("the landing itself still decides: one that cannot merge sends the next worker, looked at afresh", async () => {
    const dir = await catchingUp();
    mergeDone(workerCopy(dir));
    push(dir);
    commitOnMain(dir, "main again\n");
    await landPass(dir, "dock", later());
    const [e] = readLandQueue(dir);
    expect(e?.state).toBe("catching-up");
    expect(e?.catchups).toBe(2);
    expect(line(dir)).toContain("catch-up worker 2 of 3 working");
  });
});

describe("a worker that is not idle is left alone", () => {
  test("mid-turn, not to be seen, only just sent, or waiting by its own report", async () => {
    const dir = await catchingUp();
    mergeDone(workerCopy(dir));
    push(dir);
    const still = async (s: LandOptions) => {
      await landPass(dir, "dock", s);
      expect(line(dir)).toContain("1 of 3 working");
      expect(told(dir)).toEqual([]);
    };
    look = "busy";
    await still(later());
    look = "unknown";
    await still(later());
    await still(
      later({
        workerAt: async () => {
          throw new Error("no core");
        },
      }),
    );
    look = "prompt";
    await still(later({ now: () => new Date() }));
    await appendEvent(dir, {
      kind: REPORT_KIND,
      actor: "cmd-T1",
      data: { state: "paused", line: "waiting for the PC" },
    });
    await still(later());
  });
});
