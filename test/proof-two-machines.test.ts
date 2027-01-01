// Task P29.SS2.SH1.T2: a proof made on one machine counts for an accept on another. Two made-up homes, B where the
// agent ran and A where it is accepted, with one plan carried between them and one origin; no ledger travels.
// The same command on macOS and Windows: bun test test/proof-two-machines.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { readOrigin } from "../src/origin-read.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { mergePlans } from "../src/plan-merge.ts";
import {
  addItem,
  findItem,
  markReady,
  type PlanItem,
  planPath,
  requirePlan,
  updatePlan,
} from "../src/plan-store.ts";
import { type Proof, proofFile } from "../src/proof.ts";
import {
  acceptProof,
  runProofCommand,
  withoutProof,
} from "../src/proof-cli.ts";
import {
  MAX_PROOF_RECORD,
  PROOF_KEY,
  type ProofRecord,
  proofRecord,
  proofRecordOf,
  withProofRecord,
} from "../src/proof-record.ts";
import { report } from "../src/report.ts";
import { settleReviews } from "../src/review-close.ts";
import { runTaskAccept } from "../src/window-proof-cli.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-proof2-")));
const homeB = join(base, "home-b");
const wasHome = process.env.FLEET_HOME;
afterAll(() => {
  if (wasHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = wasHome;
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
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
function commit(cwd: string, file: string, text: string) {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", file);
}

const CHECK = "grep -qw ok check.txt";
const TRY = `Build it. Try it: (1) Run \`${CHECK}\`.`;
let n = 0;

/** B with Task T1 and its isolated copy, and A: a clone of the same origin in a home of its own. */
async function two(desc = TRY) {
  process.env.FLEET_HOME = homeB;
  const b = join(base, `b${n}`);
  const origin = join(base, `origin${n}.git`);
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  mkdirSync(b);
  git(b, "init", "-q", "-b", "main");
  git(b, "remote", "add", "origin", origin);
  commit(b, "README.md", "r\n");
  git(b, "push", "-q", "origin", "main");
  commission(b);
  const quiet = { out: () => {}, err: () => {} };
  await runPlanCommand("plan", ["init", "--root", b], quiet);
  await addItem(b, { level: "epic", id: "P1", title: "E" });
  await addItem(b, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(b, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(b, { level: "task", id: "T1", parent: "S1", title: "T", desc });
  const berth = getBerth(b, "T1").berth.path;
  const a = join(base, `a${n}`);
  const homeA = join(base, `home-a${n++}`);
  git(base, "clone", "-q", origin, a);
  process.env.FLEET_HOME = homeA;
  commission(a);
  process.env.FLEET_HOME = homeB;
  return {
    a,
    b,
    berth,
    push: () =>
      git(berth, "push", "-q", "-f", "origin", "HEAD:refs/heads/fleet/cmd/T1"),
    /** B's plan reaches A, and the next command runs on A. */
    toA: () => {
      copyFileSync(planPath(b), planPath(a));
      process.env.FLEET_HOME = homeA;
    },
    toB: () => {
      process.env.FLEET_HOME = homeB;
    },
  };
}

async function prove(cwd: string) {
  const err: string[] = [];
  const code = await runProofCommand(["run"], {
    out: () => {},
    err: (l) => err.push(l),
    cwd,
  });
  expect(err.join("\n")).toBe("");
  expect(code).toBe(0);
}
const done = (cwd: string, proof?: string, line = "finished") =>
  report(
    { state: "done", line, ...(proof === undefined ? {} : { proof }) },
    {
      cwd,
      mirrorDir: null,
      push: false,
      transcripts: null,
      heredocScan: null,
      pane: null,
      fleetHome: homeB,
    },
  );
/** T1 is built, proven and reported done on B, its branch is on origin, and A has the plan. */
async function provenOnB() {
  const t = await two();
  commit(t.berth, "check.txt", "all ok\n");
  await prove(t.berth);
  await done(t.berth, proofFile("T1"));
  t.push();
  t.toA();
  return t;
}
async function accept(cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTaskAccept(["T1", "seen"], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    env: { CLAUDECODE: "1" },
    land: false,
    callerRole: async () => undefined,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const item = (repo: string) => findItem(requirePlan(repo), "T1");
const kinds = (repo: string, kind: string) =>
  readLedger(ledgerPath(repo)).records.filter((r) => r.kind === kind);
/** Change T1's record on a plan, as another machine could have written it, and its description with `desc`. */
const rewrite = (
  repo: string,
  change: (r: ProofRecord) => ProofRecord,
  desc?: string,
) =>
  updatePlan(repo, {}, (p) => {
    if (p === undefined) throw new Error("no plan");
    const items = p.items.map((i) =>
      i.id === "T1"
        ? withProofRecord(
            { ...i, ...(desc === undefined ? {} : { desc }) },
            change(proofRecordOf(i) as ProofRecord),
          )
        : i,
    );
    return { plan: { ...p, items }, result: null };
  });

describe("a proof made on B, an accept on A", () => {
  test("A runs that proof again on origin's branch and accepts, with no override", async () => {
    const t = await provenOnB();
    const head = git(t.berth, "rev-parse", "HEAD");
    expect(proofRecordOf(item(t.a))).toMatchObject({
      commit: head,
      shows: "work",
      commands: [{ step: 1, command: CHECK }],
    });
    const r = await accept(t.a);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`proof: ran \`${CHECK}\`: exit 0`);
    expect(item(t.a).accepted?.commit).toBe(head);
    // The ladder counts a pass by this record (src/route-ladder.ts).
    expect(kinds(t.a, "task.proof_checked").at(-1)?.data).toMatchObject({
      held: true,
      commit: head,
    });
    expect(kinds(t.a, "task.proof_passed_over")).toEqual([]);
  });

  test("with no proof on B the accept on A is refused", async () => {
    const t = await two();
    commit(t.berth, "check.txt", "all ok\n");
    t.push();
    t.toA();
    const r = await accept(t.a);
    expect(r.code).toBe(1);
    expect(r.err).toContain("no done report");
    expect(item(t.a).accepted).toBeUndefined();
  });

  test("a commit added after the proof: A says so and runs nothing", async () => {
    const t = await provenOnB();
    const proven = git(t.berth, "rev-parse", "HEAD").slice(0, 7);
    commit(t.berth, "later.txt", "x\n");
    t.push();
    const now = git(t.berth, "rev-parse", "HEAD").slice(0, 7);
    const r = await accept(t.a);
    expect(r.code).toBe(1);
    expect(r.err).toContain(
      `the proof is of commit ${proven}, and the branch is on ${now}`,
    );
    expect(r.out).not.toContain("proof: ran");
    expect(item(t.a).accepted).toBeUndefined();
  });

  test("a branch that is not on origin, or an origin that is away, is refused with that reason", async () => {
    const t = await provenOnB();
    // The copies A fetched before say nothing of origin now.
    git(t.a, "fetch", "-q", "origin");
    git(t.berth, "push", "-q", "origin", ":refs/heads/fleet/cmd/T1");
    const gone = await accept(t.a);
    expect(gone.code).toBe(1);
    expect(gone.err).toContain("origin has no branch of T1");
    t.push();
    git(t.a, "remote", "set-url", "origin", join(base, "nowhere.git"));
    const away = await accept(t.a);
    expect(away.code).toBe(1);
    expect(away.err).toContain("could not be fetched from origin");
    expect(item(t.a).accepted).toBeUndefined();
  });

  test("a proof that does not hold on A is refused with the command and its exit code", async () => {
    const t = await provenOnB();
    commit(t.berth, "check.txt", "broken\n");
    t.push();
    const head = git(t.berth, "rev-parse", "HEAD");
    await rewrite(t.a, (r) => ({ ...r, commit: head }));
    const r = await accept(t.a);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`\`${CHECK}\` ended with exit 1`);
    expect(kinds(t.a, "task.proof_checked").at(-1)?.data?.held).toBe(false);
    expect(item(t.a).accepted).toBeUndefined();
  });

  test("a newer proof on B counts though A holds an older done report of its own", async () => {
    const t = await provenOnB();
    await appendEvent(t.a, {
      kind: "ship.report",
      actor: "cmd-T1",
      data: {
        state: "done",
        line: "an earlier run on A",
        proof: { sha256: "old", commit: "0".repeat(40) },
      },
    });
    t.toB();
    commit(t.berth, "check.txt", "still ok\n");
    await prove(t.berth);
    await done(t.berth, proofFile("T1"));
    t.push();
    t.toA();
    const r = await accept(t.a);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
  });
});

describe("the record is another machine's, so it is checked like a proof made here", () => {
  async function refused(
    change: (r: ProofRecord) => ProofRecord,
    says: string,
    desc?: string,
  ) {
    const t = await provenOnB();
    await rewrite(t.a, change, desc);
    const r = await accept(t.a);
    expect(r.err).toContain(says);
    expect(r.code).toBe(1);
    expect(item(t.a).accepted).toBeUndefined();
    return r;
  }
  const more = (command: string) => (r: ProofRecord) => ({
    ...r,
    commands: [...(r.commands ?? []), { step: 1, command }],
  });

  test("a command that does more than read or test is not run, nor is any other", async () => {
    const r = await refused(
      more("touch never.txt"),
      "only commands that read or test are run",
    );
    expect(r.out).not.toContain("proof: ran");
  });
  test("a command that only says it is a step is not taken for one", async () => {
    await refused(more("true"), "it ends well whatever the work is");
  });
  test("a try-it step left out is refused", async () => {
    await refused(
      (r) => ({ ...r, commands: [{ command: "grep -q all check.txt" }] }),
      "leaves out step 1",
    );
  });
  test("commands that pass without the work prove nothing on A either", async () => {
    const idle = "grep -q r README.md";
    await refused(
      (r) => ({ ...r, commands: [{ step: 1, command: idle }] }),
      "no command in this proof shows the work",
      `Try it: (1) Run \`${idle}\`.`,
    );
  });
});

describe("the record itself", () => {
  const AT = "2026-12-27T00:01:00.000Z";
  const made = (...commands: string[]) => {
    const proof: Proof = {
      schema_version: 1,
      task: "T1",
      at: "2026-12-27T00:00:00.000Z",
      commit: "c".repeat(40),
      commands: commands.map((command) => ({
        step: 1,
        command,
        exit: 0,
        output: "what it printed",
        main: 1,
        counts: true,
        shows: "work",
      })),
      not_run: [{ step: 2, why: "it names no command" }],
    };
    return proofRecord({ proof, sha256: "s" }, AT);
  };

  test("holds no output, and no secret", () => {
    const secret = `gh${"p_"}${"a1".repeat(18)}`;
    const r = made("test -f x", `grep ${secret} x`);
    const text = JSON.stringify(r);
    expect(text).not.toContain("what it printed");
    expect(text).not.toContain(secret);
    expect(r.commands).toEqual([{ step: 1, command: "test -f x" }]);
  });

  test("commands that do not fit are left out and it says so; the accept runs the try-it steps", async () => {
    const r = made(`grep -q ${"é".repeat(3000)} x`);
    expect(r.commands).toBeUndefined();
    expect(r.cut).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThanOrEqual(
      MAX_PROOF_RECORD,
    );
    const t = await provenOnB();
    await rewrite(t.a, ({ commands: _, not_run: __, ...rest }) => ({
      ...rest,
      cut: true,
    }));
    const ok = await accept(t.a);
    expect(ok.err).toBe("");
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("did not fit in the plan");
    expect(ok.out).toContain(`ran \`${CHECK}\``);
  });

  test("of two copies of one plan the later record stands, beside the other keys", async () => {
    const t = await provenOnB();
    const plan = requirePlan(t.a);
    const copy = (at: string, detail: Record<string, string>) => ({
      ...plan,
      items: plan.items.map((i: PlanItem) =>
        i.id === "T1"
          ? withProofRecord(
              { ...i, detail: { ...i.detail, ...detail } },
              { ...(proofRecordOf(i) as ProofRecord), at },
            )
          : i,
      ),
    });
    const early = copy("2027-01-01T01:00:00.000Z", { machine: "a" });
    const late = copy("2027-01-01T02:00:00.000Z", { branch: "b" });
    for (const [ours, theirs] of [
      [early, late],
      [late, early],
    ] as const) {
      const got = findItem(
        mergePlans(plan, ours, theirs, { machine: "a" }).plan,
        "T1",
      );
      expect(proofRecordOf(got)?.at).toBe("2027-01-01T02:00:00.000Z");
      expect(got.detail).toMatchObject({ machine: "a", branch: "b" });
    }
  });

  test("a value nobody can read is no record", () => {
    for (const v of ["{", "null", '{"at":"x"}'])
      expect(
        proofRecordOf({ detail: { [PROOF_KEY]: v } } as unknown as PlanItem),
      ).toBeUndefined();
  });
});

describe("done with no proof, and the automatic accepts", () => {
  test("a scout reported done on B is accepted on A, and that is said", async () => {
    const t = await two();
    await appendEvent(t.b, {
      kind: "ship.dispatch",
      data: { task: "T1", kind: "scout" },
    });
    await done(t.berth);
    t.push();
    t.toA();
    expect(withoutProof(t.a, ["T1"]).size).toBe(0);
    const r = await accept(t.a);
    expect(r.code).toBe(0);
    expect(r.err).toContain("is no build work");
  });

  test("a loop's quiet run too, unless its branch on origin changes files", async () => {
    const t = await two();
    await appendEvent(t.b, { kind: "loop.run", data: { task: "T1" } });
    await appendEvent(t.b, {
      kind: "ship.dispatch",
      data: { task: "T1", kind: "scout" },
    });
    await done(t.berth, undefined, "quiet: nothing found");
    t.toA();
    expect(proofRecordOf(item(t.a))?.none).toBe("quiet");
    commit(t.berth, "check.txt", "all ok\n");
    t.push();
    const no = await accept(t.a);
    expect(no.code).toBe(1);
    expect(no.err).toContain("its branch changes files");
    git(t.berth, "reset", "-q", "--hard", "main");
    t.push();
    expect((await accept(t.a)).code).toBe(0);
  });

  test("a quiet run whose branch has two merge bases with main changes no files (P32.SS1.SH2.T19)", async () => {
    const t = await two();
    await appendEvent(t.b, { kind: "loop.run", data: { task: "T1" } });
    await appendEvent(t.b, {
      kind: "ship.dispatch",
      data: { task: "T1", kind: "scout" },
    });
    await done(t.berth, undefined, "quiet: nothing found");
    commit(t.berth, "own.txt", "o\n");
    git(t.b, "checkout", "-q", "-b", "other");
    commit(t.b, "other.txt", "o\n");
    git(t.b, "checkout", "-q", "main");
    commit(t.b, "main.txt", "m\n");
    git(t.berth, "merge", "-q", "--no-edit", "main");
    git(t.berth, "merge", "-q", "--no-edit", "other");
    git(t.b, "merge", "-q", "--no-ff", "--no-edit", "other");
    git(t.b, "push", "-q", "origin", "main");
    git(t.berth, "rm", "-q", "own.txt");
    git(t.berth, "commit", "-q", "-m", "taken back");
    t.push();
    t.toA();
    git(t.a, "fetch", "-q", "origin");
    const r = await accept(t.a);
    expect(r.err).not.toContain("its branch changes files");
    expect(r.code).toBe(0);
  });

  test("a Task proven on B lacks no proof on A, and is accepted there by itself only once its proof held", async () => {
    const t = await provenOnB();
    const was = process.env.FLEETCTL_NO_AUTO_APPROVE;
    delete process.env.FLEETCTL_NO_AUTO_APPROVE;
    try {
      await markReady(t.a, "T1");
      expect(withoutProof(t.a, ["T1"]).size).toBe(0);
      const r = await settleReviews(t.a);
      expect(r.accepted).toEqual([]);
      expect(r.unproven.filter((u) => u.lacks.includes("proof"))).toEqual([]);
      expect(item(t.a).accepted).toBeUndefined();
      const quiet = { out: () => {}, err: () => {} };
      const look = (run: boolean) => acceptProof(t.a, "T1", { ...quiet, run });
      expect((await look(true)).ok).toBe(true);
      expect((await look(false)).ok).toBe(true);
      // Newer work on origin, once it is read here, waits again.
      commit(t.berth, "later.txt", "x\n");
      t.push();
      git(t.a, "fetch", "-q", "origin");
      expect((await look(false)).ok).toBe(false);
    } finally {
      if (was !== undefined) process.env.FLEETCTL_NO_AUTO_APPROVE = was;
    }
  });

  test("a Task proven on B and landed there is closed on A, though A never ran its proof", async () => {
    const t = await provenOnB();
    t.toB();
    git(t.b, "merge", "-q", "--no-ff", "--no-edit", "fleet/cmd/T1");
    git(t.b, "push", "-q", "origin", "main");
    t.toA();
    await updatePlan(t.a, {}, (p) => {
      if (p === undefined) throw new Error("no plan");
      const started = new Date(Date.now() - 3_600_000).toISOString();
      const items = p.items.map((i) => (i.id === "T1" ? { ...i, started } : i));
      return { plan: { ...p, items }, result: null };
    });
    await markReady(t.a, "T1");
    await readOrigin(t.a);
    expect((await settleReviews(t.a)).closed).toEqual(["T1"]);
    expect(
      String(kinds(t.a, "task.proof_passed_over")[0]?.data?.why),
    ).toContain("reported done on another machine");
  });
});
