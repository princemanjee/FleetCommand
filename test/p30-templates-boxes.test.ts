// Plan task P30.SS2.SH4.T16: Agents > Templates. A change of look releases the text boxes. The boxes made anew are
// filled from the draft before anything reads them, and a box that was never filled is never taken as a change.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  resetSharedStore,
  setExecHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );

// A text box as the window has it: it holds its text, and once its view closes every use of it throws.
type Box = {
  value: () => string;
  set_value: (v: string) => void;
  set_soft_wrap: () => void;
  set_auto_grow: () => void;
  release: () => void;
};
let made: Box[] = [];
function box(initial = ""): Box {
  let text = initial;
  let gone = false;
  const live = () => {
    if (gone) throw new Error("this input state has been released");
  };
  const b = {
    value: () => {
      live();
      return text;
    },
    set_value: (v: string) => {
      live();
      text = v;
    },
    set_soft_wrap: () => {},
    set_auto_grow: () => {},
    release: () => {
      gone = true;
    },
  };
  made.push(b);
  return b;
}

let V: Mod;
let lib: Mod;
let kept: Array<[Mod, Mod]> = [];
beforeAll(async () => {
  lib = await load("lib.js");
  V = await load("templatesview.js");
  const base: Mod = await import("gpui-base" as string);
  kept = [base.InputState, base.TextareaState].map((s) => [s, s.new]);
  base.InputState.new = () => box();
  base.TextareaState.new = (o: { value?: string }) => box(o?.value);
});
afterAll(() => {
  for (const [s, n] of kept) s.new = n;
});

// biome-ignore lint/suspicious/noExplicitAny: shared state of the mod
const S = () => (globalThis as any).__fvTemplates;
let calls: string[][] = [];
const show = {
  slug: "admiral",
  title: "Admiral",
  source: "built-in",
  path: "agents/templates/admiral.toml",
  fields: {
    role: "commands",
    class: "claude-code",
    model: "opus",
    effort: "high",
    done: { steps: "all is well" },
  },
  check: { ok: true, problems: [] },
  skills: [],
  load: {},
};
const TEXTS = { role: "commands", model: "opus", done: "all is well" };

beforeEach(() => {
  resetSharedStore();
  lib.clearSpacedockCache();
  made = [];
  calls = [];
  setExecHandler(async (_command, args = []) => {
    const words = args.map(String);
    calls.push(words);
    const text = words.join(" ");
    const out = text.includes("spacedock ls")
      ? JSON.stringify([{ name: "Proj", path: "/work/proj" }])
      : text.includes("template list")
        ? JSON.stringify({ templates: [{ slug: "admiral" }] })
        : text.includes("template show")
          ? JSON.stringify(show)
          : text.includes("template set")
            ? "Template admiral updated in /work/proj"
            : "[]";
    return { code: 0, stdout: out, stderr: "" };
  });
  Object.assign(S(), {
    slug: null,
    root: "",
    rows: [],
    listAt: 0,
    busy: false,
    sel: null,
    show: null,
    showBusy: false,
    draft: null,
    orig: null,
    scope: "project",
    saving: false,
    result: null,
    refusal: null,
    inputs: {},
    filled: {},
    first: null,
  });
  sharedStore.set("mp.view", { kind: "templates", slug: "local:Proj" });
});

const open = () => V.loadTemplates({ force: true });
const changeOfLook = () => {
  for (const b of made) b.release();
};
const texts = () =>
  Object.fromEntries(Object.keys(TEXTS).map((k) => [k, S().inputs[k].value()]));
const draftTexts = () => {
  const { role, model, done } = S().draft;
  return { role, model, done };
};
const sets = () => calls.filter((c) => c.join(" ").includes("template set"));
// One drawing of the page, and what it asked to run afterwards.
const draw = async () => {
  const later: Array<Promise<unknown>> = [];
  const cx = {
    notify() {},
    spawn: (fn: (c: unknown) => Promise<unknown>) => {
      later.push(fn(cx));
    },
  };
  const t = new Proxy({}, { get: () => "#000000" });
  V.templatesView(null, t, cx);
  await Promise.all(later);
};

describe("the text boxes after a change of look", () => {
  it("show the template's texts again, and nothing is changed", async () => {
    await open();
    expect(texts()).toEqual(TEXTS);
    changeOfLook();
    await open();
    expect(texts()).toEqual(TEXTS);
    await V.saveTemplate();
    expect(draftTexts()).toEqual(TEXTS);
    expect(sets()).toEqual([]);
  });

  it("are made again by the next drawing, when the list is not due", async () => {
    await open();
    changeOfLook();
    await draw();
    expect(texts()).toEqual(TEXTS);
    expect(draftTexts()).toEqual(TEXTS);
  });

  it("are not read while they are gone or not yet filled", async () => {
    await open();
    changeOfLook();
    await V.saveTemplate();
    S().inputs = { role: box(), model: box(), done: box() };
    await V.saveTemplate();
    expect(draftTexts()).toEqual(TEXTS);
    expect(sets()).toEqual([]);
  });

  it("keep an unsaved edit, and save only what was changed", async () => {
    await open();
    S().inputs.role.set_value("leads");
    await draw();
    changeOfLook();
    await open();
    expect(texts()).toEqual({ ...TEXTS, role: "leads" });
    await V.saveTemplate();
    const sent = sets()[0]?.join(" ") ?? "";
    expect(sent).toContain("--role leads");
    expect(sent).not.toContain("--model");
    expect(sent).not.toContain("--done");
  });
});
