// Task P30.SS2.SH2.T1: a text box of Agents > Limits and of a machine's Settings outlives the view that made it. Herdr releases it
// when the look is switched, and drawing it then broke the whole page off (a red bar). It is made again, with what was typed.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  resetSharedStore,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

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

  // Task P31.SS1.SH1.T25: the middle pane takes the keyboard on every press that reaches it (workspace.js, mp-view), so a
  // press in a box must end at the box.
  for (const [name, draw] of pages)
    it(`${name}: a press in any of its boxes keeps the keyboard there`, async () => {
      const drawn = new Map<Field, unknown>();
      kit.Input.new = (f: Field) => {
        const el = had.input(f);
        drawn.set(f, el);
        return el;
      };
      draw();
      await settle();
      const page = draw();
      expect(drawn.size).toBeGreaterThan(2);
      for (const [f, el] of drawn) {
        const key = boxes().find(([, x]) => x === f)?.[0];
        const way = wayTo(page, el);
        expect([key, way.length > 1]).toEqual([key, true]);
        let stopped = false;
        const at = {
          ...cx,
          stop_propagation: () => {
            stopped = true;
          },
        };
        for (const x of way.reverse())
          for (const [op, a] of opsOf(x))
            if (op === "on_mouse_down" && a[0] === "left" && !stopped)
              (a[1] as (e: unknown, c: unknown) => void)({}, at);
        expect([key, stopped]).toEqual([key, true]);
      }
    });

  for (const [name, draw, key, other] of [
    [
      "Agents > Limits",
      () => limits.limitsView({}, theme, cx),
      "cap:claude-code",
      { caps: { "claude-code": 30 } },
    ],
    [
      "a machine's Settings",
      () => limits.machineLimitsCard(theme, "mac", cx),
      "m:mac:minCloud",
      { machines: [{ ...SHOW.machines[0], min_cloud: 30 }] },
    ],
  ] as [string, () => unknown, string, object][])
    it(`${name}: what is typed outlives a new reading, and a box nobody typed in follows it`, async () => {
      draw();
      await settle();
      draw();
      const box = S.inputs[key] as Field;
      let sets = 0;
      const set = box.set_value.bind(box);
      box.set_value = (v: string) => {
        sets++;
        set(v);
      };
      box.type("12");
      draw();
      S.show = M.showOf(SHOW);
      draw();
      expect(box.value()).toBe("12");
      expect(sets).toBe(0); // setting the text again would move the caret
      S.show = M.showOf({ ...SHOW, ...other });
      draw();
      draw();
      expect(box.value()).toBe("12");
      box.type("30");
      S.show = M.showOf(SHOW);
      draw();
      expect(box.value()).not.toBe("30");
    });

  it("a press on Set is finished after the press's own context is dead, as Herdr's is after a wait", async () => {
    sharedStore.set("mp.demo", true); // a change is taken without fleetctl; the sample charter says 15
    const draw = () => limits.limitsView({}, theme, cx);
    draw();
    await settle();
    const press = find(draw(), "mp-lim-set-claude-code", "on_click");
    S.inputs["cap:claude-code"].type("015");
    let live = true;
    const pressed = {
      ...cx,
      notify: () => {
        if (!live) throw new Error("stale context");
      },
    };
    press({}, pressed);
    live = false;
    await settle();
    expect(S.inputs["cap:claude-code"].value()).toBe("15");
    const said = () => JSON.stringify(textsOf(draw()));
    expect(said()).toContain("Saved: claude-code is 15.");
    S.show = M.showOf({ ...SHOW, caps: { "claude-code": 30 } });
    expect(said()).not.toContain("Saved: claude-code");
  });

  it("a model with no limit says so and has its box; one with a limit can have it taken away (P31.SS1.SH1.T26)", async () => {
    sharedStore.set("mp.demo", true);
    S.show = M.showOf({ ...SHOW, model_caps: { "claude-code.opus": 5 } });
    const draw = () => limits.limitsView({}, theme, cx);
    draw();
    await settle();
    const row = (k: string) =>
      textsOf(byId(draw(), `mp-lim-cap-claude-code_${k}`));
    expect(row("haiku")).toEqual(["haiku", "no limit", "Set"]);
    expect(row("opus")).toEqual(["opus", "reading… of 5", "No limit", "Set"]);
    expect(S.inputs["cap:claude-code.haiku"].value()).toBe("");
    find(draw(), "mp-lim-set-none-claude-code_opus", "on_click")({}, cx);
    await settle();
    expect(S.result["cap:claude-code.opus"]).toBe(
      "Saved: claude-code.opus has no limit. fleetctl director show now says the same.",
    );
    expect(S.inputs["cap:claude-code.opus"].value()).toBe("");
  });

  it('"Saved" goes when the value is changed another way', async () => {
    const said = () =>
      JSON.stringify(textsOf(limits.limitsView({}, theme, cx)));
    const line = "Saved: claude-code is 60.";
    S.result = { "cap:claude-code": line };
    S.saved = { "cap:claude-code": { n: 60, seen: false } };
    expect(said()).toContain(line); // not read again yet
    S.show = M.showOf({ ...SHOW, caps: { "claude-code": 60 } });
    expect(said()).toContain(line);
    S.show = M.showOf({ ...SHOW, caps: { "claude-code": 30 } });
    expect(said()).not.toContain(line);
  });
});

type Op = [string, unknown[]];
const opsOf = (el: unknown): Op[] =>
  ((el as { __ops?: Op[] } | null)?.__ops ?? []) as Op[];
const kidsOf = (el: unknown): unknown[] =>
  opsOf(el).flatMap(([op, a]) =>
    op === "child" || op === "children" ? [a[0]].flat(2) : [],
  );
/** The elements from the page down to `to`, both included; empty when it is not on the page. */
function wayTo(from: unknown, to: unknown): unknown[] {
  if (from === to) return [from];
  for (const k of kidsOf(from)) {
    const way = wayTo(k, to);
    if (way.length > 0) return [from, ...way];
  }
  return [];
}
/** The handler `op` of the element with this id. */
function find(
  el: unknown,
  id: string,
  op: string,
): (e: unknown, c: unknown) => void {
  const f = opsOf(byId(el, id))
    .find(([o]) => o === op)?.[1]
    .at(-1);
  if (typeof f !== "function") throw new Error(`no ${op} on ${id}`);
  return f as (e: unknown, c: unknown) => void;
}
const byId = (el: unknown, id: string): unknown =>
  opsOf(el).some(([o, a]) => o === "id" && a[0] === id)
    ? el
    : kidsOf(el)
        .map((k) => byId(k, id))
        .find(Boolean);
const textsOf = (el: unknown): string[] =>
  typeof el === "string" ? [el] : kidsOf(el).flatMap(textsOf);
