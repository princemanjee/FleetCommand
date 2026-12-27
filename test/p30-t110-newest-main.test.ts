// Plan task P30.SS1.SH1.T110: an agent starts from the newest commit of the default branch this machine can reach.
// Throwaway repositories with a bare origin; the dispatch runs against a scripted core.
// The same command on macOS and Windows: bun test --timeout 120000 test/p30-t110-newest-main.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHIP_CLASSES, type ShipClass } from "../src/adapters.ts";
import { getBerth, newestBase, returnBerth } from "../src/berth.ts";
import { berthDiff } from "../src/berth-diff.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { runDispatchCommand } from "../src/dispatch-cli.ts";
import { branchChanges } from "../src/empty-done.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { readLedger } from "../src/ledger.ts";
import { importPlan } from "../src/plan-store.ts";

setDefaultTimeout(120_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-newest-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const PLAN = readFileSync(
  join(import.meta.dir, "fixtures", "plan-sample.json"),
  "utf8",
);
const TASK = "P1.SS1.SH2.T1";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commitIn(dir: string, file: string): string {
  writeFileSync(join(dir, file), `${file}\n`);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", file);
  return git(dir, "rev-parse", "HEAD");
}

function identity(dir: string): void {
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
}

let n = 0;
/** `repo` (commissioned) and `other`, two clones of one bare `origin`, all at the same commit of main. */
function world() {
  const dir = join(base, `w${n++}`);
  mkdirSync(dir);
  const origin = join(dir, "origin.git");
  const repo = join(dir, "repo");
  const other = join(dir, "other");
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "clone", "-q", origin, other);
  identity(other);
  git(other, "checkout", "-q", "-B", "main");
  writeFileSync(join(other, ".gitignore"), ".fleet/\n");
  git(other, "add", ".gitignore");
  git(other, "commit", "-q", "-m", "init");
  git(other, "push", "-q", "origin", "main");
  git(dir, "clone", "-q", origin, repo);
  identity(repo);
  commission(repo);
  return {
    repo,
    first: git(repo, "rev-parse", "main"),
    /** Another machine lands a commit: origin's main moves on, this repository does not know. */
    land: (file: string) => {
      const sha = commitIn(other, file);
      git(other, "push", "-q", "origin", "main");
      return sha;
    },
    goAway: () => renameSync(origin, `${origin}.away`),
  };
}

const headOf = (dir: string) => git(dir, "rev-parse", "HEAD");

describe("where a copy starts", () => {
  test("origin is ahead: a new copy stands on origin's commit, and the local main has not moved", () => {
    const w = world();
    const status = git(w.repo, "status", "--porcelain");
    const newest = w.land("landed.txt");
    const r = getBerth(w.repo, "t1");
    expect(headOf(r.berth.path)).toBe(newest);
    expect(r.berth.head).toBe(newest);
    expect(r.base).toBe("origin/main");
    expect(r.baseNote).toBeUndefined();
    expect(git(w.repo, "rev-parse", "main")).toBe(w.first);
    expect(headOf(w.repo)).toBe(w.first);
    expect(git(w.repo, "status", "--porcelain")).toBe(status);
    // A plain `git push` or `git pull` in the copy must not aim at main.
    expect(
      git(
        w.repo,
        "for-each-ref",
        "--format=%(upstream)",
        "refs/heads/fleet/cmd/t1",
      ),
    ).toBe("");
  });

  test("a remote set to mirror branches still leaves the local main alone", () => {
    const w = world();
    git(w.repo, "checkout", "-q", "-b", "elsewhere");
    git(w.repo, "config", "remote.origin.fetch", "+refs/heads/*:refs/heads/*");
    const newest = w.land("landed.txt");
    expect(headOf(getBerth(w.repo, "t1").berth.path)).toBe(newest);
    expect(git(w.repo, "rev-parse", "main")).toBe(w.first);
  });

  test("the local main holds commits origin lacks: the copy stands on the local one", () => {
    const w = world();
    const mine = commitIn(w.repo, "mine.txt");
    const r = getBerth(w.repo, "t1");
    expect(headOf(r.berth.path)).toBe(mine);
    expect(r.base).toBe("main");
    expect(r.baseNote).toBeUndefined();
  });

  test("both have moved on: the local one, and the line says what it lacks", () => {
    const w = world();
    const mine = commitIn(w.repo, "mine.txt");
    w.land("a.txt");
    w.land("b.txt");
    const r = getBerth(w.repo, "t1");
    expect(headOf(r.berth.path)).toBe(mine);
    expect(r.baseNote).toContain("lacks 2 commits of origin/main");
    expect(r.baseNote).not.toContain("\n");
  });

  test("origin is away: it starts from the newest commit that is here and says so in one line", () => {
    const w = world();
    const seen = w.land("seen.txt");
    git(w.repo, "fetch", "-q");
    w.land("unseen.txt");
    w.goAway();
    const r = getBerth(w.repo, "t1");
    expect(headOf(r.berth.path)).toBe(seen);
    expect(r.baseNote).toContain("origin could not be reached");
    expect(r.baseNote).toContain(seen.slice(0, 8));
    expect(r.baseNote).not.toContain("\n");
  });

  test("an origin that does not answer is given up on after the time limit", () => {
    const w = world();
    w.land("unseen.txt");
    git(w.repo, "config", "remote.origin.uploadpack", "sleep 30; :");
    const from = Date.now();
    const r = getBerth(w.repo, "t1", { fetchMs: 1500 });
    expect(Date.now() - from).toBeLessThan(15_000);
    expect(headOf(r.berth.path)).toBe(w.first);
    expect(r.baseNote).toContain("no answer in");
  });

  test("a repository with no origin starts from its own main and says nothing", () => {
    const w = world();
    git(w.repo, "remote", "remove", "origin");
    const r = getBerth(w.repo, "t1");
    expect(headOf(r.berth.path)).toBe(w.first);
    expect(r.baseNote).toBeUndefined();
  });

  test("a secret in origin's address is not in the line", () => {
    const w = world();
    git(
      w.repo,
      "remote",
      "set-url",
      "origin",
      "http://me:hunter2@127.0.0.1:1/x.git",
    );
    const r = getBerth(w.repo, "t1");
    expect(r.baseNote).toContain("origin could not be reached");
    expect(r.baseNote).not.toContain("hunter2");
  });
});

describe("a copy that is used again", () => {
  test("another task's returned copy starts from origin's newest commit", () => {
    const w = world();
    getBerth(w.repo, "t1");
    returnBerth(w.repo, "t1");
    const newest = w.land("landed.txt");
    const r = getBerth(w.repo, "t2");
    expect(r.action).toBe("reused");
    expect(headOf(r.berth.path)).toBe(newest);
  });

  test("the same task with nothing built moves up, in its kept copy and in a new one", () => {
    const w = world();
    getBerth(w.repo, "t1");
    returnBerth(w.repo, "t1");
    const second = w.land("second.txt");
    const again = getBerth(w.repo, "t1");
    expect(again.action).toBe("reused");
    expect(again.berth.branch).toBe("fleet/cmd/t1");
    expect(headOf(again.berth.path)).toBe(second);

    returnBerth(w.repo, "t1", { discard: true });
    const third = w.land("third.txt");
    const fresh = getBerth(w.repo, "t1");
    expect(fresh.action).toBe("created");
    expect(fresh.berth.branch).toBe("fleet/cmd/t1");
    expect(headOf(fresh.berth.path)).toBe(third);
  });

  test("the same task with work of its own keeps it, and the line says how far behind it is", () => {
    const w = world();
    const work = commitIn(getBerth(w.repo, "t1").berth.path, "work.txt");
    returnBerth(w.repo, "t1");
    w.land("landed.txt");
    const again = getBerth(w.repo, "t1");
    expect(headOf(again.berth.path)).toBe(work);
    expect(again.baseNote).toContain("lacks 1 commit of origin/main");
  });

  test("a copy that is held is not touched", () => {
    const w = world();
    getBerth(w.repo, "t1");
    w.land("landed.txt");
    const again = getBerth(w.repo, "t1");
    expect(again.action).toBe("held");
    expect(headOf(again.berth.path)).toBe(w.first);
  });
});

test("other people's commits are not counted as the agent's when the local main is behind", () => {
  const w = world();
  w.land("theirs.txt");
  const { berth } = getBerth(w.repo, "t1");
  expect(newestBase(w.repo)).toBe("origin/main");
  expect(branchChanges(berth.path, w.repo)?.files).toEqual([]);
  expect(berthDiff(w.repo, "t1").ahead).toBe(0);
  commitIn(berth.path, "mine.txt");
  expect(branchChanges(berth.path, w.repo)?.files).toEqual(["mine.txt"]);
  const diff = berthDiff(w.repo, "t1");
  expect(diff.files.map((f) => f.path)).toEqual(["mine.txt"]);
  expect(diff.ahead).toBe(1);
});

// ---------------------------------------------------------------------------
// the dispatch says it

function fakeCore() {
  let live: Terminal | undefined;
  return {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      switch (method) {
        case "terminal.list":
          return {
            terminals: live === undefined ? [] : [live],
            hidden_finished: 0,
            machines: [],
          };
        case "terminal.run":
          live = {
            address: "t9",
            argv: [],
            cols: 200,
            created_ms: 0,
            rows: 120,
            screen: "exact",
            state: "live",
            name: params.name,
            cwd: params.cwd,
            labels: params.labels,
            status: { state: "idle" },
          } as unknown as Terminal;
          return live;
        case "terminal.get":
          return live;
        case "terminal.read":
          return { text: "" };
        case "terminal.send":
          return { started: true, turn: 0 };
        default:
          return {};
      }
    }) as never,
  };
}

describe("the dispatch", () => {
  const run = (repo: string) =>
    dispatchTask(
      fakeCore(),
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: SHIP_CLASSES[0] as ShipClass,
      },
      {
        home: base,
        ledger: { home: base, mirrorDir: null },
        window: async () => [],
        sleep: async () => {},
        now: () => 0,
      },
    );

  test("its result and the ledger name the commit", async () => {
    const w = world();
    await importPlan(w.repo, PLAN, { home: base });
    const newest = w.land("landed.txt");
    const r = await run(w.repo);
    expect(headOf(r.berth.path)).toBe(newest);
    expect(r.berth.commit).toBe(newest);
    expect(r.warnings.join("\n")).not.toContain("origin");
    const sent = readLedger(
      join(w.repo, ".fleet", "ledger", "events.jsonl"),
    ).records.find((x) => x.kind === "ship.dispatch");
    expect(sent?.data?.commit).toBe(newest);
  });

  test("with origin away it starts, and one warning says so", async () => {
    const w = world();
    await importPlan(w.repo, PLAN, { home: base });
    w.goAway();
    const r = await run(w.repo);
    expect(headOf(r.berth.path)).toBe(w.first);
    expect(
      r.warnings.filter((x) => x.includes("origin could not be reached")),
    ).toHaveLength(1);
  });

  test("the command prints the commit", async () => {
    const w = world();
    await importPlan(w.repo, PLAN, { home: base });
    const newest = w.land("landed.txt");
    const out: string[] = [];
    const err: string[] = [];
    const call = fakeCore().call as (m: string, p?: object) => Promise<unknown>;
    const session = {
      request: (method: string, params?: object) =>
        method === "hello"
          ? Promise.resolve({
              generation: 1,
              core: {},
              features: [],
              methods: [],
            })
          : call(method, params),
      close: () => {},
    } as unknown as HcSession;
    const code = await runDispatchCommand([TASK, "--repo", w.repo], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      home: base,
      connect: async () => session,
      window: null,
    });
    expect({ code, err: code === 0 ? [] : err }).toEqual({ code: 0, err: [] });
    expect(out.join("\n")).toContain(
      `starts from commit ${newest.slice(0, 12)} (origin/main)`,
    );
  });
});
