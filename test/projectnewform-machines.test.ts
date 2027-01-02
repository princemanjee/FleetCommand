// P34.SS7.SH1.T2: the New project form offers every connected machine by its name, and says a missing projects folder in
// its own words with Create project greyed. Two machines in the live values, as a window with the live store has them.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  keepModState,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const base: Any = await import(["gpui", "base"].join("-"));
const form: Any = await import(mod("form.js"));
const lib: Any = await import(mod("lib.js"));
await import(mod("projectnewform.js"));

const cx: Any = {
  notify: () => {},
  spawn: () => {},
  focus_handle: () => ({}),
  timer: { after: () => {}, every: () => ({ cancel() {} }) },
};

const made = base.InputState.new;
const madeArea = base.TextareaState.new;
const restore = keepModState();

let root: string | null = "/nowhere/projects";

const box = () => ({
  value: () => "",
  set_value: () => {},
  on: () => {},
  focus: () => {},
  set_masked: () => {},
});

beforeAll(() => {
  base.InputState.new = box;
  base.TextareaState.new = box;
  setRecordElements(true);
  lib.setLiveWho({ here: "mac" });
  lib.liveValues().set("fleet", "mac._.machine", { reachable: true });
  lib.liveValues().set("fleet", "pc._.machine", { reachable: true });
  lib.setLiveState({ phase: "live" });
  setExecHandler(async (_program: string, args: string[] = []) => ({
    code: 0,
    // `root` is this machine's; the other one always has a folder.
    stdout: args.includes("root")
      ? JSON.stringify({
          root: args.includes("pc") ? "/elsewhere/projects" : root,
        })
      : "{}",
    stderr: "",
  }));
});
afterAll(() => {
  base.InputState.new = made;
  base.TextareaState.new = madeArea;
  setRecordElements(false);
  lib.liveValues().buckets.clear();
  lib.setLiveWho({ here: null });
  lib.setLiveState({ phase: null });
  restore();
});

const ops = (el: Any): [string, Any[]][] => el?.__ops ?? [];
const arg = (el: Any, name: string) =>
  ops(el).find(([n]) => n === name)?.[1]?.[0];
const kids = (el: Any): Any[] =>
  ops(el).flatMap(([n, a]) =>
    n === "child" ? [a[0]] : n === "children" ? a[0] : [],
  );
const all = (el: Any): Any[] => [el, ...kids(el).flatMap(all)];
const words = (f: Any) =>
  all(f.render()).filter((e) => typeof e === "string") as string[];
const byId = (f: Any, id: string) =>
  all(f.render()).find((e) => arg(e, "id") === id);

// The button as drawn: off, it says so with its cursor and takes no click.
function greyed(f: Any): boolean {
  const button = byId(f, "mp-f-ok");
  const off = ops(button).some(([n]) => n === "cursor_not_allowed");
  expect(Boolean(arg(button, "on_click"))).toBe(!off);
  return off;
}

// The data as the window's dialog has it with the live store: the fleet-wide answer lists no machine but this one.
function open() {
  const f = new form.Form();
  f.p = { kind: "project-new" };
  f.values = {};
  f.inputs = {};
  f.data = {
    projects: [],
    machines: [],
    secrets: [],
    fleets: [{ name: "local", label: "This fleet" }],
  };
  f.error = "";
  f.build(cx);
  return f;
}

describe("the New project form", () => {
  it("offers every connected machine by its name", () => {
    const f = open();
    const drawn = words(f);
    expect(drawn).toContain("mac");
    expect(drawn).toContain("pc");
    expect(drawn).not.toContain("This fleet");
    expect(byId(f, "mp-ch-fleet-local")).toBeDefined();
    expect(byId(f, "mp-ch-fleet-pc")).toBeDefined();
  });

  it("says a missing projects folder as the folder's fault, and greys Create project", async () => {
    root = null;
    const f = open();
    words(f);
    await Bun.sleep(20);
    expect(greyed(f)).toBe(true);
    const drawn = words(f);
    expect(drawn).toContain("No projects folder");
    expect(drawn.join("\n")).toContain("no projects folder set");
    expect(drawn).not.toContain("This name cannot be used");

    // The other machine has a folder: chosen, the button comes back.
    const chip = byId(f, "mp-ch-fleet-pc");
    arg(chip, "on_click")({}, cx);
    words(f);
    await Bun.sleep(20);
    expect(greyed(f)).toBe(false);
    expect(words(f)).not.toContain("No projects folder");
  });
});
