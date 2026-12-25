// Task P29.SS2.SH1.T1, second review: the ways past the proof gate, each closed. A commit after the accept does not
// land; a build Task with no proof is not accepted; with the isolated copy closed the branch itself is run; a command
// that passes without the work proves nothing; an origin that does not answer is asked once and said.
// The same command on macOS and Windows: bun test test/proof-gate.test.ts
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
import { newerThanAccepted } from "../src/accepted-commit.ts";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { recordChanges } from "../src/livestore-keys.ts";
import { settleQuietRuns } from "../src/loops.ts";
import {
  FETCH_MS,
  freshenOrigin,
  originUnreached,
} from "../src/origin-base.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  acceptItem,
  addItem,
  findItem,
  requirePlan,
} from "../src/plan-store.ts";
import { type Proof, proofFile, whyNotRun } from "../src/proof.ts";
import { acceptProof, runProofCommand } from "../src/proof-cli.ts";
import { report } from "../src/report.ts";
import { settleReviews } from "../src/review-close.ts";
import { proofsAt } from "../src/screen-snapshot.ts";
import { mergeTask } from "../src/ship-merge.ts";
import { runTaskAccept } from "../src/window-proof-cli.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-gate-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => {
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    // a fetch ended at its limit may hold its folder a moment longer
  }
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function commit(cwd: string, file: string, text: string, message = file) {
  mkdirSync(join(cwd, file, ".."), { recursive: true });
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", message);
}

const CHECK = "grep -qw ok check.txt";
const TRY = `Build it. Try it: (1) Run \`${CHECK}\`.`;
const FILE = proofFile("T1");
let n = 0;
/** A repository with build Task T1 and its isolated copy, where `check.txt` is committed and says ok. */
async function sample(desc = TRY) {
  const repo = join(base, `r${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@x.invalid");
  commit(repo, "README.md", "r\n");
  commission(repo);
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", repo], quiet);
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, {
    level: "task",
    id: "T1",
    parent: "S1",
    title: "T",
    desc,
  });
  const berth = getBerth(repo, "T1").berth.path;
  commit(berth, "check.txt", "all ok\n", "work");
  return { repo, berth };
}

async function proof(cwd: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runProofCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const done = (cwd: string, line = "finished", file?: string) =>
  report(
    { state: "done", line, ...(file === undefined ? {} : { proof: file }) },
    {
      cwd,
      mirrorDir: null,
      push: false,
      transcripts: null,
      heredocScan: null,
      pane: null,
      fleetHome: join(base, "home"),
    },
  );
async function proved(desc?: string) {
  const s = await sample(desc);
  expect((await proof(s.berth, "run")).err).toBe("");
  await done(s.berth, "finished", FILE);
  return s;
}
/** `task accept` as the First Mate runs it (an agent's environment), or by the owner's own hand. */
async function accept(cwd: string, by: "first-mate" | "owner" = "first-mate") {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTaskAccept(["T1", "seen", "working"], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    env: by === "owner" ? {} : { CLAUDECODE: "1" },
    land: false,
    callerRole: async () => undefined,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const accepted = (repo: string) =>
  findItem(requirePlan(repo), "T1").accepted ?? undefined;
const quietIo = { out: () => {}, err: () => {}, run: false };
const events = (repo: string, kind: string) =>
  readLedger(ledgerPath(repo)).records.filter((r) => r.kind === kind);

describe("a landing takes only what was accepted", () => {
  test("the accept keeps the proven commit; a commit after it does not land, and a new proof and accept land it", async () => {
    const s = await proved();
    expect((await accept(s.repo)).code).toBe(0);
    const was = git(s.berth, "rev-parse", "HEAD");
    expect(accepted(s.repo)?.commit).toBe(was);
    commit(s.berth, "sneaked.txt", "unproven\n");
    const main = git(s.repo, "rev-parse", "main");
    const refused = await mergeTask(s.repo, "T1").catch((e: Error) => e);
    expect(String(refused)).toContain("needs a new proof and a new accept");
    expect(String(refused)).toContain(was.slice(0, 7));
    expect(git(s.repo, "rev-parse", "main")).toBe(main);
    // Its own done report needs a proof of the new commit too.
    expect(String(await done(s.berth).catch((e: Error) => e))).toContain(
      "fleetctl proof run",
    );
    expect((await proof(s.berth, "run")).code).toBe(0);
    await done(s.berth, "finished", FILE);
    expect((await accept(s.repo)).code).toBe(0);
    expect((await mergeTask(s.repo, "T1")).outcome).toBe("merged");
  });

  test("merges of main alone land, one that settles a conflict too; a merge that slips in another change does not", async () => {
    const s = await proved();
    expect((await accept(s.repo)).code).toBe(0);
    const given = accepted(s.repo) as { at: string; commit?: string };
    const newer = () =>
      newerThanAccepted(s.repo, "T1", given, git(s.berth, "rev-parse", "HEAD"));
    commit(s.repo, "other.txt", "main\n");
    git(s.berth, "merge", "-q", "--no-edit", "main");
    expect(newer()).toBeUndefined();
    commit(s.repo, "check.txt", "main says ok\n");
    spawnSync("git", ["merge", "-q", "main"], { cwd: s.berth });
    commit(s.berth, "check.txt", "both ok\n", "merge main");
    expect(newer()).toBeUndefined();
    commit(s.repo, "third.txt", "main\n");
    git(s.berth, "merge", "-q", "--no-commit", "--no-ff", "main");
    commit(s.berth, "slipped.txt", "x\n", "merge main");
    expect(newer()).toContain("slipped.txt");
  });

  test("an accept that names no commit goes by its time", async () => {
    const s = await sample();
    const head = git(s.berth, "rev-parse", "HEAD");
    const at = (ms: number) => ({
      at: new Date(Date.now() + ms).toISOString(),
    });
    expect(newerThanAccepted(s.repo, "T1", at(60_000), head)).toBeUndefined();
    expect(newerThanAccepted(s.repo, "T1", at(-60_000), head)).toContain(
      "needs a new proof",
    );
  });
});

describe("a build Task with no proof", () => {
  test("is refused to the First Mate; the owner's own hand goes on with a plain warning", async () => {
    const s = await sample();
    const r = await accept(s.repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("no done report");
    expect(r.err).toContain("fleetctl task reject T1");
    expect(accepted(s.repo)).toBeUndefined();
    const own = await accept(s.repo, "owner");
    expect(own.code).toBe(0);
    expect(own.err).toContain("warning:");
    expect(own.err).toContain("by the owner's own hand");
    expect(accepted(s.repo)?.commit).toBe(git(s.berth, "rev-parse", "HEAD"));
  });

  test("a scout Task is accepted, and that is said", async () => {
    const s = await sample();
    await appendEvent(
      s.repo,
      { kind: "ship.dispatch", data: { task: "T1", kind: "scout" } },
      { mirrorDir: null },
    );
    const r = await accept(s.repo);
    expect(r.code).toBe(0);
    expect(r.err).toContain("no build work");
  });
});

describe("with the isolated copy closed", () => {
  const close = (s: { repo: string; berth: string }) =>
    git(s.repo, "worktree", "remove", "--force", s.berth);

  test("the proof is run on the branch's commit in a fresh copy: a good one is accepted", async () => {
    const s = await proved();
    close(s);
    const r = await accept(s.repo);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`\`${CHECK}\`: exit 0`);
    expect(git(s.repo, "worktree", "list")).not.toContain("copy-");
  });

  test("a broken later commit is refused, with its output", async () => {
    const s = await proved();
    commit(s.berth, "check.txt", "it broke\n", "break");
    close(s);
    const r = await accept(s.repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("exit 1");
    expect(accepted(s.repo)).toBeUndefined();
  });

  test("with no kept proof the try-it steps are run; with none that can run it is refused and says why", async () => {
    const s = await proved();
    close(s);
    rmSync(join(s.repo, FILE));
    expect((await accept(s.repo)).code).toBe(0);
    const bare = await sample("Try it: open the page and look.");
    commit(
      bare.berth,
      "check.test.ts",
      `import { expect, test } from "bun:test";\nimport { existsSync } from "node:fs";\ntest("t", () => expect(existsSync(import.meta.dir + "/check.txt")).toBe(true));\n`,
    );
    const named = ["run", "--command", "bun test ./check.test.ts"];
    expect((await proof(bare.berth, ...named)).err).toBe("");
    await done(bare.berth, "finished", FILE);
    close(bare);
    rmSync(join(bare.repo, FILE));
    const r = await accept(bare.repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("nothing can show that it works");
  });
});

describe("a command that passes without the work proves nothing", () => {
  test("commands that always pass make no proof, named or as a try-it step", async () => {
    const s = await sample("Try it: open the page and look.");
    for (const c of ["test 1 = 1", "test -d .", "git cat-file -e HEAD"]) {
      const r = await proof(s.berth, "run", "--command", c);
      expect(r.code).toBe(1);
      expect(r.out).toContain("proves nothing of the work");
      expect(r.err).toContain("no command in this proof shows the work");
    }
    expect(String(await done(s.berth, "x", FILE).catch((e) => e))).toContain(
      "shows the work",
    );
    const step = await sample("Try it: (1) `test -d .`.");
    expect((await proof(step.berth, "run")).code).toBe(1);
  });

  test("a named command that is no test file does not count, though it fails on main", async () => {
    const s = await sample("Try it: look.");
    const r = await proof(s.berth, "run", "--command", CHECK);
    expect(r.code).toBe(1);
    expect(r.out).toContain("does not count");
  });

  test("a test file counts when it covers the change and fails on main; a test of nothing does not", async () => {
    const s = await sample("Try it: look.");
    const head = `import { expect, test } from "bun:test";\n`;
    commit(s.berth, "src/a.ts", "export const a = 2;\n");
    commit(
      s.berth,
      "test/a.test.ts",
      `${head}import { a } from "../src/a.ts";\ntest("a", () => expect(a).toBe(2));\n`,
    );
    commit(
      s.berth,
      "test/fake.test.ts",
      `${head}test("nothing", () => expect(1).toBe(1));\n`,
    );
    const run = (f: string) =>
      proof(s.berth, "run", "--command", `bun test ${f}`);
    const fake = await run("test/fake.test.ts");
    expect(fake.code).toBe(1);
    expect(fake.out).toContain("proves nothing");
    const real = await run("test/a.test.ts");
    expect(real.err).toBe("");
    expect(real.out).toContain("so it shows the work");
    const p = JSON.parse(readFileSync(join(s.berth, FILE), "utf8")) as Proof;
    expect(p.commands[0]).toMatchObject({ exit: 0, main: 1, counts: true });
  });
});

test("a step's program is looked for in the shell that runs it, not on this process's PATH", () => {
  const was = process.env.PATH;
  // As from PowerShell: git is there, the shell's own tools are not.
  const gitDir = join(Bun.which("git") ?? "git", "..");
  process.env.PATH = process.platform === "win32" ? gitDir : was;
  try {
    expect(whyNotRun("cut -c1 check.txt")).toBeUndefined();
    expect(whyNotRun("egrep ok check.txt")).toBeUndefined();
    expect(whyNotRun("nosuchprogram x")).toContain("does not start");
  } finally {
    process.env.PATH = was;
  }
});

test("an origin that does not answer is asked once, for 5 seconds at most, and that is said", async () => {
  const s = await sample();
  // A merge brought another Task's page in; origin's own main cannot be fetched to tell.
  commit(s.repo, "mods/fleet-view/decisions.js", "// theirs\n");
  git(s.berth, "merge", "-q", "--no-edit", "main");
  git(s.repo, "update-ref", "refs/remotes/origin/main", "main~1");
  git(s.repo, "remote", "add", "origin", "https://10.255.255.1/x.git");
  const t = Date.now();
  expect(freshenOrigin(s.repo)).toBe(false);
  expect(Date.now() - t).toBeLessThan(FETCH_MS + 3000);
  expect(originUnreached(s.repo)).toContain("could not be fetched");
  const again = Date.now();
  expect(freshenOrigin(s.repo)).toBe(false);
  expect(Date.now() - again).toBeLessThan(1000);
  const r = await proof(s.berth, "run");
  expect(r.out).toContain("could not be fetched");
  await done(s.berth, "finished", FILE);
  const a = await accept(s.repo);
  expect(a.err).toContain("could not be fetched");
  expect(a.err).not.toContain("changes FleetView");
  expect(a.code).toBe(0);
});

describe("the automatic accepts follow the same rule", () => {
  /** With the switch the test preload sets taken off, as on the plan's home. */
  async function settle(repo: string) {
    writeFileSync(
      join(repo, ".fleet", "ops.toml"),
      "schema_version = 1\nland = { auto = false }\n",
    );
    const was = process.env.FLEETCTL_NO_AUTO_APPROVE;
    delete process.env.FLEETCTL_NO_AUTO_APPROVE;
    return settleReviews(repo).finally(() => {
      if (was !== undefined) process.env.FLEETCTL_NO_AUTO_APPROVE = was;
    });
  }

  test("a finished Task waits until its proof held on that commit, then is accepted for that commit", async () => {
    const s = await proved();
    const first = await settle(s.repo);
    expect(first.accepted).toEqual([]);
    expect(first.waiting[0]?.why).toContain("has not held in a second run");
    expect((await proof(s.repo, "check", "T1")).code).toBe(0);
    expect((await settle(s.repo)).accepted).toEqual(["T1"]);
    expect(accepted(s.repo)?.commit).toBe(git(s.berth, "rev-parse", "HEAD"));
  });

  test("work already on main with no proof is not closed by itself", async () => {
    const s = await proved();
    git(s.repo, "merge", "-q", "--ff-only", "fleet/cmd/T1");
    const r = await settle(s.repo);
    expect(r.closed).toEqual([]);
    expect(r.waiting[0]?.why).toContain("has not held in a second run");
    expect((await proof(s.repo, "check", "T1")).code).toBe(0);
    expect((await settle(s.repo)).closed).toEqual(["T1"]);
  });

  test("a loop's run that found nothing closes; one that changed files does not", async () => {
    const run = { loop: "a", task: "T1" };
    const s = await sample();
    await appendEvent(s.repo, { kind: "loop.run", data: run });
    // With a file changed there is work, so a quiet line does not get past the proof.
    expect(String(await done(s.berth, "quiet: x").catch((e) => e))).toContain(
      "fleetctl proof run",
    );
    await appendEvent(s.repo, {
      kind: "ship.report",
      actor: "cmd-T1",
      data: { state: "done", line: "quiet: nothing" },
    });
    expect(await settleQuietRuns(s.repo, {})).toEqual([]);
    git(s.berth, "reset", "-q", "--hard", "main");
    expect(await settleQuietRuns(s.repo, {})).toEqual(["T1"]);
    expect(findItem(requirePlan(s.repo), "T1").status).toBe("done");
  });

  test("a scout Task has no proof and goes on, with that kept in the ledger", async () => {
    const s = await sample();
    await appendEvent(s.repo, {
      kind: "ship.dispatch",
      data: { task: "T1", kind: "scout" },
    });
    const r = await acceptProof(s.repo, "T1", quietIo);
    expect(r.ok).toBe(true);
    expect(events(s.repo, "task.proof_passed_over")).toHaveLength(1);
  });
});

test("the live store keeps how a proof went: made, held, refused with its reason, passed over", async () => {
  const s = await proved();
  const w = { machine: "pc", spacedock: "dock" };
  const last = () => {
    let v: unknown;
    for (const r of readLedger(ledgerPath(s.repo)).records)
      for (const c of recordChanges(w as never, r, (b) =>
        b === "agents" ? v : undefined,
      ))
        if (c.bucket === "agents" && c.op === "put") v = c.value;
    return (v as { proof?: Record<string, unknown> }).proof;
  };
  const head = git(s.berth, "rev-parse", "HEAD");
  expect(last()).toMatchObject({ state: "made", commit: head });
  await proof(s.repo, "check", "T1");
  expect(last()).toMatchObject({ state: "held", commit: head });
  commit(s.berth, "check.txt", "it broke\n", "break");
  await accept(s.repo);
  expect(last()).toMatchObject({
    state: "refused",
    commit: git(s.berth, "rev-parse", "HEAD"),
  });
  expect(String(last()?.why)).toContain("ended with exit 1");
  // A window that reads through fleetctl, with no live store, is given the same.
  expect(proofsAt(s.repo).proofs.T1 as unknown).toEqual(last());
  await acceptItem(s.repo, "T1", "x");
  await accept(s.repo, "owner");
  expect(last()).toMatchObject({ state: "passed over" });
});
