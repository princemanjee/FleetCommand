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
