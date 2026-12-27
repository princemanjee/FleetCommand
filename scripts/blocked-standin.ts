// A stand-in fleet of blocked Tasks for the Director's review (task P10.SS1.SH1.T172): the Director stand-in fleet
// (scripts/director-standin.ts) with one Task blocked on each kind of reason, one blocked with free words and one
// blocked with none, and a way to resolve each reason the way it is resolved for real. Used by
// test/blocked-review.test.ts and `bun scripts/try-blocked-review.ts`. Nothing outside the throwaway folder is
// touched.
import { answerHold, holdTask } from "../src/hold.ts";
import { appendEvent } from "../src/ledger.ts";
import {
  acceptItem,
  addItem,
  moveItem,
  readPlan,
  setItem,
} from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";
import {
  makeStandinFleet,
  markPrepared,
  ownerCharter,
  type StandinFleet,
} from "./director-standin.ts";

/** The Tasks blocked on a reason the Director can check, with the reason each records. */
export const CHECKED_BLOCKS = [
  "B-DECISION",
  "B-AFTER",
  "B-LOGIN",
  "B-MACHINE",
  "B-OWNER",
] as const;
export type CheckedBlock = (typeof CHECKED_BLOCKS)[number];

/**
 * A throwaway fleet whose charter has `start = false`, so the Director starts nothing and only its review moves
 * Tasks. Blocked: B-DECISION (an open decision), B-AFTER (blocked with no reason while DEP is not done, so it
 * records `after DEP`), B-LOGIN (antigravity signed out on rog), B-MACHINE (pc disconnected), B-OWNER (an owner
 * action, key `dns`), B-WORDS (free words) and B-NONE (no reason at all).
 */
export async function makeBlockedFleet(
  o: { start?: boolean } = {},
): Promise<StandinFleet> {
  const f = await makeStandinFleet({
    tasks: 0,
    charter:
      o.start === true
        ? ownerCharter()
        : ownerCharter().replace("start = true", "start = false"),
    logins: {
      mac: { "claude-code": true, antigravity: true },
      rog: { "claude-code": true, antigravity: false },
      pc: { "claude-code": true, antigravity: true },
    },
  });
  const add = (id: string, extra: Record<string, unknown> = {}) =>
    addItem(f.repo, {
      level: "task",
      id,
      parent: "SH1",
      title: `Task ${id}`,
      status: "todo",
      ...extra,
    });
  // The Tasks this stand-in expects to start name their files, as a build Task must (see director-standin.ts).
  const STARTS: Record<string, Record<string, unknown>> = {
    DEP: { desc: "Files: src/dep.ts" },
    ASK: { desc: "Files: src/ask.ts" },
    "B-AFTER": { after: ["DEP"], desc: "Files: src/b-after.ts" },
  };
  for (const id of ["DEP", "ASK", ...CHECKED_BLOCKS, "B-WORDS", "B-NONE"])
    await add(id, STARTS[id] ?? {});
  await markPrepared(f.repo);
  const held = await holdTask(f.repo, {
    origin: "ASK",
    prompt: "Which way?",
    options: [
      { text: "Left", reason: "shorter", recommended: true },
      { text: "Right", reason: "longer", recommended: false },
    ],
    reasons: "a stand-in decision",
  });
  await moveItem(f.repo, "B-DECISION", "block", {
    reason: `decision ${held.id}`,
  });
  await moveItem(f.repo, "B-AFTER", "block", {});
  await moveItem(f.repo, "B-LOGIN", "block", {
    reason: "login rog antigravity",
  });
  await moveItem(f.repo, "B-MACHINE", "block", { reason: "machine pc" });
  await moveItem(f.repo, "B-OWNER", "block", {
    reason: "owner dns: the owner adds the DNS record",
  });
  await moveItem(f.repo, "B-WORDS", "block", { reason: "Waits on a vendor." });
  // A Task set blocked with no reason (`plan set --status blocked`), as the four of 19 Dec were.
  await setItem(f.repo, "B-NONE", { status: "blocked" });
  const pc = f.machines.find((m) => m.name === "pc");
  if (pc !== undefined) pc.state = "disconnected" as never;
  return f;
}

/** The dependency is accepted and done, as the owner's acceptance leaves it. */
export async function depDone(f: StandinFleet): Promise<void> {
  await acceptItem(f.repo, "DEP", "stand-in: accepted");
  await setItem(f.repo, "DEP", { status: "done" });
}

/** Resolve one Task's reason the way it is resolved for real. */
export async function resolveBlock(
  f: StandinFleet,
  id: CheckedBlock,
): Promise<string> {
  switch (id) {
    case "B-DECISION": {
      const d = readPlan(f.repo)?.items.find((i) => i.hold?.origin === "ASK");
      await answerHold(f.repo, {
        id: d?.id as string,
        option: "Left",
        words: "left",
      });
      return `the decision ${d?.id} is answered`;
    }
    case "B-AFTER":
      await depDone(f);
      return "DEP is accepted and done";
    case "B-LOGIN":
      // The next real check signs it in: the stand-in check reads these logins, and rog is due again.
      f.logins.rog = { "claude-code": true, antigravity: true };
      f.runtime.loginCheckedAt.delete("rog");
      return "antigravity signs in on rog (its next login check finds it)";
    case "B-MACHINE": {
      const pc = f.machines.find((m) => m.name === "pc");
      if (pc !== undefined) pc.state = "connected";
      return "pc is connected again";
    }
    case "B-OWNER":
      // What `fleetctl report resolved "..." --key dns` from the Task's berth writes.
      await appendEvent(f.repo, {
        kind: REPORT_KIND,
        actor: "cmd-B-OWNER",
        data: {
          state: "resolved",
          line: "the DNS record is in",
          key: "dns",
          status: "resolved",
        },
      });
      return "the owner action dns is resolved";
  }
}

/** Each stand-in blocked Task's status now. */
export function blockedStatus(f: StandinFleet): Record<string, string> {
  return Object.fromEntries(
    (readPlan(f.repo)?.items ?? [])
      .filter((i) => i.id.startsWith("B-"))
      .map((i) => [i.id, i.status]),
  );
}
