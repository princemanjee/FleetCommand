// Task P30.SS2.SH2.T1: a text box of Agents > Limits and of a machine's Settings outlives the view that made it. Herdr releases it
// when the look is switched, and drawing it then broke the whole page off (a red bar). It is made again, with what was typed.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resetSharedStore, setRecordElements } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const kit: Mod = await import("gpui-base" as string);
const M = await load("limitsmodel.js");
const limits = await load("limitsview.js");
const S = (globalThis as Mod).__fvLimits;

/** A box as Herdr's: once released, every use of it throws. */
class Field {
  text: string;
  gone = false;
  heard: (() => void)[] = [];
  constructor(o: { value?: string }) {
    this.text = o.value ?? "";
  }
  check() {
    if (this.gone) throw new Error("this input state has been released");
  }
  value() {
    this.check();
    return this.text;
  }
  set_value(v: string) {
    this.check();
    this.text = v;
  }
  on(what: string, fn: () => void) {
    if (what === "change") this.heard.push(fn);
  }
  type(v: string) {
    this.text = v;
    for (const fn of this.heard) fn();
  }
}
const had = { state: kit.InputState.new, input: kit.Input.new };
const kept = { ...S };
const SHOW = {
  file: "/demo/.fleet/ops.toml",
  start: true,
  classes: ["claude-code"],
  caps: { "claude-code": 15 },
  model_caps: {},
  machines: [{ name: "mac", min_cloud: 5, min_local: 3, local_allowed: true }],
  overrides: [],
};
const theme = { accent: "#3366cc", accent_foreground: "#ffffff" };

let jobs: Promise<unknown>[] = [];
const cx = {
  notify: () => {},
  spawn: (fn: (c: unknown) => Promise<unknown>) => jobs.push(fn(cx)),
  timer: { after: () => {}, every: () => ({ cancel: () => {} }) },
};
const settle = async () => {
  await Promise.all(jobs);
  jobs = [];
};
const boxes = (): [string, Field][] =>
  Object.entries(S.inputs as Record<string, Field | null>).flatMap(([k, f]) =>
    f ? [[k, f]] : [],
  );

describe("a text box Herdr released", () => {
  beforeEach(() => {
    resetSharedStore();
    setRecordElements(true);
    jobs = [];
    kit.InputState.new = (o: { value?: string }) => new Field(o);
    kit.Input.new = (f: Field) => {
      f.check();
      return had.input(f);
    };
    for (const k of Object.keys(S.typed ?? {})) delete S.typed[k];
    Object.assign(S, {
      show: M.showOf(SHOW),
      run: null,
      err: "",
      at: Date.now(),
      busy: false,
      inputs: {},
      seed: {},
      machine: {},
    });
  });
  afterAll(() => {
    kit.InputState.new = had.state;
    kit.Input.new = had.input;
    setRecordElements(false);
    for (const k of Object.keys(S.typed ?? {})) delete S.typed[k];
    Object.assign(S, kept, { inputs: {}, seed: {}, machine: {} });
  });

  const pages: [string, () => unknown, string, string][] = [
    [
      "Agents > Limits",
      () => limits.limitsView({}, theme, cx),
      "ov:why",
      "a busy week",
    ],
    [
      "a machine's Settings",
      () => limits.machineLimitsCard(theme, "mac", cx),
      "m:mac:maxCloud",
      "7",
    ],
  ];
  for (const [name, draw, key, words] of pages)
    it(`${name} is drawn without it, and it comes back with what was typed`, async () => {
      draw();
      await settle();
      draw(); // the boxes are there, with the charter's values
      const before = Object.fromEntries(boxes().map(([k, f]) => [k, f.text]));
      expect(boxes().length).toBeGreaterThan(2);
      S.inputs[key].type(words);
      for (const [, f] of boxes()) f.gone = true; // the look is switched
      expect(draw).not.toThrow();
      await settle();
      expect(draw).not.toThrow();
      expect(S.inputs[key].value()).toBe(words);
      for (const [k, f] of boxes())
        if (k !== key) expect([k, f.value()]).toEqual([k, String(before[k])]);
    });
});
