import { describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

interface Opt {
  text: string;
  recommended: boolean;
  reason: string;
}
interface Mod {
  normalizeOptions: (raw: unknown[], fallbackReason?: string) => Opt[];
  optionLabel: (h: { options: unknown[] }, i: number) => string;
  optionReason: (opts: Opt[], index: number) => string;
  answerArgs: (
    g: { path: string },
    h: { id: string; options: unknown[] },
    a: { mode: string; index?: number; indexes?: number[]; words?: string },
  ) => string[] | null;
  saveDecision: (
    d: Record<string, unknown>,
    choice: string | string[],
    text: string,
  ) => Promise<string | null>;
  decisionFormSpec: (d: Record<string, unknown>) => {
    fields: {
      key: string;
      type: string;
      dropdown?: boolean;
      choices?: string[][];
      text?: string;
    }[];
  };
}
const p = { platform: process.platform as Platform };
const url = pathToFileURL(
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
).href;
const load = async () => {
  resetSharedStore();
  return (await import(url)) as Mod;
};

const objs: Opt[] = [
  { text: "sqlite", recommended: true, reason: "no server" },
  { text: "files", recommended: false, reason: "simple" },
  { text: "postgres", recommended: false, reason: "heavy" },
];

describe("decision options: dropdown, check boxes, own words", () => {
  test("normalizeOptions keeps objects and lifts plain strings (first recommended)", async () => {
    const m = await load();
    expect(m.normalizeOptions(objs)).toEqual(objs);
    expect(m.normalizeOptions(["a", "b"], "because")).toEqual([
      { text: "a", recommended: true, reason: "because" },
      { text: "b", recommended: false, reason: "" },
    ]);
  });

  test("the label marks every recommended option, objects and strings alike", async () => {
    const m = await load();
    expect(m.optionLabel({ options: objs }, 0)).toBe("sqlite (recommended)");
    expect(m.optionLabel({ options: objs }, 1)).toBe("files");
    expect(m.optionLabel({ options: ["x", "y"] }, 0)).toBe("x (recommended)");
    const two = [objs[0], { ...(objs[1] as Opt), recommended: true }];
    expect(m.optionLabel({ options: two }, 1)).toBe("files (recommended)");
  });

  test("the reason shown is the chosen option's", async () => {
    const m = await load();
    expect(m.optionReason(objs, 1)).toBe("simple");
    expect(m.optionReason(objs, 9)).toBe("");
  });

  test("single choice sends one --option; multi sends one per box, plus words", async () => {
    const m = await load();
    const g = { path: "/r" };
    const h = { id: "D1", options: objs };
    expect(m.answerArgs(g, h, { mode: "option", index: 1 })).toEqual([
      "answer",
      "D1",
      "--by",
      "fleet-admiral",
      "--root",
      "/r",
      "--option",
      "2",
    ]);
    expect(
      m.answerArgs(g, h, { mode: "option", indexes: [0, 2], words: "ok" }),
    ).toEqual([
      "answer",
      "D1",
      "--by",
      "fleet-admiral",
      "--root",
      "/r",
      "--option",
      "1",
      "--option",
      "3",
      "--words",
      "ok",
    ]);
    expect(m.answerArgs(g, h, { mode: "option", indexes: [] })).toBeNull();
    expect(m.answerArgs(g, h, { mode: "option", indexes: [5] })).toBeNull();
  });

  test("the form: a drop-down for single, check boxes for multi, own words always", async () => {
    const m = await load();
    const single = m.decisionFormSpec({
      title: "T",
      options: objs,
      multi: false,
    });
    expect(single.fields.find((f) => f.key === "choice")).toMatchObject({
      type: "choice",
      dropdown: true,
    });
    expect(single.fields.some((f) => f.key === "text")).toBe(true);
    expect(JSON.stringify(single)).toContain("sqlite  (recommended)");
    expect(JSON.stringify(single)).toContain("no server");

    const multi = m.decisionFormSpec({
      title: "T",
      options: objs,
      multi: true,
    });
    expect(multi.fields.find((f) => f.key === "choice")).toMatchObject({
      type: "multi",
    });
    expect(multi.fields.some((f) => f.key === "text")).toBe(true);

    // P8.SS1.SH1.T52: no options on record still gives a drop-down (the fixed fallback) and the text box.
    const none = m.decisionFormSpec({ title: "T", options: [] });
    expect(none.fields.find((f) => f.key === "choice")).toMatchObject({
      type: "choice",
      dropdown: true,
    });
    expect(
      (none.fields.find((f) => f.key === "choice") as { choices: string[][] })
        .choices.length,
    ).toBeGreaterThanOrEqual(3);
    expect(none.fields.some((f) => f.key === "text")).toBe(true);
  });
});
