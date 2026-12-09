// Task P4.SS1.SH1.T1: the Decisions page never asks the owner to click on finished work the standing order has
// settled. Seen 9 Dec 05:07 on the PC: GambitFighters' P7.SS1.SH1.T5, merged and done on the Mac, showed as a
// Review row waiting on the owner because the PC's plan (written later) still said review.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const load = async (f: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  (await import(pathToFileURL(joinPath(p, modDir, f)).href)) as any;

type Group = {
  project: string;
  waiting: number;
  review: { x: { id: string } }[];
};

describe("finished work on the Decisions page (P4.SS1.SH1.T1)", () => {
  it("a task done on the Mac is done on the PC though the PC's plan was written later", async () => {
    const lib = await load("lib.js");
    const mac = {
      slug: "mac:p4-gambit",
      fleet: "mac",
      name: "p4-gambit",
      path: "/Users/x/GambitFighters",
      planAt: "2026-12-09T04:40:00.000Z",
      agents: [],
      tasks: [
        {
          id: "P7.SS1.SH1.T5",
          title: "Fighter select",
          status: "done",
          completed: "2026-12-09T04:39:00.000Z",
          accepted: { words: "ok", at: "2026-12-09T04:38:00.000Z" },
          history: [{ ts: "2026-12-09T04:39:00.000Z", status: "done" }],
        },
      ],
    };
    const pc = {
      slug: "local:p4-gambit",
      fleet: "local",
      name: "p4-gambit",
      path: "C:/Users/x/GambitFighters",
      // Written after the Mac's, for another task: it used to make the PC's stale copy count.
      planAt: "2026-12-09T05:00:00.000Z",
      agents: [],
      tasks: [
        {
          id: "P7.SS1.SH1.T5",
          title: "Fighter select",
          status: "review",
          history: [{ ts: "2026-12-09T03:10:00.000Z", status: "review" }],
        },
      ],
    };
    for (const order of [
      [pc, mac],
      [mac, pc],
    ]) {
      const s = lib.taskSets(order);
      expect(s.review).toHaveLength(0);
    }
  });

  it("a copy changed after the other finished still counts (a reopened task)", async () => {
    const lib = await load("lib.js");
    const done = {
      x: { id: "T", status: "done", completed: "2026-12-09T04:00:00.000Z" },
      p: { planAt: "2026-12-09T06:00:00.000Z" },
    };
    const reopened = {
      x: {
        id: "T",
        status: "doing",
        history: [{ ts: "2026-12-09T05:00:00.000Z", status: "doing" }],
      },
      p: { planAt: "2026-12-09T07:00:00.000Z" },
    };
    // Reopened after it was finished: the done copy has no claim, so the plan written last decides as before.
    expect(lib.newerCopy(reopened, done)).toBe(true);
    expect(lib.newerCopy(done, reopened)).toBe(false);
  });

  it("an accepted task in review waits for its landing, not for a click", async () => {
    const mod = await load("decisions.js");
    const groups: Group[] = mod.build([
      {
        name: "p4-accepted-review",
        path: "/nowhere/p4-accepted-review",
        agents: [],
        tasks: [
          {
            id: "T1",
            title: "built, accepted automatically",
            status: "review",
            accepted: {
              words:
                "Accepted automatically: owner standing order of 7 Dec (finished work is merged as soon as it is done)",
              at: "2026-12-09T05:00:00.000Z",
            },
          },
          { id: "T2", title: "built, outward", status: "review" },
        ],
      },
    ]);
    const g = groups.find((x) => x.project === "p4-accepted-review");
    expect(g?.review.map((r) => r.x.id)).toEqual(["T2"]);
    expect(g?.waiting).toBe(1);
  });

  it("an answer the standing order gave says so", async () => {
    const mod = await load("decisions.js");
    expect(
      mod.autoAnswer({
        words:
          "Approved automatically: owner standing order (the recommended option is Unblock it)",
      }),
    ).toBe(true);
    expect(
      mod.autoAnswer({
        words: "Accepted automatically: its branch is already merged",
      }),
    ).toBe(true);
    expect(mod.autoAnswer({ words: "yes, go" })).toBe(false);
  });
});
