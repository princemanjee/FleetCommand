// Tasks P2.SS1.SH1.T73 & P10.SS1.SH1.T72: every agent shows its machine, harness and model.
import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runAgentCommand } from "../src/agent-cli.ts";
import { modelOf, routeOf } from "../src/agent-model.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { agentTerminals } from "../src/screen-terminals.ts";
import {
  type RecordedElement,
  setProps,
  setRecordElements,
  setTerminalsList,
} from "./herdr-mod-mock.ts";

interface Tags {
  harness: string;
  short: string;
  model: string;
}

const modUrl = (file: string) =>
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href;

// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const lib: any = await import(modUrl("lib.js"));
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const vmview: any = await import(modUrl("vmview.js"));
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const activityview: any = await import(modUrl("activityview.js"));
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const agentsview: any = await import(modUrl("agentsview.js"));
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const topologyview: any = await import(modUrl("topologyview.js"));
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const tasksview: any = await import(modUrl("tasksview.js"));
// biome-ignore lint/suspicious/noExplicitAny: FleetView modules are plain JS
const termpeek: any = await import(modUrl("termpeek.js"));

const terminal = (over: Record<string, unknown>) =>
  ({
    address: "prince-desktop/t147",
    state: "live",
    cwd: "/w",
    argv: [],
    labels: { "fleet.role": "commander" },
    ...over,
  }) as unknown as Terminal;

/** Collect every plain string child from a recorded gpui element tree. */
function texts(node: unknown, out: string[] = []): string[] {
  if (typeof node === "string") {
    out.push(node);
    return out;
  }
  if (Array.isArray(node)) {
    for (const x of node) texts(x, out);
    return out;
  }
  const ops = (node as RecordedElement | null)?.__ops;
  if (!Array.isArray(ops)) return out;
  for (const [op, args] of ops) {
    if (op === "child" || op === "children") texts(args[0], out);
  }
  return out;
}

const theme = {
  foreground: "#fff",
  muted: "#aaa",
  dim: "#777",
  accent: "#48f",
  accent_foreground: "#fff",
  border: "#333",
  surface: "#222",
  raised: "#282828",
  hover: "#333",
  selected: "#3a3a3a",
  background: "#111",
  popover: "#222",
  input: "#444",
  chrome: "#181818",
  canvas: "#141414",
};

const noopCx = {
  spawn: () => {},
  notify: () => {},
  timer: { after: () => ({ cancel: () => {} }) },
};

afterEach(() => {
  setRecordElements(false);
  setTerminalsList([]);
  setProps({});
  const store = (globalThis as { __fvStore?: { fleet?: unknown } }).__fvStore;
  if (store) store.fleet = null;
});

describe("machine tags", () => {
  it("names every fleet machine, from another machine and from itself", () => {
    const tag = (m: string) => lib.machineShort(m, "macos", []);
    expect(tag("rog")).toBe("ROG");
    expect(tag("prince-desktop")).toBe("PC");
    // Not "sample", the cut beginning of the name (task P30.SS2.SH3.T3).
    expect(tag("sample-pc")).toBe("PC");
    expect(tag("macstudios-mac-studio")).toBe("Mac");
    expect(tag("fc-arch")).toBe("Arch");
    expect(tag("fc-debian")).toBe("Debian");
    expect(tag("fc-fedora")).toBe("Fedora");
    expect(tag("fc-rocky")).toBe("Rocky");
    expect(tag("fc-ubuntu")).toBe("Ubuntu");
    expect(tag("fc-ubuntu-x64")).toBe("Ubuntu x64");
    expect(tag("fc-kali")).toBe("Kali");
    const rog = ["LAPTOP-TP0NNL4L", "LAPTOP-TP0NNL4L"];
    expect(lib.machineShort(null, "windows", rog)).toBe("ROG");
    expect(lib.machineShort("local", "windows", rog)).toBe("ROG");
    expect(lib.machineShort(null, "windows", ["windows", "PC-1"])).toBe("PC");
    expect(lib.machineShort("local", "windows", ["windows", "PC-1"])).toBe(
      "PC",
    );
  });
});

describe("harness and model tags", () => {
  it("reads the model and harness of a dispatched agent on any machine", () => {
    const [agy, labelled, inlineEq] = agentTerminals(
      [
        terminal({
          argv: ["agy", "--model", "gemini-4-neon-high", "-i", "brief"],
          labels: {
            "fleet.role": "commander",
            "fleet.class": "antigravity",
          },
        }),
        terminal({
          address: "t2",
          argv: ["pwsh.exe", "-NoExit"],
          labels: {
            "fleet.role": "commander",
            "fleet.class": "claude-code",
            "fleet.model": "claude-opus-5-5",
          },
        }),
        terminal({
          address: "rog/t3",
          argv: ["node", "cli.js", "--model=claude-sonnet-5-5"],
          labels: {
            "fleet.role": "commander",
            "fleet.class": "claude-code",
          },
        }),
      ],
      [],
    );
    expect(lib.harnessTags({ ...agy })).toMatchObject({
      harness: "Antigravity",
      model: "Gemini 4 Neon",
    });
    expect(lib.harnessTags({ ...labelled })).toMatchObject({
      harness: "Claude Code",
      model: "Opus 5.5",
    });
    expect(lib.harnessTags({ ...inlineEq })).toMatchObject({
      harness: "Claude Code",
      model: "Sonnet 5.5",
    });
    expect(
      modelOf(terminal({ argv: ["node", "x.js", "--model=opus-5-5"] })),
    ).toBe("opus-5-5");
  });

  it("says OmniRoute, local and default model, and handles Windows exe names", () => {
    expect(
      lib.harnessTags({
        harness: "opencode",
        model: "starfleet/omlx/Qwen3-Coder-30B",
        route: "starfleet",
      }),
    ).toMatchObject({
      harness: "OpenCode · OmniRoute",
      model: "Qwen3-Coder-30B",
    });
    expect(
      lib.harnessTags({
        harness: "opencode",
        model: "omniroute/local-coder",
      }),
    ).toMatchObject({
      harness: "OpenCode · OmniRoute",
      model: "local-coder",
    });
    expect(
      lib.harnessTags({
        harness: "opencode",
        model: "fleet_local/qwen3-coder-30b-thinking",
      }),
    ).toMatchObject({
      harness: "OpenCode · local",
      model: "qwen3-coder-30b-thinking",
    });
    expect(
      routeOf(
        terminal({
          labels: {
            "fleet.class": "opencode",
            "fleet.model": "omniroute/local-coder",
          },
        }),
      ),
    ).toBe("starfleet");
    expect(
      routeOf(
        terminal({
          labels: {
            "fleet.class": "opencode",
            "fleet.model": "fleet_local/Qwen3-Coder-30B",
          },
        }),
      ),
    ).toBe("local");
    expect(
      lib.harnessTags({ harness: "codex", model: "q3", route: "local" }),
    ).toMatchObject({ harness: "Codex · local" });
    expect(
      lib.harnessTags({ app: "agy.EXE", model: "gemini-4-neon-high" }),
    ).toMatchObject({
      harness: "Antigravity",
      model: "Gemini 4 Neon",
    });
    expect(lib.toolName("opencode")).toBe("OpenCode");
    expect(lib.harnessTags({ class: "claude-code" })?.model).toBe(
      "default model",
    );
    expect(lib.harnessTags({ app: "zsh" })).toBeNull();
  });

  it("preserves the agent row's model and route when a terminal record lacks them", () => {
    const tags: Tags | null = lib.agentTags(
      {
        class: "antigravity",
        model: "claude-opus-5-5-high",
        term: {
          address: "t99",
          harness: "antigravity",
          model: null,
          route: null,
        },
      },
      null,
    );
    expect(tags).toMatchObject({ harness: "Antigravity", model: "Opus 5.5" });
  });

  it("prints the MODEL column in `fleetctl agent ls`", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const session = {
      request: async (method: string) => {
        if (method === "hello")
          return { generation: 1, core: {}, features: [], methods: [] };
        if (method === "terminal.list") {
          return {
            terminals: [
              terminal({
                address: "rog/t4",
                name: "cmd-p10.ss1.sh1.t72",
                labels: {
                  "fleet.class": "antigravity",
                  "fleet.model": "gemini-4-neon-high",
                },
                status: { state: "working" },
              }),
            ],
          };
        }
        return {};
      },
      close: () => {},
    } as unknown as HcSession;
    const code = await runAgentCommand(["ls"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      connect: async () => session,
    });
    expect(code).toBe(0);
    expect(out[0]).toMatch(
      /^ADDRESS\s+NAME\s+CLASS\s+STATE\s+REPORT\s+MODEL\s+TURN\s+CWD$/,
    );
    expect(out[1]).toContain("gemini-4-neon-high");
  });
});

describe("FleetView surfaces render machine, harness and model tags (P10.SS1.SH1.T72)", () => {
  it("All Machines list renders ROG, PC, Mac and fc-* container tags", () => {
    setRecordElements(true);
    const machines = [
      { name: "prince-desktop", here: true, host: "local", state: "local" },
      {
        name: "macstudios-mac-studio",
        here: false,
        host: "mac.local",
        state: "connected",
      },
      { name: "rog", here: false, host: "rog-host", state: "unreachable" },
      {
        name: "fc-ubuntu",
        here: false,
        host: "127.0.0.1:2221",
        state: "connected",
      },
      {
        name: "fc-ubuntu-x64",
        here: false,
        host: "127.0.0.1:2226",
        state: "connected",
      },
    ];
    const ms = (
      globalThis as { __fvMachinesOv?: { at: number; list: unknown[] } }
    ).__fvMachinesOv;
    if (ms) {
      ms.at = Date.now();
      ms.list = machines;
    }
    const ws = {
      contentW: () => 1100,
      machines,
      projects: [],
      msSearch: null,
      msSearchAsked: true,
    };
    const tree = vmview.machinesOverview(ws, theme, noopCx);
    const words = texts(tree);
    expect(words).toContain("ROG");
    expect(words).toContain("Mac");
    expect(words).toContain("Ubuntu");
    expect(words).toContain("Ubuntu x64");
  });

  it("Activity run rows render harness and model chips beside the machine chip", () => {
    setRecordElements(true);
    const run = {
      id: "r1",
      a: "cmd-p1.ss1.sh1.t1",
      title: "Build tags",
      outcome: ["running", "#0f0", "loader"],
      first: 0,
      last: 5000,
      edits: 0,
      cmds: 0,
      errors: 0,
      steps: [],
      files: [],
      live: true,
      mach: "rog",
      machOn: true,
      tags: lib.harnessTags({
        harness: "antigravity",
        model: "gemini-4-neon-high",
      }),
    };
    const words = texts(activityview.runRow(theme, run, { showAgent: true }));
    expect(words).toContain("ROG");
    expect(words).toContain("AG · Gemini 4 Neon");
  });

  it("agentFacts uses dispatch's harness and model for remote and Antigravity agents", () => {
    const proj = {
      slug: "mac:GambitFighters",
      name: "GambitFighters",
      fleet: "macstudios-mac-studio",
      machines: ["macstudios-mac-studio"],
      tasks: [],
      agents: [],
    };
    const agent = {
      name: "cmd-p1.ss1.sh1.t2",
      class: "antigravity",
      model: "gemini-4-neon-high",
      term: {
        address: "macstudios-mac-studio/t9",
        harness: "antigravity",
        model: "gemini-4-neon-high",
        route: null,
      },
    };
    const facts = agentsview.agentFacts({ events: [] }, proj, agent);
    expect(facts.engine).toBe("Antigravity");
    expect(facts.model).toBe("Gemini 4 Neon");
  });

  it("Tasks page renders machine, harness and model chips for PC, Mac, Antigravity and ROG agents", () => {
    setRecordElements(true);
    const state = tasksview.tasksPage();
    state.at = Date.now();
    state.error = null;
    state.agentsError = null;
    state.repos = [];
    state.tasks = [];
    state.agents = [
      {
        key: "t1",
        address: "t1",
        machine: null,
        class: "claude-code",
        model: "claude-sonnet-5-5",
        route: null,
        name: "cmd-pc-cc",
        task: "P10.SS1.SH1.T72",
        title: "Tags",
        state: "working",
      },
      {
        key: "t2",
        address: "t2",
        machine: null,
        class: "antigravity",
        model: "gemini-4-neon-high",
        route: null,
        name: "cmd-pc-ag",
        task: "P1.SS1.SH1.T2",
        title: "Gemini",
        state: "working",
      },
      {
        key: "macstudios-mac-studio/t3",
        address: "macstudios-mac-studio/t3",
        machine: "macstudios-mac-studio",
        class: "claude-code",
        model: "claude-opus-5-5",
        route: null,
        name: "cmd-mac",
        task: "P19.SS3.SH1.T4",
        title: "Privacy",
        state: "working",
      },
      {
        key: "rog/t4",
        address: "rog/t4",
        machine: "rog",
        class: "opencode",
        model: "omniroute/local-coder",
        route: "starfleet",
        name: "cmd-rog",
        task: "P10.SS1.SH1.T71",
        title: "Stats",
        state: "working",
      },
    ];
    const words = texts(tasksview.tasksView({}, theme, noopCx, Date.now()));
    expect(words).toContain("Claude Code");
    expect(words).toContain("Sonnet 5.5");
    expect(words).toContain("Antigravity");
    expect(words).toContain("Gemini 4 Neon");
    expect(words).toContain("Mac");
    expect(words).toContain("Opus 5.5");
    expect(words).toContain("ROG");
    expect(words).toContain("OpenCode · OmniRoute");
    expect(words).toContain("local-coder");
  });

  it("Fleet topology renders machine and harness/model chips on agent rows", () => {
    setRecordElements(true);
    const fleetState = (
      globalThis as {
        __fvStore?: {
          fleet?: { val?: { terminals?: unknown[] } } | null;
        };
      }
    ).__fvStore;
    if (fleetState) {
      fleetState.fleet = {
        val: {
          ...(fleetState.fleet?.val ?? {}),
          terminals: [
            {
              address: "rog/t5",
              harness: "antigravity",
              model: "claude-opus-5-5-high",
              route: null,
            },
          ],
        },
      };
    }
    const topo = (
      globalThis as {
        __fvTopology?: {
          at: number;
          loading: number;
          fleets: unknown[];
          error: null;
        };
      }
    ).__fvTopology;
    if (topo) {
      topo.at = Date.now();
      topo.loading = 0;
      topo.error = null;
      topo.fleets = [
        {
          name: "rog",
          reachable: true,
          counts: {
            spacedocks: 1,
            ships: 0,
            captains: 0,
            commanders: 1,
            fighters: 0,
          },
          spacedocks: [
            {
              name: "FleetCommand",
              exists: true,
              ships: [],
              loose: [
                {
                  address: "t5",
                  name: "cmd-rog",
                  rank: "commander",
                  state: "working",
                },
              ],
            },
          ],
        },
      ];
    }
    const words = texts(topologyview.topologyView({}, theme, noopCx));
    expect(words).toContain("ROG");
    expect(words).toContain("AG · Opus 5.5");
  });

  it("TermPeek header renders machine, harness and model chips for remote agents", () => {
    setRecordElements(true);
    const fleetState = (
      globalThis as {
        __fvStore?: {
          fleet?: { val?: { terminals?: unknown[] } } | null;
        };
      }
    ).__fvStore;
    if (fleetState) {
      fleetState.fleet = {
        val: {
          terminals: [
            {
              address: "macstudios-mac-studio/t22r",
              harness: "claude-code",
              model: "claude-opus-5-5",
              route: null,
            },
          ],
        },
      };
    }
    setTerminalsList([
      {
        address: "macstudios-mac-studio/t22r",
        name: "cmd-mac",
        agent: "claude-code",
        state: "live",
        status: "working",
      },
    ]);
    setProps({
      role: "termpeek",
      terminal: "macstudios-mac-studio/t22r",
      name: "cmd-mac",
    });
    const view = new termpeek.TermPeek();
    view.p = { terminal: "macstudios-mac-studio/t22r", name: "cmd-mac" };
    view.addr = "macstudios-mac-studio/t22r";
    view.lines = [];
    const words = texts(view.render(noopCx));
    expect(words).toContain("Mac");
    expect(words).toContain("Claude Code");
    expect(words).toContain("Opus 5.5");
  });
});
