// Plan task P1.SS2.SH1.T7 (decision D18): the Orchestrator at the top of the chain of command.
// Runs against a scripted core, a throwaway fleet home and a throwaway spacedock: start writes the
// contract into the fleet home's orchestrator/ folder and launches one terminal; a second start
// attaches; a start while another fleet runs one is refused; status lists every fleet's First Mate;
// an order and a report travel through the team chat (to another fleet through its own fleetctl).
// The same command on macOS and Windows: bun test test/orchestrator.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { inbox } from "../src/mailbox.ts";
import {
  findOrchestrator,
  ORCHESTRATOR_ROLE,
  orchestratorLabels,
  renderOrchestratorContract,
  startOrchestrator,
} from "../src/orchestrator.ts";
import {
  describeStatus,
  runOrchestratorCommand,
} from "../src/orchestrator-cli.ts";
import type { Topology, TopologyFleet } from "../src/topology.ts";
import { buildFleet } from "../src/topology.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-orch-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const ECHO = {
  name: "claude-code",
  description: "stand-in Orchestrator",
  program: process.execPath,
  args: [join(import.meta.dir, "fixtures", "echo-commander.mjs")],
  modelFlag: "--model",
  cheapModel: "x",
  trustPrompts: [],
};

function fakeCore() {
  const terminals = new Map<string, Terminal>();
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let next = 1;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      switch (method) {
        case "terminal.get":
          return terminals.get(params.terminal);
        case "terminal.list":
          return {
            terminals: [...terminals.values()].filter(
              (t) =>
                (params?.all === true || t.state !== "finished") &&
                Object.entries(params?.labels ?? {}).every(
                  ([k, v]) => t.labels[k] === v,
                ),
            ),
            hidden_finished: 0,
            machines: [],
          };
        case "terminal.run": {
          const t = {
            address: `t${next++}`,
            argv: [],
            cols: 200,
            rows: 120,
            created_ms: 0,
            cwd: params.cwd,
            name: params.name,
            labels: params.labels,
            screen: "exact",
            state: "live",
            status: { state: "idle" },
          } as unknown as Terminal;
          terminals.set(t.address, t);
          return t;
        }
        case "terminal.read":
          return { text: "" };
        case "terminal.send":
          return { started: true, turn: 0 };
        case "terminal.kill": {
          const t = terminals.get(params.terminal) as Terminal;
          terminals.set(t.address, { ...t, state: "finished" });
          return t;
        }
        case "terminal.rm":
          terminals.delete(params.terminal);
          return { removed: params.terminal };
        default:
          return {};
      }
    }) as never,
  };
  return { client, calls, terminals };
}

const fleet = (
  name: string,
  local: boolean,
  over: Partial<TopologyFleet> = {},
): TopologyFleet => ({
  name,
  local,
  reachable: true,
  first_mate: null,
  orchestrator: null,
  spacedocks: [],
  counts: { spacedocks: 0, ships: 0, captains: 0, commanders: 0, fighters: 0 },
  ...over,
});
const agent = (address: string, rank: "first-mate" | "orchestrator") => ({
  address,
  name: rank,
  rank,
  state: "idle" as const,
  status: null,
});

/** A throwaway fleet home with one registered, commissioned spacedock named FleetCommand. */
function fleetHomeWithDock(): { fh: string; repo: string } {
  const root = mkdtempSync(join(base, "fh-"));
  const fh = join(root, "home");
  const repo = join(root, "FleetCommand");
  mkdirSync(fh, { recursive: true });
  mkdirSync(repo);
  const git = (...a: string[]) =>
    spawnSync("git", a, { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "init");
  const saved = process.env.FLEET_HOME;
  process.env.FLEET_HOME = fh;
  try {
    commission(repo);
  } finally {
    if (saved === undefined) delete process.env.FLEET_HOME;
    else process.env.FLEET_HOME = saved;
  }
  writeFileSync(
    join(fh, "spacedocks.json"),
    JSON.stringify([{ name: "FleetCommand", path: repo }]),
  );
  return { fh, repo };
}

describe("the Orchestrator's contract", () => {
  test("names the chain, orders through First Mates only, and no machine path", () => {
    const c = renderOrchestratorContract();
    expect(c).toContain(
      "Fleet Admiral (the owner) > you, the Orchestrator > the First Mate of each fleet",
    );
    expect(c).toContain("fleetctl orchestrator order <fleet>");
    expect(c).toContain("fleetctl orchestrator status");
    expect(c).toContain("you never order an Admiral, Captain or Commander");
    expect(c).not.toMatch(/[A-Z]:\\|\/Users\/|\r/);
  });
});

describe("start against a scripted core", () => {
  test("one Orchestrator: start writes the contract and launches; a second start attaches", async () => {
    const core = fakeCore();
    const folder = join(base, "orch-a");
    const r = await startOrchestrator(
      core.client,
      { shipClass: ECHO, folder, elsewhere: [] },
      { sleep: async () => {}, now: () => 0 },
    );
    expect(r.action).toBe("started");
    expect(readFileSync(join(folder, "AGENTS.md"), "utf8")).toContain(
      "# The Orchestrator",
    );
    expect(readFileSync(join(folder, "CLAUDE.md"), "utf8")).toBe(
      "@AGENTS.md\n",
    );
    const t = core.terminals.get(r.address) as Terminal;
    expect(t.labels).toMatchObject(orchestratorLabels());
    expect(t.name).toBe("orchestrator");
    const again = await startOrchestrator(core.client, {
      shipClass: ECHO,
      folder,
      elsewhere: [],
    });
    expect(again).toEqual({ action: "attached", address: r.address });
    expect(core.calls.filter((c) => c.method === "terminal.run")).toHaveLength(
      1,
    );
  });

  test("refused while another fleet runs the Orchestrator; nothing is written or started", async () => {
    const core = fakeCore();
    const folder = join(base, "orch-b");
    const e = await startOrchestrator(core.client, {
      shipClass: ECHO,
      folder,
      elsewhere: ["prince-desktop"],
    }).catch((x) => x);
    expect(e.kind).toBe("already_running");
    expect(e.message).toContain("prince-desktop");
    expect(existsSync(folder)).toBe(false);
    expect(core.calls.some((c) => c.method === "terminal.run")).toBe(false);
  });

  test("another machine's terminal seen through the core is not this machine's Orchestrator", () => {
    const t = {
      address: "pc/t4",
      state: "live",
      labels: { "fleet.role": ORCHESTRATOR_ROLE },
    } as unknown as Terminal;
    expect(findOrchestrator([t])).toBeUndefined();
  });
});

describe("status", () => {
  test("names where the Orchestrator runs and both fleets' First Mates", () => {
    const t: Topology = {
      fleets: [
        fleet("local", true, {
          first_mate: agent("t1", "first-mate"),
          orchestrator: agent("t2", "orchestrator"),
        }),
        fleet("prince-desktop", false, {
          first_mate: agent("t9", "first-mate"),
        }),
      ],
    };
    expect(describeStatus(t)).toEqual([
      "Orchestrator: runs in fleet local",
      "  fleet local: First Mate first-mate, idle",
      "  fleet prince-desktop: First Mate first-mate, idle",
    ]);
  });

  test("the topology finds the Orchestrator's terminal in its fleet", () => {
    const f = buildFleet("local", true, [], () => [], [
      {
        address: "t2",
        name: "orchestrator",
        labels: orchestratorLabels(),
        state: "live",
      },
    ]);
    expect(f.orchestrator?.rank).toBe("orchestrator");
    expect(f.first_mate).toBeNull();
  });
});

describe("orders and reports through the team chat", () => {
  test("an order to this fleet lands for the First Mate; one to another fleet runs there", async () => {
    const { fh, repo } = fleetHomeWithDock();
    const out: string[] = [];
    const err: string[] = [];
    const remote: { fleet: string; args: string[] }[] = [];
    const o = {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      fleetHome: fh,
      inFleet: async (f: string, a: string[]) => {
        remote.push({ fleet: f, args: a });
        return 0;
      },
    };
    expect(
      await runOrchestratorCommand(["order", "local", "Land P1 first"], o),
    ).toBe(0);
    expect(err).toEqual([]);
    const mail = inbox(repo, "first-mate", { unread: true } as never);
    expect(mail.map((m) => [m.from, m.text])).toEqual([
      ["orchestrator", "Land P1 first"],
    ]);
    expect(
      await runOrchestratorCommand(["order", "prince-desktop", "Hold P2"], o),
    ).toBe(0);
    expect(remote).toEqual([
      {
        fleet: "prince-desktop",
        args: [
          "orchestrator",
          "deliver",
          "first-mate",
          "Hold P2",
          "--from",
          "orchestrator",
        ],
      },
    ]);
  });

  test("a report goes to the fleet the Orchestrator runs in, naming this fleet", async () => {
    const { fh, repo } = fleetHomeWithDock();
    const remote: { fleet: string; args: string[] }[] = [];
    const session = {
      request: async (m: string) => (m === "hello" ? { generation: 1 } : {}),
      close: () => {},
    };
    const run = (t: Topology, args: string[]) =>
      runOrchestratorCommand(args, {
        out: () => {},
        err: () => {},
        fleetHome: fh,
        connect: async () => session as never,
        topology: async () => t,
        inFleet: async (f, a) => {
          remote.push({ fleet: f, args: a });
          return 0;
        },
      });
    // Runs here: the line lands for the Orchestrator in this machine's team chat.
    expect(
      await run(
        {
          fleets: [
            fleet("local", true, { orchestrator: agent("t2", "orchestrator") }),
          ],
        },
        ["report", "P1 landed"],
      ),
    ).toBe(0);
    const mail = inbox(repo, "orchestrator", {} as never);
    expect(mail).toHaveLength(1);
    expect(mail[0]?.text).toMatch(/^First Mate of .+: P1 landed$/);
    // Runs on the other machine: that fleet's own fleetctl delivers it.
    expect(
      await run(
        {
          fleets: [
            fleet("local", true),
            fleet("macstudio", false, {
              orchestrator: agent("t2", "orchestrator"),
            }),
          ],
        },
        ["report", "P2 is blocked"],
      ),
    ).toBe(0);
    expect(remote[0]?.fleet).toBe("macstudio");
    expect(remote[0]?.args.slice(0, 3)).toEqual([
      "orchestrator",
      "deliver",
      "orchestrator",
    ]);
    // Nowhere: refused with the reason, nothing sent.
    expect(await run({ fleets: [fleet("local", true)] }, ["report", "x"])).toBe(
      1,
    );
  });
});
