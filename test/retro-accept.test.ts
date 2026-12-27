// Task P29.SS3.SH1.T2: `fleetctl task accept` waits for the retro and for every defect it names to be fixed or
// followed up, on whichever machine accepts: two made-up homes, B where the agent ran and A where it is accepted, with
// one plan carried between them. The same command on macOS and Windows: bun test test/retro-accept.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { addItem, findItem, planPath, requirePlan } from "../src/plan-store.ts";
import { runRetro } from "../src/retro.ts";
import { runRetroCommand } from "../src/retro-cli.ts";
import { retroOf } from "../src/retro-record.ts";
import { settleReviews } from "../src/review-close.ts";
import { runTaskAccept } from "../src/window-proof-cli.ts";
import {
  base,
  done,
  fleetHome,
  git,
  reply,
  sample,
  standIn,
} from "./retro-repo.ts";

setDefaultTimeout(120_000);
afterAll(() => {
  process.env.FLEETCTL_NO_RETRO = "1"; // as the preload left it, for the next file
  process.env.FLEET_HOME = fleetHome;
  rmSync(base, { recursive: true, force: true });
});

async function accept(cwd: string, ...flags: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runTaskAccept(["T1", "ok", ...flags], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    env: { CLAUDECODE: "1" },
    land: false,
    callerRole: async () => undefined,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
async function retro(cwd: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runRetroCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    ask: standIn(
      reply({ defects: [{ text: "The page takes any password." }] }),
    ),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const accepted = (repo: string) =>
  findItem(requirePlan(repo), "T1").accepted !== undefined;

let n = 0;
/** B with a done report, and A: a clone of it in a home of its own, holding B's plan and no ledger. */
async function two() {
  process.env.FLEET_HOME = fleetHome;
  const b = await sample();
  await done(b.berth);
  const a = join(base, `a${n}`);
  const home = join(base, `home-a${n++}`);
  git(base, "clone", "-q", b.repo, a);
  process.env.FLEET_HOME = home;
  commission(a);
  const carry = (from: string, to: string) =>
    copyFileSync(planPath(from), planPath(to));
  carry(b.repo, a);
  return {
    b,
    a,
    onA: () => {
      process.env.FLEET_HOME = home;
    },
    onB: () => {
      process.env.FLEET_HOME = fleetHome;
    },
    carry,
  };
}
/** A has no done report of its own, which its proof rule refuses; the First Mate says why it goes on. */
const REPORTED_ON_B = ["--proof-override", "reported done on B"];

describe("two machines, one plan", () => {
  test("done on B and no retro: A refuses and names the command; retro on B: A accepts", async () => {
    const t = await two();
    const no = await accept(t.a, ...REPORTED_ON_B);
    expect(no.code).toBe(1);
    expect(no.err).toContain("fleetctl retro run T1");
    expect(accepted(t.a)).toBe(false);
    expect((await settleReviews(t.a, {})).accepted).toEqual([]);

    t.onB();
    await runRetro(t.b.repo, "T1", { ask: standIn(reply()) });
    t.carry(t.b.repo, t.a);
    t.onA();
    const yes = await accept(t.a, ...REPORTED_ON_B);
    expect(yes.code).toBe(0);
    expect(accepted(t.a)).toBe(true);
    for (const repo of [t.a, t.b.repo])
      expect(
        git(repo, "log", "--all", "--name-only", "--format="),
      ).not.toContain(".fleet/retros");
  });

  test("retro run on A reads origin's branch and the plan, and says what it could not read", async () => {
    const t = await two();
    const r = await retro(t.a, "run", "T1");
    expect(r.err).toBe("");
    expect(r.out).toContain("could not read: the proof file, the reports");
  });

  test("a defect refuses on A until it is settled on A", async () => {
    const t = await two();
    await retro(t.a, "run", "T1");
    const no = await accept(t.a, ...REPORTED_ON_B);
    expect(no.code).toBe(1);
    expect(no.err).toContain("The page takes any password.");
    expect(no.err).toContain("fleetctl retro settle T1");

    expect(
      (await retro(t.a, "settle", "T1", "1", "--follow-up", "T9")).code,
    ).toBe(1);
    expect(
      (await retro(t.a, "settle", "T1", "1", "--fix", "0123abc")).code,
    ).toBe(1);
    expect(
      (await retro(t.a, "settle", "T1", "2", "--follow-up", "T1")).code,
    ).toBe(1);
    expect((await accept(t.a, ...REPORTED_ON_B)).code).toBe(1);
    const sha = git(t.a, "rev-parse", "origin/fleet/cmd/T1");
    expect((await retro(t.a, "settle", "T1", "1", "--fix", sha)).code).toBe(0);
    expect((await accept(t.a, ...REPORTED_ON_B)).code).toBe(0);
  });

  test("a follow-up Task settles a defect", async () => {
    const t = await two();
    await retro(t.a, "run", "T1");
    await addItem(t.a, { level: "task", id: "T2", parent: "S1", title: "F" });
    const r = await retro(t.a, "settle", "T1", "1", "--follow-up", "T2");
    expect(r.code).toBe(0);
    expect((await accept(t.a, ...REPORTED_ON_B)).code).toBe(0);
  });
});

describe("one machine", () => {
  test("a failed call is said, and a reason passes it, kept on the Task", async () => {
    process.env.FLEET_HOME = fleetHome;
    const { repo, berth } = await sample();
    await done(berth);
    await runRetro(repo, "T1", {
      ask: async () => {
        throw new Error("usage limit reached");
      },
    }).catch(() => {});
    const r = await accept(repo);
    expect(r.err).toContain("usage limit reached");
    expect(r.err).toContain("fleetctl retro run T1");
    const passed = await accept(repo, "--retro-override", "model is down");
    expect(passed.code).toBe(0);
    expect(retroOf(findItem(requirePlan(repo), "T1"))?.state).toBe("passed");
  });

  test("new work after the retro needs a new retro", async () => {
    process.env.FLEET_HOME = fleetHome;
    const { repo, berth } = await sample();
    await done(berth);
    await runRetro(repo, "T1", { ask: standIn(reply()) });
    writeFileSync(join(berth, "more.txt"), "x\n");
    git(berth, "add", "more.txt");
    git(berth, "commit", "-q", "-m", "more");
    await done(berth, "built more");
    const r = await accept(repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("fleetctl retro run T1");
  });
});
