// P35.SS4.SH1.T1: the New project form, driven through the real Form class with a stand-in fleetctl: what it draws, what
// it says before Submit, and the one `project new` call it makes.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import {
  keepModState,
  notifyCalls,
  setExecHandler,
  setReadTextFileHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const base: Any = await import(["gpui", "base"].join("-"));
const form: Any = await import(mod("form.js"));
const own: Any = await import(mod("projectnewform.js"));

const cx: Any = {
  notify: () => {},
  spawn: () => {},
  focus_handle: () => ({}),
  timer: { after: () => {}, every: () => ({ cancel() {} }) },
};

const made = base.InputState.new;
const madeArea = base.TextareaState.new;
const restore = keepModState();

let calls: string[][] = [];
let root: string | null = "/nowhere/projects";
let answer: () => Promise<Any> | Any = () => ({ code: 0, stdout: "" });

// The mock's input boxes hold nothing: these keep their text and say when it changed, as the window's do.
const box = (o: Any = {}) => {
  let value = String(o.value ?? "");
  // Every listener, as the window keeps them (a draft listens for changes too).
  const on: Record<string, Any[]> = {};
  return {
    value: () => value,
    set_value: (x: string) => {
      value = x;
      for (const f of on.change ?? []) f(null, cx);
    },
    on: (name: string, f: Any) => {
      on[name] = [...(on[name] ?? []), f];
    },
    focus: () => {},
    set_masked: () => {},
  };
};

beforeAll(() => {
  base.InputState.new = box;
  base.TextareaState.new = box;
  setRecordElements(true);
});
beforeEach(() => {
  calls = [];
  root = "/nowhere/projects";
  answer = () => ({ code: 0, stdout: "" });
  notifyCalls.length = 0;
  // `hc file read`, as the mock passes it on: nothing there, or herdr-core's words for a folder.
  setReadTextFileHandler(async (path) => {
    if (path.endsWith("/leftover"))
      throw new Error(`${path} is not a regular file`);
    return null;
  });
  setExecHandler((_program: string, args: string[] = []) => {
    calls.push(args);
    if (args.includes("root"))
      return { code: 0, stdout: JSON.stringify({ root }), stderr: "" };
    if (args.includes("new")) return answer();
    return { code: 0, stdout: "{}", stderr: "" };
  });
});
afterAll(() => {
  base.InputState.new = made;
  base.TextareaState.new = madeArea;
  setRecordElements(false);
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
const press = (f: Any, id: RegExp, i = 0) =>
  arg(
    all(f.render()).filter((e) => id.test(String(arg(e, "id") ?? "")))[i],
    "on_click",
  )({ stop_propagation() {} }, { ...cx });
const tick = () => Bun.sleep(20);

function open() {
  const f = new form.Form();
  f.p = { kind: "project-new" };
  f.values = {};
  f.inputs = {};
  f.data = {
    projects: [{ name: "Widgets", fleet: "local" }],
    machines: [],
    secrets: [],
    fleets: [
      { name: "local", label: "This computer" },
      { name: "pc", label: "PC" },
    ],
  };
  f.error = "";
  f.build(cx);
  return f;
}

function fill(f: Any, name = "demo") {
  f.inputs.name.set_value(name);
  f.inputs.desc.set_value("a demo");
  press(f, /-add$/);
  press(f, /-add$/);
  const row = (i: number, key: string) => f.rows.features[i].inputs[key];
  row(0, "title").set_value("Sign in");
  row(0, "note").set_value("by email");
  row(1, "title").set_value("Removed");
  row(2, "title").set_value("Search");
  press(f, /^mp-f-rows-features-\d+-x$/, 1);
}

const newCalls = () => calls.filter((a) => a.includes("new"));

describe("the New project form", () => {
  it("draws the fields of spec 4.2, the box ticked", () => {
    const f = open();
    const drawn = words(f);
    for (const w of [
      "New project",
      "Name",
      "Description",
      "Machine",
      "This computer",
      "Features",
      "Add feature",
      "Also make a private GitHub repository",
      "Create project",
    ])
      expect(drawn).toContain(w);
    expect(f.values.fleet).toBe("local");
    expect(f.values.github).toBe(true);
  });

  it("says before Submit that a project of the name exists, whatever its case", async () => {
    const f = open();
    f.inputs.name.set_value("widgets");
    expect(words(f)).toContain("A project named widgets exists.");
    await tick();
    expect(await f.save()).toBe("A project named widgets exists.");
    expect(newCalls()).toHaveLength(0);
  });

  it("says before Submit that a folder of the name is there already", async () => {
    const f = open();
    f.inputs.name.set_value("leftover");
    words(f);
    await tick();
    words(f);
    await tick();
    expect(words(f)).toContain(
      "A folder named leftover is there already in /nowhere/projects.",
    );
  });

  it("says why a name is no folder name, and when no projects folder is set", async () => {
    const f = open();
    f.inputs.name.set_value("my project");
    expect(words(f).join("\n")).toContain("Use only letters, digits");
    root = null;
    const bare = open();
    words(bare);
    await tick();
    expect(words(bare).join("\n")).toContain("no projects folder set");
  });

  it("calls project new with the features left, then shows the Projects page", async () => {
    const f = open();
    fill(f);
    expect(await f.save()).toBeNull();
    expect(newCalls()).toEqual([
      [
        "project",
        "new",
        "--name",
        "demo",
        "--desc",
        "a demo",
        "--feature",
        "Sign in: by email",
        "--feature",
        "Search",
      ],
    ]);
  });

  it("unticked passes --no-github, and another machine is asked through its fleet", async () => {
    const f = open();
    fill(f, "other");
    press(f, /^mp-f-sw-github$/);
    press(f, /^mp-ch-fleet-pc$/);
    expect(await f.save()).toBeNull();
    const [call] = newCalls();
    expect(call?.slice(0, 4)).toEqual(["--fleet", "pc", "project", "new"]);
    expect(call).toContain("--no-github");
  });

  it("keeps the dialog on a refusal, and not when a step stopped", async () => {
    answer = () => ({ code: 1, stdout: "", stderr: "a folder is there" });
    const f = open();
    fill(f);
    expect(await f.save()).toContain("a folder is there");
    answer = () => ({
      code: 1,
      stdout: "",
      stderr: "the github step stopped: no network",
    });
    expect(await f.save()).toBeNull();
    expect(JSON.stringify(notifyCalls)).toContain("no network");
  });

  it("closes on a run that takes long and tells when it ends", async () => {
    let end: (v: Any) => void = () => {};
    answer = () =>
      new Promise((resolve) => {
        end = resolve;
      });
    const f = open();
    fill(f, "slow");
    expect(await f.save()).toBeNull();
    expect(JSON.stringify(notifyCalls)).not.toContain("Project slow made");
    end({ code: 0, stdout: "", stderr: "" });
    await tick();
    expect(JSON.stringify(notifyCalls)).toContain("Project slow made");
  }, 20_000);

  it("the arguments leave the machine to the fleet the call goes to", () => {
    expect(
      own.newProjectArgs({ name: " a ", desc: "d", features: [] }),
    ).toEqual(["project", "new", "--name", "a", "--desc", "d"]);
  });
});
