// Task P30.SS2.SH2.T1: an answer whose project is a test project, or is on no machine's list any more, was sent again for ever
// and stood in red on the Decisions page. It is kept with its reason and not tried again. An answer for a listed project, and
// one while the lists are not known, still goes again and still counts as waiting. All names and words are made up.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { forgetLive } from "./fake-live-store.ts";
import {
  type ExecResult,
  keepModState,
  setExecHandler,
  setHomes,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const core = await load("ownerinputs.js");
const keep = await load("ownerkeep.js");
const lib = await load("lib.js");
await load("decisions.js");
const putBack = keepModState();

let files = new Map<string, string>();
let tries = 0;
const lists = (names: string[], phase = "live") => {
  const v = lib.liveValues();
  for (const k of [...v.keys("spacedocks")]) v.set("spacedocks", k, undefined);
  for (const n of names)
    v.set("spacedocks", `mac.${n}.listing`, { name: n, path: `/work/${n}` });
  v.set("fleet", "mac._.machine", { reachable: true });
  lib.setLiveWho({ here: "mac" });
  lib.setLiveState({ phase });
};
/** Answers a decision of `project`, whose sending fails as fleetctl's does for a plan that has no such decision. */
const answer = async (project: string, path = `/work/${project}`) => {
  const decision = {
    id: "P1.SS1.SH1.T1.D1",
    spacedock: project,
    path,
    fleet: "local",
    options: ["Yes", "No"],
  };
  const id = await keep.keepInput({
    kind: "decision",
    where: decision.id,
    project,
    fleet: "local",
    text: "Yes",
    act: { type: "decision", decision, pick: "Yes", text: "" },
  });
  keep.sentFailed(id, "P1.SS1.SH1.T1.D1 is not a held task");
  await keep.retryNow();
  return id as string;
};
const waits = (id: string) =>
  keep.waitingInputs((i: { id: string }) => i.id === id).length === 1;

beforeEach(() => {
  setHomes({ appHome: "/Users/someone/.herdr" });
  files = new Map();
  tries = 0;
  keep.setBackupForTest(
    core.makeBackup({
      dir: "/kept",
      list: async () => [],
      read: async (f: string) => files.get(f) ?? null,
      write: async (f: string, text: string) => {
        files.set(f, text);
      },
      mkdir: async () => {},
    }),
  );
  setExecHandler(
    async (_c: string, args: string[] = []): Promise<ExecResult> => {
      const a = args.map(String);
      if (a.includes("answer")) {
        tries++;
        return {
          code: 1,
          stdout: "",
          stderr: "P1.SS1.SH1.T1.D1 is not a held task",
        };
      }
      if (a.includes("keep"))
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify(
            a
              .filter((_x, i) => a[i - 1] === "--id")
              .map((id) => ({ id, ledger: "ok", copy: "ok" })),
          ),
        };
      return { code: 0, stderr: "", stdout: '{"inputs":[],"receipts":[]}' };
    },
    { raw: true },
  );
});
afterAll(() => {
  keep.setBackupForTest(null);
  setHomes({ appHome: null });
  forgetLive(lib, sharedStore);
  putBack();
});

describe("an answer that no try can deliver", () => {
  it("a project no machine lists any more: kept with the reason, no more tries, not in red", async () => {
    lists(["Shop"]);
    const id = await answer("made-up-first-mate");
    expect(tries).toBe(1);
    expect(keep.inputState(id).superseded).toBe(
      "the project made-up-first-mate is no longer listed on any machine",
    );
    expect(waits(id)).toBe(false);
    await keep.retryNow();
    expect(tries).toBe(1);
    // Nothing is deleted: the answer and why it ended are both in the backup.
    const kept = [...files.values()].join("\n");
    expect(kept).toContain('"text":"Yes"');
    expect(kept).toContain('"step":"superseded"');
  });

  it("a test project in a temporary folder: the same, listed or not", async () => {
    lists(["Shop", "made-up"]);
    const id = await answer("made-up", "/private/tmp/x/made-up");
    expect(keep.inputState(id).superseded).toContain("is a test project");
    expect(waits(id)).toBe(false);
  });

  it("a listed project: it goes again and still waits in red", async () => {
    lists(["Shop"]);
    const id = await answer("Shop");
    await keep.retryNow();
    expect(tries).toBe(2);
    expect(keep.inputState(id).superseded).toBeNull();
    expect(waits(id)).toBe(true);
  });

  it("lists that could not be read, or are not in yet, are not known: never gone", async () => {
    for (const [names, phase] of [
      [[], "live"],
      [["Shop"], "down"],
    ] as [string[], string][]) {
      lists(names, phase);
      const id = await answer("made-up-first-mate");
      expect(keep.inputState(id).superseded).toBeNull();
      expect(waits(id)).toBe(true);
    }
  });
});
