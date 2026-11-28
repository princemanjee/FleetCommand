// Plan task P8.SS1.SH1.T52: every decision shows a drop-down of 2 or more options plus the write-my-own box.
// Option sources in order: the record, a model, then a fixed fallback built from the item, never empty.
import { describe, expect, test } from "bun:test";
import "./herdr-mod-mock.ts";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  fallbackOptions,
  needsSuggestion,
  optionsProblem,
  withFallback,
} from "../src/decision-options.ts";

const spec = (await import(
  pathToFileURL(
    join(import.meta.dir, "..", "mods", "fleet-view", "decisionspec.js"),
  ).href
)) as {
  fallbackOptions: typeof fallbackOptions;
  withFallback: typeof withFallback;
  filledDecision: (d: Record<string, unknown>) => Record<string, unknown>;
  decisionFormSpec: (d: Record<string, unknown>) => {
    fields: {
      key: string;
      type: string;
      dropdown?: boolean;
      choices?: string[][];
      value?: unknown;
    }[];
  };
};

describe("the fixed fallback", () => {
  test("a blocked task: unblock (recommended) / keep blocked / drop, each with a reason", () => {
    const o = fallbackOptions("task", "Which store?");
    expect(o.map((x) => x.text)).toEqual([
      "Unblock it: carry on with the recommended next step",
      "Keep it blocked for now",
      "Drop this task",
    ]);
    expect(optionsProblem(o)).toBeUndefined();
    expect(o.filter((x) => x.recommended).map((x) => x.text)).toEqual([
      "Unblock it: carry on with the recommended next step",
    ]);
  });

  test("a hold: its prompt as Yes, go ahead (recommended) / No / Not now", () => {
    const o = fallbackOptions("hold", "Merge the branch?");
    expect(o.map((x) => x.text)).toEqual(["Yes, go ahead", "No", "Not now"]);
    expect(o[0]?.reason).toContain("Merge the branch?");
    expect(optionsProblem(o)).toBeUndefined();
  });

  test("withFallback keeps 2+ given options, tops up fewer, keeps a given recommendation, caps at 4", () => {
    const two = [
      { text: "A", recommended: false, reason: "a" },
      { text: "B", recommended: true, reason: "b" },
    ];
    expect(withFallback(two, "hold")).toBe(two);
    expect(withFallback([], "hold").map((x) => x.text)).toEqual([
      "Yes, go ahead",
      "No",
      "Not now",
    ]);
    const one = withFallback(
      [{ text: "Ship today", recommended: true, reason: "" }],
      "hold",
      "Ship?",
    );
    expect(one.map((x) => x.text)).toEqual([
      "Ship today",
      "Yes, go ahead",
      "No",
      "Not now",
    ]);
    expect(one.filter((x) => x.recommended).map((x) => x.text)).toEqual([
      "Ship today",
    ]);
    expect(optionsProblem(one)).toBeUndefined();
    // A given option the fallback repeats is not listed twice.
    expect(
      withFallback(
        [{ text: "no", recommended: false, reason: "x" }],
        "hold",
      ).map((x) => x.text),
    ).toEqual(["no", "Yes, go ahead", "Not now"]);
  });

  test("the FleetView copy gives the same options as fleetctl's", () => {
    for (const kind of ["task", "hold"] as const)
      expect(spec.fallbackOptions(kind, "Merge the branch?")).toEqual(
        fallbackOptions(kind, "Merge the branch?"),
      );
    const one = [{ text: "Ship today", recommended: true, reason: "r" }];
    expect(spec.withFallback(one, "hold", "Ship?")).toEqual(
      withFallback(one, "hold", "Ship?"),
    );
  });
});

describe("every decision dialog has a drop-down and the text box", () => {
  const cases: [string, Record<string, unknown>][] = [
    [
      "a recorded hold with no options",
      { key: "T1.D1", title: "Merge it?", options: [] },
    ],
    [
      "a needs-decision with one option",
      {
        key: "T2.D1",
        title: "Ship?",
        options: [{ text: "Ship today", recommended: true, reason: "r" }],
      },
    ],
    [
      "a blocked plan task with no decision",
      { key: "T3", task: "T3", title: "Which store?", options: [] },
    ],
    [
      "an old plain-text hold",
      { key: "T4.D1", title: "Go?", options: ["Only"] },
    ],
  ];
  for (const [name, d] of cases)
    test(name, () => {
      const f = spec.decisionFormSpec(d).fields;
      const choice = f.find((x) => x.key === "choice");
      expect(choice).toMatchObject({ type: "choice", dropdown: true });
      // 2+ real options plus "None of these: use my own words below".
      expect(
        (choice?.choices ?? []).filter(([k]) => k !== "__custom").length,
      ).toBeGreaterThanOrEqual(2);
      expect(
        (choice?.choices ?? []).some(([, label]) =>
          String(label).includes("(recommended)"),
        ),
      ).toBe(true);
      expect(f.some((x) => x.key === "text" && x.type === "textarea")).toBe(
        true,
      );
    });

  test("a topped-up decision is marked filled, so its answer goes as words; a full one is untouched", () => {
    const filled = spec.filledDecision({
      key: "T1.D1",
      title: "Merge it?",
      options: [],
    });
    expect(filled.filled).toBe(true);
    expect(String(filled.why)).toContain("fixed options");
    const full = {
      key: "T1.D2",
      title: "A or B?",
      options: [
        { text: "A", recommended: true, reason: "a" },
        { text: "B", recommended: false, reason: "b" },
      ],
    };
    expect(spec.filledDecision(full)).toBe(full);
  });
});

describe("the page reads each option's own reason", () => {
  test("bearings `choices` give every option its reason, not only the first", async () => {
    const mod = (await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
      ).href
    )) as {
      decisionGroups: (
        b: unknown,
      ) => { holds: { details: { text: string; reason: string }[] }[] }[];
    };
    const choices = fallbackOptions("hold", "Merge it?");
    const [g] = mod.decisionGroups({
      decisions: [
        {
          spacedock: "s",
          path: "/s",
          holds: [
            {
              id: "T1.D1",
              prompt: "Merge it?",
              options: choices.map((c) => c.text),
              choices,
              reasons: choices[0]?.reason,
              state: "open",
            },
          ],
        },
      ],
    });
    expect(g?.holds[0]?.details.map((d) => d.reason)).toEqual(
      choices.map((c) => c.reason),
    );
  });
});

describe("a no-answer is never final (supervisor message 1)", () => {
  test("needsSuggestion: fewer than two, or only fallback options, still want a model", () => {
    expect(needsSuggestion([])).toBe(true);
    expect(needsSuggestion(["Only"])).toBe(true);
    expect(needsSuggestion(fallbackOptions("hold", "Go?"))).toBe(true);
    expect(
      needsSuggestion([
        { text: "A", recommended: true, reason: "a" },
        { text: "B", recommended: false, reason: "b" },
      ]),
    ).toBe(false);
  });

  test("the page asks again after a minute when no model answered, never while one ask is pending", async () => {
    const mod = (await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
      ).href
    )) as {
      suggestionWanted: (had: unknown, now?: number) => boolean;
      RETRY_MS: number;
    };
    const now = 1_000_000;
    const model = [{ text: "A", recommended: true, reason: "a" }];
    expect(mod.RETRY_MS).toBe(60_000);
    expect(mod.suggestionWanted(undefined, now)).toBe(true);
    expect(
      mod.suggestionWanted({ options: null, at: 0, pending: true }, now),
    ).toBe(false);
    expect(
      mod.suggestionWanted({ options: model, fallback: false, at: 0 }, now),
    ).toBe(false);
    expect(mod.suggestionWanted({ options: null, at: now - 30_000 }, now)).toBe(
      false,
    );
    expect(mod.suggestionWanted({ options: null, at: now - 60_000 }, now)).toBe(
      true,
    );
    expect(
      mod.suggestionWanted(
        { options: model, fallback: true, at: now - 61_000 },
        now,
      ),
    ).toBe(true);
  });
});
