// Task P29.SS2.SH1.T1, second review: the ways past the proof gate, each closed. A commit after the accept does not
// land; a build Task with no proof is not accepted; with the isolated copy closed the branch itself is run; a command
// that passes without the work proves nothing; an origin that does not answer is asked once and said.
// The same command on macOS and Windows: bun test test/proof-gate.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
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
import { autoUnblockPass, unprovenLine } from "../src/auto-unblock.ts";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { writeJoin } from "../src/livestore-health.ts";
import { recordChanges } from "../src/livestore-keys.ts";
import type { NatsConn } from "../src/livestore-nats.ts";
import { settleQuietRuns } from "../src/loops.ts";
import {
  FETCH_MS,
  freshenOrigin,
  originUnreached,
} from "../src/origin-base.ts";
import { readOrigin } from "../src/origin-read.ts";
import { ancestors, ownerSign, unsigned } from "../src/owner-hand.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  acceptItem,
  addItem,
  findItem,
  markReady,
  planPath,
  requirePlan,
} from "../src/plan-store.ts";
import { namesOf, type Proof, proofFile, whyNotRun } from "../src/proof.ts";
import { acceptProof, runProofCommand } from "../src/proof-cli.ts";
import { report } from "../src/report.ts";
import { reportedElsewhere } from "../src/reported-elsewhere.ts";
import { lackingProof, settleReviews } from "../src/review-close.ts";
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

/** T1 was started an hour ago, so a merge made now is of its work (src/merged-proof.ts). */
function startedEarlier(repo: string): void {
  const plan = requirePlan(repo);
  findItem(plan, "T1").started = new Date(Date.now() - 3_600_000).toISOString();
  writeFileSync(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);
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

  test("a plan with an accept written by the build before this one still lands, and one line says so", async () => {
    const s = await sample();
    // Written by the code of main on 25 Dec 2026, before accepts named their commit.
    copyFileSync(
      join(import.meta.dir, "fixtures", "plan-accepted-by-main.json"),
      planPath(s.repo),
    );
    expect(accepted(s.repo)).toMatchObject({ words: "good" });
    expect(accepted(s.repo)?.commit).toBeUndefined();
    // Later work too, as it did then.
    commit(s.berth, "later.txt", "x\n");
    const r = await mergeTask(s.repo, "T1");
    expect(r.outcome).toBe("merged");
    expect(r.older).toContain("from before accepts named their commit");
    expect(r.older).toContain("its branch lands as it is now");
  });

  test("every new accept names its commit, or that there was no branch: then a branch made later does not land", async () => {
    const s = await sample();
    await acceptItem(s.repo, "T1", "good");
    expect(accepted(s.repo)?.commit).toBe(git(s.berth, "rev-parse", "HEAD"));
    await addItem(s.repo, {
      level: "task",
      id: "T2",
      parent: "S1",
      title: "U",
    });
    const words = ["T2", "good", "--proof-override", "nothing to build"];
    const code = await runTaskAccept(words, {
      out: () => {},
      err: () => {},
      cwd: s.repo,
      env: { CLAUDECODE: "1" },
      land: false,
      callerRole: async () => undefined,
    });
    expect(code).toBe(0);
    const given = findItem(requirePlan(s.repo), "T2").accepted;
    expect(given?.commit).toBe("none");
    git(s.repo, "branch", "fleet/cmd/T2", "fleet/cmd/T1");
    expect(
      String(await mergeTask(s.repo, "T2").catch((e: Error) => e)),
    ).toContain("with no branch of it on that machine");
  });

  test("a backdated commit on an accepted Task is not merged", async () => {
    const s = await proved();
    expect((await accept(s.repo)).code).toBe(0);
    writeFileSync(join(s.berth, "late.txt"), "unproven\n");
    git(s.berth, "add", "late.txt");
    const old = "2026-01-01T00:00:00Z";
    spawnSync("git", ["commit", "-q", "-m", "late", "--date", old], {
      cwd: s.berth,
      env: { ...process.env, GIT_COMMITTER_DATE: old },
    });
    const main = git(s.repo, "rev-parse", "main");
    expect(
      String(await mergeTask(s.repo, "T1").catch((e: Error) => e)),
    ).toContain("needs a new proof and a new accept");
    expect(git(s.repo, "rev-parse", "main")).toBe(main);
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

  test("a later commit that still passes is refused too: the proof is of another commit", async () => {
    for (const kept of [true, false]) {
      const s = await proved();
      const was = git(s.berth, "rev-parse", "--short=7", "HEAD");
      commit(s.berth, "later.txt", "unproven\n");
      const now = git(s.berth, "rev-parse", "--short=7", "HEAD");
      close(s);
      if (!kept) rmSync(join(s.repo, FILE));
      const r = await accept(s.repo);
      expect(r.code).toBe(1);
      expect(r.err).toContain(
        `the proof is of commit ${was}, and the branch is on ${now}`,
      );
      expect(accepted(s.repo)).toBeUndefined();
    }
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

  test("a test that imports the new file and asserts nothing of it does not count", async () => {
    const s = await sample("Try it: look.");
    const head = `import { expect, test } from "bun:test";\nimport { a } from "../src/a.ts";\n`;
    commit(s.berth, "src/a.ts", "export const a = () => ({ b: 2 });\n");
    const tests = {
      "test/calls.test.ts": `test("a", () => { a(); });\n`,
      "test/trivial.test.ts": `test("a", () => { a(); expect(1).toBe(1); });\n`,
      "test/reads.test.ts": `// expect(a().b).toBe(2)\ntest("a", () => { const { b } = a(); });\n`,
    };
    for (const [f, text] of Object.entries(tests)) {
      commit(s.berth, f, `${head}${text}`);
      const r = await proof(s.berth, "run", "--command", `bun test ${f}`);
      expect(`${f}: ${r.code}`).toBe(`${f}: 1`);
      expect(r.err).toContain("no command in this proof shows the work");
    }
    commit(
      s.berth,
      "test/a.test.ts",
      `${head}test("a", () => { expect(a().b).toBe(2); });\n`,
    );
    const real = ["run", "--command", "bun test test/a.test.ts"];
    expect((await proof(s.berth, ...real)).err).toBe("");
  });
});

describe("honest work that cannot fail on main has a proof of its own kind", () => {
  const kind = (berth: string) =>
    (
      JSON.parse(readFileSync(join(berth, FILE), "utf8")) as Proof
    ).commands.find((c) => c.shows !== undefined)?.shows;

  test("documents: a named grep for the new words; not one for words that were there before", async () => {
    const s = await sample("Try it: read it.");
    git(s.berth, "reset", "-q", "--hard", "main");
    commit(s.berth, "README.md", "r\nThe lamp needs oil.\n");
    const old = await proof(s.berth, "run", "--command", "grep -q r README.md");
    expect(old.code).toBe(1);
    const grep = 'grep -q "needs oil" README.md';
    const r = await proof(s.berth, "run", "--command", grep);
    expect(r.err).toBe("");
    expect(r.out).toContain("this is a proof of text");
    expect(kind(s.berth)).toBe("text");
    await done(s.berth, "finished", FILE);
    const a = await accept(s.repo);
    expect(a.out).toContain("this is a proof of text");
    expect(a.code).toBe(0);
  });

  test("a grep of a document is no proof once the branch changes code", async () => {
    const s = await sample("Try it: read it.");
    commit(s.berth, "README.md", "r\nThe lamp needs oil.\n");
    commit(s.berth, "src/a.ts", "export const a = 1;\n");
    const grep = 'grep -q "needs oil" README.md';
    expect((await proof(s.berth, "run", "--command", grep)).code).toBe(1);
  });

  test("a refactor: covering tests that pass before and after, said to be one; the First Mate looks at it", async () => {
    const s = await sample("Try it: (1) `bun test test/a.test.ts`.");
    git(s.berth, "reset", "-q", "--hard", "main");
    const head = `import { expect, test } from "bun:test";\nimport { a } from "../src/a.ts";\n`;
    commit(s.repo, "src/a.ts", "export const a = () => 1 + 1;\n");
    commit(
      s.repo,
      "test/a.test.ts",
      `${head}test("a", () => expect(a()).toBe(2));\n`,
    );
    commit(
      s.repo,
      "test/idle.test.ts",
      `${head}test("a", () => { a(); expect(1).toBe(1); });\n`,
    );
    git(s.berth, "merge", "-q", "--ff-only", "main");
    commit(s.berth, "src/a.ts", "export const a = () => 2;\n");
    // Not said to be a refactor: work that changes nothing one can see is asked about.
    const plain = await proof(s.berth, "run");
    expect(plain.code).toBe(1);
    expect(plain.err).toContain("--refactor");
    const r = await proof(s.berth, "run", "--refactor");
    expect(r.err).toBe("");
    expect(r.out).toContain("this is a refactor's proof");
    expect(kind(s.berth)).toBe("refactor");
    await done(s.berth, "finished", FILE);
    const own = await acceptProof(s.repo, "T1", quietIo);
    expect(own.ok).toBe(false);
    expect(own.lines[0]).toContain("which the First Mate looks at");
    const a = await accept(s.repo);
    expect(a.out).toContain("this is a refactor's proof");
    expect(a.out).toContain(
      `accepted T1: "seen working" (on a refactor's proof: `,
    );
    expect(a.code).toBe(0);
  });

  const run = `export function run(c: string) {\n  if (c === "list") return 2;\n  return 0;\n}\n`;
  const held = `export class Store {\n  list(a: { b: number }): { c: number } {\n    return { c: a.b };\n  }\n}\nclass Own {\n  list() {}\n}\nexport const own = new Own();\nexport const api = { list: 1, deep: { list: 1 } };\n`;
  const wipe =
    "  async wipe<T>(\n    x: T,\n  ): Promise<T> {\n    return x;\n  }\n";
  // A one-word string, a method the class keeps to itself, and one of a class nothing outside sees.
  const inside = `${held.replace(
    "export class Store {\n",
    (m) =>
      `${m}  #word = "fresh";\n  private tidy() {\n    return this.#word;\n  }\n`,
  )}class Hidden {\n  sweep() {\n    return "dust";\n  }\n}\nvoid Hidden;\n`;

  // In memory, with no git: fifteen real copies of a repository take minutes on a busy computer.
  test("what names something new: an export, a member of an export, a command, an option, a page; no other word", () => {
    const added = (was: string, now: string) => {
      const had = namesOf("a.ts", was);
      return [...namesOf("a.ts", now)]
        .filter(([k]) => !had.has(k))
        .map(([, words]) => /`(.+)`/.exec(words)?.[1]);
    };
    const at2 = "  return 0;\n";
    for (const [now, name] of [
      [`${run}export const more = () => 3;\n`, "more"],
      [run.replace(at2, `  if (c === "wipe") return 3;\n${at2}`), "wipe"],
      [
        run.replace(at2, `  if (c.includes(" --force ")) return 3;\n${at2}`),
        "--force",
      ],
      [`${run}const pages = { settings: () => 3 };\nvoid pages;\n`, "settings"],
    ] as const)
      expect(added(run, now)).toEqual([name]);
    for (const [now, name] of [
      [held.replace("export class Store {\n", (m) => m + wipe), "Store.wipe"],
      [held.replace("class Own {\n", (m) => m + wipe), "Own.wipe"],
      [
        held.replace("{ list: 1, deep", "{ list: 1, wipe() {}, deep"),
        "api.wipe",
      ],
      [
        held.replace("deep: { list: 1 }", "deep: { list: 1, wipe }"),
        "api.deep.wipe",
      ],
      [`${held}Store.prototype.wipe = () => 3;\n`, "Store.wipe"],
      [`${held}api.wipe = () => 3;\n`, "api.wipe"],
    ] as const)
      expect(added(held, now)).toEqual([name]);
    expect(added(held, inside)).toEqual([]);
  });

  /** A Task's copy level with a main that has src/a.ts with `text`, and a test of `run` in it. */
  async function refactoring(text: string) {
    const s = await sample("Try it: look.");
    git(s.berth, "reset", "-q", "--hard", "main");
    commit(s.repo, "src/a.ts", text);
    commit(
      s.repo,
      "test/a.test.ts",
      `import { expect, test } from "bun:test";\nimport { run } from "../src/a.ts";\ntest("a", () => expect(run("list")).toBe(2));\n`,
    );
    git(s.berth, "merge", "-q", "--ff-only", "main");
    const prove = () =>
      proof(
        s.berth,
        "run",
        "--refactor",
        "--command",
        "bun test test/a.test.ts",
      );
    return { ...s, prove };
  }

  test("a new method on an exported class is refused as a refactor, and so is a new page", async () => {
    const s = await refactoring(run + held);
    for (const [file, text, said] of [
      [
        "src/a.ts",
        run + held.replace("export class Store {\n", (m) => m + wipe),
        "`Store.wipe`",
      ],
      ["src/page.html", "<h1>New</h1>\n", "src/page.html"],
    ] as const) {
      git(s.berth, "reset", "-q", "--hard", "main");
      commit(s.berth, file, text);
      const r = await s.prove();
      expect(r.code).toBe(1);
      expect(r.err).toContain("this is no refactor");
      expect(r.err).toContain(said);
    }
  });

  test("a refactor that adds a one-word string and private methods is taken as one", async () => {
    const s = await refactoring(run + held);
    commit(s.berth, "src/a.ts", run + inside);
    expect((await s.prove()).err).toBe("");
    expect(kind(s.berth)).toBe("refactor");
  });

  test("a command that moves to a file of its own under the name it had is taken as one", async () => {
    const s = await refactoring(run);
    commit(s.berth, "src/b.ts", run);
    commit(s.berth, "src/a.ts", 'export { run } from "./b.ts";\n');
    expect((await s.prove()).err).toBe("");
    expect(kind(s.berth)).toBe("refactor");
  });

  test("a refactor's test that would pass with the code gone does not count", async () => {
    const s = await sample("Try it: look.");
    const idle = `import { expect, test } from "bun:test";\nimport { a } from "../src/a.ts";\ntest("a", () => { a(); expect(1).toBe(1); });\n`;
    commit(s.repo, "src/a.ts", "export const a = () => 1 + 1;\n");
    commit(s.repo, "test/idle.test.ts", idle);
    git(s.berth, "merge", "-q", "--no-edit", "main");
    commit(s.berth, "src/a.ts", "export const a = () => 2;\n");
    const c = ["--command", "bun test test/idle.test.ts"];
    expect((await proof(s.berth, "run", "--refactor", ...c)).code).toBe(1);
  });
});

describe("the owner's own hand needs a sign", () => {
  const chain = (...names: string[]) =>
    names.map((name, i) => ({ pid: 100 + i, name }));
  const roles = ["commander"];

  test("shells up to a terminal the owner opened; an agent's program in between, or no terminal, is none", () => {
    expect(
      unsigned(chain("bun", "pwsh", "windowsterminal"), undefined, roles),
    ).toBeUndefined();
    expect(
      unsigned(chain("zsh", "login", "terminal"), undefined, roles),
    ).toBeUndefined();
    expect(
      unsigned(chain("bash", "claude", "pwsh", "explorer"), undefined, roles),
    ).toContain("started by claude");
    expect(
      unsigned(chain("bash", "node", "windowsterminal"), undefined, roles),
    ).toContain("started by node");
    expect(unsigned(chain("bash", "bash"), undefined, roles)).toContain(
      "nothing shows",
    );
    expect(unsigned(undefined, undefined, roles)).toContain("nothing shows");
  });

  test("in herdr-core the core must know the terminal, as one above this command and no agent's", () => {
    const c = chain("pwsh", "herdr-core");
    expect(unsigned(c, { pid: 100 }, roles)).toBeUndefined();
    // The variable left out, or naming another terminal.
    expect(unsigned(c, undefined, roles)).toContain("does not know");
    expect(unsigned(c, { pid: 7 }, roles)).toContain("does not know");
    expect(unsigned(c, { pid: 100, role: "commander" }, roles)).toContain(
      "agent's terminal",
    );
    expect(unsigned(c, { pid: 100, parent: "t3" }, roles)).toContain("t3");
  });

  test("the system's own list: this test was started by something", () => {
    const up = ancestors() ?? [];
    expect(up.length).toBeGreaterThan(0);
    expect(up[0]?.pid).toBe(process.ppid);
    expect(up.every((a) => a.name !== "" && !/[\\/]/.test(a.name))).toBe(true);
  });

  test("with no agent variable set and no sign, a Task with no proof is refused, and so is the owner's override", async () => {
    const s = await sample();
    const was = ownerSign.read;
    ownerSign.read = async () => "nothing shows that this is the owner";
    try {
      const r = await accept(s.repo, "owner");
      expect(r.code).toBe(1);
      expect(r.err).toContain("fleetctl task reject T1");
      const lines: string[] = [];
      const code = await runTaskAccept(["T1", "ok", "--owner-override", "go"], {
        out: () => {},
        err: (l) => lines.push(l),
        cwd: s.repo,
        env: {},
        land: false,
        callerRole: async () => undefined,
      });
      expect(code).toBe(1);
      expect(lines.join("\n")).toContain("only the owner passes");
      expect(accepted(s.repo)).toBeUndefined();
    } finally {
      ownerSign.read = was;
    }
  });
});

describe("Tasks from before proofs were asked for", () => {
  /** T1 in review, reported done by an older fleetctl; its branch is on this machine's main, and `on` origin's. */
  async function old(on: boolean, reported = true) {
    const s = await sample();
    const origin = `${s.repo}-origin.git`;
    git(base, "init", "-q", "--bare", "-b", "main", origin);
    git(s.repo, "remote", "add", "origin", origin);
    git(s.repo, "push", "-q", "origin", "main");
    startedEarlier(s.repo);
    git(s.repo, "merge", "-q", "--no-ff", "--no-edit", "fleet/cmd/T1");
    if (on) git(s.repo, "push", "-q", "origin", "main");
    git(s.repo, "fetch", "-q", "origin");
    if (reported)
      await appendEvent(s.repo, {
        kind: "ship.report",
        actor: "cmd-T1",
        data: { state: "done", line: "finished" },
      });
    await markReady(s.repo, "T1");
    await readOrigin(s.repo);
    return s;
  }
  const status = (repo: string) => findItem(requirePlan(repo), "T1").status;

  test("on origin's main it is closed as before, with that in the ledger", async () => {
    const s = await old(true);
    const r = await settleReviews(s.repo);
    expect(r.closed).toEqual(["T1"]);
    expect(lackingProof(r.unproven)).toEqual([]);
    expect(status(s.repo)).toBe("done");
    const [kept] = events(s.repo, "task.proof_passed_over");
    expect(String(kept?.data?.why)).toContain("before proofs were asked for");
  });

  test("one accepted then is closed too, whatever is on record here", async () => {
    const s = await old(true, false);
    await acceptItem(s.repo, "T1", "good");
    expect((await settleReviews(s.repo)).closed).toEqual(["T1"]);
  });

  test("on origin's main with its done report on another machine it is closed; with none anywhere it stays with the First Mate", async () => {
    const was = process.env.FLEETCTL_NO_AUTO_APPROVE;
    delete process.env.FLEETCTL_NO_AUTO_APPROVE;
    try {
      const s = await old(true, false);
      const none = await settleReviews(s.repo, {
        reportedOn: async () => undefined,
      });
      expect(none.closed).toEqual([]);
      expect(lackingProof(none.unproven)).toEqual(["T1"]);
      expect(status(s.repo)).toBe("review");
      const r = await settleReviews(s.repo, { reportedOn: async () => "mac" });
      expect(r.closed).toEqual(["T1"]);
      expect(lackingProof(r.unproven)).toEqual([]);
      const [kept] = events(s.repo, "task.proof_passed_over");
      expect(String(kept?.data?.why)).toContain("was reported done on mac");
      // Not on origin's main, a report elsewhere closes nothing.
      const off = await old(false, false);
      await settleReviews(off.repo, { reportedOn: async () => "mac" });
      expect(status(off.repo)).toBe("review");
    } finally {
      if (was !== undefined) process.env.FLEETCTL_NO_AUTO_APPROVE = was;
    }
  });

  test("the live store says which other machine holds the report; this one's own, another state or no store says nothing", async () => {
    const fleetHome = join(base, "joined");
    writeJoin(fleetHome, {
      machine: "pc",
      hub: "mac",
      host: "127.0.0.1",
      tcpPort: 1,
      wsPort: 1,
      joinedAt: "",
    });
    const values: Record<string, unknown> = {
      "pc.Lamp.T1": { state: "done" },
      "mac.Lamp.T1": { state: "working" },
      "rog.Lamp.T1": { state: "done" },
      "mac.Lamp.T2": { state: "working" },
    };
    const connect = async () =>
      ({
        request: async (subject: string, body: string) => {
          const ask = JSON.parse(body);
          const task = String(ask.subjects_filter ?? "")
            .split(".")
            .at(-1);
          const key = String(ask.last_by_subj ?? "").slice(
            "$KV.agents.".length,
          );
          const reply = subject.includes("STREAM.INFO")
            ? {
                total: 0,
                state: {
                  subjects: Object.fromEntries(
                    Object.keys(values)
                      .filter((k) => k.endsWith(`.${task}`))
                      .map((k) => [`$KV.agents.${k}`, 1]),
                  ),
                },
              }
            : { message: { data: btoa(JSON.stringify(values[key])) } };
          return { status: 0, data: JSON.stringify(reply) };
        },
        close: () => {},
      }) as unknown as NatsConn;
    const o = { fleetHome, connect, password: async () => "pw" };
    expect(await reportedElsewhere("Lamp", "T1", o)).toBe("rog");
    expect(await reportedElsewhere("Lamp", "T2", o)).toBeUndefined();
    expect(
      await reportedElsewhere("Lamp", "T1", {
        ...o,
        fleetHome: join(base, "never-joined"),
      }),
    ).toBeUndefined();
  });

  test("only on this machine's main, or with no done report here, it waits", async () => {
    for (const s of [await old(false), await old(true, false)]) {
      expect((await settleReviews(s.repo)).closed).toEqual([]);
      expect(status(s.repo)).toBe("review");
    }
  });

  test("one that waits is in the First Mate's one line, holds nothing for the owner, and is told once", async () => {
    const s = await old(false);
    const was = process.env.FLEETCTL_NO_AUTO_APPROVE;
    delete process.env.FLEETCTL_NO_AUTO_APPROVE;
    const lines: string[] = [];
    const single: string[] = [];
    const pass = () =>
      autoUnblockPass(s.repo, {
        hasBerth: () => false,
        steer: async () => "none",
        dispatch: async () => {},
        firstMate: (t) => single.push(t),
        unproven: (t) => lines.push(unprovenLine(t)),
      });
    try {
      await pass();
      await pass();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toStartWith(
        "1 Task in review has no proof on record, on this machine or in the plan, so nothing shows that it works: T1.",
      );
      expect(lines[0]).toContain("T1");
      expect(single).toEqual([]);
      // Another one joins: one new line, with both.
      await addItem(s.repo, {
        level: "task",
        id: "T2",
        parent: "S1",
        title: "U",
      });
      await markReady(s.repo, "T2");
      await pass();
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain("2 Tasks in review have no proof");
      expect(lines[1]).toContain("T1, T2");
      expect(
        requirePlan(s.repo).items.filter((i) => i.hold !== undefined),
      ).toEqual([]);
    } finally {
      if (was !== undefined) process.env.FLEETCTL_NO_AUTO_APPROVE = was;
    }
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
  // A merge brought another Task's page in, which is on origin's main now; it cannot be fetched to tell.
  git(s.repo, "switch", "-q", "-c", "theirs");
  commit(s.repo, "mods/fleet-view/decisions.js", "// theirs\n");
  git(s.repo, "switch", "-q", "main");
  git(s.berth, "merge", "-q", "--no-edit", "theirs");
  git(s.repo, "update-ref", "refs/remotes/origin/main", "main");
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
  // Not known to be origin's: the page needs proof, and the refusal says why it is held against this branch.
  expect(a.err).toContain("changes FleetView");
  expect(a.err).toContain("could not be fetched");
  expect(a.code).toBe(1);
  // As soon as that commit is known to be origin's, the page is no longer this branch's.
  git(s.repo, "update-ref", "refs/remotes/origin/main", "theirs");
  expect((await accept(s.repo)).code).toBe(0);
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
    startedEarlier(s.repo);
    git(s.repo, "merge", "-q", "--no-ff", "--no-edit", "fleet/cmd/T1");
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
