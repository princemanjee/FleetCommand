// Step 4 of `fleetctl project deregister` (spec part 4.6): every branch is pushed, accepted work goes
// through the landing queue once, and what cannot merge is kept and noted. Each test runs the step
// inside a recorded run, on a throwaway fleet home, repository and bare origin. Only the closing of
// terminals is a stand-in: merges, pushes and the queue are the real ones.
import {
  afterEach,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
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
import { type LandingDeps, landAndPush } from "../src/dereg-land.ts";
import {
  LAND_CATCHUP_EVENT,
  LAND_QUEUED_EVENT,
  landDir,
  readLandQueue,
} from "../src/land.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import {
  acceptItem,
  addItem,
  findItem,
  requirePlan,
  setItem,
} from "../src/plan-store.ts";
import {
  defineWorkflow,
  goOn,
  listRuns,
  type ProjectRun,
  startRun,
} from "../src/project-runs.ts";

setDefaultTimeout(120_000);

const ENV = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@x.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@x.invalid",
  FLEETCTL_REPO_VISIBILITY: "private",
};
let saved: Record<string, string | undefined>;
let base: string;
let project: string;
let origin: string;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A commit on `branch`, made from main when it is new, that writes `files`. */
function commitOn(branch: string, files: Record<string, string>): void {
  const has = git(project, "branch", "--list", branch) !== "";
  git(project, "switch", "-q", ...(has ? [branch] : ["-c", branch, "main"]));
  for (const [f, text] of Object.entries(files))
    writeFileSync(join(project, f), text);
  git(project, "add", ...Object.keys(files));
  git(project, "commit", "-q", "-m", `work on ${branch}`);
  git(project, "switch", "-q", "main");
}

async function mission(id: string, status: "doing" | "review") {
  await addItem(project, { level: "task", id, parent: "S1", title: id });
  await setItem(project, id, { status });
}

/** A finished and accepted Mission whose branch writes `files`. */
async function finished(id: string, files: Record<string, string>) {
  await mission(id, "review");
  commitOn(`fleet/cmd/${id}`, files);
  await acceptItem(project, id, "good work");
}

/** T1 merges cleanly; T2 changed the line main has changed since. */
async function oneCleanOneConflicting() {
  await finished("T1", { "one.txt": "one\n" });
  await finished("T2", { "shared.txt": "from T2\n" });
  commitOn("main", { "shared.txt": "from main\n" });
}

let afterStep: number;
/** The step in a run of its own, with a step after it that only counts. */
async function deregister(deps: LandingDeps = {}): Promise<ProjectRun> {
  defineWorkflow("dereg-land-test", [
    {
      name: "Committing, pushing and merging",
      run: (run) =>
        landAndPush(run, { teardown: async () => "stand-in", ...deps }),
    },
    {
      name: "After",
      run: () => {
        afterStep++;
      },
    },
  ]);
  return startRun({
    workflow: "dereg-land-test",
    project: "demo",
    projectPath: project,
  });
}

const remoteBranches = () => git(project, "branch", "-r").split(/\s*\n\s*/);
const onOriginsMain = (file: string) =>
  git(origin, "ls-tree", "--name-only", "main").split("\n").includes(file);
/** The run as it stands on disk. */
function recorded(run: ProjectRun): ProjectRun {
  const found = listRuns().runs.find((r) => r.id === run.id);
  if (!found) throw new Error("the run is not recorded");
  return found;
}
const timesQueued = () =>
  readLedger(ledgerPath(project)).records.filter(
    (r) => r.kind === LAND_QUEUED_EVENT,
  ).length;
const charter = (text: string) =>
  writeFileSync(
    join(project, ".fleet", "ops.toml"),
    `schema_version = 1\n${text}`,
  );

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "dereg-land-")));
  saved = Object.fromEntries(
    [...Object.keys(ENV), "FLEET_HOME"].map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, ENV, { FLEET_HOME: join(base, "home") });
  project = join(base, "demo");
  origin = join(base, "origin.git");
  afterStep = 0;
  mkdirSync(project);
  git(project, "init", "-q", "-b", "main");
  writeFileSync(join(project, "shared.txt"), "base\n");
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "first");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(project, "remote", "add", "origin", origin);
  git(project, "push", "-q", "origin", "main");
  commission(project, { fleetHome: join(base, "home") });
  charter('[merge]\npolicy = "merge-commit"\n[land]\nauto = true\n');
  const quiet = () => {};
  expect(await main(["plan", "init", "--root", project], quiet, quiet)).toBe(0);
  await addItem(project, { level: "epic", id: "P1", title: "P" });
  await addItem(project, {
    level: "feature",
    id: "F1",
    parent: "P1",
    title: "F",
  });
  await addItem(project, {
    level: "sprint",
    id: "S1",
    parent: "F1",
    title: "S",
  });
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(base, { recursive: true, force: true });
});

test("the clean branch lands; the conflicting one is on origin, unmerged, and the record names it with its files", async () => {
  await oneCleanOneConflicting();

  const run = await deregister();

  expect(onOriginsMain("one.txt")).toBe(true);
  expect(findItem(requirePlan(project), "T1").status).toBe("done");
  const tip = git(project, "rev-parse", "fleet/cmd/T2");
  expect(git(origin, "rev-parse", "fleet/cmd/T2")).toBe(tip);
  expect(git(origin, "show", "main:shared.txt")).toBe("from main");
  expect(findItem(requirePlan(project), "T2").status).toBe("review");
  const record = recorded(run);
  expect(record.input.unmerged).toEqual([
    {
      mission: "T2",
      branch: "fleet/cmd/T2",
      commit: tip,
      reason: "conflicts with main in shared.txt",
    },
  ]);
  expect(record.steps[0]?.result).toBe(
    "2 branches pushed; 1 finished Mission landed; 1 left unmerged: T2 (fleet/cmd/T2): conflicts with main in shared.txt",
  );
});

test("the run goes on without stopping, asks nothing and starts no agent", async () => {
  await oneCleanOneConflicting();
  let agents = 0;

  const run = await deregister({
    dispatchCatchup: async () => {
      agents++;
      return "a worker";
    },
  });

  expect(recorded(run).steps.map((s) => s.state)).toEqual(["done", "done"]);
  expect(afterStep).toBe(1);
  const out: string[] = [];
  const code = await main(
    ["hold", "list", "--json", "--root", project],
    (l) => out.push(l),
    () => {},
  );
  expect(code).toBe(0);
  expect(JSON.parse(out.join("\n"))).toEqual([]);
  expect(agents).toBe(0);
  const kinds = readLedger(ledgerPath(project)).records.map((r) => r.kind);
  expect(kinds).not.toContain(LAND_CATCHUP_EVENT);
});

test("git branch -r lists every branch it listed before, and no branch is gone here or on origin", async () => {
  await oneCleanOneConflicting();
  git(project, "push", "-q", "origin", "fleet/cmd/T1", "fleet/cmd/T2");
  const before = remoteBranches();
  const local = git(project, "branch", "--format=%(refname)");
  const there = git(origin, "branch", "--format=%(refname)");
  expect(before).toContain("origin/fleet/cmd/T1");

  await deregister();

  expect(onOriginsMain("one.txt")).toBe(true);
  expect(remoteBranches()).toEqual(before);
  expect(git(project, "branch", "--format=%(refname)")).toBe(local);
  expect(git(origin, "branch", "--format=%(refname)")).toBe(there);
});

test("every branch is pushed, a Mission's or not, and nothing unfinished or unaccepted is merged", async () => {
  await mission("T3", "doing");
  commitOn("fleet/cmd/T3", { "three.txt": "half\n" });
  await mission("T4", "review");
  commitOn("fleet/cmd/T4", { "four.txt": "four\n" });
  commitOn("notes", { "notes.txt": "n\n" });
  commitOn("main", { "main.txt": "not pushed yet\n" });

  const run = await deregister();

  for (const b of ["fleet/cmd/T3", "fleet/cmd/T4", "notes", "main"])
    expect(git(origin, "rev-parse", b)).toBe(git(project, "rev-parse", b));
  expect(onOriginsMain("main.txt")).toBe(true);
  expect(onOriginsMain("three.txt")).toBe(false);
  expect(onOriginsMain("four.txt")).toBe(false);
  expect(recorded(run).steps[0]?.result).toBe("4 branches pushed");
});

test("a branch whose check fails is kept unmerged with the landing's reason", async () => {
  charter(
    '[merge]\npolicy = "merge-commit"\n[land]\nauto = true\n[verify]\ncheck = "git diff --quiet main HEAD -- bad.txt"\n',
  );
  await finished("T1", { "bad.txt": "bad\n" });

  const run = await deregister();

  expect(run.steps.map((s) => s.state)).toEqual(["done", "done"]);
  expect(onOriginsMain("bad.txt")).toBe(false);
  const [kept] = run.input.unmerged as { mission: string; reason: string }[];
  expect(kept?.mission).toBe("T1");
  expect(kept?.reason).toContain("fails the repository's check");
  expect(kept?.reason).not.toContain("catch-up");
});

test("a branch origin has other commits on is never forced: it is noted and the run goes on", async () => {
  commitOn("notes", { "notes.txt": "theirs\n" });
  git(project, "push", "-q", "origin", "notes");
  const theirs = git(project, "rev-parse", "notes");
  git(project, "branch", "-q", "-D", "notes");
  commitOn("notes", { "notes.txt": "ours\n" });

  const run = await deregister();

  expect(git(origin, "rev-parse", "notes")).toBe(theirs);
  expect(run.input.unpushed).toEqual([
    {
      branch: "notes",
      reason: "origin's notes has commits this one lacks; nothing was forced",
    },
  ]);
  expect(run.steps[0]?.result).toContain("not pushed: notes");
  expect(afterStep).toBe(1);
});

test("with origin out of reach the run stops with the reason; go-on finishes, and lands each Mission once", async () => {
  await oneCleanOneConflicting();
  git(project, "remote", "set-url", "origin", join(base, "nowhere.git"));

  const run = await deregister();
  expect(run.steps[0]?.state).toBe("stopped");
  expect(run.steps[0]?.result).toContain("origin could not be read");
  expect(afterStep).toBe(0);
  expect(readLandQueue(project)).toEqual([]);

  git(project, "remote", "set-url", "origin", origin);
  const done = await goOn(run.id);
  expect(done.steps.map((s) => s.state)).toEqual(["done", "done"]);
  expect(onOriginsMain("one.txt")).toBe(true);

  // The step run again tries nothing a second time and keeps what it noted.
  const queued = timesQueued();
  const again = await landAndPush(done, { teardown: async () => "stand-in" });
  expect(timesQueued()).toBe(queued);
  expect(again).toBe(
    "0 branches pushed; 1 left unmerged: T2 (fleet/cmd/T2): conflicts with main in shared.txt",
  );
});

test("a project with no origin still lands its finished work", async () => {
  git(project, "remote", "remove", "origin");
  await finished("T1", { "one.txt": "one\n" });

  const run = await deregister();

  expect(existsSync(join(project, "one.txt"))).toBe(true);
  expect(run.steps[0]?.result).toBe(
    "nothing pushed: no origin; 1 finished Mission landed",
  );
});

test("where land.push is off, main stays unpushed, and the record and the result say so only when origin lacks some of it", async () => {
  charter(
    '[merge]\npolicy = "merge-commit"\n[land]\nauto = true\npush = false\n',
  );
  const level = await deregister();
  expect(level.input.unpushed).toEqual([]);
  expect(level.steps[0]?.result).toBe("0 branches pushed");
  const before = git(origin, "rev-parse", "main");
  await finished("T1", { "one.txt": "one\n" });

  const run = await deregister();

  expect(existsSync(join(project, "one.txt"))).toBe(true);
  expect(git(origin, "rev-parse", "main")).toBe(before);
  expect(recorded(run).input.unpushed).toEqual([
    { branch: "main", reason: "land.push is off in the project's charter" },
  ]);
  expect(recorded(run).steps.map((s) => s.state)).toEqual(["done", "done"]);
  expect(recorded(run).steps[0]?.result).toBe(
    "1 branch pushed; 1 finished Mission landed; not pushed: main (land.push is off in the project's charter)",
  );
});

test("under the squash policy the landed Mission is not called unmerged", async () => {
  charter('[merge]\npolicy = "squash"\n[land]\nauto = true\n');
  await finished("T1", { "one.txt": "one\n" });

  const run = await deregister();

  expect(onOriginsMain("one.txt")).toBe(true);
  expect(run.input.unmerged).toEqual([]);
});

test("where another machine lands for the project, the run stops while accepted work waits", async () => {
  charter(
    '[merge]\npolicy = "merge-commit"\n[land]\nauto = true\nmachine = "windows"\n',
  );
  await finished("T1", { "one.txt": "one\n" });

  const run = await deregister({ sector: "mac" });

  expect(run.steps[0]?.state).toBe("stopped");
  expect(run.steps[0]?.result).toContain(
    "T1 waits to land: windows lands for this spacedock",
  );
  expect(git(origin, "rev-parse", "fleet/cmd/T1")).toBe(
    git(project, "rev-parse", "fleet/cmd/T1"),
  );
});

test("another process's landing is waited for, and the run stops when it does not end", async () => {
  await finished("T1", { "one.txt": "one\n" });
  mkdirSync(landDir(project), { recursive: true });
  const other = Bun.spawn([process.execPath, "-e", "setTimeout(()=>{},60000)"]);
  const lock = join(landDir(project), "run.lock");
  writeFileSync(lock, JSON.stringify({ pid: other.pid, token: "x" }));
  try {
    const stopped = await deregister({ waitMs: 50, pollMs: 10 });
    expect(stopped.steps[0]?.state).toBe("stopped");
    expect(stopped.steps[0]?.result).toContain("another landing");
    expect(readLandQueue(project)).toEqual([]);

    setTimeout(() => rmSync(lock), 300);
    const run = await deregister({ waitMs: 60_000, pollMs: 50 });
    expect(run.steps[0]?.result).toContain("1 finished Mission landed");
  } finally {
    other.kill();
    await other.exited;
  }
});
