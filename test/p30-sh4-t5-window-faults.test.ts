// Task P30.SS2.SH4.T5: the faults read in the owner's own PC window on 25 Dec 2026 (LCARS look, 10:08 and 10:13) that
// no other ticket covers. The owner: "From now on check the entire screen shot of every view and make sure EVERYTHING
// in the screenshot is reading properly and working otherwise document the break, invvestigate, and fix".
//
//   1. A sent chat line came back in the box after a restart.
//   2. The header and the explorer named a page while the body showed a terminal.
//   3. An agent's name in the explorer lost its Space Station and Ship ("cmd-p28…t2").
//   4. "Claude 100%" and "Codex 99%" did not say of what, and were readings days old.
//   5. The chat strip listed agents whose Task had ended.
//   6. The chat header held two pills of one name, and ran over the icon after them.
//   7. The First Mate's chat was empty on its own page.
//   8. A group "repo" with one agent stood in the Agents explorer.
//   9. "0 waiting for orders" stood beside about 20 idle agents.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type RecordedElement,
  resetSharedStore,
  setPanesList,
  setRecordElements,
  setSpacesList,
  setTerminalsList,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const url = (f: string) => pathToFileURL(joinPath(p, dir, f)).href;
const src = (f: string) => readFileSync(joinPath(p, dir, f), "utf8");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;

let lib: Any;
let chatMod: Any;
let drafts: Any;
let side: Any;
let limits: Any;
let counts: Any;
beforeAll(async () => {
  resetSharedStore();
  lib = await import(url("lib.js"));
  chatMod = await import(url("chat.js"));
  drafts = await import(url("drafts.js"));
  side = await import(url("sidebar.js"));
  limits = await import(url("limitstext.js"));
  counts = await import(url("counts.js"));
});

// The next test file of the process finds no page, space or terminal of this one.
afterAll(() => {
  resetSharedStore();
  setSpacesList([]);
  setPanesList([]);
  setTerminalsList([]);
});

/** A drafts store over memory, written at once. */
function memoryDrafts(start: Record<string, string> = {}) {
  const files = new Map<string, string>([
    ["drafts.json", JSON.stringify(start)],
  ]);
  const store = drafts.makeDrafts({
    file: "drafts.json",
    read: async (f: string) => files.get(f) ?? null,
    write: async (f: string, text: string) => {
      files.set(f, text);
    },
    after: (_ms: number, fn: () => void) => {
      queueMicrotask(fn);
      return true;
    },
  });
  return { store, saved: () => JSON.parse(files.get("drafts.json") ?? "{}") };
}
/** A context whose spawned work is awaited by `settle`. */
function context() {
  const pending: Promise<unknown>[] = [];
  const cx: Any = {
    notify() {},
    spawn: (f: (cx: unknown) => Promise<unknown>) => {
      pending.push(Promise.resolve().then(() => f(cx)));
    },
    timer: {
      after: (_ms: number, f: (cx: unknown) => void) => {
        pending.push(Promise.resolve().then(() => f(cx)));
      },
      every: () => ({ cancel() {} }),
    },
  };
  const settle = async () => {
    for (let i = 0; i < 30 && pending.length; i++)
      await Promise.all(pending.splice(0));
    await new Promise((r) => setTimeout(r, 5));
  };
  return { cx, settle };
}

describe("1. a sent line's saved draft is cleared (P30.SS2.SH4.T5)", () => {
  const WORDS = "Also i am not able to open the page";
  const LINE = `${WORDS}\n[attached: shot.png (120 KB) chat-files/ab/shot.png]`;

  it("the cause: the line sent with a file is not the words in the box, so clearing by the line left the draft", async () => {
    const { store } = memoryDrafts({ "chat:first-mate": WORDS });
    await store.load();
    store.clear("chat:first-mate", LINE);
    expect(store.get("chat:first-mate")).toBe(WORDS);
    store.clear("chat:first-mate", WORDS);
    expect(store.get("chat:first-mate")).toBe("");
  });

  function fmChat(o: Record<string, unknown> = {}) {
    let input = "";
    const chat: Any = Object.create(chatMod.Chat.prototype);
    Object.assign(chat, {
      fmTo: {
        address: "t7",
        name: "first-mate",
        machine: null,
        label: "First Mate",
      },
      input: {
        set_value: (v: string) => {
          input = v;
        },
        value: () => input,
      },
      draft: "",
      scroll: { scroll_to_item: () => {} },
      project: null,
      events: [],
      sent: [],
      tab: "chat",
      filter: null,
      pair: null,
      reload: () => {},
      firstMateSlugNow: () => null,
      firstMateSlug: async () => null,
      keepFirstMateLine: () => Promise.resolve(null),
      ...o,
    });
    return chat;
  }
  const mateRuns = () => {
    const kept = (globalThis as Any).__fvLocalChat as Record<string, unknown>;
    if (kept) delete kept["fm:first-mate"];
    setTerminalsList([
      {
        address: "t7",
        name: "first-mate",
        state: "live",
        status: "idle",
        labels: { "fleet.role": "first-mate" },
      },
    ]);
  };

  it("a line sent to the First Mate with a file clears the words it was typed as, also after a restart", async () => {
    mateRuns();
    const { store, saved } = memoryDrafts({ "chat:first-mate": WORDS });
    await store.load();
    drafts.setDraftsForTest(store);
    const { cx, settle } = context();
    // What send() calls once the files are delivered: the line with its files, and the words as typed.
    fmChat().sendFirstMate(cx, LINE, true, WORDS);
    await settle();
    await store.flush();
    expect(store.get("chat:first-mate")).toBe("");
    // The file a restarted window reads holds no draft for the box.
    expect(saved()["chat:first-mate"]).toBeUndefined();
  });

  it("a plain line to the First Mate clears its draft; a scripted one leaves the owner's draft", async () => {
    mateRuns();
    const a = memoryDrafts({ "chat:first-mate": WORDS });
    await a.store.load();
    drafts.setDraftsForTest(a.store);
    const one = context();
    fmChat().sendFirstMate(one.cx, WORDS);
    await one.settle();
    expect(a.store.get("chat:first-mate")).toBe("");

    mateRuns();
    const b = memoryDrafts({ "chat:first-mate": "typed, not sent" });
    await b.store.load();
    drafts.setDraftsForTest(b.store);
    const two = context();
    fmChat().sendFirstMate(two.cx, "a scripted line", true);
    await two.settle();
    expect(b.store.get("chat:first-mate")).toBe("typed, not sent");
  });

  it("an unsent draft, and one typed after the send, stay", async () => {
    mateRuns();
    const { store, saved } = memoryDrafts({ "chat:first-mate": WORDS });
    await store.load();
    drafts.setDraftsForTest(store);
    const { cx, settle } = context();
    fmChat().sendFirstMate(cx, LINE, true, WORDS);
    store.set("chat:first-mate", "the next thought");
    await settle();
    await store.flush();
    expect(saved()["chat:first-mate"]).toBe("the next thought");
  });

  it("send() hands the words as typed to both ways a line goes with files", () => {
    const s = src("chat.js");
    expect(s).toContain("this.sendFirstMate(cx, full, true, text)");
    expect(s).toContain(
      "this.sayNow(cx, to, full, task, undefined, false, null, text)",
    );
    expect(s).toContain('clearDraft("chat:team", typed ?? text)');
  });

  it("the send waits with lib's pause: the window has no setTimeout, and the send stopped there before the line was kept", () => {
    const code = src("chat.js")
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    expect(code).not.toContain("setTimeout(");
    expect(code).toContain("pause(1500).then(() => null)");
  });

  it("with no copy known yet the line is still kept and its draft cleared, where setTimeout throws", async () => {
    mateRuns();
    const { store } = memoryDrafts({ "chat:first-mate": WORDS });
    await store.load();
    drafts.setDraftsForTest(store);
    const { cx, settle } = context();
    const chat = fmChat({ firstMateSlug: async () => null });
    const real = globalThis.setTimeout;
    // As in the window: it is there, and throws.
    (globalThis as Any).setTimeout = () => {
      throw new Error("`setTimeout` is not available in the shell");
    };
    try {
      chat.sendFirstMate(cx, WORDS);
      for (let i = 0; i < 50; i++) await Promise.resolve();
    } finally {
      globalThis.setTimeout = real;
    }
    await settle();
    expect(store.get("chat:first-mate")).toBe("");
  });
});

describe("2. header, explorer and body name the same thing (P30.SS2.SH4.T5)", () => {
  const SPACE = {
    id: "s1",
    name: "fleet-hq",
    active: true,
    tabs: [
      { id: "tab1", name: "first-mate", active: true, index: 0 },
      { id: "tab2", name: "shell", active: false, index: 1 },
    ],
  };
  const show = (child: string | null) => {
    resetSharedStore();
    setSpacesList([SPACE]);
    setPanesList([
      { tab: "tab1", terminal: "t7", focused: true },
      { tab: "tab2", terminal: "t9" },
    ]);
    if (child) sharedStore.set("mp.center", child);
    sharedStore.set("mp.view", { kind: "templates" });
  };

  it("with a page on show nothing is a terminal on show", () => {
    show(null);
    expect(lib.terminalOnShow()).toBeNull();
    show("mp-view");
    expect(lib.terminalOnShow()).toBeNull();
  });

  it("with the terminals on show the header names the space and the tab, not the page under them", () => {
    show("mp-terms");
    const term = lib.terminalOnShow();
    expect(term).toEqual({
      space: "fleet-hq",
      tab: "first-mate",
      address: "t7",
    });
    expect(lib.terminalCrumbs(term)).toEqual([
      "Terminals",
      "fleet-hq",
      "first-mate",
    ]);
    expect(
      lib.terminalCrumbs({ space: null, tab: null, address: null }),
    ).toEqual(["Terminals"]);
  });

  it("the explorer marks that terminal's agent and no page", () => {
    show("mp-terms");
    const term = lib.terminalOnShow();
    expect(
      lib.rowShowsTerminal({ key: "agt:templates", sel: true }, term),
    ).toBe(false);
    expect(
      lib.rowShowsTerminal({ key: "ag:x:first-mate", addr: "t7" }, term),
    ).toBe(true);
    expect(lib.rowShowsTerminal({ key: "ag:x:other", addr: "t9" }, term)).toBe(
      false,
    );
  });

  it("the header and the explorer both ask it", () => {
    expect(src("toolbar.js")).toContain("const term = terminalOnShow();");
    expect(src("toolbar.js")).toContain("crumbs(terminalCrumbs(term), ");
    expect(src("sidebar.js")).toContain(
      "if (term) for (const r of rows) r.sel = rowShowsTerminal(r, term);",
    );
  });
});

describe("3. an agent's short id in full (P30.SS2.SH4.T5)", () => {
  it("keeps the Space Station and the Ship, as the chat strip does", () => {
    expect(lib.shortAgentName("cmd-p28.ss1.sh1.t2")).toBe("P28.1.1 T2");
    expect(lib.shortAgentName("cmd-P30.SS2.SH4.T5")).toBe("P30.2.4 T5");
    expect(
      chatMod
        .shortLabel(
          { agents: [{ name: "cmd-p28.ss1.sh1.t2", task: "P28.SS1.SH1.T2" }] },
          [],
          "cmd-p28.ss1.sh1.t2",
        )
        .join(" "),
    ).toBe(lib.shortAgentName("cmd-p28.ss1.sh1.t2"));
  });

  it("two agents of one Planet and Task number no longer read the same", () => {
    const a = lib.shortAgentName("cmd-p28.ss1.sh1.t2");
    const b = lib.shortAgentName("cmd-p28.ss2.sh1.t2");
    const c = lib.shortAgentName("cmd-p28.ss1.sh3.t2");
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("is no longer than the label it replaces, and other names are left alone", () => {
    expect(lib.shortAgentName("cmd-p28.ss1.sh1.t2").length).toBeLessThanOrEqual(
      "cmd-p28…t2".length,
    );
    expect(lib.shortAgentName("first-mate")).toBe("first-mate");
    expect(lib.shortAgentName("fleet-watcher")).toBe("fleet-watcher");
  });
});

describe("4. the Claude and Codex figures say what they are (P30.SS2.SH4.T5)", () => {
  // The values the owner's window held on 25 Dec, as read from its shared store.
  const NOW = Date.parse("2026-12-25T16:08:00Z");
  const HELD = {
    claude: {
      ok: true,
      five_hour: null,
      seven_day: { used: 65, resets_at: "2026-12-23T03:00:00+00:00" },
      at: "2026-12-22T01:22:49Z",
    },
    codex: {
      ok: true,
      primary: {
        used: 1,
        window_minutes: 43200,
        resets_at: "2027-01-18T01:25:55Z",
      },
      secondary: null,
      at: "2026-12-19T12:30:33.249Z",
    },
    checked: Date.parse("2026-12-22T01:22:50Z"),
  };
  const rows = () => {
    resetSharedStore();
    sharedStore.set("mp.limits", HELD);
    return side.limitRows(NOW);
  };

  it("a week that ended since it was read is not 100% left", () => {
    const w = limits.limitWindows("claude", HELD.claude, HELD.checked, NOW);
    expect(w.wins).toEqual([]);
    expect(w.ended).toEqual(["week"]);
    const claude = side.limitText(rows()[0], NOW);
    expect(claude.text).toBe("Claude limit: not read");
    expect(claude.text).not.toContain("100%");
    expect(claude.tip).toContain("week window that has ended since");
  });

  it("a figure names its window, says left, and says when it was read", () => {
    const codex = side.limitText(rows()[1], NOW);
    expect(codex.text).toBe("Codex month 99% left, read 6 d ago");
    expect(codex.tip).toContain("how much of each window is left");
    expect(codex.stale).toBe(true);
  });

  it("a fresh reading says the window and left, with no age", () => {
    const fresh = limits.limitFigure(
      {
        name: "Claude",
        err: null,
        at: NOW - 60_000,
        ended: [],
        wins: [
          { label: "5 h", pct: 42.4, reset: NOW + 90 * 60_000 },
          { label: "week", pct: 80, reset: NOW + 3 * 86_400_000 },
        ],
      },
      { now: NOW },
    );
    expect(fresh.text).toBe("Claude 5 h 42% left");
    expect(fresh.stale).toBe(false);
    expect(fresh.tip).toContain("5 h: 42% left, resets in 2 h");
    expect(fresh.tip).toContain("week: 80% left, resets in 3 d");
  });

  it("signed out and never read say so", () => {
    expect(
      limits.limitFigure({
        name: "Codex",
        err: "Not logged in",
        signedOut: true,
        wins: [],
        ended: [],
      }).text,
    ).toBe("Codex log in");
    resetSharedStore();
    expect(side.limitText(side.limitRows(NOW)[0], NOW).text).toBe(
      "Claude limit: not read",
    );
  });

  it("the status bar and the Dashboard use it", () => {
    expect(src("status.js")).toContain("const f = limitText(r);");
    expect(src("status.js")).not.toContain("${Math.round(main.pct)}%`");
    expect(src("dashboard.js")).toContain("limitPanel(L,");
    expect(src("dashboard.js")).not.toContain("reset < Date.now() ? 100");
  });
});

describe("5. the chat strip lists no agent whose Task ended (P30.SS2.SH4.T5)", () => {
  const ev = (i: number, from: string, to: string) => ({
    type: "message",
    id: `e${i}`,
    ts: `2026-12-25T10:0${i}:00.000Z`,
    from,
    to,
    text: "x",
  });
  const EVENTS = [
    ev(1, "cmd-p30.ss1.sh1.t36", "first-mate"),
    ev(2, "cmd-p30.ss1.sh1.t63", "first-mate"),
    ev(3, "cmd-p30.ss1.sh1.t40", "ty"),
  ];
  const project = (tasks: object[]) => ({
    slug: "local:FleetCommand",
    name: "FleetCommand",
    agents: [
      { name: "first-mate" },
      { name: "cmd-p30.ss1.sh1.t40", commander: true },
    ],
    tasks,
  });

  // Which ended agent leaves the strip is main's stripAgents (task P30.SS1.SH1.T63) and is tested there; this Task's
  // own rule for it was dropped at the merge.
  it("an agent on the roster keeps its icon whatever its Task", () => {
    const names = chatMod.sideAgents(
      project([{ id: "P30.SS1.SH1.T40", status: "done" }]),
      [...EVENTS],
    );
    expect(names).toContain("cmd-p30.ss1.sh1.t40");
  });

  it("with no plan read, everyone who spoke is listed as before", () => {
    expect(chatMod.sideAgents(project([]), [...EVENTS])).toEqual([
      "cmd-p30.ss1.sh1.t40",
      "cmd-p30.ss1.sh1.t63",
      "cmd-p30.ss1.sh1.t36",
    ]);
  });
});

describe("6. one name in the chat header (P30.SS2.SH4.T5)", () => {
  it("the First Mate's conversation shows its pill alone", () => {
    expect(
      chatMod.chatHeads({
        project: { name: "First Mate" },
        firstMate: { label: "First Mate" },
        filter: "First Mate",
      }),
    ).toEqual({ firstMate: true, project: false, filter: false });
  });

  it("a team chat shows the project and the open box's pill", () => {
    expect(
      chatMod.chatHeads({
        project: { name: "X" },
        firstMate: null,
        filter: "cmd-p1.ss1.sh1.t1",
      }),
    ).toEqual({ firstMate: false, project: true, filter: true });
    expect(
      chatMod.chatHeads({ project: null, firstMate: null, filter: null }),
    ).toEqual({
      firstMate: false,
      project: false,
      filter: false,
    });
  });

  it("the pill gives way before it runs over what comes after it", () => {
    const s = src("chat.js");
    expect(s).toContain(
      'id("mp-chat-fm").flex_shrink_1().min_w(0).overflow_hidden()',
    );
    expect(s).not.toContain('id("mp-chat-fm").flex_none()');
  });
});

describe("7. the First Mate's chat shows its history on a page that keeps none (P30.SS2.SH4.T5)", () => {
  const line = (i: number, from: string, to: string, text: string) => ({
    type: "message",
    id: `m${i}`,
    ts: `2026-12-25T09:0${i}:00.000Z`,
    from,
    to,
    text,
  });
  const HISTORY = [
    line(1, "ty", "first-mate", "one"),
    line(2, "first-mate", "ty", "two"),
    line(3, "cmd-p1.ss1.sh1.t1", "ty", "not the First Mate's"),
    line(4, "ty", "all", "to the team: the First Mate answers it"),
  ];
  function chat(o: Record<string, unknown>) {
    const kept = (globalThis as Any).__fvLocalChat as Record<string, unknown>;
    if (kept) delete kept["fm:first-mate"];
    const c: Any = Object.create(chatMod.Chat.prototype);
    Object.assign(c, {
      fmTo: { address: "t7", name: "first-mate", label: "First Mate" },
      events: [],
      sent: [],
      tab: "chat",
      filter: "First Mate",
      pair: null,
      scroll: { scroll_to_item() {} },
      ...o,
    });
    return c;
  }
  const texts = (c: Any) => c.visible().map((e: Any) => e.text);

  // The history on a page that keeps none is main's one First Mate conversation (task P30.SS1.SH1.T91) and is tested
  // there; this Task's own read of it was dropped at the merge.
  it("an engine project's own conversation is still its own", () => {
    const fc = {
      slug: "local:FleetCommand",
      name: "FleetCommand",
      agents: [{ name: "first-mate" }],
    };
    expect(
      texts(
        chat({
          project: fc,
          events: HISTORY.slice(0, 2),
        }),
      ),
    ).toEqual(["one", "two"]);
  });
});

describe("8. an agent is under its real project (P30.SS2.SH4.T5)", () => {
  const DESK = {
    slug: "local:DeskCam",
    name: "DeskCam",
    fleet: "local",
    remote: "github.com/someone/deskcam",
    agents: [],
  };
  const REPO = {
    slug: "fc-ubuntu:repo",
    name: "repo",
    fleet: "fc-ubuntu",
    local: false,
    remote: "github.com/someone/deskcam",
    agents: [{ name: "cmd-p7.ss6.sh1.t2" }],
  };
  const OTHER = {
    slug: "local:Other",
    name: "Other",
    fleet: "local",
    remote: "github.com/someone/other",
    agents: [{ name: "first-mate" }],
  };
  const all = (ps: Any[]) =>
    ps.flatMap((pr) => pr.agents.map((a: Any) => ({ p: pr, a })));

  it("a container's copy in a folder named repo is DeskCam's group, not one of its own", () => {
    const projects = [OTHER, DESK, REPO];
    const groups = side.agentGroups(projects, all(projects));
    expect(groups.map((g: Any) => g.name)).toEqual(["Other", "DeskCam"]);
    expect(groups[1].ag.map((x: Any) => x.a.name)).toEqual([
      "cmd-p7.ss6.sh1.t2",
    ]);
    expect(groups[1].p).toBe(DESK);
  });

  it("two copies with agents are one group, named as this computer's copy", () => {
    const desk = { ...DESK, agents: [{ name: "cmd-p1.ss2.sh1.t5" }] };
    const projects = [REPO, desk];
    const groups = side.agentGroups(projects, all(projects));
    expect(groups.length).toBe(1);
    expect(groups[0].name).toBe("DeskCam");
    expect(groups[0].ag.length).toBe(2);
  });

  it("a project with no remote keeps its own name, and one of the same name on two machines is one group", () => {
    const a = {
      slug: "local:Lab",
      name: "Lab",
      fleet: "local",
      agents: [{ name: "a" }],
    };
    const b = {
      slug: "mac:Lab",
      name: "lab",
      fleet: "mac",
      agents: [{ name: "b" }],
    };
    const groups = side.agentGroups([a, b], all([a, b]));
    expect(groups.map((g: Any) => [g.name, g.ag.length])).toEqual([["Lab", 2]]);
  });

  it("a project whose agents all ended is no group", () => {
    const projects = [DESK, { ...REPO, agents: [] }];
    expect(side.agentGroups(projects, all(projects))).toEqual([]);
  });
});

describe("9. the status bar's words for who waits are true (P30.SS2.SH4.T5)", () => {
  // Since the merge the number is main's (task P30.SS1.SH1.T63): "waiting for orders" is the one word for an agent that
  // runs and does not work, and the count is of those, so the words are true; this Task's own words were dropped.
  it("the count is the crew's idle agents, under the word every page uses for them", () => {
    expect(lib.AGENT_WORDS.waiting).toBe("waiting for orders");
    const agent = (address: string, status: string) => ({
      address,
      name: `cmd-${address}`,
      state: "live",
      cwd: "/w",
      argv: ["claude"],
      status,
      labels: { "fleet.class": "claude-code", "fleet.role": "commander" },
    });
    setTerminalsList([
      agent("t1", "idle"),
      agent("t2", "idle"),
      agent("t3", "working"),
    ]);
    // The status bar and the Map both ask this.
    expect(lib.waitingNow([])).toBe(2);
    setTerminalsList([]);
  });
  // "agents: reading…" that never ended on a machine joined to no store (review, message 5) is main's liveBaseReady now
  // (task P30.SS1.SH1.T64) and is tested there.
});

describe("review, messages 1, 2 and 6 (P30.SS2.SH4.T5)", () => {
  it("6.3: the explorer's count says reading until the lists can be a count", () => {
    // The words are sideHead's since P30.SS2.SH3.T5, and p30-sh3-t5-reads.test.ts says them in each state.
    expect(src("sidebar.js")).toContain(
      "read: Boolean(side.listsRead && side.listsCounted) && everyPageRead()",
    );
    expect(src("sidebar.js")).toContain(
      "sideHead(group, sideState(this, sec))",
    );
    // Its own list, as it was read: the status bar's list being in does not make an older empty one a 0.
    expect(src("sidebar.js")).toContain("this.listsCounted = listsKnown();");
    expect(typeof lib.listsKnown()).toBe("boolean");
  });

  it("6.4: a pane's header names the agent, never a program's path", async () => {
    const ph = await import(url("panehead.js"));
    const terms = [
      { address: "t1", role: "first-mate", name: "first-mate" },
      { address: "t2", role: "commander", name: "cmd-p28.ss1.sh1.t2" },
      { address: "t3", name: "helper" },
    ];
    const path =
      "C:\\Program Files\\WindowsApps\\Microsoft.PowerShell\\pwsh.exe";
    expect(ph.paneTitle({ terminal: "t1", title: path }, terms)).toBe(
      "First Mate",
    );
    expect(ph.paneTitle({ terminal: "t2", title: path }, terms)).toBe(
      "P28.1.1 T2",
    );
    expect(ph.paneTitle({ terminal: "t3", title: path }, terms)).toBe("helper");
    // No agent: the pane's name, the title a program chose, then the program's name alone.
    expect(ph.paneTitle({ terminal: "t9", name: "build" }, terms)).toBe(
      "build",
    );
    expect(ph.paneTitle({ terminal: "t9", title: "vim notes" }, terms)).toBe(
      "vim notes",
    );
    expect(ph.paneTitle({ terminal: "t9", title: path }, terms)).toBe("pwsh");
    expect(ph.paneTitle({ terminal: "t9" }, terms)).toBe("terminal");
    for (const f of ["fleet-view.json", "fleet-view-lcars.json"]) {
      const layout = readFileSync(
        joinPath(p, import.meta.dir, "..", "layouts", f),
        "utf8",
      );
      expect(layout).not.toContain('"mod": "pane"');
      expect(layout).toContain('"role": "pane-head"');
    }
    expect(src("views.js")).toContain('"pane-head": PaneHead');
  });

  it("6.5 and 2.3: the hints in the chat's box are short enough to fit", () => {
    const hints = [
      ...src("chat.js").matchAll(/placeholder: "(Message [^"]+)"/g),
    ].map((m) => m[1]);
    expect(hints.length).toBe(4); // the team's, the First Mate's, the Orchestrator's, the agent on show's
    for (const h of hints) expect(String(h).length).toBeLessThanOrEqual(26);
  });

  it("1.2: while the counts are read the status bar says so once, with no number beside it", () => {
    const s = src("status.js");
    expect(s).toContain('if (p && !p.loose && known) out.push({ id: "work"');
    expect(s).toContain('if (known || waiting) out.push({ id: "wait"');
  });

  it("2.4: Artifacts names levels and statuses as the Plan tab does, by one shared function (message 7)", async () => {
    const art = await import(url("artifacts.js"));
    const pm = await import(url("planmodel.js"));
    // The glossary's words where the plan sets none; the plan's own where it does (main's levelNames, since the merge).
    expect(pm.levelNames(null).epic).toBe("Planet");
    expect(pm.levelNames({ epic: "Goal" }).epic).toBe("Goal");
    // The statuses are the board's column names.
    expect(art.rowStatus({ level: "task", status: "backlog" })[0]).toBe(
      lib.TASK_EN.backlog,
    );
    expect(art.rowStatus({ level: "epic", status: "doing" })[0]).toBe(
      lib.TASK_EN.doing,
    );
    // No level or status word is fixed in the page.
    const s = src("artifacts.js");
    for (const w of ['"Epic"', '"Feature"', '"Sprint"', '"Not started"'])
      expect(s.includes(w)).toBe(false);
    // The Epics page keeps its name and says once what the plan calls them.
    const ws = src("workspace.js");
    const page: Any = (await import(url("workspace.js"))).Workspace.prototype;
    expect(page.epicsWords({ labels: null })).toBe(
      "Planets are this project's epics.",
    );
    expect(page.epicsWords({ labels: { epic: "Epic" } })).toBe("");
    // Read in the pictures: a "Lead" heading that wrapped to "Lea / d" over a 24-pixel column that holds a face alone.
    expect(ws).toContain('.when(showLeadName, (el) => el.child("Lead"))');
    // On both forms of the page: the tree (main's note), and the table a plan with no tree gets.
    expect(ws).toContain("are this project's epics.`, why:");
    expect(ws).toContain("mp-epics-note");
    expect(pm.DEFAULT_LABELS.epic).toBe("Planet");
  });

  it("2.5: the board says how many columns it has and that it scrolls", async () => {
    const pm = await import(url("planmodel.js"));
    const cols = ["backlog", "todo", "doing", "review", "blocked", "done"].map(
      (status, i) => ({ status, tasks: new Array(i) }),
    );
    expect(pm.boardSign(cols, { backlog: "Backlog", todo: "To Do" })).toBe(
      "6 columns, scroll sideways for all: Backlog 0 · To Do 1 · doing 2 · review 3 · blocked 4 · done 5",
    );
    expect(pm.boardSign(cols.slice(0, 3))).toBe("");
    expect(src("planview.js")).toContain("mp-plan-board-sign");
  });

  it("2.6: no two entries of the icon rail share an icon", () => {
    const rail = src("sidebar.js")
      .split("\n")
      .filter((l) => /^ {2}\{ id: "[a-z-]+", icon: "/.test(l));
    expect(rail.length).toBeGreaterThan(10);
    const pics = rail.map(
      (l) => /img: "([^"]+)"/.exec(l)?.[1] ?? /icon: "([^"]+)"/.exec(l)?.[1],
    );
    expect(new Set(pics).size).toBe(pics.length);
  });
});

describe("7b. the First Mate's chat says it is reading, never the empty words first (message 5)", () => {
  // Since the merge these are main's words (emptyText, task P30.SS1.SH1.T91); this Task's own were dropped.
  it("the First Mate conversation says it is reading until it was read", () => {
    const chat: Any = Object.create(chatMod.Chat.prototype);
    Object.assign(chat, { project: null, fmTo: null, eventsSlug: null });
    chat.firstMateHome = () => true;
    chat.mateAway = () => false;
    expect(chat.emptyText()).toBe(
      "This is your conversation with the First Mate. Reading its messages…",
    );
  });
});

describe("independent review, message 8 to 11 (P30.SS2.SH4.T5)", () => {
  it("1: the status bar leaves room for Herdr's Updated note on a launch that shows it", async () => {
    const un = await import(url("updatenote.js"));
    // A version FleetView has not run with before (also a new home) is a launch with the note.
    expect(un.noteShows({ seen: null, version: "0.1.21" })).toBe(true);
    expect(un.noteShows({ seen: "0.1.20", version: "0.1.21" })).toBe(true);
    expect(un.noteShows({ seen: "0.1.21", version: "0.1.21" })).toBe(false);
    expect(un.noteShows({ seen: null, version: null })).toBe(false);
    expect(un.noteRoom({ shows: true, closed: false })).toBe(un.NOTE_ROOM);
    expect(un.noteRoom({ shows: true, closed: true })).toBe(0);
    expect(un.noteRoom({ shows: false, closed: false })).toBe(0);

    // One read a launch: it keeps the version, so the next launch has no room; a click gives the room back.
    const files = new Map<string, string>();
    const io = {
      version: () => "0.1.21",
      read: async (p: string) => files.get(p) ?? null,
      write: async (p: string, text: string) => {
        files.set(p, text);
      },
    };
    un.resetNoteForTest();
    const first = await un.loadNote(io);
    expect(un.noteRoom(first)).toBe(un.NOTE_ROOM);
    expect([...files.values()]).toEqual(['{"version":"0.1.21"}']);
    un.giveRoomBack();
    expect(un.noteRoom(un.noteState())).toBe(0);
    un.resetNoteForTest();
    expect(un.noteRoom(await un.loadNote(io))).toBe(0);
    un.resetNoteForTest();

    // The status bar holds the room; in the LCARS look the frame's bottom strip does, where the note sits.
    expect(src("status.js")).toContain('"mp-sb-note-room"');
    expect(src("status.js")).toContain(
      'shared("layout") !== "fleet-view-lcars" && noteRoom(noteState()) > 0',
    );
    expect(src("lcars.js")).toContain('"lcars-note-room"');
    // The proof no longer marks the note as seen.
    expect(
      readFileSync(
        new URL("../dev/p30-sh4-t5-window.ts", import.meta.url),
        "utf8",
      ),
    ).not.toContain("update-notes.json");
  });

  // Message 17: review point 2 is withdrawn. The owner asked what the figures mean, not to remove them.
  it("2: the limits are shown while none is read again: with their age, or not read once the window ended", async () => {
    const side = await import(url("sidebar.js"));
    const status = await import(url("status.js"));
    const now = Date.now();
    const DAY = 86400000;
    const at = (ms: number) => new Date(ms).toISOString();
    resetSharedStore();
    sharedStore.set("mp.limits", {
      // Claude's week ended since it was read; Codex's month was read six days ago.
      claude: {
        ok: true,
        five_hour: null,
        seven_day: { used: 65, resets_at: at(now - 2 * DAY) },
        at: at(now - 3 * DAY),
      },
      codex: {
        ok: true,
        primary: {
          used: 1,
          window_minutes: 43200,
          resets_at: at(now + 24 * DAY),
        },
        secondary: null,
        at: at(now - 6 * DAY),
      },
      checked: now - 3 * DAY,
    });
    expect(lib.engineHas("limits")).toBe(true); // `fleetctl limits` (P30.SS1.SH1.T120)
    const rows = side.limitRows(now);
    expect(rows.map((r: Any) => r.key)).toEqual(["claude", "codex"]);
    expect(side.limitText(rows[0], now).text).toBe("Claude limit: not read");
    const codex = side.limitText(rows[1], now);
    expect(codex.text).toBe("Codex month 99% left, read 6 d ago");
    // The status bar draws both, whatever the version can read.
    const bar = Object.assign(new status.Status(), {
      machines: [],
      machinesRead: true,
      projects: [],
      stats: {},
      history: {},
      local: { cpu: [], ram: [], disk: [] },
    });
    const cells = bar
      .items({ dim: "", accent: "", foreground: "" })
      .filter((i: Any) => String(i.id).startsWith("lim-"))
      .map((i: Any) => i.text);
    // Ticket H1: Claude's week has ended, so its figure is not known and is left out.
    expect(cells).toEqual(["Codex month 99% left, read 6 d ago"]);
    // The dashboard's panel and the sidebar's warning rows are not held back either.
    expect(src("dashboard.js")).not.toContain('.when(engineHas("limits")');
    expect(src("dashboard.js")).toContain(
      ".child(machinesPanel(t)).child(div().h(1).bg(t.border)).child(limits(t));",
    );
    expect(src("sidebar.js")).toContain("const warn = limitRows().map(");
    expect(src("sidebar.js")).not.toContain("shownLimitRows");
  });

  // Read in the picture with the limits back: the bar was too long, the left end was cut bare at "4 agents ·" and ran
  // into the next cell, so it read "4 agents · 0 waiting for orders". The last cell on the left ends in "…" instead.
  // Message 25: with one cell alone giving way, the plain look's plan page on a first launch (the room for Herdr's
  // note is kept) still cut "0 working i" bare and dropped the agents cell.
  it("2: when the bar is too long every left cell gives way with an ellipsis: the project's working cell first, the agents cell last, no right cell", async () => {
    const status = await import(url("status.js"));
    expect(status.leftGive("work")).toBeGreaterThan(status.leftGive("proj"));
    expect(status.leftGive("proj")).toBeGreaterThan(status.leftGive("fleet"));
    expect(status.leftGive("fleet")).toBeGreaterThan(0);
    expect(status.GIVE_MIN).toBeGreaterThan(0);
    const bar = Object.assign(new status.Status(), {
      machines: [],
      machinesRead: true,
      projects: [],
      stats: {},
      history: {},
      local: { cpu: [], ram: [], disk: [] },
    });
    setRecordElements(true);
    let tree: unknown;
    try {
      tree = bar.render({
        timer: { after: () => {} },
        notify: () => {},
        focus_handle: () => null,
      });
    } finally {
      setRecordElements(false);
    }
    // Every cell the bar drew: its id, how it gives way, and whether its words may end in "…".
    const cells: Record<string, Any> = {};
    const walk = (node: unknown) => {
      if (Array.isArray(node)) {
        for (const x of node) walk(x);
        return;
      }
      const ops = (node as RecordedElement | null)?.__ops;
      if (!Array.isArray(ops)) return;
      const id = ops.find(([n]) => n === "id")?.[1]?.[0];
      if (typeof id === "string" && id.startsWith("mp-sb-")) {
        const inner = ops
          .filter(([n]) => n === "child")
          .map(([, a]) => (a[0] as RecordedElement | null)?.__ops ?? []);
        cells[id.slice(6)] = {
          fixed: ops.some(([n]) => n === "flex_none"),
          gives: ops.find(([n]) => n === "flex_shrink")?.[1]?.[0],
          min: ops.find(([n]) => n === "min_w")?.[1]?.[0],
          ellipsis: inner.some((o) => o.some(([n]) => n === "truncate")),
        };
      }
      for (const [n, a] of ops)
        if (n === "child" || n === "children") walk(a[0]);
    };
    walk(tree);
    const left = bar
      .items({ dim: "", accent: "", foreground: "" })
      .filter((i: Any) => i.side === "l")
      .map((i: Any) => String(i.id));
    const right = bar
      .items({ dim: "", accent: "", foreground: "" })
      .filter((i: Any) => i.side === "r")
      .map((i: Any) => String(i.id));
    expect(left).toContain("fleet");
    expect(right.length).toBeGreaterThan(0);
    for (const id of left) {
      expect(cells[id]).toEqual({
        fixed: false,
        gives: status.leftGive(id),
        min: status.GIVE_MIN,
        ellipsis: true,
      });
    }
    for (const id of right) {
      expect(cells[id]?.fixed).toBe(true);
      expect(cells[id]?.gives).toBeUndefined();
      expect(cells[id]?.ellipsis).toBe(false);
    }
  });

  // Message 25: the Dashboard's panel showed Codex's bar and said nothing of Claude, whose window had ended.
  it("2: the Dashboard's limits panel always has Claude and Codex: a bar, or the status bar's words where no window runs", () => {
    const now = Date.now();
    const DAY = 86400000;
    const at = (ms: number) => new Date(ms).toISOString();
    const codex = {
      ok: true,
      primary: {
        used: 1,
        window_minutes: 43200,
        resets_at: at(now + 24 * DAY),
      },
      secondary: null,
      at: at(now - 6 * DAY),
    };
    const ended = {
      ok: true,
      five_hour: null,
      seven_day: { used: 65, resets_at: at(now - 2 * DAY) },
      at: at(now - 3 * DAY),
    };
    const one = limits.limitPanel(
      { claude: ended, codex, checked: now - 3 * DAY },
      { now, canRead: false },
    );
    expect(one.read).toBe("read 6 d ago");
    expect(one.rows.map((r: Any) => r.key)).toEqual(["claude", "codex"]);
    expect(one.rows[0].text).toBe("Claude limit: not read");
    expect(one.rows[0].tip).toContain("week window that has ended");
    expect(one.rows[1]).toEqual({
      key: "codex",
      label: "Codex month",
      pct: 99,
    });
    // A sign-in error the same way, in the status bar's words.
    const out = limits.limitPanel(
      {
        claude: { ok: false, err: "not logged in", signed_out: true },
        codex,
        checked: now,
      },
      { now },
    );
    expect(out.rows[0].text).toBe("Claude log in");
    expect(out.rows[1].label).toBe("Codex month");
    // Nothing saved yet, and neither running: both are still there.
    expect(
      limits.limitPanel(null, { now }).rows.map((r: Any) => r.text),
    ).toEqual(["Claude limit: not read", "Codex limit: not read"]);
    const none = limits.limitPanel(
      { claude: ended, codex: { ok: true, primary: null, secondary: null } },
      { now },
    );
    expect(none.read).toBeNull();
    expect(none.rows.map((r: Any) => r.text)).toEqual([
      "Claude limit: not read",
      "Codex limit: not read",
    ]);
    expect(src("dashboard.js")).toContain("limitPanel(L,");
    expect(src("dashboard.js")).not.toContain("Not read since");
  });

  it("5: what the header draws and what the explorer marks, with a terminal over Templates", async () => {
    const side = await import(url("sidebar.js"));
    const bar = await import(url("toolbar.js"));
    const theme = new Proxy({}, { get: () => "#888888" });
    const texts = (node: unknown, out: string[] = []): string[] => {
      if (typeof node === "string") out.push(node);
      else if (Array.isArray(node)) for (const x of node) texts(x, out);
      else
        for (const [op, args] of (node as { __ops?: [string, unknown[]][] })
          ?.__ops ?? [])
          if (op === "child" || op === "children") texts(args[0], out);
      return out;
    };
    const set = (center: string) => {
      resetSharedStore();
      setSpacesList([
        {
          id: "sp1",
          name: "fleet-hq",
          active: true,
          tabs: [{ id: "tab1", name: "first-mate", active: true, index: 0 }],
        },
      ]);
      setPanesList([{ tab: "tab1", terminal: "t7", focused: true }]);
      sharedStore.set("mp.center", center);
      sharedStore.set("mp.view", { kind: "templates" });
    };
    const explorer = () => {
      const sb = Object.create(side.Sidebar.prototype);
      Object.assign(sb, { q: "", projects: [], machines: [], open: {} });
      return side.Sidebar.prototype.build.call(
        sb,
        theme,
        { kind: "templates" },
        "agents",
      ).rows as { key: string; sel: boolean }[];
    };
    const header = () => {
      const h = Object.create(bar.Header.prototype);
      Object.assign(h, {
        project: null,
        machines: [],
        secrets: [],
        hover: false,
      });
      setRecordElements(true);
      try {
        return texts(
          bar.Header.prototype.render.call(h, {
            notify() {},
            spawn() {},
            timer: { after() {} },
            focus_handle: () => null,
          }),
        );
      } finally {
        setRecordElements(false);
      }
    };

    // The page on show: the header names it and the explorer marks it.
    set("mp-view");
    expect(explorer().find((r) => r.key === "agt:templates")?.sel).toBe(true);
    expect(header()).toContain("Templates");

    // A terminal on show over the same page: the header names the terminal, and Templates is not marked.
    set("mp-terms");
    expect(explorer().find((r) => r.key === "agt:templates")?.sel).toBe(false);
    expect(explorer().some((r) => r.sel)).toBe(false);
    const drawn = header();
    for (const w of ["Terminals", "fleet-hq", "first-mate"])
      expect(drawn).toContain(w);
    expect(drawn).not.toContain("Templates");
    expect(drawn).not.toContain("How each kind of agent is built");
  });

  it("6: a name is not cut while room stands beside it", async () => {
    const bar = await import(url("toolbar.js"));
    // The brand, as measured in the pictures (322 and 323 pixels at a zoom of 1.2): with the window's dots in its row
    // the Tour chip gives way and the name is whole; without them both fit.
    const std = bar.brandFit({ w: 322, dots: true, zoom: 1.2 });
    expect(std.tour).toBe(false);
    const room = 322 / 1.2 - 98 - 37;
    expect(bar.BRAND.length * 0.6 * std.size).toBeLessThanOrEqual(room);
    expect(bar.brandFit({ w: 323, dots: false, zoom: 1.2 })).toEqual({
      tour: true,
      size: 13,
    });
    // Not measured yet: as it was.
    expect(bar.brandFit({ w: undefined, dots: true }).tour).toBe(true);
    // The breadcrumb: a narrow header leaves the section out so the name and the tab are whole; a wide one, a short
    // trail and a terminal's trail keep every crumb.
    const trail = ["Spacedocks", "FleetCommand", "Plan"];
    expect(bar.crumbsShown(trail, 835)).toEqual(["FleetCommand", "Plan"]);
    expect(bar.crumbsShown(trail, 1090)).toEqual(trail);
    expect(bar.crumbsShown(trail, undefined)).toEqual(trail);
    expect(bar.crumbsShown(["Agents", "Templates"], 835)).toEqual([
      "Agents",
      "Templates",
    ]);
    // The subtitle takes only the room left over: it no longer shares a shrink with the crumbs.
    expect(src("toolbar.js")).not.toContain("flex_shrink(60)");
  });

  it("3: the screen line the First Mate reads names the terminal on show, as the header does", () => {
    const v = { kind: "templates" };
    expect(lib.screenContext(v, { term: null })).toBe(
      "[Screen: page templates]",
    );
    expect(
      lib.screenContext(v, {
        term: { space: "fleet-hq", tab: "first-mate", address: "t1" },
      }),
    ).toBe("[Screen: terminal fleet-hq › first-mate]");
    expect(
      lib.screenContext(v, {
        fleet: "Home",
        term: { space: "fleet-hq", tab: null, address: null },
      }),
    ).toBe("[Screen: fleet Home · terminal fleet-hq]");
    // A terminal area that names nothing keeps the page's line.
    expect(
      lib.screenContext(v, { term: { space: null, tab: null, address: null } }),
    ).toBe("[Screen: page templates]");
  });
});
