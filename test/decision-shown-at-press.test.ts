// A decision shows as decided at the press of "Record decision" (task P30.SS2.SH4.T4). It came after the words were kept,
// which starts a program: up to 1.1 s after the press on a quiet machine. An answer that is not kept, not recorded, or whose
// dialog is closed before the save has it, is taken back.
import { beforeEach, describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, setExecHandler } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Any = any;
const p = { platform: process.platform as Platform };
const mod = async (f: string): Promise<Any> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );
const decisions = await mod("decisions.js");
const { Form } = await mod("form.js");
const G = (globalThis as Any).__fvDec3;

const ID = "P1.SS1.SH1.T1.D1";
const d = {
  id: ID,
  fleet: "local",
  spacedock: "Harbour",
  path: "/work/harbour",
  title: "Which colour?",
  options: [
    { text: "Red", recommended: true, reason: "Seen from afar." },
    { text: "Green", reason: "Kind to the eye." },
  ],
};
const shown = () => [...G.done.values()].map((e: Any) => e.answer.text);
let answerFails = false;

beforeEach(() => {
  resetSharedStore();
  answerFails = false;
  Object.assign(G, { raw: [], sug: {}, done: new Map(), at: 0 });
  delete G.shownMs;
  setExecHandler(async (_c, args = []) => {
    if (args.includes("answer") && answerFails)
      return { code: 1, stdout: "", stderr: "fleetctl answer: no such folder" };
    return { code: 0, stdout: args.includes("list") ? "[]" : "{}", stderr: "" };
  });
});

describe("showDecided", () => {
  test("shows the answer at once, before anything was run", () => {
    decisions.showDecided(d, "Red", "");
    expect(shown()).toEqual(["Red"]);
  });

  test("what it returns takes it back, and never the mark of a save that began", async () => {
    decisions.showDecided(d, "Red", "")();
    expect(shown()).toEqual([]);
    const back = decisions.showDecided(d, "Red", "");
    expect(await decisions.saveDecision(d, "Red", "")).toBeNull();
    back();
    expect(shown()).toEqual(["Red"]);
  });

  test("an answer fleetctl refuses is open again", async () => {
    answerFails = true;
    decisions.showDecided(d, "Red", "");
    expect(await decisions.saveDecision(d, "Red", "")).toContain("no such");
    expect(shown()).toEqual([]);
  });

  test("a press whose save never begins is taken back by itself", async () => {
    G.shownMs = 20;
    decisions.showDecided(d, "Red", "");
    expect(shown()).toEqual(["Red"]);
    await Bun.sleep(80);
    expect(shown()).toEqual([]);
  });

  test("nothing chosen and nothing written shows nothing", () => {
    decisions.showDecided(d, "__custom", " ");
    expect(shown()).toEqual([]);
  });
});

describe("the dialog", () => {
  const press = (keep: () => Promise<string>) => {
    const work: Promise<unknown>[] = [];
    const cx = {
      notify() {},
      spawn(f: (cx: Any) => Promise<unknown>) {
        work.push(f(cx));
      },
    };
    const form = Object.create(Form.prototype) as Any;
    Object.assign(form, {
      p: { kind: "decision", decision: d },
      spec: { fields: [] },
      values: { choice: "Red", text: "" },
      busy: false,
      error: "",
      decisionPick: () => "Red",
      keepWords: keep,
      clearDrafts() {},
    });
    form.submit(cx);
    return { form, work };
  };

  test("the page says decided while the words are still being kept", async () => {
    press(() => new Promise(() => {}));
    await Bun.sleep(10);
    expect(shown()).toEqual(["Red"]);
  });

  test("words that could not be kept: open again, and the dialog says so", async () => {
    const { form, work } = press(async () => {
      throw new Error("disk full");
    });
    await Promise.all(work);
    await Bun.sleep(10);
    expect(shown()).toEqual([]);
    expect(form.error).toContain("disk full");
  });

  test("closed before the words were kept: open again", async () => {
    const { form } = press(() => new Promise(() => {}));
    await Bun.sleep(10);
    form.close();
    await Bun.sleep(10);
    expect(shown()).toEqual([]);
  });
});
