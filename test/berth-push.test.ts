// Plan task P8.SS1.SH1.T67: never lose work. `fleetctl report` pushes the berth's branch to
// origin (a failed push is a warning, never a blocked report), and the watcher pushes every
// fleet/cmd/* branch that moved and tells a Commander to commit work left uncommitted too long.
// Throwaway repositories, a throwaway bare origin and a throwaway FLEET_HOME, all under this
// checkout's own ignored `.fleet/` folder, never in the system temp folder (owner rule: nothing
// runs on C:). The same command on macOS and Windows: bun test test/berth-push.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getBerth } from "../src/berth.ts";
import {
  berthPushPass,
  type DirtyTracker,
  movedBerthBranches,
  pushBerthOnReport,
} from "../src/berth-push.ts";
import { renderBrief } from "../src/brief.ts";
import { parseCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import { listInbox } from "../src/inbox.ts";
import { report } from "../src/report.ts";
import { runWatcher } from "../src/watcher.ts";

setDefaultTimeout(60_000);
const CHECKOUT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const base = join(
  CHECKOUT,
  ".fleet",
  "test-scratch",
  `berth-push-${process.pid}-${Date.now()}`,
);
mkdirSync(base, { recursive: true });
const previousHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = join(base, "home");
afterAll(() => {
  process.env.FLEET_HOME = previousHome;
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

let n = 0;
/** A commissioned repo with a bare origin (unless `origin` is false) and a berth for `t1`. */
function setup(origin: boolean | string = true) {
  const dir = join(base, `r${n++}`);
  const repo = join(dir, "repo");
  const bare = join(dir, "origin.git");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  if (origin === true) {
    git(dir, "init", "-q", "--bare", bare);
    git(repo, "remote", "add", "origin", bare);
  } else if (typeof origin === "string")
    git(repo, "remote", "add", "origin", origin);
  commission(repo, { allowNested: true });
  const { berth } = getBerth(repo, "t1");
  return { repo, bare, berth: berth.path };
}

function commit(cwd: string, file: string, text: string) {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", `wip ${file}`);
}

const originHas = (bare: string, branch: string) =>
  spawnSync(
    "git",
    ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
    {
      cwd: bare,
      encoding: "utf8",
    },
  ).stdout.trim();

describe("the brief", () => {
  test("tells every Commander to commit at each step, not only at the end", () => {
    const item = {
      id: "t1",
      level: "task",
      title: "T",
      status: "backlog",
      desc: "",
    } as never;
    for (const kind of ["build", "scout"] as const) {
      const text = renderBrief({
        kind,
        plan: { items: [item] } as never,
        item,
        charter: parseCharter("schema_version = 1\n"),
      });
      expect(text).toContain(
        "commit: commit on your branch at each working step (WIP commits are fine), not only at the end",
      );
    }
  });
});

describe("fleetctl report pushes the berth's branch", () => {
  test("any state pushes fleet/cmd/<task> to origin", async () => {
    const s = setup();
    commit(s.berth, "b.txt", "b\n");
    const r = await report(
      { state: "working", line: "step one" },
      { cwd: s.berth, mirrorDir: null },
    );
    expect(r.pushed).toBe("fleet/cmd/t1");
    expect(r.pushWarning).toBeUndefined();
    expect(originHas(s.bare, "fleet/cmd/t1")).toBe(
      git(s.berth, "rev-parse", "HEAD"),
    );
    commit(s.berth, "c.txt", "c\n");
    await report(
      { state: "blocked", line: "stuck", key: "k1" },
      { cwd: s.berth, mirrorDir: null },
    );
    expect(originHas(s.bare, "fleet/cmd/t1")).toBe(
      git(s.berth, "rev-parse", "HEAD"),
    );
  });

  test("a failed push is a warning and the report still lands", async () => {
    const s = setup(join(base, "no-such-origin.git"));
    const r = await report(
      { state: "working", line: "still reported" },
      { cwd: s.berth, mirrorDir: null },
    );
    expect(r.record.id).toBeTruthy();
    expect(r.pushWarning).toContain("could not push fleet/cmd/t1 to origin");
  });

  test("no origin: nothing pushed, no warning", async () => {
    const s = setup(false);
    const r = await report(
      { state: "working", line: "local only" },
      { cwd: s.berth, mirrorDir: null },
    );
    expect(r.pushed).toBeUndefined();
    expect(r.pushWarning).toBeUndefined();
  });

  test("a berth on another branch is not pushed", () => {
    const s = setup();
    git(s.berth, "checkout", "-q", "-b", "other");
    expect(pushBerthOnReport(s.berth, "t1")).toEqual({});
    expect(originHas(s.bare, "other")).toBe("");
  });
});

describe("the watcher pass", () => {
  test("pushes every fleet/cmd/* branch that moved, and only those", async () => {
    const s = setup();
    git(s.repo, "branch", "fleet/cmd/t2");
    git(s.repo, "branch", "unrelated");
    expect(movedBerthBranches(s.repo).sort()).toEqual([
      "fleet/cmd/t1",
      "fleet/cmd/t2",
    ]);
    const tracker: DirtyTracker = new Map();
    const first = await berthPushPass(s.repo, tracker);
    expect(first.pushed.sort()).toEqual(["fleet/cmd/t1", "fleet/cmd/t2"]);
    expect(originHas(s.bare, "unrelated")).toBe("");
    expect((await berthPushPass(s.repo, tracker)).pushed).toEqual([]);
    commit(s.berth, "d.txt", "d\n");
    expect((await berthPushPass(s.repo, tracker)).pushed).toEqual([
      "fleet/cmd/t1",
    ]);
    expect(originHas(s.bare, "fleet/cmd/t1")).toBe(
      git(s.berth, "rev-parse", "HEAD"),
    );
  });

  test("a push failure is logged, never thrown", async () => {
    const s = setup(join(base, "gone.git"));
    const logs: string[] = [];
    const r = await berthPushPass(s.repo, new Map(), {
      log: (l) => logs.push(l),
    });
    expect(r.pushed).toEqual([]);
    expect(logs.join("\n")).toContain("push fleet/cmd/t1 to origin");
  });

  test("uncommitted work older than 30 minutes gets one inbox line to commit", async () => {
    const s = setup();
    const tracker: DirtyTracker = new Map();
    const now = Date.now();
    writeFileSync(join(s.berth, "fresh.txt"), "new\n");
    expect((await berthPushPass(s.repo, tracker, { now })).warned).toEqual([]);
    const old = new Date(now - 31 * 60_000);
    utimesSync(join(s.berth, "fresh.txt"), old, old);
    const r = await berthPushPass(s.repo, tracker, { now });
    expect(r.warned).toEqual(["t1"]);
    const inbox = listInbox(s.repo, "t1");
    expect(inbox).toHaveLength(1);
    expect(inbox[0]?.line).toContain("uncommitted changes for 31 minutes");
    // Not again within the next 30 minutes, but again once they pass and it is still dirty.
    expect(
      (await berthPushPass(s.repo, tracker, { now: now + 60_000 })).warned,
    ).toEqual([]);
    expect(
      (await berthPushPass(s.repo, tracker, { now: now + 31 * 60_000 })).warned,
    ).toEqual(["t1"]);
    // Committed: the berth is clean and its record is cleared.
    git(s.berth, "add", "fresh.txt");
    git(s.berth, "commit", "-q", "-m", "wip");
    await berthPushPass(s.repo, tracker, { now: now + 32 * 60_000 });
    expect(tracker.size).toBe(0);
  });

  test("the running watcher pushes a moved branch and nudges a dirty berth", async () => {
    const s = setup();
    commit(s.berth, "e.txt", "e\n");
    writeFileSync(join(s.berth, "dirty.txt"), "x\n");
    const ctl = new AbortController();
    let passes = 0;
    const watching = runWatcher({
      connect: null,
      pollMs: 20,
      berthPushMs: 10,
      uncommittedWarnMs: 0,
      verifyMs: null,
      monitorMs: null,
      clonesMs: null,
      providerMs: null,
      routeMs: null,
      memoryMs: null,
      kernelMs: null,
      budgetCheckMs: null,
      supervisorMs: null,
      nudgePollMs: null,
      chatPollMs: null,
      staleScanMs: 3_600_000,
      onPass: () => {
        passes++;
        if (
          originHas(s.bare, "fleet/cmd/t1") !== "" &&
          listInbox(s.repo, "t1").length > 0
        )
          ctl.abort();
        if (passes > 2000) ctl.abort();
      },
      signal: ctl.signal,
    });
    await watching;
    expect(originHas(s.bare, "fleet/cmd/t1")).toBe(
      git(s.berth, "rev-parse", "HEAD"),
    );
    expect(listInbox(s.repo, "t1")[0]?.line).toContain(
      "Commit them on your branch",
    );
  });
});
