// Task P29.SS3.SH1.T2: `fleetctl task accept` waits for the retro and for every defect it names to be fixed or
// followed up. The same command on macOS and Windows: bun test test/retro-accept.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addItem, findItem, requirePlan } from "../src/plan-store.ts";
import { runRetro } from "../src/retro.ts";
import { settleReviews } from "../src/review-close.ts";
import { runTaskAccept } from "../src/window-proof-cli.ts";
import { base, done, git, reply, sample, standIn } from "./retro-repo.ts";

setDefaultTimeout(120_000);
afterAll(() => {
  process.env.FLEETCTL_NO_RETRO = "1"; // as the preload left it, for the next file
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
const accepted = (repo: string) =>
  findItem(requirePlan(repo), "T1").accepted !== undefined;

describe("task accept and the retro", () => {
  test("refused while the retro is missing, naming retro run", async () => {
    const { repo, berth } = await sample();
    await done(berth);
    const r = await accept(repo);
    expect(r.code).toBe(1);
    expect(r.err).toContain("fleetctl retro run T1");
    expect(accepted(repo)).toBe(false);
  });

  test("a failed call is said, and a reason passes it", async () => {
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
    expect(accepted(repo)).toBe(true);
  });

  test("a defect with no fix or follow-up blocks; a follow-up id under it lets it through", async () => {
    const { repo, berth } = await sample();
    await done(berth);
    await runRetro(repo, "T1", { ask: standIn(reply()) });
    const file = join(berth, ".fleet/retros/T1.md");
    const clean = readFileSync(file, "utf8");
    const listed = clean.replace(
      "## Defects\n- none",
      "## Defects\n- The page ignores a bad password.",
    );
    expect(listed).not.toBe(clean);
    writeFileSync(file, listed);
    const no = await accept(repo);
    expect(no.code).toBe(1);
    expect(no.err).toContain("The page ignores a bad password.");

    writeFileSync(file, `${listed.trimEnd()}\n  follow-up: T9\n`);
    expect((await accept(repo)).err).toContain("T9");

    await addItem(repo, { level: "task", id: "T2", parent: "S1", title: "F" });
    writeFileSync(file, `${listed.trimEnd()}\n  follow-up: T2\n`);
    const yes = await accept(repo);
    expect(yes.err).toBe("");
    expect(yes.code).toBe(0);
    // The edit is on the branch, so it lands with the work.
    expect(git(repo, "show", "fleet/cmd/T1:.fleet/retros/T1.md")).toContain(
      "follow-up: T2",
    );
  });

  test("a fix commit that is on the branch settles a defect; a made-up one does not", async () => {
    const { repo, berth } = await sample();
    await done(berth);
    await runRetro(repo, "T1", {
      ask: standIn(reply({ defects: [{ text: "Broken." }] })),
    });
    const file = join(berth, ".fleet/retros/T1.md");
    const was = readFileSync(file, "utf8").trimEnd();
    writeFileSync(file, `${was}\n  fix: 0123abc\n`);
    expect((await accept(repo)).code).toBe(1);
    const sha = git(berth, "log", "--format=%H", "-1", "--", "work.txt");
    writeFileSync(file, `${was}\n  fix: ${sha}\n`);
    expect((await accept(repo)).code).toBe(0);
  });

  test("new work after the retro needs a new retro", async () => {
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

  test("an automatic accept waits for the retro too", async () => {
    const { repo, berth } = await sample();
    await done(berth);
    const out = await settleReviews(repo, {});
    expect(out.accepted).toEqual([]);
    expect(accepted(repo)).toBe(false);
  });
});
