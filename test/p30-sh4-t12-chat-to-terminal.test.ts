// Task P30.SS2.SH4.T12: on 27 Dec the owner had an agent's terminal open and typed a yes for it; the chat box knew only the
// First Mate and the Orchestrator, and the Orchestrator got it. The box offers the agent whose terminal is on show, names it
// before the line goes, and types the line into that terminal alone. Also here: the First Mate's Plan row, the board card's
// "after" text, and the Earlier and Later buttons of the machine limits. All data is made up.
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
import { type Drawn, walk } from "../src/screen-check-host.ts";
import {
  keepModState,
  resetHcHandler,
  setAgentsList,
  setExecHandler,
  setHcHandler,
  setPanesList,
  setRecordElements,
  setSpacesList,
  setTerminalsList,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );
let chat: Any;
let lib: Any;
let keep: Any;
let limits: Any;
let plan: Any;
let bar: Any;
let putBack = () => {};
beforeAll(async () => {
  chat = await load("chat.js");
  lib = await load("lib.js");
  keep = await load("ownerkeep.js");
  limits = await load("limitsview.js");
  plan = await load("planview.js");
  bar = await load("toolbar.js");
  // Load workspace.js before keepModState(): its later load would set globalThis.__fvMap after the snapshot, and putBack() would then remove it for the other test files in this process.
  await load("workspace.js");
  const had = new Map(sharedStore);
  const modState = keepModState();
  const waits = { ...keep.WAITS };
  putBack = () => {
    keep.setBackupForTest(null);
    Object.assign(keep.WAITS, waits);
    sharedStore.clear();
    for (const [k, v] of had) sharedStore.set(k, v);
    modState();
    setTerminalsList([]);
    setAgentsList([]);
    setSpacesList([]);
    setPanesList([]);
    resetHcHandler();
  };
});
afterAll(() => putBack());

const COMMANDER = "cmd-P1.SS1.SH1.T1";
const AGENT = { "fleet.class": "claude-code" };
const HARBOUR = { ...AGENT, "fleet.spacedock": "Harbour" };
const TERMS: { address: string; name: string; tab: string; labels: Any }[] = [
  { address: "t5", name: COMMANDER, tab: "tb5", labels: HARBOUR },
  {
    address: "mac/t6",
    name: "cmd-P1.SS1.SH1.T2",
    tab: "tb6",
    labels: HARBOUR,
  },
  {
    address: "t1",
    name: "first-mate",
    tab: "tb1",
    labels: { ...AGENT, "fleet.role": "first-mate" },
  },
  {
    address: "t2",
    name: "orchestrator",
    tab: "tb2",
    labels: { ...AGENT, "fleet.role": "orchestrator" },
  },
  { address: "t8", name: "zsh", tab: "tb8", labels: {} },
];
let typed: string[][] = [];
let refuse = "";
/** Puts the terminal at `address` on show, or a page (null). */
function show(address: string | null) {
  sharedStore.set("mp.center", address ? "mp-terms" : "mp-view");
  setSpacesList([
    {
      id: "s1",
      name: "Harbour",
      active: true,
      tabs: TERMS.map((t) => ({
        id: t.tab,
        name: t.name,
        active: t.address === address,
      })),
    },
  ]);
}
beforeEach(() => {
  for (const k of ["mp.fmTalk", "mp.view", "mp.project", "mp.center"])
    sharedStore.delete(k);
  typed = [];
  refuse = "";
  // Its own backup, in memory: a file run before this one in the same process may have left a broken one.
  const inputs: Any[] = [];
  keep.setBackupForTest({
    append: async (rec: Any) => {
      inputs.push(rec);
    },
    readAll: async () => ({ inputs, receipts: [] }),
  });
  Object.assign(keep.WAITS, { first: 15000, backup: 10000 });
  const core = TERMS.map((t) => ({
    address: t.address,
    name: t.name,
    labels: t.labels,
    state: "live",
    status: t.name === "zsh" ? null : { state: "idle" },
  }));
  setTerminalsList(core);
  setPanesList(TERMS.map((t) => ({ tab: t.tab, terminal: t.address })));
  setHcHandler(async (args: string[]) => {
    if (args[0] === "get")
      return {
        code: 0,
        stdout: JSON.stringify(core.find((t) => t.address === args[2])),
        stderr: "",
      };
    if (args[0] !== "send") return { code: 1, stdout: "", stderr: "" };
    if (refuse) return { code: 1, stdout: "", stderr: refuse };
    typed.push([String(args[2]), String(args[3])]);
    return {
      code: 0,
      stdout: JSON.stringify({ started: true, status: "idle" }),
      stderr: "",
    };
  });
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "not here" }));
  show(null);
});

const T = new Proxy({}, { get: () => "#888" });
const box = () => {
  let v = "";
  return {
    value: () => v,
    set_value: (x: string) => {
      v = x;
    },
    focus() {},
    on() {},
  };
};
function view(o: Record<string, unknown> = {}) {
  const pending: unknown[] = [];
  const cx: Any = {
    notify() {},
    spawn: (f: (c: Any) => Any) => {
      pending.push(f(cx));
    },
    timer: { after: (_ms: number, f: (c: Any) => void) => f(cx) },
  };
  const c: Any = Object.create(chat.Chat.prototype);
  Object.assign(c, {
    project: null,
    events: [],
    eventsSlug: chat.FM_CHAT,
    fmTo: { name: "first-mate", machine: null, label: "First Mate" },
    tab: "chat",
    filter: null,
    pair: null,
    draft: "",
    scroll: { scroll_to_item() {} },
    teamInput: box(),
    fmInput: box(),
    orchInput: box(),
    terminalBox: box,
    reload() {},
    ...o,
  });
  c.pickInput();
  const settle = async () => {
    while (pending.length) await Promise.all(pending.splice(0));
  };
  const open = (address: string | null) => {
    show(address);
    c.followTerminal(cx);
  };
  return { c, cx, settle, open };
}
const drawn = <R>(f: () => R): R => {
  setRecordElements(true);
  try {
    return f();
  } finally {
    setRecordElements(false);
  }
};
const opsOf = (el: unknown): [string, Any][] =>
  ((el as Drawn | undefined)?.__ops ?? []) as [string, Any][];
const byId = (root: unknown, id: string): Drawn | undefined =>
  walk(root).find((el) =>
    opsOf(el).some(([n, v]) => n === "id" && String(v) === id),
  ) as Drawn | undefined;
const click = (el: Drawn | undefined, cx: Any) => {
  const f = [opsOf(el).find(([n]) => n === "on_click")?.[1]].flat()[0];
  if (typeof f !== "function") throw new Error("nothing to click");
  return f({}, cx);
};
const said = (el: unknown) => JSON.stringify(walk(el).map(opsOf));

describe("who the box writes to while an agent's terminal is on show", () => {
  const chip = (c: Any, id: string) =>
    byId(
      drawn(() => c.recipients(T)),
      `mp-chat-to-${id}`,
    );
  it("is that agent, named over and under the box before anything is sent", () => {
    const { c, open } = view();
    open("t5");
    expect(c.termTo).toMatchObject({ address: "t5", name: COMMANDER });
    expect(said(chip(c, "terminal"))).toContain("P1.1.1 T1");
    expect(said(drawn(() => c.teamHint(T)))).toContain(
      `→ ${COMMANDER} on this machine`,
    );
    // The empty chat over the box names the same one, and no other.
    expect(c.emptyText()).toContain(`to ${COMMANDER} yet`);
    expect(c.emptyText()).not.toContain("First Mate");
    open("mac/t6");
    expect(said(drawn(() => c.teamHint(T)))).toContain("on mac");
  });
  it("gets the line in its own terminal, as he wrote it, and nobody else does", async () => {
    const { c, cx, settle, open } = view();
    open("t5");
    c.input.set_value("yes");
    c.send(cx);
    expect(c.lines().at(-1)).toMatchObject({ text: "yes", to: COMMANDER });
    await settle();
    expect(typed).toEqual([["t5", "yes"]]);
    expect(c.input.value()).toBe("");
    const mine = c.lines().filter((l: Any) => l.text === "yes");
    expect(mine).toHaveLength(1);
    expect(lib.sentLineState(mine[0]).text).toBe("Delivered");
  });
  it("is reached on another machine too, and the line is kept as the owner's", async () => {
    const { c, cx, settle, open } = view();
    open("mac/t6");
    c.input.set_value("made-up words");
    c.send(cx);
    await settle();
    expect(typed).toEqual([["mac/t6", "made-up words"]]);
    const { input } = c.lines().at(-1);
    expect(keep.inputState(input).input).toMatchObject({
      kind: "terminal",
      to: "cmd-P1.SS1.SH1.T2",
      machine: "mac",
      where: "mac:Harbour",
      text: "made-up words",
    });
  });
  it("gets several lines in the order they were written", async () => {
    const { c, cx, settle, open } = view();
    open("t5");
    for (const w of ["one", "two", "three"]) {
      c.input.set_value(w);
      c.send(cx);
    }
    await settle();
    expect(typed.map((x) => x[1])).toEqual(["one", "two", "three"]);
  });
  it("is the one named at the press, though another terminal comes on show meanwhile", async () => {
    const { c, cx, settle, open } = view();
    open("t5");
    c.input.set_value("for the first");
    c.send(cx);
    open("mac/t6");
    await settle();
    expect(typed).toEqual([["t5", "for the first"]]);
  });
  it("words begun for one never go to another; each terminal has its own", () => {
    const { c, open } = view();
    c.input.set_value("for the First Mate");
    open("t5");
    expect(c.input.value()).toBe("");
    c.input.set_value("for the agent");
    open("mac/t6");
    expect(c.input.value()).toBe("");
    open(null);
    expect(c.termTo).toBeNull();
    expect(c.input.value()).toBe("for the First Mate");
    open("t5");
    expect(c.input.value()).toBe("for the agent");
  });
  it("one click picks another, and one click picks the agent again", async () => {
    const other: string[] = [];
    const { c, cx, settle, open } = view({
      sendFirstMate: (_cx: Any, t: string) => other.push(t),
    });
    open("t5");
    click(chip(c, "first-mate"), cx);
    c.followTerminal(cx); // the next draw leaves his choice alone
    expect(c.termTo).toBeNull();
    c.input.set_value("not for the agent");
    c.send(cx);
    await settle();
    expect(typed).toEqual([]);
    expect(other).toEqual(["not for the agent"]);
    click(chip(c, "terminal"), cx);
    expect(c.termTo.address).toBe("t5");
  });
  it("a plain shell is not offered", () => {
    const { c, open } = view();
    open("t8");
    expect(c.termOn).toBeNull();
    expect(chip(c, "terminal")).toBeUndefined();
  });
  it("the Orchestrator's own terminal gives the box to the Orchestrator, and back after", () => {
    const { c, open } = view();
    open("t2");
    expect(c.fmTo.role).toBe("orchestrator");
    expect(c.input).toBe(c.orchInput);
    open(null);
    expect(c.fmTo.role).toBeUndefined();
    expect(c.input).toBe(c.fmInput);
  });
});

describe("a line that does not arrive", () => {
  it("is back in the box, and never typed again by itself", async () => {
    const { c, cx, settle, open } = view();
    open("t5");
    refuse = "no route";
    c.input.set_value("yes to this one");
    c.send(cx);
    await settle();
    expect(c.input.value()).toBe("yes to this one");
    expect(c.lines().map((l: Any) => l.text)).not.toContain("yes to this one");
    refuse = "";
    await keep.retryNow();
    expect(typed).toEqual([]);
  });
  it("stands marked in the chat when other words are in the box by then", async () => {
    const { c, cx, settle, open } = view();
    open("t5");
    refuse = "no route";
    c.input.set_value("lost one");
    c.send(cx);
    c.input.set_value("the next");
    await settle();
    expect(c.input.value()).toBe("the next");
    const line = c.lines().find((l: Any) => l.text === "lost one");
    expect(lib.sentLineState(line).text).toStartWith("Not delivered: ");
    refuse = "";
    await keep.retryNow();
    expect(typed).toEqual([]);
  });
});

describe("the First Mate's plan", () => {
  const FM = { slug: "herdr-fleet-hq", name: "First Mate", herdr: true };
  const OTHER = { slug: "herdr-scratch", name: "scratch", herdr: true };
  const tabs = (slug: string) =>
    bar.tabsOf({ kind: "project", slug }).map(([k]: string[]) => k);
  it("another Herdr space has no plan and no Plan tab; a project has its own", () => {
    expect(lib.planSlugOf(OTHER)).toBeNull();
    expect(tabs(OTHER.slug)).not.toContain("plan");
    expect(tabs("local:Harbour")).toContain("plan");
    expect(lib.planSlugOf("local:Harbour")).toBe("local:Harbour");
  });
  it("a kept Plan page of a space says whose plan there is, also before the projects are read", async () => {
    const { Workspace } = await load("workspace.js");
    const { cx } = view();
    const page = (p: Any) => {
      const w = new Workspace();
      w.project = p;
      const el = drawn(() =>
        w.projectView(T, { kind: "project", slug: p.slug, tab: "plan" }, cx),
      );
      return said(byId(el, "mp-plan-none"));
    };
    expect(page(FM)).toContain("The First Mate works from FleetCommand's plan");
    expect(page(FM)).not.toContain("has no plan");
    expect(page(OTHER)).toContain("is a Herdr space and has no plan");
  });
  it("the First Mate's is FleetCommand's, on FleetCommand's own page", async () => {
    setExecHandler(async (_c, args = []) =>
      args.includes("spacedock")
        ? {
            code: 0,
            stdout: JSON.stringify([
              { name: "FleetCommand", path: "/made-up/FleetCommand" },
            ]),
            stderr: "",
          }
        : { code: 1, stdout: "", stderr: "" },
    );
    await lib.listProjects();
    const slug = lib.planSlugOf(FM);
    expect(slug).toStartWith("local:FleetCommand");
    sharedStore.set("mp.view", { kind: "project", slug: FM.slug });
    bar.pickTab("plan");
    expect(sharedStore.get("mp.view")).toMatchObject({ slug, tab: "plan" });
    // Opened from a project's Plan the First Mate's space shows its Overview: the tab does not carry over.
    lib.selectProject(FM.slug);
    expect(sharedStore.get("mp.view")).toMatchObject({
      slug: FM.slug,
      tab: "overview",
    });
    lib.selectProject(FM.slug, "plan");
    expect(sharedStore.get("mp.view")).toMatchObject({ slug, tab: "plan" });
    lib.selectProject("local:Harbour");
    expect(sharedStore.get("mp.view")).toMatchObject({ tab: "plan" });
  });
});

describe("a board card's 'after' text", () => {
  it("has a line of its own that is as wide as the card and wraps", () => {
    const item = (id: string, level: string, parent: string | null) => ({
      id,
      level,
      parent,
      title: `Made-up ${id}`,
      status: "todo",
      after: [] as string[],
    });
    const rows = [
      item("P1", "epic", null),
      item("P1.SS1", "feature", "P1"),
      item("P1.SS1.SH1", "sprint", "P1.SS1"),
      item("P1.SS1.SH1.T1", "task", "P1.SS1.SH1"),
      {
        ...item("P1.SS1.SH1.T2", "task", "P1.SS1.SH1"),
        after: ["P1.SS1.SH1.T1"],
      },
    ];
    const harbour = {
      slug: "local:Harbour",
      name: "Harbour",
      path: "/made-up/Harbour",
      fleet: "local",
      planItems: rows,
    };
    const { cx } = view();
    const host: Any = { reload() {} };
    // The model as a read of these rows leaves it.
    return plan.loadPlan(harbour, { labels: {} }).then((r: Any) => {
      plan.planHeld(host, harbour, cx);
      Object.assign(host.planStates[harbour.slug], {
        model: r.model,
        rows,
        labels: {},
        extras: true,
      });
      const el = byId(
        drawn(() => plan.planTab(host, T, harbour, cx)),
        "mp-plan-after-P1.SS1.SH1.T2",
      );
      const names = opsOf(el).map(([n]) => n);
      expect(said(el)).toContain("after P1.SS1.SH1.T1");
      expect(names).toContain("w_full");
      expect(names).toContain("min_w");
      expect(names).toContain("whitespace_normal");
    });
  });
});

describe("Earlier and Later on a machine's limits", () => {
  it("change the order, and the page still takes a change after", async () => {
    const S = (globalThis as Any).__fvLimits;
    const machine = (name: string) => ({
      name,
      minCloud: 0,
      minLocal: 0,
      localAllowed: true,
    });
    Object.assign(S, {
      show: {
        machines: [machine("sample-a"), machine("sample-b")],
        overrides: [],
      },
      at: Date.now(),
      saving: "",
      home: "",
    });
    const ran: string[] = [];
    setExecHandler(async (_c, args = []) => {
      ran.push(args.join(" "));
      return { code: 1, stdout: "", stderr: "refused here" };
    });
    const { cx, settle } = view();
    const card = drawn(() => limits.machineLimitsCard(T, "sample-a", cx));
    click(byId(card, "mp-vm-lim-later"), cx);
    for (let i = 0; i < 100 && S.saving; i++) await Bun.sleep(5);
    await settle();
    expect(S.saving).toBe("");
    expect(ran.join("\n")).toContain("director set");
  });
});
