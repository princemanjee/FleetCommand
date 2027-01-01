// Task P4.SS1.SH1.T9: on 10 Dec four answers given on the PC were committed there and never pushed, because the Mac
// had pushed plan commits meanwhile and the one push was refused with nobody reading it. A bare origin and two
// clones stand in for the PC and the Mac.
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { commitDecisions } from "../src/decision-files.ts";
import { pushDecisions, unsyncedAnswers } from "../src/decision-push.ts";
import { runDoctor } from "../src/doctor.ts";
import { answerHold, holdTask } from "../src/hold.ts";
import {
  type Plan,
  planPath,
  readPlan,
  updatePlan,
} from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-decpush-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");

const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";
const D1 = `${T1}.D1`;

// Git reads no global or system config here, and merges the plan with this checkout's fleetctl, run by this Bun:
// from source the registered driver is `fleetctl`, which needs an installed one on PATH (task P10.SS1.SH1.T118).
const gitConfig = join(base, "gitconfig");
writeFileSync(gitConfig, "");
const posix = (p: string) => p.replaceAll("\\", "/");
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const mergeDriver = `"${posix(process.execPath)}" "${posix(cli)}" plan merge-driver %O %A %B`;

// The shared plan is on here: the plan moving on the other machine is the case that failed.
const ENV = [
  "FLEETCTL_NO_SHARED_PLAN",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
];
let kept: (string | undefined)[] = [];
beforeEach(() => {
  kept = ENV.map((k) => process.env[k]);
  delete process.env.FLEETCTL_NO_SHARED_PLAN;
  process.env.GIT_CONFIG_GLOBAL = gitConfig;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
});
afterEach(() => {
  ENV.forEach((k, i) => {
    const v = kept[i];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function plan(): Plan {
  const lvl = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
  const task = (id: string, ref: number) => ({
    id,
    level: "task" as const,
    parent: "P1.SS1.SH1",
    title: `Task ${ref}`,
    status: "doing" as const,
    desc: "",
    ref,
    after: [],
    priority: "normal" as const,
  });
  return {
    title: "t",
    project: "t",
    labels: {
      epic: "Epic",
      feature: "Feature",
      sprint: "Sprint",
      task: "Task",
      item: "Item",
    },
    items: [
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl("P1.SS1.SH1", "sprint", "P1.SS1"),
      task(T1, 1),
      task(T2, 2),
    ],
  } as unknown as Plan;
}

const PC = { machine: "PC" };
let n = 0;
/** An origin with an open decision on it, cloned to the PC and the Mac. */
async function fleet() {
  const dir = join(base, `f${++n}`);
  const origin = join(dir, "origin.git");
  const mac = join(dir, "mac");
  const pc = join(dir, "pc");
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  const clone = (path: string) => {
    git(dir, "clone", "-q", origin, path);
    git(path, "config", "user.name", "t");
    git(path, "config", "user.email", "t@t");
    git(path, "config", "core.autocrlf", "false");
    git(path, "config", "merge.fleet-plan.driver", mergeDriver);
    git(path, "config", "merge.fleet-plan-2.driver", mergeDriver);
  };
  clone(mac);
  writeFileSync(join(mac, "README.md"), "r\n");
  git(mac, "add", "README.md");
  git(mac, "commit", "-q", "-m", "init");
  commission(mac, { fleetHome });
  writeFileSync(planPath(mac), `${JSON.stringify(plan(), null, 1)}\n`);
  await holdTask(mac, {
    origin: T1,
    prompt: "Files or a database?",
    options: [
      { text: "Files", recommended: true, reason: "simple" },
      { text: "Database", recommended: false, reason: "later" },
    ],
    reasons: "simple",
  });
  commitDecisions(mac);
  git(mac, "push", "-q", "-u", "origin", "main");
  clone(pc);
  commission(pc, { fleetHome });
  await run("bearings", "--json", "--root", pc);
  commitDecisions(pc);
  pushDecisions(pc);
  git(mac, "pull", "-q", "--ff-only");
  return { origin, mac, pc };
}

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** The Mac changes the plan and pushes, so origin moves past the PC. */
async function macMoves(mac: string, title = "Mac renamed it") {
  await updatePlan(mac, {}, (p) => ({
    plan: {
      ...(p as Plan),
      items: (p as Plan).items.map((i) => (i.id === T2 ? { ...i, title } : i)),
    },
    result: undefined,
  }));
  expect(commitDecisions(mac).committed).toBe(true);
  expect(pushDecisions(mac).line).toContain("pushed");
}

async function answer(pc: string) {
  await answerHold(pc, { id: D1, option: "1", words: "Files, from PC" }, PC);
}

const onOrigin = (origin: string, path: string) =>
  git(origin, "show", `main:${path}`);
const stateOnOrigin = (origin: string) =>
  (
    JSON.parse(onOrigin(origin, `.fleet-decisions/${D1}.json`)) as {
      state: string;
    }
  ).state;
const titleOf = (text: string, id: string) =>
  (JSON.parse(text) as Plan).items.find((i) => i.id === id);

/**
 * Task P32.SS1.SH2.T19: the PC holds the Mac's later main and a branch origin's main then merged by itself, so the two
 * have two merge bases. Each side brought an answered decision, and origin has since removed both.
 */
async function twoBases() {
  const f = await fleet();
  const { mac, pc } = f;
  const record = (dir: string, name: string) => {
    const id = `${name}.D1`;
    const text = JSON.stringify({
      ...JSON.parse(
        readFileSync(join(dir, ".fleet-decisions", `${D1}.json`), "utf8"),
      ),
      id,
      origin: name,
      state: "answered",
      answer: { at: "2026-01-01T00:00:00.000Z", option: "1", words: name },
    });
    const file = `.fleet-decisions/${id}.json`;
    writeFileSync(join(dir, file), `${text}\n`);
    git(dir, "add", "-f", file);
    git(dir, "commit", "-qm", name);
    return file;
  };
  git(pc, "commit", "-qm", "own", "--allow-empty");
  git(mac, "checkout", "-qb", "other");
  const fromOther = record(mac, "P1.SS1.SH1.T8");
  git(mac, "push", "-q", "origin", "other");
  git(mac, "checkout", "-q", "main");
  const fromMain = record(mac, "P1.SS1.SH1.T9");
  git(mac, "push", "-q", "origin", "main");
  git(pc, "fetch", "-q", "origin");
  git(pc, "merge", "-q", "--no-edit", "origin/main");
  git(pc, "merge", "-q", "--no-edit", "origin/other");
  git(mac, "merge", "-q", "--no-ff", "--no-edit", "other");
  git(mac, "rm", "-q", fromOther, fromMain);
  git(mac, "commit", "-qm", "removed");
  git(mac, "push", "-q", "origin", "main");
  git(pc, "fetch", "-q", "origin");
  expect(
    git(pc, "merge-base", "--all", "HEAD", "origin/main").split("\n"),
  ).toHaveLength(2);
  return { ...f, removed: [fromOther, fromMain] };
}

describe("two merge bases with origin", () => {
  test("an answer origin removed since is not called unsynced", async () => {
    const { pc } = await twoBases();
    expect(unsyncedAnswers(pc, { graceMs: 0 })).toEqual([]);
  });

  test("a push does not bring back a decision origin removed", async () => {
    const { origin, pc, removed } = await twoBases();
    await answer(pc);
    commitDecisions(pc);
    expect(pushDecisions(pc).line).toContain("pushed");
    expect(stateOnOrigin(origin)).toBe("answered");
    const there = git(origin, "ls-tree", "-r", "--name-only", "main");
    for (const file of removed) expect(there).not.toContain(file);
  });
});

describe("every answer reaches origin", () => {
  test("origin moved: the answer goes on top, the plans merged, the checkout follows", async () => {
    const { origin, mac, pc } = await fleet();
    await macMoves(mac);
    writeFileSync(join(pc, "README.md"), "being edited\n");
    await answer(pc);
    const r = await run("hold", "commit", "--root", pc);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      "pushed to origin/main on top of its newer commits",
    );
    expect(stateOnOrigin(origin)).toBe("answered");
    const shared = onOrigin(origin, ".fleet-plan/plan.json");
    expect(titleOf(shared, T2)?.title).toBe("Mac renamed it");
    expect(titleOf(shared, D1)?.status).toBe("done");
    // The PC is at origin, its own unfinished edit untouched, and its plan has the Mac's change.
    expect(git(pc, "rev-parse", "HEAD")).toBe(
      git(pc, "rev-parse", "origin/main"),
    );
    expect(readFileSync(join(pc, "README.md"), "utf8")).toBe("being edited\n");
    expect(git(pc, "status", "--porcelain")).toBe("M README.md");
    expect(readPlan(pc)?.items.find((i) => i.id === T2)?.title).toBe(
      "Mac renamed it",
    );
    expect(unsyncedAnswers(pc, { graceMs: 0 })).toEqual([]);
    // The Mac pulls and its decision is closed.
    git(mac, "pull", "-q", "--ff-only");
    const b = JSON.parse((await run("bearings", "--json", "--root", mac)).out);
    expect(b.decisions).toEqual([]);
    expect(b.answered[0].holds[0].words).toBe("Files, from PC");
  });

  test("origin moves again between the fetch and the push: tried again", async () => {
    const { origin, mac, pc } = await fleet();
    await macMoves(mac, "first");
    // Prepare the Mac's next push, and let the PC's pre-push hook send it, once.
    await updatePlan(mac, {}, (p) => ({
      plan: {
        ...(p as Plan),
        items: (p as Plan).items.map((i) =>
          i.id === T2 ? { ...i, title: "second" } : i,
        ),
      },
      result: undefined,
    }));
    commitDecisions(mac);
    const flag = join(pc, ".git", "moved-once");
    const hook = join(pc, ".git", "hooks", "pre-push");
    writeFileSync(
      hook,
      `#!/bin/sh\n[ -f "${posix(flag)}" ] && exit 0\ntouch "${posix(flag)}"\nunset GIT_DIR GIT_WORK_TREE\ngit -C "${posix(mac)}" push -q origin main\nexit 0\n`,
    );
    chmodSync(hook, 0o755);
    await answer(pc);
    commitDecisions(pc);
    const r = pushDecisions(pc, { waitMs: 1 });
    expect(r.line).toContain("pushed to origin/main");
    expect(stateOnOrigin(origin)).toBe("answered");
    expect(titleOf(onOrigin(origin, ".fleet-plan/plan.json"), T2)?.title).toBe(
      "second",
    );
  });

  for (const moved of [false, true]) {
    test(`other unpushed work${moved ? " and a moved origin" : ""}: the answer goes alone`, async () => {
      const { origin, mac, pc } = await fleet();
      writeFileSync(join(pc, "work.txt"), "mine\n");
      git(pc, "add", "work.txt");
      git(pc, "commit", "-q", "-m", "my work");
      if (moved) await macMoves(mac);
      await answer(pc);
      const r = await run("hold", "commit", "--root", pc);
      expect(r.code).toBe(0);
      expect(r.out).toContain("pushed the plan and decisions alone");
      expect(stateOnOrigin(origin)).toBe("answered");
      expect(git(origin, "ls-tree", "--name-only", "main")).not.toContain(
        "work.txt",
      );
      expect(unsyncedAnswers(pc, { graceMs: 0 })).toEqual([]);
      // A second push has nothing new to send, and the other work still waits.
      const head = git(origin, "rev-parse", "main");
      pushDecisions(pc);
      expect(git(origin, "rev-parse", "main")).toBe(head);
      // The normal pull and push then carry the work, with no conflict.
      if (moved) git(pc, "pull", "-q", "--no-rebase", "--no-edit");
      git(pc, "push", "-q", "origin", "main");
      expect(git(origin, "show", "main:work.txt")).toBe("mine");
      expect(stateOnOrigin(origin)).toBe("answered");
    });
  }

  test("an answer that cannot be sent is loud in bearings and doctor, and doctor --fix sends it", async () => {
    const { origin, pc } = await fleet();
    git(pc, "remote", "set-url", "origin", join(base, "no-such.git"));
    await answer(pc);
    commitDecisions(pc);
    expect(pushDecisions(pc, { attempts: 2, waitMs: 1 }).line).toContain(
      "git fetch failed",
    );
    const r = await run("hold", "commit", "--root", pc);
    expect(r.code).toBe(1);
    expect(r.err).toContain(
      `UNSYNCED: 1 answer has not reached origin (${D1})`,
    );
    const text = await run("bearings", "--root", pc);
    expect(text.out).toContain("UNSYNCED: 1 answer has not reached origin");
    const b = JSON.parse((await run("bearings", "--json", "--root", pc)).out);
    expect(b.unsynced[0].answers[0]).toMatchObject({
      id: D1,
      option: "Files",
    });
    expect(b.unsynced[0].answers[0].reason).toContain("git fetch failed");
    const found = runDoctor(pc, { fleetHome }).findings.find(
      (f) => f.kind === "unsynced-answers",
    );
    expect(found?.line).toContain(D1);
    git(pc, "remote", "set-url", "origin", origin);
    const fixed = runDoctor(pc, { fleetHome, fix: true });
    expect(fixed.fixed.join("\n")).toContain("sent the answers to origin");
    expect(stateOnOrigin(origin)).toBe("answered");
    expect(unsyncedAnswers(pc, { graceMs: 0 })).toEqual([]);
  });

  // Task P10.SS1.SH1.T145: on 16 Dec the PC's GambitFighters checkout held an untracked copy of two issue files that
  // origin then added (one the same bytes, one an earlier version). `read-tree -m -u` refused to write over them, the
  // checkout never followed origin, the push said "nothing to push", and every plan write added a local commit: 31
  // ahead and 161 behind two days later.
  /** The Mac adds `a.md` and `b.md` (b in two versions) and moves the plan; origin is then past the PC. */
  async function macAddsFiles(mac: string) {
    mkdirSync(join(mac, "issues"), { recursive: true });
    writeFileSync(join(mac, "issues", "a.md"), "a\n");
    writeFileSync(join(mac, "issues", "b.md"), "b, first\n");
    git(mac, "add", "issues");
    git(mac, "commit", "-q", "-m", "issues");
    writeFileSync(join(mac, "issues", "b.md"), "b, first\nb, handled\n");
    git(mac, "commit", "-q", "-am", "b handled");
    git(mac, "push", "-q", "origin", "main");
    await macMoves(mac);
  }
  const untracked = (pc: string, b: string) => {
    mkdirSync(join(pc, "issues"), { recursive: true });
    writeFileSync(join(pc, "issues", "a.md"), "a\n");
    writeFileSync(join(pc, "issues", "b.md"), b);
  };

  test("an untracked copy of files origin holds does not keep the checkout behind", async () => {
    const { origin, mac, pc } = await fleet();
    await macAddsFiles(mac);
    untracked(pc, "b, first\n"); // a: origin's bytes; b: an earlier version origin also holds
    await answer(pc);
    const r = await run("hold", "commit", "--root", pc);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      "pushed to origin/main on top of its newer commits",
    );
    expect(stateOnOrigin(origin)).toBe("answered");
    expect(git(pc, "rev-parse", "HEAD")).toBe(
      git(pc, "rev-parse", "origin/main"),
    );
    expect(git(pc, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(pc, "issues", "b.md"), "utf8")).toBe(
      "b, first\nb, handled\n",
    );
  });

  test("an untracked file git does not hold: the answer still goes, the stuck checkout is loud, doctor --fix catches it up", async () => {
    const { origin, mac, pc } = await fleet();
    await macAddsFiles(mac);
    untracked(pc, "b, the PC's own words\n");
    await answer(pc);
    const r = await run("hold", "commit", "--root", pc);
    expect(r.code).toBe(1);
    expect(r.err).toContain("this checkout did not catch up with origin");
    expect(r.err).toContain("issues/b.md would be overwritten");
    expect(stateOnOrigin(origin)).toBe("answered");
    // Nothing of the PC's was touched.
    expect(readFileSync(join(pc, "issues", "b.md"), "utf8")).toBe(
      "b, the PC's own words\n",
    );
    expect(readFileSync(join(pc, "issues", "a.md"), "utf8")).toBe("a\n");
    // The next push finds origin already has it all: that is said, not "nothing to push".
    const again = pushDecisions(pc);
    expect(again.line).toContain(
      "origin already has this checkout's plan and decisions, but this checkout did not catch up with origin",
    );
    const found = runDoctor(pc, { fleetHome }).findings.find(
      (f) => f.kind === "plan-not-caught-up",
    );
    expect(found?.line).toMatch(
      /main is \d+ ahead and \d+ behind origin\/main/,
    );
    // Once the owner moves the file aside, doctor --fix catches the checkout up.
    rmSync(join(pc, "issues", "b.md"));
    const fixed = runDoctor(pc, { fleetHome, fix: true });
    expect(fixed.fixed.join("\n")).toContain(
      "caught the checkout up with origin",
    );
    expect(git(pc, "rev-parse", "HEAD")).toBe(
      git(pc, "rev-parse", "origin/main"),
    );
    expect(
      runDoctor(pc, { fleetHome }).findings.some(
        (f) => f.kind === "plan-not-caught-up",
      ),
    ).toBe(false);
  });

  test("an answer just given is not warned about yet; one committed and left is", async () => {
    const { pc } = await fleet();
    await answer(pc);
    expect(unsyncedAnswers(pc)).toEqual([]);
    commitDecisions(pc);
    expect(
      unsyncedAnswers(pc, { now: Date.now() + 10 * 60_000 }).map((a) => a.id),
    ).toEqual([D1]);
  });
});
