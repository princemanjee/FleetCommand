// Task P29.SS3.SH1.T7: a finding that was decided is recognised in other words. The retro's own call is given the
// decided findings with numbers and says which one a fix repeats; code checks the number. A defect is never settled
// by that: it still blocks. Stand-in models only.
// The same command on macOS and Windows: bun test test/retro-repeats.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { addItem, findItem, planPath, requirePlan } from "../src/plan-store.ts";
import { runRetro, settleDefect } from "../src/retro.ts";
import { runRetroCommand } from "../src/retro-cli.ts";
import { PROPOSALS_REASON } from "../src/retro-proposals.ts";
import {
  epicRetroOf,
  openProposals,
  retroOf,
  retroRefusal,
  withEpicRetro,
} from "../src/retro-record.ts";
import {
  listPending,
  wakeQueuePaths,
  withdrawWakes,
} from "../src/wake-queue.ts";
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
  process.env.FLEETCTL_NO_RETRO = "1";
  rmSync(base, { recursive: true, force: true });
});

const FINDING = "Refresh the stale fixture";
const REWORDED = "Regenerate the out-of-date test data";
const NEW = "Rename the config loader";

/** A model that answers these task fixes; `repeats` is what it says each one repeats. */
const find = (
  fixes: [text: string, repeats?: unknown][],
  defect?: string,
  seen: string[] = [],
) =>
  standIn(
    reply({
      fixes: fixes.map(([text, repeats]) => ({ tag: "task", text, repeats })),
      defects: defect === undefined ? [] : [{ text: defect, fix: 1 }],
    }),
    seen,
  );

const of = (repo: string, id = "T1") =>
  retroOf(findItem(requirePlan(repo), id))!;
const open = (repo: string, id = "T1") =>
  openProposals(of(repo, id).proposals).map((p) => p.text);
const wakes = (repo: string) =>
  listPending(wakeQueuePaths(fleetHome)).filter(
    (e) => e.reason === PROPOSALS_REASON && e.spacedock === basename(repo),
  );
const deliver = (repo: string) =>
  withdrawWakes(wakeQueuePaths(fleetHome), (e) =>
    wakes(repo).some((x) => x.id === e.id),
  );
const refusal = (repo: string) =>
  retroRefusal(requirePlan(repo), "T1")?.join("\n") ?? "";

async function cli(cwd: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runRetroCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    env: {},
    callerRole: async () => undefined,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function decided(verb: "make" | "drop", defect?: string) {
  const s = await sample();
  await done(s.berth);
  await runRetro(s.repo, "T1", { ask: find([[FINDING]], defect) });
  deliver(s.repo);
  expect((await cli(s.repo, verb, "T1", "1")).code).toBe(0);
  return s;
}

describe("a decided finding in other words", () => {
  test("turned down: shown as turned down, no wake; a new finding is proposed", async () => {
    const { repo } = await decided("drop");
    const seen: string[] = [];
    await runRetro(repo, "T1", {
      ask: find([[REWORDED, 1]], undefined, seen),
    });
    expect(seen[0]).toContain('"decided"');
    expect(seen[0]).toContain(FINDING);
    expect(open(repo)).toEqual([]);
    expect(wakes(repo)).toEqual([]);
    const shown = (await cli(repo, "show", "T1")).out;
    expect(shown).toContain(`[task] ${REWORDED} (proposal 1, turned down`);

    await runRetro(repo, "T1", {
      ask: find([[REWORDED, 1], [NEW]]),
    });
    expect(open(repo)).toEqual([NEW]);
    expect(wakes(repo).map((e) => e.line)).toEqual([
      expect.stringContaining(NEW),
    ]);
  });

  test("a number that does not exist, or no number at all, is proposed", async () => {
    const { repo } = await decided("drop");
    await runRetro(repo, "T1", {
      ask: find([
        [REWORDED, 7],
        [NEW, "1"],
        ["Split the page test", 0],
      ]),
    });
    expect(open(repo)).toEqual([REWORDED, NEW, "Split the page test"]);
  });

  test("made a Task: named, and a defect is not settled by the likeness", async () => {
    const { repo } = await decided("make", "A bad password is ignored.");
    const task = requirePlan(repo).items.find((i) => i.title === FINDING)!.id;
    await runRetro(repo, "T1", {
      ask: find([[REWORDED, 1]], "Wrong passwords get in."),
    });
    expect(open(repo)).toEqual([]);
    expect(wakes(repo)).toEqual([]);
    expect(of(repo).fixes[0]?.done).toStartWith(`Task ${task}`);
    expect(of(repo).defects[0]?.followUp).toBeUndefined();
    expect(refusal(repo)).toContain("Wrong passwords get in.");
    expect(refusal(repo)).toContain(`--follow-up ${task}`);
  });

  test("nearly the same words do not settle a defect either", async () => {
    const long = "Refresh the stale fixture of the login page tests now";
    const s = await sample();
    await done(s.berth);
    await runRetro(s.repo, "T1", { ask: find([[long]]) });
    await cli(s.repo, "make", "T1", "1");
    await runRetro(s.repo, "T1", {
      ask: find([[`${long} please`]], "Still broken."),
    });
    expect(of(s.repo).defects[0]?.followUp).toBeUndefined();
    expect(refusal(s.repo)).toContain("Still broken.");
  });

  test("a settled defect's repair is recognised, run after run", async () => {
    const { repo } = await sample().then(async (s) => {
      await done(s.berth);
      return s;
    });
    await runRetro(repo, "T1", { ask: find([], "The fixture is stale.") });
    await settleDefect(repo, "T1", 1, {
      fix: git(repo, "rev-parse", "fleet/cmd/T1"),
    });
    for (let i = 0; i < 2; i++) {
      await runRetro(repo, "T1", { ask: find([[REWORDED, 1]]) });
      expect(open(repo)).toEqual([]);
      expect(of(repo).fixes[0]?.done).toContain("fixed by commit");
      expect(of(repo).fixes[0]?.done).toContain("defect 1 of T1");
    }
    expect(wakes(repo)).toEqual([]);
  });

  test("a decision of the epic retro above is recognised by a Task's retro", async () => {
    const { repo } = await sample();
    const plan = requirePlan(repo);
    plan.items = plan.items.map((i) =>
      i.id !== "P1"
        ? i
        : withEpicRetro(i, {
            at: "2026-12-27T00:00:00.000Z",
            epic: true,
            retros: 2,
            mistakes: [],
            proposals: {
              last: 1,
              list: [{ n: 1, text: FINDING, dropped: true }],
            },
          }),
    );
    writeFileSync(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);
    await runRetro(repo, "T1", { ask: find([[REWORDED, 1]]) });
    expect(open(repo)).toEqual([]);
    expect(of(repo).fixes[0]?.done).toContain("proposal 1 of P1");
    expect(wakes(repo)).toEqual([]);
  });

  test("another Task's decision: still proposed there, and the epic retro shows it as decided", async () => {
    const { repo } = await decided("drop");
    for (const id of ["T2", "T3"]) {
      await addItem(repo, {
        level: "task",
        id,
        parent: "S1",
        title: `Task ${id}`,
      });
      await runRetro(repo, id, { ask: find([[REWORDED, 1]]) });
    }
    expect(open(repo, "T2")).toEqual([REWORDED]);
    expect(wakes(repo)[0]?.line).toContain(
      "looks like proposal 1 of T1, turned down",
    );
    expect((await cli(repo, "epic", "P1")).code).toBe(0);
    const epic = epicRetroOf(findItem(requirePlan(repo), "P1"))!;
    expect(openProposals(epic.proposals)).toEqual([]);
    expect(epic.mistakes[0]?.done).toBe(
      "turned down, the same as proposal 1 of T1",
    );
  });
});
