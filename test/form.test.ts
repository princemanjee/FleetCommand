// P34.SS6.SH1.T1: a form declared outside form.js, and its rows field (a list that grows by Add, a cross on each row),
// driven through the real Form class: the buttons are found in what it draws and pressed.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  keepModState,
  openOverlayCalls,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const base: Any = await import(["gpui", "base"].join("-"));
const form: Any = await import(mod("form.js"));

const cx: Any = {
  notify: () => {},
  spawn: () => {},
  focus_handle: () => ({}),
  timer: { after: () => {}, every: () => ({ cancel() {} }) },
};

// The mock's input box holds nothing: here one keeps its text and says when it changed, as the window's does.
const made = base.InputState.new;
const restore = keepModState();

const saved: Any[] = [];
const sample = {
  tall: true,
  spec: () => ({
    title: "Sample",
    submit: "Make",
    fields: [
      {
        key: "features",
        label: "Features",
        type: "rows",
        add: "Add feature",
        columns: [
          { key: "title", ph: "Title" },
          { key: "note", ph: "Note", optional: true },
        ],
      },
    ],
  }),
  save: (f: Any) => {
    saved.push(f.values.features);
    return null;
  },
};

beforeAll(() => {
  base.InputState.new = (o: Any = {}) => {
    let value = String(o.value ?? "");
    const on: Record<string, Any> = {};
    return {
      value: () => value,
      set_value: (x: string) => {
        value = x;
        on.change?.(null, cx);
      },
      on: (name: string, f: Any) => {
        on[name] = f;
      },
      focus: () => {},
      set_masked: () => {},
    };
  };
  setRecordElements(true);
  form.declareForm("sample-rows", sample);
});
afterAll(() => {
  base.InputState.new = made;
  setRecordElements(false);
  globalThis.__fvForms?.delete("sample-rows");
  restore();
});

declare global {
  var __fvForms: Map<string, unknown> | undefined;
}

const ops = (el: Any): [string, Any[]][] => el?.__ops ?? [];
const arg = (el: Any, name: string) =>
  ops(el).find(([n]) => n === name)?.[1]?.[0];
const kids = (el: Any): Any[] =>
  ops(el).flatMap(([n, a]) =>
    n === "child" ? [a[0]] : n === "children" ? a[0] : [],
  );
const all = (el: Any): Any[] => [el, ...kids(el).flatMap(all)];
const byId = (el: Any, id: RegExp) =>
  all(el).filter((e) => id.test(String(arg(e, "id") ?? "")));
const click = (el: Any) =>
  arg(el, "on_click")({ stop_propagation() {} }, { ...cx });

function open() {
  const f = new form.Form();
  f.p = { kind: "sample-rows" };
  f.values = {};
  f.inputs = {};
  f.data = { projects: [], machines: [], secrets: [] };
  f.error = "";
  f.build(cx);
  return f;
}
const rows = (f: Any) => byId(f.render(), /^mp-f-rows-features-\d+$/);
const press = (f: Any, id: RegExp, i = 0) => click(byId(f.render(), id)[i]);
const type = (f: Any, row: number, key: string, text: string) =>
  f.rows.features[row].inputs[key].set_value(text);

describe("a declared form with a rows field", () => {
  it("starts with one empty row; Add puts a row and the cross removes that one", () => {
    const f = open();
    expect(f.spec.title).toBe("Sample");
    expect(rows(f)).toHaveLength(1);
    press(f, /-add$/);
    press(f, /-add$/);
    expect(rows(f)).toHaveLength(3);
    type(f, 0, "title", "one");
    type(f, 1, "title", "two");
    type(f, 2, "title", " three ");
    type(f, 2, "note", "last");
    press(f, /^mp-f-rows-features-\d+-x$/, 1);
    expect(rows(f)).toHaveLength(2);
    expect(f.values.features).toEqual([
      { title: "one", note: "" },
      { title: "three", note: "last" },
    ]);
  });

  it("leaves empty rows out, and asks for a filled row and for each row's title", () => {
    const f = open();
    press(f, /-add$/);
    expect(f.values.features).toEqual([]);
    expect(f.missing()?.label).toBe("Features");
    type(f, 1, "note", "a note alone");
    expect(f.missing()?.label).toBe("Features");
    type(f, 1, "title", "a title");
    expect(f.missing()).toBeUndefined();
    expect(f.values.features).toHaveLength(1);
  });

  it("saves through the declaration, and its words are kept as lines", async () => {
    const f = open();
    type(f, 0, "title", "Map");
    type(f, 0, "note", "first");
    expect(await f.save()).toBeNull();
    expect(saved.at(-1)).toEqual([{ title: "Map", note: "first" }]);
  });

  it("opens in a tall dialog", () => {
    form.openForm("sample-rows", { tour: true });
    expect(openOverlayCalls.at(-1)).toMatchObject({
      height: 0.88,
      width: 480,
      props: { role: "form", kind: "sample-rows" },
    });
  });
});
