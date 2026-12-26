// Task P21.SS1.SH1.T2: the Decisions page's Prompts tab reads the permission holds from bearings. The drawing itself
// needs the app; what the tab shows and sends is tested here with plain data.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const mod = (await import(
  pathToFileURL(
    join(import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
  ).href
)) as Mod;

const choices = [
  { text: "Allow once", recommended: false, reason: "once" },
  { text: "Allow for the session", recommended: false, reason: "session" },
  { text: "Deny", recommended: true, reason: "deny" },
];
const bearings = {
  decisions: [
    {
      spacedock: "s",
      path: "/s",
      holds: [
        {
          id: "T1.D1",
          prompt: "Claude Code asks permission: Bash: rm -rf build",
          options: choices.map((c) => c.text),
          choices,
          recommendation: "Deny",
          reasons: "Requested by Claude Code on T1.",
          state: "open",
          kind: "permission",
          expires: "2099-01-01T00:00:00.000Z",
          gates: { id: "T1", title: "t", status: "doing" },
        },
        {
          id: "T1.D2",
          prompt: "Ship it?",
          options: ["Yes", "No"],
          choices: [],
          reasons: "",
          state: "open",
          gates: { id: "T1", title: "t", status: "doing" },
        },
      ],
    },
  ],
  answered: [],
};

describe("the Prompts tab's data", () => {
  test("a hold of kind permission is a prompt; one without a kind is a decision", () => {
    const [g] = mod.decisionGroups(bearings) as {
      holds: { kind: string; expires: string | null }[];
    }[];
    expect(g?.holds.map((h) => h.kind)).toEqual(["permission", "decision"]);
    expect(g?.holds[0]?.expires).toBe("2099-01-01T00:00:00.000Z");
    const [raw] = mod.bearingsToRaw(bearings) as {
      items: { key: string; kind: string }[];
    }[];
    const prompts = raw?.items.filter((d) => mod.promptOpen(d));
    expect(prompts?.map((d) => d.key)).toEqual(["T1.D1"]);
    expect(
      raw?.items.filter((d) => !mod.isPrompt(d)).map((d) => d.key),
    ).toEqual(["T1.D2"]);
  });

  test("the three buttons send the matching option to fleetctl answer", () => {
    expect(mod.PROMPT_ANSWERS).toEqual(choices.map((c) => c.text));
    const hold = { id: "T1.D1", options: choices.map((c) => c.text) };
    const args = (i: number) =>
      mod.answerArgs({ path: "/s" }, hold, {
        mode: "option",
        index: i,
        words: "",
      });
    expect(args(0)).toEqual([
      "answer",
      "T1.D1",
      "--by",
      "fleet-admiral",
      "--root",
      "/s",
      "--option",
      "1",
    ]);
    expect(args(1)).toContain("2");
    expect(args(2)).toContain("3");
  });

  // Task P30.SS1.SH1.T91: the owner, 25 Dec 18:29, "decisions show 1 for deskcam.. but there is no listing in qhich a
  // choice needs ot be selected". The 1 was a permission prompt, counted on the Decisions tab and listed under Prompts.
  const prompt = (over: Record<string, unknown> = {}) => ({
    key: "T1.D1",
    kind: "permission",
    state: "open",
    answer: null,
    expires: "2099-01-01T00:00:00.000Z",
    ...over,
  });
  const decision = { key: "T1.D2", kind: "decision", state: "open" };
  const now = Date.parse("2026-12-25T18:29:00Z");

  test("each tab counts only what it lists", () => {
    const c = mod.groupCounts([prompt(), decision], 0, 0, now);
    expect(c.waiting).toBe(2);
    expect(c.prompts).toBe(1);
    expect(mod.tabWaiting(c, "decisions")).toBe(1);
    expect(mod.tabWaiting(c, "prompts")).toBe(1);
    // A blocked plan Task is listed on the Decisions tab.
    const withPlan = mod.groupCounts([prompt()], 2, 0, now);
    expect(mod.tabWaiting(withPlan, "decisions")).toBe(2);
    expect(mod.tabWaiting(withPlan, "prompts")).toBe(1);
    expect(mod.tabTotal([c, withPlan], "decisions")).toBe(3);
    expect(mod.tabTotal([c, withPlan], "prompts")).toBe(2);
  });

  test("when the only open items are prompts, the Decisions tab says so and points to Prompts", () => {
    const only = mod.groupCounts([prompt()], 0, 0, now);
    expect(mod.tabWaiting(only, "decisions")).toBe(0);
    expect(mod.onlyPromptsNote([only])).toBe(
      "No decision waits on you. 1 permission prompt waits on you: open Prompts.",
    );
    const both = mod.groupCounts([prompt(), decision], 0, 0, now);
    expect(mod.onlyPromptsNote([both])).toBe("");
    expect(mod.onlyPromptsNote([mod.groupCounts([], 0, 0, now)])).toBe("");
  });

  test("a prompt past its expiry is open nowhere", () => {
    const old = prompt({ expires: "2026-12-25T18:00:00.000Z" });
    expect(mod.promptExpired(old, now)).toBe(true);
    expect(mod.promptOpen(old, now)).toBe(false);
    expect(mod.promptOpen(prompt(), now)).toBe(true);
    const c = mod.groupCounts([old, decision], 0, 0, now);
    expect(c.waiting).toBe(1);
    expect(c.prompts).toBe(0);
    expect(mod.tabWaiting(c, "prompts")).toBe(0);
    // A decision carries no expiry of this kind: it stays open.
    expect(
      mod.promptExpired({ ...decision, expires: "2020-01-01T00:00:00Z" }, now),
    ).toBe(false);
  });

  test("the expiry reads as minutes left", () => {
    const now = Date.parse("2026-12-19T10:00:00Z");
    expect(mod.expiresNote("2026-12-19T10:12:30Z", now)).toBe(
      "Denied automatically in 13 minutes if nobody answers",
    );
    expect(mod.expiresNote("2026-12-19T10:00:30Z", now)).toContain(
      "in 1 minute ",
    );
    expect(mod.expiresNote("2026-12-19T09:00:00Z", now)).toContain(
      "time has passed",
    );
    expect(mod.expiresNote(undefined, now)).toBe("");
  });
});
