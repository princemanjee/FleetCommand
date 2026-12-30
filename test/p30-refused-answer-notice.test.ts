// Task P30.SS2.SH5.T20: an answer the program refuses says so on its own row of the Decisions page, with the reason, until
// it is delivered; one that only waits for a slow or away machine says that instead. All names and words are made up.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type ExecResult,
  keepModState,
  type RecordedElement,
  resetSharedStore,
  setExecHandler,
  setHomes,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const core = await load("ownerinputs.js");
const keep = await load("ownerkeep.js");
const dec = await load("decisions.js");
const putBack = keepModState();

const ID = "P1.SS1.SH1.T1.D1";
const PATH = "/work/made-up";
const G = () => (globalThis as Mod).__fvDec3;
const bearings = {
  decisions: [
    {
      spacedock: "made-up",
      path: PATH,
      holds: [
        {
          id: ID,
          prompt: "Keep the made-up lighthouse?",
          options: ["Keep it", "Drop it"],
          state: "open",
        },
      ],
    },
  ],
  answered: [],
};
const theme = {
  foreground: "#fff",
  muted: "#aaa",
  dim: "#888",
  accent: "#0af",
};
const cx = { spawn: () => {}, notify: () => {}, timer: { after: () => {} } };

const words = (tree: unknown): string => {
  const out: string[] = [];
  const seen = new Set<unknown>();
  const walk = (e: unknown) => {
    if (typeof e === "string") out.push(e);
    if (!e || typeof e === "string" || seen.has(e)) return;
    seen.add(e);
    for (const [n, a] of (e as RecordedElement).__ops ?? [])
      if (n === "child" || n === "content") walk(a[0]);
      else if (n === "children") for (const c of a[0] as unknown[]) walk(c);
  };
  walk(tree);
  return out.join("\n");
};
const page = () =>
  words(dec.decisionsView({ projects: [] }, theme, cx, () => {}));

let answerResult: ExecResult;
let accepted = false;
let files = new Map<string, string>();

beforeEach(() => {
  resetSharedStore();
  setRecordElements(true);
  setHomes({ appHome: "/Users/someone/.herdr" });
  files = new Map();
  accepted = false;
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
  setExecHandler(async (_c: string, args: string[] = []) => {
    const a = args[0] === "--fleet" ? args.slice(2) : args;
    if (a[0] === "answer") {
      if (answerResult.code === 0) accepted = true;
      return answerResult;
    }
    if (a[0] === "hold" && a[1] === "list")
      return {
        code: 0,
        stderr: "",
        stdout: JSON.stringify(accepted ? [] : [{ id: ID }]),
      };
    if (a[0] === "bearings")
      return { code: 0, stderr: "", stdout: JSON.stringify(bearings) };
    return { code: 0, stderr: "", stdout: "{}" };
  });
  Object.assign(G(), {
    raw: dec.bearingsToRaw(bearings),
    done: new Map(),
    unsynced: [],
    at: Date.now(),
    sugAt: Date.now(),
    sel: "all",
    projects: [],
    error: null,
    busy: 0,
    filter: null,
    tab: "decisions",
    whose: "mine",
  });
});

afterAll(() => {
  keep.setBackupForTest(null);
  setRecordElements(false);
  resetSharedStore();
  putBack();
});

const fails = (stderr: string): ExecResult => ({ code: 1, stdout: "", stderr });
const AGENT = fails(
  "fleetctl answer: refused: this runs in the First Mate's terminal, and only the owner's own act answers as the owner; it signs with its own name (--by first-mate)",
);

/** What the dialog does with an answer: keeps the words, sends them, and marks the input when that failed. */
async function answer(fleet = "local") {
  const decision = {
    id: ID,
    spacedock: "made-up",
    path: PATH,
    fleet,
    options: ["Keep it", "Drop it"],
  };
  const input = await keep.keepInput({
    kind: "decision",
    where: ID,
    project: "made-up",
    fleet,
    text: "Keep it",
    act: { type: "decision", decision, pick: "Keep it", text: "" },
  });
  const err = await dec.saveDecision(decision, "Keep it", "", input);
  if (err) keep.sentFailed(input, err);
  else await keep.sentOk(input);
  return input as string;
}

describe("an answer that is refused says so on its row", () => {
  it("says it was not accepted, why, that it is kept, and what to do; and stays", async () => {
    answerResult = AGENT;
    await answer();
    const said = page();
    expect(said).toContain("Your answer was not accepted");
    expect(said).toContain("started from an agent's terminal");
    expect(said).toContain("kept on this computer and sent again");
    expect(said).toContain("open FleetCommand from your own terminal");
    // Sent again and refused again: still there, and the row is not shown decided meanwhile.
    const retry = keep.retryNow();
    expect(page()).toContain("Your answer was not accepted");
    await retry;
    expect(page()).toContain("Your answer was not accepted");
  });

  // Task P31.SS1.SH1.T6: the banner at the top gave the program's raw error over the row's plain words.
  it("gives the same plain reason in the top banner as on the row, with no program text", async () => {
    answerResult = AGENT;
    await answer();
    const said = page();
    const why = dec.answerNotice(AGENT.stderr, "local").why;
    expect(said.split(why).length - 1).toBe(2);
    expect(said).not.toContain("fleetctl answer");
    expect(said).not.toContain("refused:");
    expect(said).not.toContain("--by first-mate");
  });

  // The banner's title says "retrying" of a refused answer too: true only while such an answer is sent again.
  it("sends a refused answer again, so the banner's title still says retrying", async () => {
    answerResult = AGENT;
    const input = await answer();
    // The program accepts the next send: only a second send can deliver it.
    answerResult = { code: 0, stdout: `answered ${ID}: Keep it`, stderr: "" };
    expect(page()).toContain("1 answer: not yet delivered, retrying");
    expect(accepted).toBe(false);
    await keep.retryNow();
    expect(accepted).toBe(true);
    expect(keep.inputState(input)?.delivered).toBeTruthy();
  });

  it("goes once the answer is accepted", async () => {
    answerResult = AGENT;
    const input = await answer();
    answerResult = { code: 0, stdout: `answered ${ID}: Keep it`, stderr: "" };
    await keep.retryNow();
    expect(keep.inputState(input)?.delivered).toBeTruthy();
    expect(page()).not.toContain("Your answer");
  });

  it("says it waits for the machine when that machine is away, never that it was refused", async () => {
    answerResult = fails("fleet far-machine is not reachable: no route");
    await answer("far-machine");
    G().raw = dec.bearingsToRaw({
      ...bearings,
      decisions: [{ ...bearings.decisions[0], fleet: "far-machine" }],
    });
    const said = page();
    expect(said).toContain("Your answer waits for far-machine");
    expect(said).toContain("kept on this computer and sent again");
    expect(said).not.toContain("not accepted");
    expect(said).not.toContain("refused");
  });

  it("keeps a row for the question when the away machine's rows are no longer listed", async () => {
    answerResult = fails("far-machine is unreachable: no route");
    await answer("far-machine");
    G().raw = [];
    const said = page();
    expect(said).toContain("Your answer waits for far-machine");
    expect(said).toContain("made-up · far-machine");
    expect(said).not.toContain("Nothing waits on you");
  });

  it("gives any other refusal in the program's own first clause", () => {
    const n = dec.answerNotice(
      "fleetctl answer: refused: P1.D1 is held by the Captain of SH1, and the First Mate runs this. Only that level answers",
      "local",
    );
    expect(n.title).toBe("Your answer was not accepted");
    expect(n.why).toBe(
      "The Captain of SH1 holds this question now, and only that level answers it.",
    );
    expect(
      dec.answerNotice("fleetctl answer: P1.D1 is not a held task", "local")
        .why,
    ).toBe("The program said: P1.D1 is not a held task.");
  });
});
