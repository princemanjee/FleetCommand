// Task P31.SS1.SH1.T19: the step a refused screen shows is read for the question; the supervisor's own question about a
// refusal closes when a newer one was asked on the Task, and stays when the other is older. Made-up words only.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { refusedStepOn } from "../src/herdr/held.ts";
import { holdTask } from "../src/hold.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem, readPlan } from "../src/plan-store.ts";
import { closeSupersededHeld } from "../src/supervisor.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-refstep-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("the step of a refused screen", () => {
  test("is the tool and its first line", () => {
    const screen = [
      "● Bash(rm -rf made-up-folder)",
      "  ⎿  Error: Permission for this action was denied by the Claude Code auto",
      "     mode classifier. Reason: [Destructive or Unwanted Actions].",
      "",
      "● That step was refused, so I stopped.",
    ].join("\n");
    expect(refusedStepOn(screen)).toBe("Bash(rm -rf made-up-folder)");
  });

  test("is the step above a notice that stands alone, not an older step", () => {
    const screen = [
      "● Bash(ls)",
      "  ⎿  README.md",
      "● Write(made-up.txt)",
      "  ⎿  Denied by auto mode classifier · /feedback if incorrect",
    ].join("\n");
    expect(refusedStepOn(screen)).toBe("Write(made-up.txt)");
  });

  test("is undefined when the screen shows no step above the refusal", () => {
    expect(
      refusedStepOn(
        "  ⎿  Denied by auto mode classifier · /feedback if incorrect",
      ),
    ).toBeUndefined();
  });
});

let n = 0;
async function repoWithTask(): Promise<string> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  commission(repo);
  await runPlanCommand("plan", ["init", "--root", repo], {
    out: () => {},
    err: () => {},
  });
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, { level: "task", id: "T1", parent: "S1", title: "T" });
  return repo;
}
const ask = (repo: string, prompt: string, source?: string) =>
  holdTask(repo, {
    origin: "T1",
    prompt,
    options: ["a", "b"],
    reasons: "why",
    noAuto: true,
    ...(source === undefined ? {} : { source }),
  });
const stateOf = (repo: string, id: string) =>
  readPlan(repo)?.items.find((i) => i.id === id)?.hold?.state;

describe("closing the supervisor's own question", () => {
  test("a newer question of the First Mate's closes it", async () => {
    const repo = await repoWithTask();
    const own = await ask(
      repo,
      "The safety check refused",
      "held-back:a:t1:abcd",
    );
    const newer = await ask(repo, "Shall it retry the refused step?");
    expect(await closeSupersededHeld(repo)).toEqual([own.id]);
    expect(stateOf(repo, own.id)).not.toBe("open");
    expect(stateOf(repo, newer.id)).toBe("open");
  });

  test("an older question of someone else's closes nothing: both stay open", async () => {
    const repo = await repoWithTask();
    const older = await ask(repo, "An older question");
    const own = await ask(
      repo,
      "The safety check refused",
      "held-back:a:t1:abcd",
    );
    expect(await closeSupersededHeld(repo)).toEqual([]);
    expect(stateOf(repo, older.id)).toBe("open");
    expect(stateOf(repo, own.id)).toBe("open");
  });
});
