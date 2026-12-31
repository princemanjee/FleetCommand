// The First Mate in FleetView. `fleetctl hq` labels its terminal fleet.role=first-mate; FleetView shows it as
// the First Mate (not as a Commander with no Task) and pins it at the top of the Agents tree and of the map.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { setExecHandler, setZoom } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

// Task P30.SS1.SH1.T132: the files of one Bun process share the mod and the stand-in fleetctl. fleet-view-data.test.ts leaves
// one that runs the real fleetctl and holds the whole process until it ends; the line sent below then waited in
// "screen sleep 10000" again and again, no timer of Bun's could run, and the run never ended. So this file has a
// stand-in of its own, and the line it sends is not kept for the next file.
beforeAll(() => {
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
});
afterAll(async () => {
  (await load("ownerkeep.js")).setBackupForTest(null);
});

const terminal = (over: Record<string, unknown>) => ({
  address: "t1",
  machine: null,
  name: "first-mate",
  app: "claude-code",
  state: "idle",
  msg: null,
  folder: "/work/alpha",
  fleet: "local",
  spacedock: "alpha",
  launched: "fleetcommand",
  role: "first-mate",
  task: null,
  ...over,
});

describe("fleet-view: the First Mate", () => {
  it("a terminal with fleet.role=first-mate is the First Mate, not a Commander", async () => {
    const lib = await load("lib.js");
    const mate = lib.terminalAgent(terminal({}));
    expect(mate.firstMate).toBe(true);
    expect(mate.commander).toBe(false);
    expect(mate.role).toBe("First Mate");
    expect(mate.outside).toBe(false);

    const commander = lib.terminalAgent(
      terminal({
        address: "t2",
        name: "cmd-p1",
        role: "commander",
        task: "P1",
      }),
    );
    expect(commander.firstMate).toBe(false);
    expect(commander.commander).toBe(true);
    expect(commander.role).toBe("commander");

    // The role only counts on a terminal FleetCommand launched.
    const outside = lib.terminalAgent(
      terminal({ address: "t3", launched: "outside", role: "first-mate" }),
    );
    expect(outside.firstMate).toBe(false);
    expect(outside.commander).toBe(false);
  });

  it("is first in the Agents tree, whatever its name sorts as", async () => {
    const lib = await load("lib.js");
    const sidebar = await load("sidebar.js");
    const agents = [
      lib.terminalAgent(
        terminal({ address: "t2", name: "alpha-cmd", role: "commander" }),
      ),
      lib.terminalAgent(terminal({ address: "t1", name: "zz-first-mate" })),
      lib.terminalAgent(
        terminal({ address: "t3", name: "beta-cmd", role: "commander" }),
      ),
    ];
    const project = { name: "alpha", slug: "alpha", fleet: "local", agents };
    expect(
      sidebar
        .allAgents([project])
        .map((x: { a: { name: string } }) => x.a.name),
    ).toEqual(["zz-first-mate", "alpha-cmd", "beta-cmd"]);
    expect(lib.mateFirst(agents[1], agents[0])).toBeLessThan(0);
    expect(lib.mateFirst(agents[0], agents[2])).toBe(0);
  });

  it("takes the first slot of its zone on the map", async () => {
    const map = await load("mapview.js");
    setZoom(1);
    const S = (
      globalThis as unknown as {
        __fvMap: {
          W: number;
          H: number;
          zoom: number;
          pan: { x: number; y: number };
          pos: Record<string, { u: number; v: number; hidden: boolean }>;
        };
      }
    ).__fvMap;
    S.W = 1500;
    S.H = 900;
    S.zoom = 1;
    S.pan = { x: 0, y: 0 };
    S.pos = {};
    const ship = (name: string, firstMate = false) => ({
      key: `alpha/${name}`,
      state: "waiting",
      zone: "waiting",
      a: { name, firstMate },
    });
    const ships = [
      ship("alpha-cmd"),
      ship("beta-cmd"),
      ship("zz-first-mate", true),
      ship("gamma-cmd"),
    ];
    map.packZones(map.fitShips(ships), ships);
    const at = (name: string) => S.pos[`alpha/${name}`];
    const mate = at("zz-first-mate");
    expect(mate?.hidden).toBe(false);
    for (const other of ["alpha-cmd", "beta-cmd", "gamma-cmd"]) {
      const o = at(other);
      // Slots fill left to right, top to bottom: the first one is the highest and leftmost.
      expect(
        (mate?.v as number) < (o?.v as number) ||
          ((mate?.v as number) === (o?.v as number) &&
            (mate?.u as number) < (o?.u as number)),
      ).toBe(true);
    }
  });
});

describe("fleet-view: the First Mate button", () => {
  it("brings the First Mate's terminal to the front from any space", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    mock.setAgentsList([
      { address: "t9", name: "cmd-x", space: "FleetCommand", tab_name: "x" },
      {
        address: "t11n",
        name: "first-mate",
        space: "fleet-hq",
        tab_name: "first-mate",
      },
    ]);
    mock.runCalls.length = 0;
    try {
      expect(lib.firstMateTerminal()?.address).toBe("t11n");
      expect(lib.showFirstMate()).toBe("shown");
      expect(mock.runCalls).toContainEqual({
        name: "agent.focus",
        args: { terminal: "t11n" },
      });
      expect(mock.runCalls).toContainEqual({
        name: "layout.select",
        args: { stack: "mp-center", child: "mp-terms" },
      });
      mock.setAgentsList([
        { address: "t9", name: "cmd-x", space: "FleetCommand", tab_name: "x" },
      ]);
      mock.runCalls.length = 0;
      if (lib.firstMateTerminal() === null) {
        expect(lib.showFirstMate()).toBe("none");
        expect(mock.runCalls.some((c) => c.name === "agent.focus")).toBe(false);
      }
    } finally {
      mock.setAgentsList([]);
    }
  });

  it("the header shows the button on every page", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(joinPath(p, modDir, "toolbar.js"), "utf8");
    expect(src).toContain("mp-h-first-mate");
    expect(src).toContain("showFirstMate(fm)");
  });
});

describe("fleet-view: the terminal button on the First Mate's page", () => {
  it("shows the First Mate, not the lead agent of the open space", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    mock.setAgentsList([
      { address: "t9", name: "cmd-x", space: "FleetCommand", tab_name: "x" },
      {
        address: "t11n",
        name: "first-mate",
        space: "fleet-hq",
        tab_name: "first-mate",
      },
    ]);
    mock.runCalls.length = 0;
    try {
      const project = {
        slug: "sd-fc",
        name: "FleetCommand",
        agents: [{ name: "first-mate", firstMate: true, address: "t11n" }],
      };
      const v = {
        kind: "project",
        slug: "sd-fc",
        tab: "agent",
        agent: "first-mate",
      };
      expect(lib.terminalButton(project, v)).toBe("shown");
      expect(mock.runCalls).toContainEqual({
        name: "agent.focus",
        args: { terminal: "t11n" },
      });
      expect(
        mock.runCalls.some(
          (c) =>
            c.name === "agent.focus" &&
            (c.args as { terminal: string }).terminal === "t9",
        ),
      ).toBe(false);
    } finally {
      mock.setAgentsList([]);
    }
  });
});

describe("fleet-view: the header on a narrow screen", () => {
  it("goes to two rows below the narrow width, so no control falls off the edge", async () => {
    const bar = await load("toolbar.js");
    expect(bar.headerTwoRows(1200)).toBe(false);
    expect(bar.headerTwoRows(bar.HEADER_NARROW - 1)).toBe(true);
    expect(bar.headerTwoRows(undefined)).toBe(false);
    expect(bar.HEADER_DOUBLE).toBeGreaterThan(bar.HEADER_SINGLE);
  });
});

describe("fleet-view: a First Mate on every machine", () => {
  it("lists this machine's First Mate and the other machine's, and opens the remote one over the page", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    mock.setAgentsList([
      {
        address: "t11n",
        name: "first-mate",
        space: "fleet-hq",
        tab_name: "first-mate",
      },
    ]);
    mock.runCalls.length = 0;
    try {
      const list = [
        terminal({ address: "t11n", machine: null }),
        terminal({
          address: "Prince-Desktop/t4",
          machine: "Prince-Desktop",
          fleet: "Prince-Desktop",
        }),
      ];
      const fms = lib.firstMates(list);
      expect(fms.map((x: { label: string }) => x.label)).toEqual([
        "First Mate",
        "First Mate · Prince-Desktop",
      ]);
      expect(lib.showFirstMate(fms[1])).toBe("shown");
      // P1.SS2.SH1.T17: another machine's First Mate opens look-only at its own size, never a resizing peek.
      expect(
        mock.runCalls.some((c: { name: string }) => c.name === "terminal.peek"),
      ).toBe(false);
      expect(mock.openOverlayCalls.at(-1)?.props).toEqual({
        role: "termpeek",
        terminal: "Prince-Desktop/t4",
        name: "First Mate · Prince-Desktop",
      });
    } finally {
      mock.setAgentsList([]);
    }
  });
});

describe("fleet-view: the First Mate button reaches the First Mate that is running (P8.SS1.SH1.T41)", () => {
  it("before the fleet list loads: the core's First Mate terminal, never a sub-agent, a remote one or another agent of its space", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    // The agents list holds the First Mate's sub-agent and a worker in the First Mate's space ahead of it.
    mock.setAgentsList([
      { address: "t7x", space: "fleet-hq", tab_name: "scratch" },
      { address: "t6w", space: "fleet-hq", tab_name: "first-mate" },
    ]);
    mock.setTerminalsList([
      {
        address: "Mac/t9",
        name: "first-mate",
        state: "live",
        labels: { "fleet.role": "first-mate" },
      },
      { address: "t7x", name: "helper", state: "live", parent: "t6w" },
      { address: "t5a", name: "first-mate", state: "finished" },
      {
        address: "t6w",
        name: "first-mate",
        state: "live",
        labels: { "fleet.role": "first-mate", "herdr.space": "fleet-hq" },
      },
    ]);
    try {
      expect(lib.firstMateTerminal()?.address).toBe("t6w");
      // Without the core's list: the agent in the First Mate's space and tab, not the first one of its space.
      mock.setTerminalsList([]);
      expect(lib.firstMateTerminal()?.address).toBe("t6w");
    } finally {
      mock.setAgentsList([]);
      mock.setTerminalsList([]);
    }
  });

  it("a conversation opened earlier goes to the First Mate as it runs now, not the address kept from the press", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    mock.setTerminalsList([
      {
        address: "t8b",
        name: "first-mate",
        state: "live",
        labels: { "fleet.role": "first-mate" },
      },
    ]);
    try {
      const kept = { address: "t6w", name: "first-mate", machine: null };
      expect(lib.liveFirstMate(kept)?.address).toBe("t8b");
      mock.setTerminalsList([]);
      mock.setAgentsList([]);
      expect(lib.liveFirstMate(kept)).toBeNull();
    } finally {
      mock.setTerminalsList([]);
    }
  });

  it("on another machine's page the button names that machine's First Mate, and says plainly when none runs there", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    mock.setTerminalsList([
      {
        address: "t6w",
        name: "first-mate",
        state: "live",
        labels: { "fleet.role": "first-mate" },
      },
    ]);
    mock.runCalls.length = 0;
    try {
      // This machine's page: this machine's First Mate, called plainly "First Mate".
      const home = lib.firstMates([], "local");
      expect(home.map((x: { label: string }) => x.label)).toEqual([
        "First Mate",
      ]);
      expect(home[0].address).toBe("t6w");
      // The Mac's page with no First Mate on the Mac: its button comes first and says so; nothing is sent.
      const away = lib.firstMates([], "Mac");
      expect(away[0]).toMatchObject({
        none: true,
        machine: "Mac",
        label: "First Mate · Mac",
      });
      expect(away[1].address).toBe("t6w");
      expect(away[1].label).not.toBe("First Mate");
      mock.sharedStore.delete("mp.fmTalk");
      expect(lib.talkToFirstMate(away[0])).toBe("none");
      expect(lib.showFirstMate(away[0])).toBe("none");
      expect(mock.sharedStore.get("mp.fmTalk")).toBeUndefined();
      expect(mock.runCalls.length).toBe(0);
      // The Mac's page with the Mac's First Mate running: that one first.
      const macList = [
        terminal({ address: "Mac/t9", machine: "Mac", fleet: "Mac" }),
      ];
      const withMac = lib.firstMates(macList, "Mac");
      expect(withMac[0]).toMatchObject({
        address: "Mac/t9",
        label: "First Mate · Mac",
      });
      expect(lib.pageFleet({ kind: "project", slug: "Mac:FleetCommand" })).toBe(
        "Mac",
      );
      expect(
        lib.pageFleet({ kind: "project", slug: "local:FleetCommand" }),
      ).toBe("local");
    } finally {
      mock.setTerminalsList([]);
    }
  });
});

describe("fleet-view: the composer while the First Mate pill is on (P8.SS1.SH1.T41)", () => {
  it("says 'Message the First Mate', and goes back to the team's composer when the pill is closed", async () => {
    const { Chat } = await load("chat.js");
    const team = { name: "team", value: () => "" };
    const fm = { name: "fm", value: () => "" };
    const self = {
      teamInput: team,
      fmInput: fm,
      input: team,
      fmTo: { name: "first-mate" } as unknown,
      events: [],
      tab: "chat",
      scroll: { scroll_to_item: () => {} },
      visible: Chat.prototype.visible,
      pickInput: Chat.prototype.pickInput,
    };
    self.pickInput();
    expect(self.input).toBe(fm);
    Chat.prototype.leaveFirstMate.call(self);
    expect(self.input).toBe(team);
    const { readFileSync } = await import("node:fs");
    const chat = readFileSync(joinPath(p, modDir, "chat.js"), "utf8");
    expect(chat).toContain('placeholder: "Message the First Mate…');
    expect(chat).toContain('placeholder: "Message the team…');
  });
});

describe("fleet-view: the terminal button with no agent picked", () => {
  it("never opens the First Mate: it has its own button", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    mock.setAgentsList([
      {
        address: "Mac-Studio/t11r",
        name: "cmd-p1.ss2.sh1.t1",
        space: "FleetCommand",
        tab_name: "x",
      },
      {
        address: "t3",
        name: "first-mate",
        space: "fleet-hq",
        tab_name: "first-mate",
      },
    ]);
    mock.runCalls.length = 0;
    try {
      expect(
        lib.terminalButton(null, {
          kind: "project",
          slug: "sd",
          tab: "activity",
        }),
      ).not.toBe("shown");
      expect(
        mock.runCalls.some(
          (c) =>
            c.name === "agent.focus" &&
            (c.args as { terminal: string }).terminal === "t3",
        ),
      ).toBe(false);
      // The First Mate's own button is the one that opens it.
      expect(lib.showFirstMate()).toBe("shown");
      expect(mock.runCalls).toContainEqual({
        name: "agent.focus",
        args: { terminal: "t3" },
      });
    } finally {
      mock.setAgentsList([]);
    }
  });
  it("the header has a First Mate terminal button, always shown", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(joinPath(p, modDir, "toolbar.js"), "utf8");
    expect(src).toContain("mp-h-fm-terminal");
    expect(src).toContain(".on_click(() => showFirstMate())");
  });
  it("the First Mate terminal button shows the Vulcan salute icon, and only it does", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(joinPath(p, modDir, "toolbar.js"), "utf8");
    const btn = src.slice(src.indexOf('id("mp-h-fm-terminal")'));
    const end = btn.indexOf("mp-h-first-mate");
    expect(btn.slice(0, end)).toContain(
      'barPicture("first-mate-terminal.png")',
    );
    expect(src.split("first-mate-terminal.png").length).toBe(2);
    const png = readFileSync(
      joinPath(p, modDir, "icons", "first-mate-terminal.png"),
    );
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(128);
    expect(png.readUInt32BE(20)).toBe(128);
  });
});

describe("fleet-view: talk to the First Mate from any screen", () => {
  it("describes the screen: fleet, spacedock, page, selected task and agent", async () => {
    const lib = await load("lib.js");
    expect(
      lib.screenContext(
        { kind: "project", slug: "alpha", tab: "agent", agent: "cmd-x" },
        { fleet: "Prince-Desktop", project: "Alpha", task: "T3" },
      ),
    ).toBe(
      "[Screen: fleet Prince-Desktop · spacedock Alpha · page agent · task T3 · agent cmd-x]",
    );
    expect(lib.screenContext({ kind: "dashboard" }, {})).toBe(
      "[Screen: page dashboard]",
    );
  });

  it("names pages outside a spacedock fully: their tab, machine, plan and the spacedock they are about (P1.SS2.SH1.T6)", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    mock.sharedStore.delete("mp.taskPanel");
    expect(
      lib.screenContext({ kind: "vm", name: "Mac-Studio", tab: "editor" }, {}),
    ).toBe("[Screen: page vm editor · machine Mac-Studio]");
    expect(
      lib.screenContext(
        { kind: "artifacts", tab: "map", plan: "FleetCommand plan" },
        {},
      ),
    ).toBe("[Screen: page artifacts map · plan FleetCommand plan]");
    expect(lib.screenContext({ kind: "decisions", slug: "alpha" }, {})).toBe(
      "[Screen: spacedock alpha · page decisions]",
    );
    mock.sharedStore.set("mp.taskPanel", { slug: "alpha", id: "P1.T2" });
    try {
      expect(
        lib.screenContext({ kind: "project", slug: "alpha", tab: "tasks" }, {}),
      ).toBe("[Screen: spacedock alpha · page tasks · task P1.T2]");
    } finally {
      mock.sharedStore.delete("mp.taskPanel");
    }
  });

  it("a message carries the screen it is sent from, not the one the button was pressed on (P1.SS2.SH1.T6)", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const { Chat } = await load("chat.js");
    // A First Mate named apart, so what this send logs stays out of the other tests' "fm:first-mate" conversation.
    mock.setTerminalsList([
      {
        address: "t11n",
        name: "fm-t6",
        state: "live",
        labels: { "fleet.role": "first-mate" },
      },
    ]);
    const sent: string[][] = [];
    mock.setHcHandler(async (args) => {
      sent.push(args);
      return { code: 0, stdout: "", stderr: "" };
    });
    mock.sharedStore.set("mp.fleet", "all");
    mock.sharedStore.set("mp.view", { kind: "dashboard" });
    try {
      const fm = {
        address: "t11n",
        name: "first-mate",
        machine: null,
        label: "First Mate",
      };
      (await load("lib.js")).talkToFirstMate(fm);
      const talk = mock.sharedStore.get("mp.fmTalk") as Record<string, unknown>;
      expect(talk.context).toBe("[Screen: page dashboard]");
      // The owner then opens a spacedock's agent page and writes.
      mock.sharedStore.set("mp.view", {
        kind: "project",
        slug: "alpha",
        tab: "agent",
        agent: "cmd-x",
      });
      let input = "";
      const self = {
        fmTo: { ...talk },
        input: {
          set_value: (v: string) => {
            input = v;
          },
          value: () => input,
        },
        draft: "",
        scroll: { scroll_to_item: () => {} },
        visible: () => [],
        // Keeping the line in the ledger (task P10.SS1.SH1.T132) is test/fleet-view-t132-first-mate-kept.test.ts's to check.
        keepFirstMateLine: () => {},
      };
      let done: Promise<unknown> = Promise.resolve();
      const cx = {
        spawn: (f: (cx: unknown) => Promise<unknown>) => {
          done = f({
            notify() {},
            timer: { every: () => ({ cancel() {} }) },
          });
        },
        notify() {},
      };
      Chat.prototype.sendFirstMate.call(self, cx, "what is this one doing?");
      await done;
      const send = sent.find((a) => a[0] === "send");
      expect(send?.slice(1, 3)).toEqual(["--json", "t11n"]);
      expect(send?.[3]).toBe(
        "[Screen: spacedock alpha · page agent · agent cmd-x]\nwhat is this one doing?",
      );
      expect(self.fmTo.context).toBe(
        "[Screen: spacedock alpha · page agent · agent cmd-x]",
      );
    } finally {
      mock.resetHcHandler();
      mock.setTerminalsList([]);
      mock.sharedStore.delete("mp.fmTalk");
      mock.sharedStore.set("mp.view", { kind: "dashboard" });
    }
  });

  it("the conversation reaches the First Mate's terminal too: the pill has a terminal button (P1.SS2.SH1.T6)", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const { Chat } = await load("chat.js");
    mock.setAgentsList([
      {
        address: "t11n",
        name: "first-mate",
        space: "fleet-hq",
        tab_name: "first-mate",
      },
    ]);
    mock.runCalls.length = 0;
    try {
      const self = {
        fmTo: {
          address: "t3",
          name: "first-mate",
          machine: null,
          label: "First Mate",
        },
      };
      // The First Mate was restarted since the press (t3 -> t11n): its terminal as it runs now is shown.
      expect(Chat.prototype.showFirstMateTerminal.call(self)).toBe("shown");
      expect(mock.runCalls).toContainEqual({
        name: "agent.focus",
        args: { terminal: "t11n" },
      });
      mock.setAgentsList([]);
      expect(Chat.prototype.showFirstMateTerminal.call(self)).toBe("none");
      const away = {
        fmTo: {
          address: "mac/t2",
          name: "first-mate",
          machine: "mac",
          label: "First Mate · mac",
        },
      };
      expect(Chat.prototype.showFirstMateTerminal.call(away)).toBe("none");
      const { readFileSync } = await import("node:fs");
      const chat = readFileSync(joinPath(p, modDir, "chat.js"), "utf8");
      expect(chat).toContain(
        '"mp-chat-fm-term", "terminal", () => this.showFirstMateTerminal()',
      );
    } finally {
      mock.setAgentsList([]);
    }
  });

  it("first-mate-say:<text> opens the conversation and sends from it, the owner's draft kept (P1.SS2.SH1.T6)", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const palette = await load("palette.js");
    const { Chat } = await load("chat.js");
    mock.setTerminalsList([
      {
        address: "t11n",
        name: "fm-t6",
        state: "live",
        labels: { "fleet.role": "first-mate" },
      },
    ]);
    const sent: string[][] = [];
    mock.setHcHandler(async (args) => {
      sent.push(args);
      return { code: 0, stdout: "", stderr: "" };
    });
    mock.sharedStore.set("mp.fleet", "all");
    mock.sharedStore.set("mp.view", { kind: "spend" });
    try {
      palette.runCommand("first-mate-say:which agents cost most today?");
      await new Promise((r) => setTimeout(r, 20));
      expect(
        (mock.sharedStore.get("mp.fmTalk") as Record<string, unknown>).address,
      ).toBe("t11n");
      expect(
        (mock.sharedStore.get("mp.fmSay") as Record<string, unknown>).text,
      ).toBe("which agents cost most today?");
      let input = "half-written line";
      const self = {
        fmTo: { ...(mock.sharedStore.get("mp.fmTalk") as object) },
        input: {
          set_value: (v: string) => {
            input = v;
          },
          value: () => input,
        },
        draft: input,
        scroll: { scroll_to_item: () => {} },
        visible: () => [],
        // Keeping the line in the ledger (task P10.SS1.SH1.T132) is test/fleet-view-t132-first-mate-kept.test.ts's to check.
        keepFirstMateLine: () => {},
      };
      let done: Promise<unknown> = Promise.resolve();
      const cx = {
        spawn: (f: (cx: unknown) => Promise<unknown>) => {
          done = f({
            notify() {},
            timer: { every: () => ({ cancel() {} }) },
          });
        },
        notify() {},
      };
      Chat.prototype.sendFirstMate.call(
        self,
        cx,
        "which agents cost most today?",
        true,
      );
      await done;
      expect(sent.find((a) => a[0] === "send")?.slice(1, 2)).toEqual([
        "--json",
      ]);
      expect(sent.find((a) => a[0] === "send")?.[3]).toBe(
        "[Screen: page spend]\nwhich agents cost most today?",
      );
      expect(input).toBe("half-written line");
    } finally {
      mock.resetHcHandler();
      mock.setTerminalsList([]);
      mock.sharedStore.delete("mp.fmTalk");
      mock.sharedStore.delete("mp.fmSay");
      mock.sharedStore.set("mp.view", { kind: "dashboard" });
    }
  });

  it("reads the First Mate's answer from its terminal: words after the prompt, not tool calls (P1.SS2.SH1.T6)", async () => {
    const lib = await load("lib.js");
    const ctx = "[Screen: page spend]";
    // Windows Claude Code (●), the turn over: a later prompt follows.
    const pc = [
      "● Earlier answer to something else.",
      "",
      `❯ ${ctx}`,
      "  TEST T6 (1 of 2): please reply",
      "",
      "● Checking the ledger first.",
      "",
      "● PowerShell(fleetctl status)",
      "  ⎿  ok",
      "     (2s)",
      "",
      "● Fleet Admiral, got T6 1. It arrived with the Spend page.",
      "  Second line of the same answer.",
      "",
      "  A second paragraph.",
      "",
      "❯ [Screen: page tasks]",
      "  next message",
    ].join("\n");
    expect(lib.firstMateReply(pc, ctx)).toEqual({
      text: "Fleet Admiral, got T6 1. It arrived with the Spend page.\nSecond line of the same answer.\n\nA second paragraph.",
      done: true,
    });
    // macOS (⏺), still in its turn (the input box follows), with a collapsed tool line.
    const mac = [
      `❯ ${ctx}`,
      "  hello",
      "",
      "⏺ Looking.",
      "",
      "  Ran 2 shell commands",
      "",
      "────────────────────────",
      "❯",
    ].join("\n");
    expect(lib.firstMateReply(mac, ctx)).toEqual({
      text: "Looking.",
      done: false,
    });
    // Not answered yet, or the prompt is not on the screen.
    expect(
      lib.firstMateReply(`❯ ${ctx}\n  hi\n\n──────────────`, ctx).text,
    ).toBeNull();
    expect(lib.firstMateReply("● something", ctx)).toEqual({
      text: null,
      done: false,
    });
  });

  it("the chat shows the answer once the First Mate's turn is over (P1.SS2.SH1.T6)", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    const ctx = "[Screen: page spend]";
    const screens = [
      { why: "working", text: `❯ ${ctx}\n  hi\n\n● Half an answ` },
      {
        complete: true,
        how: "stitched",
        text: `❯ ${ctx}\n  hi\n\n● Got it.\n\n──────────\n❯`,
      },
    ];
    const reads: string[][] = [];
    mock.setHcHandler(async (args) => {
      reads.push(args);
      return {
        code: 0,
        stdout: JSON.stringify(screens.shift() ?? {}),
        stderr: "",
      };
    });
    const ticks: Array<(cx: unknown) => void> = [];
    const pending: Promise<unknown>[] = [];
    const cx = {
      timer: {
        every: (_ms: number, f: (cx: unknown) => void) => {
          ticks.push(f);
          return { cancel() {} };
        },
      },
      spawn: (f: (cx: unknown) => Promise<unknown>) => {
        pending.push(f(cx));
      },
      notify() {},
    };
    const got: string[] = [];
    try {
      lib.watchFirstMateReply(
        cx,
        { address: "prince-desktop/t7r" },
        ctx,
        (text: string) => got.push(text),
      );
      for (let i = 0; i < 3; i++) {
        ticks[0]?.(cx);
        await Promise.all(pending.splice(0));
      }
      expect(got).toEqual(["Got it."]);
      expect(reads[0]).toEqual([
        "read",
        "--json",
        "--lines",
        "3000",
        "prince-desktop/t7r",
      ]);
      expect(reads.length).toBe(2); // it stops once the answer is in
      const { readFileSync } = await import("node:fs");
      const chat = readFileSync(joinPath(p, modDir, "chat.js"), "utf8");
      expect(chat).toContain("watchFirstMateReply(cx, f, context");
      expect(chat).toContain(
        '{ from: f.name, to: "ty", text: answer, fm: true }',
      );
    } finally {
      mock.resetHcHandler();
    }
  });

  it("the line under the composer wraps instead of cutting off the screen (P1.SS2.SH1.T6)", async () => {
    const { readFileSync } = await import("node:fs");
    const chat = readFileSync(joinPath(p, modDir, "chat.js"), "utf8");
    const hint = chat.slice(
      chat.indexOf("  teamHint(t) {"),
      chat.indexOf(
        "const p = this.project, lead = leadOf(p);",
        chat.indexOf("  teamHint(t) {"),
      ),
    );
    expect(hint).toContain("whitespace_normal()");
    expect(hint).not.toContain("truncate()");
    expect(hint).toContain("typed into its terminal with ${screenContext()}");
  });

  it("asking to talk puts the First Mate in the chat with the screen attached", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    mock.sharedStore.set("mp.view", { kind: "settings" });
    mock.sharedStore.set("mp.fleet", "all");
    mock.runCalls.length = 0;
    const fm = {
      address: "t11n",
      name: "first-mate",
      machine: null,
      remote: false,
      label: "First Mate",
    };
    expect(lib.talkToFirstMate(fm)).toBe("opened");
    const talk = mock.sharedStore.get("mp.fmTalk") as Record<string, unknown>;
    expect(talk.address).toBe("t11n");
    expect(talk.context).toBe("[Screen: page settings]");
    expect(lib.firstMateMessage(talk.context as string, "hello")).toBe(
      "[Screen: page settings]\nhello",
    );
    mock.sharedStore.delete("mp.fmTalk");
  });

  it("the header button opens the conversation, and the chat sends it to that First Mate", async () => {
    const { readFileSync } = await import("node:fs");
    const bar = readFileSync(joinPath(p, modDir, "toolbar.js"), "utf8");
    const chat = readFileSync(joinPath(p, modDir, "chat.js"), "utf8");
    expect(bar).toContain("talkFromHeader(fm, cx)");
    expect(chat).toContain("mp.fmTalk");
    expect(chat).toContain("firstMateMessage");
  });

  it("the header button shows a hidden chat column (P8.SS1.SH1.T37: the press did nothing)", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const bar = await load("toolbar.js");
    const fm = {
      address: "t11n",
      name: "first-mate",
      machine: null,
      remote: false,
      label: "First Mate",
    };
    const cx = { timer: { after: (_ms: number, f: () => void) => f() } };
    mock.sharedStore.set("mp.chatHidden", true);
    mock.runCalls.length = 0;
    try {
      expect(bar.talkFromHeader(fm, cx)).toBe("opened");
      expect(
        (mock.sharedStore.get("mp.fmTalk") as Record<string, unknown>).address,
      ).toBe("t11n");
      const names = mock.runCalls.map((c) => c.name);
      expect(JSON.stringify(names)).toContain("layout.show");
      expect(mock.sharedStore.get("mp.chatHidden")).toBe(false);
    } finally {
      mock.sharedStore.delete("mp.fmTalk");
      mock.sharedStore.delete("mp.chatHidden");
    }
  });

  it("with the First Mate targeted the chat shows that conversation, not the project picker (P8.SS1.SH1.T34)", async () => {
    const { Chat } = await load("chat.js");
    const lib = await load("lib.js");
    lib.logLocalChat("fm:first-mate", {
      to: "first-mate",
      text: "what is running?",
      ts: "2026-11-27T20:00:00.000Z",
    });
    const events = [
      {
        type: "task",
        from: "cmd-x",
        to: "all",
        text: "working",
        ts: "2026-11-27T19:59:00.000Z",
      },
      {
        type: "message",
        from: "first-mate",
        to: "ty",
        text: "Three Commanders.",
        ts: "2026-11-27T20:01:00.000Z",
      },
      {
        type: "message",
        from: "ty",
        to: "all",
        text: "team note",
        ts: "2026-11-27T20:02:00.000Z",
      },
    ];
    const list = Chat.prototype.visible.call({
      fmTo: { name: "first-mate" },
      events,
      tab: "chat",
    });
    // The owner's own line to the team is a line to the First Mate when it answers the team (no lead), so it stays
    // in this conversation (task P4.SS1.SH1.T2); the Commander's task line does not.
    expect(list.map((e: { text: string }) => e.text)).toEqual([
      "what is running?",
      "Three Commanders.",
      "team note",
    ]);
    const { readFileSync } = await import("node:fs");
    const chat = readFileSync(joinPath(p, modDir, "chat.js"), "utf8");
    // Also not while a saved list shows before the project is loaded (task P10.SS1.SH1.T176), nor while the chat is the
    // First Mate conversation with no First Mate running (task P30.SS1.SH1.T91).
    expect(chat).toContain(
      ".when(!p && !this.fmTo && !this.openingList() && !home, (el) => el.child(read(this.picker(t))))",
    );
  });

  it("pressing × on the First Mate pill goes back to the team chat at its newest line (P8.SS1.SH1.T38)", async () => {
    const { Chat } = await load("chat.js");
    const events = Array.from({ length: 5 }, (_, i) => ({
      type: "message",
      from: "ty",
      to: "all",
      text: `team ${i}`,
      ts: `2026-11-27T20:0${i}:00.000Z`,
    }));
    const scrolled: number[] = [];
    const self = {
      fmTo: { name: "first-mate" },
      events,
      tab: "chat",
      filter: null,
      pair: null,
      scroll: { scroll_to_item: (i: number) => scrolled.push(i) },
      visible: Chat.prototype.visible,
    };
    Chat.prototype.leaveFirstMate.call(self);
    expect(self.fmTo).toBeNull();
    expect(scrolled).toEqual([5]); // the mark after the fifth line
    const { readFileSync } = await import("node:fs");
    const chat = readFileSync(joinPath(p, modDir, "chat.js"), "utf8");
    expect(chat).toContain(
      ".on_click((_e, cx) => { this.leaveFirstMate(); this.reload(cx); cx.notify(); })",
    );
  });
});

describe("fleet-view: the terminal button with no First Mate in FleetCommand", () => {
  it("answers none, with a message and a Start First Mate row that runs fleetctl hq", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    const actions = await load("actions.js");
    mock.setAgentsList([]);
    try {
      expect(lib.firstMateTerminal()).toBeNull();
      expect(lib.terminalButton(null, null)).toBe("none");
      expect(lib.showFirstMate()).toBe("none");
      // Task P30.SS1.SH1.T96: the conversation opens, says that none runs and keeps what is written for it.
      expect(lib.talkToFirstMate()).toBe("opened");
      expect(
        (mock.sharedStore.get("mp.fmTalk") as { address: unknown }).address,
      ).toBeNull();
      mock.sharedStore.delete("mp.fmTalk");
      const list = await actions.actionsFor({ kind: "nofirstmate" });
      expect(list.title).toContain("No First Mate");
      const start = list.items.find(
        (i: { id: string }) => i.id === "start-first-mate",
      );
      expect(start?.title).toBe("Start First Mate");
      // It opens or focuses a window, so the list asks for a second Enter first.
      expect(start?.danger).toBe(true);
      expect(start?.sub).toContain("fleetctl hq");
    } finally {
      mock.setAgentsList([]);
    }
  });
});
