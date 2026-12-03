// Task P2.SS1.SH1.T41 (PC task P10.SS1.SH1.T36): "decisions won't lock in any more". MemPalace's
// P2.SS1.SH1.T4.D1, held from the CLI with three options and reasons, was answered from the Decisions page and
// stayed open. The page sent the right `fleetctl answer`, but it never checked the answer was on record: the
// dialog closed as saved on fleetctl's exit code alone, and the reload after it was skipped while another load
// was running (that load then put the decision back as open). Now the dialog closes only once the decision's own
// spacedock no longer lists it open, says why when it still does, and the page shows it decided at once.
// Pure: a fake fleetctl, the bearings document in the shape `fleetctl bearings --json` gives on the PC.
import { beforeEach, describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, setExecHandler } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const modUrl = (name: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", name))
    .href;
const mod: Mod = await import(modUrl("decisions.js"));
const fleetsel: Mod = await import(modUrl("fleetsel.js"));
// biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
const G = (globalThis as any).__fvDec3;

const MP = "W:\\Code\\Github\\mempalace";
const ID = "P2.SS1.SH1.T4.D1";
const hold = {
  id: ID,
  prompt:
    "Hindsight beat MemPalace in the trial (74% vs 43% found, 2.5 s vs 24 s a question). How do we move?",
  options: ["Keep both", "Paid bulk load", "Stop the move"],
  choices: [
    { text: "Keep both", recommended: true, reason: "No spend." },
    {
      text: "Paid bulk load",
      recommended: false,
      reason: "A few hundred dollars.",
    },
    { text: "Stop the move", recommended: false, reason: "Stay on MemPalace." },
  ],
  multi: false,
  recommendation: "Keep both",
  reasons: "No spend.",
  state: "open",
  gates: {
    id: "P2.SS1.SH1.T4",
    title:
      "Decision: move memory to Hindsight - keep both, paid bulk load, or stop?",
    status: "blocked",
  },
};
const openBearings = {
  decisions: [{ spacedock: "mempalace", path: MP, holds: [hold] }],
  answered: [],
  work: [],
};
const projects = (fleet: string) => [
  {
    fleet,
    name: "mempalace",
    slug: fleet === "local" ? "mempalace" : `${fleet}/mempalace`,
    path: MP,
    tasks: [
      {
        id: "P2.SS1.SH1.T4",
        level: "task",
        title: hold.gates.title,
        status: "blocked",
      },
    ],
  },
];

let calls: string[][] = [];
// What the fake fleetctl does with `answer` and what `hold list` says afterwards.
let answerResult = {
  code: 0,
  stdout: `answered ${ID}: Keep both\n`,
  stderr: "",
};
let listAfter: unknown[] = [];
let answered = false;
// `bearings --json` answers with this document (the page's reload).
let screenBearings: unknown = openBearings;

beforeEach(() => {
  resetSharedStore();
  // biome-ignore lint/suspicious/noExplicitAny: the store's test reset
  (globalThis as any).__fvStoreReset?.();
  calls = [];
  answered = false;
  answerResult = { code: 0, stdout: `answered ${ID}: Keep both\n`, stderr: "" };
  listAfter = [];
  screenBearings = openBearings;
  G.raw = [];
  G.sug = {};
  G.done = new Map();
  G.at = 0;
  G.busy = 0;
  G.flight = null;
  setExecHandler(async (_c, args = []) => {
    calls.push([...args]);
    const a = args[0] === "--fleet" ? args.slice(2) : args;
    if (a[0] === "answer") {
      if (answerResult.code === 0) answered = true;
      return answerResult;
    }
    if (a[0] === "hold" && a[1] === "list")
      return {
        code: 0,
        stdout: JSON.stringify(answered ? listAfter : [hold]),
        stderr: "",
      };
    if (a[0] === "hold" && a[1] === "suggest")
      return { code: 0, stdout: "null", stderr: "" };
    if (a[0] === "fleet" && a[1] === "ls")
      return {
        code: 0,
        stdout: JSON.stringify({
          fleets: [
            { name: "local", local: true, reachable: true, compatible: true },
          ],
        }),
        stderr: "",
      };
    // The page's reload (the test fake builds `screen fleet` from this).
    if (a[0] === "bearings")
      return { code: 0, stdout: JSON.stringify(screenBearings), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  });
});

const decisionOf = (fleet: string) => {
  G.raw = mod.bearingsToRaw(
    fleetsel.mergeBearings([{ fleet, json: openBearings }]),
  );
  const g = mod
    .build(projects(fleet))
    .find((x: Mod) => x.project === "mempalace");
  const m = g.items.find((x: Mod) => x.key === ID);
  return { g, d: mod.filledDecision(mod.rowDecision(g, m)) };
};
const answerCalls = () =>
  calls.filter((c) => (c[0] === "--fleet" ? c[2] : c[0]) === "answer");

describe("P2.SS1.SH1.T41: an answer from the Decisions page locks in", () => {
  test("the page sends the chosen option to the decision's own spacedock", async () => {
    const { d } = decisionOf("local");
    expect(await mod.saveDecision(d, "Keep both", "")).toBeNull();
    expect(answerCalls()).toEqual([
      ["answer", ID, "--root", MP, "--option", "1"],
    ]);
  });

  test("fleetctl says answered but the spacedock still lists it open: the dialog shows why, never closes as saved", async () => {
    const { d } = decisionOf("local");
    listAfter = [hold];
    const err = await mod.saveDecision(d, "Paid bulk load", "");
    expect(err).not.toBeNull();
    expect(String(err)).toContain(ID);
    expect(String(err)).toContain("still");
  });

  test("a failing fleetctl answer shows its own error in the dialog", async () => {
    const { d } = decisionOf("local");
    answerResult = {
      code: 1,
      stdout: "",
      stderr: `fleetctl answer: not a folder: ${MP}`,
    };
    const err = await mod.saveDecision(d, "Keep both", "");
    expect(err).toContain(`not a folder: ${MP}`);
  });

  test("once recorded, the page shows it decided even when the reload still reads it open", async () => {
    const { d } = decisionOf("local");
    // The reload after the answer reads a bearings document from before it (a load that was already running).
    screenBearings = openBearings;
    expect(await mod.saveDecision(d, "Keep both", "")).toBeNull();
    const g = mod
      .build(projects("local"))
      .find((x: Mod) => x.project === "mempalace");
    const m = g.items.find((x: Mod) => x.key === ID);
    expect(m.answer).toBeTruthy();
    expect(g.waiting).toBe(0);
    expect(mod.openDecisionCount(projects("local"))).toBe(0);
  });

  test("a reload asked for while another runs waits for it and reads again", async () => {
    const { d } = decisionOf("local");
    let release: () => void = () => {};
    G.busy = Date.now();
    G.flight = new Promise<void>((r) => {
      release = r;
    });
    const saving = mod.saveDecision(d, "Keep both", "");
    let done = false;
    saving.then(() => {
      done = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    G.busy = 0;
    release();
    expect(await saving).toBeNull();
    expect(calls.some((c) => c[0] === "bearings")).toBe(true);
  });

  test("a decision of the other machine is confirmed on that machine", async () => {
    const { d } = decisionOf("prince-desktop");
    expect(d.fleet).toBe("prince-desktop");
    expect(await mod.saveDecision(d, "Keep both", "")).toBeNull();
    const list = calls.find((c) => c.includes("hold") && c.includes("list"));
    expect(list?.slice(0, 2)).toEqual(["--fleet", "prince-desktop"]);
    expect(list).toContain(MP);
  });
});
