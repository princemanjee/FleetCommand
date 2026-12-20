// Plan task 159: every live agent terminal, on every machine, placed in its spacedock by one read.
import { describe, expect, it } from "bun:test";
import type { Terminal } from "../src/herdr/types.ts";
import { spacedockTerminals } from "../src/screen-fleet.ts";
import {
  agentTerminals,
  isAgentTerminal,
  pathKey,
  placesOf,
  within,
} from "../src/screen-terminals.ts";

const term = (o: Partial<Terminal> & { address: string }): Terminal =>
  ({
    argv: ["sh"],
    cols: 80,
    rows: 24,
    created_ms: 1,
    cwd: "/home/u",
    labels: {},
    screen: "exact",
    state: "live",
    ...o,
  }) as Terminal;

const places = placesOf([
  {
    fleet: "local",
    spacedocks: [
      { name: "Alpha", path: "C:\\work\\Alpha" },
      { name: "Alpha-sub", path: "C:\\work\\Alpha\\packages\\sub" },
    ],
  },
  {
    fleet: "mac",
    spacedocks: [{ name: "Beta", path: "/Users/me/projects/Beta" }],
  },
  { fleet: "broken", spacedocks: null },
]);

describe("agent terminals (plan task 159)", () => {
  it("compares paths across slashes, trailing slashes and drive-letter case", () => {
    expect(pathKey("C:\\Work\\Alpha\\")).toBe("c:/work/alpha");
    expect(pathKey("/Users/Me/x/")).toBe("/Users/Me/x");
    expect(within("c:/work/alpha/src", "C:\\work\\Alpha")).toBe(true);
    expect(within("C:\\work\\Alphabet", "C:\\work\\Alpha")).toBe(false);
    expect(within("/Users/me/x", "/Users/Me/x")).toBe(false);
  });

  it("counts a program that reports a status, or a dispatched one; never a plain shell or a finished one", () => {
    expect(
      isAgentTerminal(
        term({
          address: "t1",
          status: { app: "claude-code", state: "working" } as never,
        }),
      ),
    ).toBe(true);
    expect(
      isAgentTerminal(
        term({ address: "t2", labels: { "fleet.role": "commander" } }),
      ),
    ).toBe(true);
    expect(isAgentTerminal(term({ address: "t3" }))).toBe(false);
    expect(
      isAgentTerminal(
        term({ address: "t5", status: { state: "working" } as never }),
      ),
    ).toBe(true);
    expect(
      isAgentTerminal(
        term({
          address: "t4",
          state: "finished",
          status: { app: "codex", state: "done" } as never,
        }),
      ),
    ).toBe(false);
    // Bug B11: the fleet watcher is the fleet's background process, never an agent terminal.
    expect(
      isAgentTerminal(
        term({
          address: "t6s",
          name: "fleet-watcher",
          labels: { "fleet.role": "watcher" },
        }),
      ),
    ).toBe(false);
    expect(
      isAgentTerminal(
        term({
          address: "macstudios-mac-studio/t176",
          name: "fleet-watcher",
          labels: { "fleet.role": "watcher" },
          status: { app: "zsh", state: "working" } as never,
        }),
      ),
    ).toBe(false);
    // A shell opened by `fleetctl term open` carries fleet.role=shell and is not an agent either.
    expect(
      isAgentTerminal(
        term({
          address: "t7",
          name: "shell-worker",
          labels: { "fleet.role": "shell", "fleet.task": "T1" },
        }),
      ),
    ).toBe(false);
    expect(
      isAgentTerminal(
        term({
          address: "t8",
          labels: { "fleet.role": "shell" },
          status: { app: "zsh", state: "working" } as never,
        }),
      ),
    ).toBe(false);
  });

  it("places each agent in its fleet's spacedock by folder or label, else loose", () => {
    const list = [
      // here, in a subfolder of Alpha (the deepest spacedock wins)
      term({
        address: "t1",
        name: "pc-worker",
        cwd: "C:\\Users\\me",
        foreground: {
          argv: [],
          cwd: "C:\\work\\Alpha\\packages\\sub\\src",
          name: "node",
          pid: 1,
        },
        status: {
          app: "claude-code",
          state: "working",
          msg: "testing",
        } as never,
      }),
      // here, launched by FleetCommand: its label wins over its folder
      term({
        address: "t2",
        cwd: "C:\\elsewhere",
        labels: {
          "fleet.role": "commander",
          "fleet.spacedock": "Alpha",
          "fleet.task": "P1.T1",
        },
        status: { app: "claude-code", state: "idle" } as never,
      }),
      // the Mac, its start folder is home but it works in Beta
      term({
        address: "mac/t7",
        cwd: "/Users/me",
        foreground: {
          argv: [],
          cwd: "/Users/me/projects/Beta/.fleet/spacedock/x",
          name: "claude",
          pid: 2,
        },
        status: { app: "antigravity", state: "done" } as never,
      }),
      // the Mac, outside every spacedock
      term({
        address: "mac/t8",
        name: "loose-one",
        foreground: {
          argv: [],
          cwd: "/Users/me/scratch",
          name: "claude",
          pid: 3,
        },
        status: { app: "claude-code", state: "done" } as never,
      }),
      // a machine with no fleet of its name: loose, fleet unknown
      term({
        address: "vps/t1",
        foreground: { argv: [], cwd: "/srv/Beta", name: "codex", pid: 4 },
        status: { app: "codex", state: "working" } as never,
      }),
      // a plain shell: not an agent
      term({ address: "t9", cwd: "C:\\work\\Alpha" }),
    ];
    const out = agentTerminals(list, places);
    expect(
      out.map((t) => [t.address, t.fleet, t.spacedock, t.launched]),
    ).toEqual([
      ["t1", "local", "Alpha-sub", "outside"],
      ["t2", "local", "Alpha", "fleetcommand"],
      ["mac/t7", "mac", "Beta", "outside"],
      ["mac/t8", "mac", null, "outside"],
      ["vps/t1", null, null, "outside"],
    ]);
    expect(out[0]).toMatchObject({
      machine: null,
      name: "pc-worker",
      app: "claude-code",
      state: "working",
      msg: "testing",
      folder: "C:\\work\\Alpha\\packages\\sub\\src",
    });
    expect(out[1]).toMatchObject({ role: "commander", task: "P1.T1" });
    expect(out[2]).toMatchObject({
      machine: "mac",
      app: "antigravity",
      state: "done",
    });
  });

  it("a spacedock's snapshot carries only its own agents, from the same connection", async () => {
    let reads = 0;
    const read = async () => {
      reads++;
      return [
        term({
          address: "mac/t7",
          foreground: {
            argv: [],
            cwd: "/Users/me/projects/Beta/src",
            name: "claude",
            pid: 2,
          },
          status: { app: "claude-code", state: "working" } as never,
        }),
        term({
          address: "t1",
          foreground: {
            argv: [],
            cwd: "/Users/me/projects/Beta/src",
            name: "claude",
            pid: 2,
          },
          status: { app: "claude-code", state: "working" } as never,
        }),
      ];
    };
    const mine = await spacedockTerminals(
      read,
      "mac",
      "/Users/me/projects/Beta",
      "Beta",
    );
    expect(mine?.map((t) => t.address)).toEqual(["mac/t7"]);
    expect(reads).toBe(1);
    expect(await spacedockTerminals(undefined, "mac", "/x", "Beta")).toBeNull();
    expect(
      await spacedockTerminals(async () => null, "mac", "/x", "Beta"),
    ).toBeNull();
  });
});
