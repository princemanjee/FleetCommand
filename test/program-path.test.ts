// Bug B21 (task P10.SS1.SH1.T25): no worker could start on the Mac, because its herdr-core
// (started by launchd, PATH=/usr/bin:/bin:/usr/sbin:/sbin) could not find claude, agy or
// opencode by name. launchAgent now finds the program itself when the core cannot, starts it
// by its full path, and names the missing program when it is nowhere.
// The same command on macOS and Windows: bun test test/program-path.test.ts
import { describe, expect, test } from "bun:test";
import {
  AdapterError,
  CLASS_LABEL,
  findShipClass,
  launchAgent,
} from "../src/adapters.ts";
import { HcRpcError } from "../src/herdr/client.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { findProgram, installFolders } from "../src/program-path.ts";

const HOME = "/fake-home/owner";
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

function term(over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t9",
    argv: [],
    cols: 200,
    created_ms: 0,
    cwd: "/work",
    labels: { [CLASS_LABEL]: "claude-code" },
    rows: 120,
    screen: "exact",
    state: "live",
    ...over,
  };
}

/**
 * A core like the Mac's: it starts a program given by full path, and refuses a bare name it
 * cannot find on its own (system) PATH with `spawn_failed`, as herdr-core does.
 */
function macCore(onCorePath: string[] = []) {
  const runs: { argv: string[]; env?: Record<string, string> }[] = [];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      if (method === "terminal.run") {
        const argv = params.argv as string[];
        runs.push({ argv, env: params.env });
        const name = argv[0] as string;
        if (!name.includes("/") && !onCorePath.includes(name))
          throw new HcRpcError({
            code: -32000,
            message: `cannot start "${name}": No such file or directory`,
            data: { kind: "spawn_failed" },
          });
        return term();
      }
      if (method === "terminal.get") return term({ status: { state: "idle" } });
      if (method === "terminal.read") return { text: "" };
      if (method === "terminal.list")
        return { terminals: [], hidden_finished: 0, machines: [] };
      return {};
    }) as never,
  };
  return { client, runs };
}

const noSleep = { sleep: async () => {}, now: (() => 0) as () => number };

/** A finder over a made-up Mac: claude and agy in ~/.local/bin, opencode in Homebrew. */
function macFinder(files: string[]) {
  return (program: string) =>
    findProgram(program, {
      platform: "darwin",
      pathEnv: SYSTEM_PATH,
      home: HOME,
      loginPath: () => `${HOME}/.local/bin:/opt/homebrew/bin:${SYSTEM_PATH}`,
      isFile: (p) => files.includes(p),
    });
}

const MAC_FILES = [
  `${HOME}/.local/bin/claude`,
  `${HOME}/.local/bin/agy`,
  "/opt/homebrew/bin/opencode",
];

describe("findProgram", () => {
  test("finds a program off the system PATH through the login shell's PATH", () => {
    const f = macFinder(MAC_FILES)("claude");
    expect(f.path).toBe(`${HOME}/.local/bin/claude`);
    expect(f.pathEnv.split(":")).toContain(`${HOME}/.local/bin`);
    expect(f.pathEnv.split(":")).toContain("/opt/homebrew/bin");
  });

  test("finds a program in the install folders when the login shell gives nothing", () => {
    const f = findProgram("opencode", {
      platform: "darwin",
      pathEnv: SYSTEM_PATH,
      home: HOME,
      loginPath: () => null,
      isFile: (p) => p === "/opt/homebrew/bin/opencode",
    });
    expect(f.path).toBe("/opt/homebrew/bin/opencode");
    expect(f.searched).toEqual(
      expect.arrayContaining(installFolders(HOME).slice(0, 5)),
    );
  });

  test("this process's PATH comes first", () => {
    const f = findProgram("claude", {
      platform: "darwin",
      pathEnv: `/opt/mine:${SYSTEM_PATH}`,
      home: HOME,
      loginPath: () => `${HOME}/.local/bin`,
      isFile: (p) =>
        p === "/opt/mine/claude" || p === `${HOME}/.local/bin/claude`,
    });
    expect(f.path).toBe("/opt/mine/claude");
  });

  test("a program that is nowhere gives null and the folders searched", () => {
    const f = macFinder([])("codex");
    expect(f.path).toBeNull();
    expect(f.searched).toContain(`${HOME}/.local/bin`);
  });
});

describe("launching on a Mac core that cannot find the program (bug B21)", () => {
  // Antigravity on a Mac starts through `fleetctl owner-session` (task P10.SS1.SH1.T229): tested below.
  for (const [cls, file] of [
    ["claude-code", `${HOME}/.local/bin/claude`],
    ["opencode", "/opt/homebrew/bin/opencode"],
  ] as const) {
    test(`${cls} starts by its full path, with a PATH that finds the owner's programs`, async () => {
      const { client, runs } = macCore();
      const launched = await launchAgent(
        client,
        findShipClass(cls),
        { cwd: "/work", message: "the brief" },
        {
          ...noSleep,
          caEnv: {},
          which: () => file,
          findProgram: macFinder(MAC_FILES),
        },
      );
      expect(launched.address).toBe("t9");
      expect(runs).toHaveLength(2);
      expect(runs[1]?.argv[0]).toBe(file);
      expect(runs[1]?.argv.slice(1)).toEqual(runs[0]?.argv.slice(1));
      expect(runs[1]?.env?.PATH?.split(":")).toContain(`${HOME}/.local/bin`);
    });
  }

  test("a program the core finds itself starts by name, as before", async () => {
    const { client, runs } = macCore(["claude"]);
    await launchAgent(
      client,
      findShipClass("claude-code"),
      {},
      {
        ...noSleep,
        caEnv: {},
        findProgram: () => {
          throw new Error("not asked");
        },
      },
    );
    expect(runs.map((r) => r.argv)).toEqual([["claude"]]);
  });

  test("a program that is nowhere is named plainly, and nothing starts", async () => {
    const { client, runs } = macCore();
    const err = await launchAgent(
      client,
      findShipClass("claude-code"),
      {},
      { ...noSleep, caEnv: {}, findProgram: macFinder([]) },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(AdapterError);
    expect((err as AdapterError).kind).toBe("blocked");
    expect((err as Error).message).toContain(
      "the claude program was not found, so claude-code cannot start",
    );
    expect((err as Error).message).toContain(`${HOME}/.local/bin`);
    expect(runs).toHaveLength(1);
  });

  test("a required program off this shell's PATH is found, not blocked", async () => {
    // fleetctl run over ssh: its PATH lacks ~/.local/bin, where agy is.
    const { client, runs } = macCore();
    await launchAgent(
      client,
      findShipClass("antigravity"),
      { message: "the brief" },
      {
        ...noSleep,
        caEnv: {},
        platform: "darwin",
        self: ["/opt/fleetctl"],
        findProgram: macFinder(MAC_FILES),
      },
    );
    expect(runs.at(-1)?.argv.slice(0, 4)).toEqual([
      "/opt/fleetctl",
      "owner-session",
      "--",
      `${HOME}/.local/bin/agy`,
    ]);
  });

  test("antigravity on a Mac: the hop is started once, with agy by its full path and the owner's PATH (T229)", async () => {
    const { client, runs } = macCore();
    const launched = await launchAgent(
      client,
      findShipClass("antigravity"),
      { cwd: "/work", message: "the brief" },
      {
        ...noSleep,
        caEnv: {},
        platform: "darwin",
        self: ["/opt/fleetctl"],
        which: () => `${HOME}/.local/bin/agy`,
        findProgram: macFinder(MAC_FILES),
      },
    );
    expect(launched.address).toBe("t9");
    expect(runs).toHaveLength(1);
    expect(runs[0]?.argv.slice(0, 4)).toEqual([
      "/opt/fleetctl",
      "owner-session",
      "--",
      `${HOME}/.local/bin/agy`,
    ]);
    expect(runs[0]?.argv).toContain("the brief");
    expect(runs[0]?.env?.PATH?.split(":")).toContain(`${HOME}/.local/bin`);
  });
});
