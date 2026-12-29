// Task P30.SS1.SH1.T134: on Windows, Codex 0.172's sandbox gives its own accounts read access to
// the owner's user folder before commands. FleetCommand starts no Codex there, on any route, and
// says why. No Codex is run here: the core is a scripted fake.
import { afterAll, describe, expect, test } from "bun:test";
import {
  AdapterError,
  CODEX_WINDOWS_REFUSAL,
  codexOnWindows,
  findShipClass,
  type LaunchDeps,
  type LaunchOptions,
  launchAgent,
  type ShipClass,
} from "../src/adapters.ts";

const saved = process.env.FLEETCTL_NO_SIGNIN_CHECK;
process.env.FLEETCTL_NO_SIGNIN_CHECK = "1";
afterAll(() => {
  codexOnWindows.allowed = false;
  if (saved === undefined) delete process.env.FLEETCTL_NO_SIGNIN_CHECK;
  else process.env.FLEETCTL_NO_SIGNIN_CHECK = saved;
});

/** Start a class against a fake core; what it asked the core to run, and the error if any. */
async function start(
  cls: ShipClass,
  platform: string,
  opts: LaunchOptions = {},
): Promise<{ runs: number; error: unknown }> {
  let runs = 0;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, _params: any) => {
      if (method === "terminal.run") {
        runs++;
        return { address: "t1" };
      }
      if (method === "terminal.read") return { text: "" };
      return {
        address: "t1",
        state: "live",
        turn: 1,
        labels: {},
        status: {
          app: cls.name === "codex" ? "codex" : "claude",
          state: "idle",
        },
      };
    }) as never,
  };
  const deps: LaunchDeps = {
    platform,
    which: (p) => p,
    unwrapShim: () => null,
    probe: () => null,
    caEnv: {},
    linuxEnv: {},
    sleep: async () => {},
    now: () => 0,
  };
  const error = await launchAgent(client, cls, opts, deps).then(
    () => undefined,
    (e: unknown) => e,
  );
  return { runs, error };
}

const codex = findShipClass("codex");

describe("FleetCommand starts no Codex on Windows", () => {
  // Every route (dispatch, `agent launch`, resume, sub-agent, watcher) starts through launchAgent.
  test.each([
    ["a start with a brief", codex, { message: "the brief" }],
    ["a plain launch", codex, {}],
    ["a resume", codex, { extraArgs: ["resume", "abc"] }],
    ["another class running codex", { ...codex, name: "mine" }, {}],
    [
      "another class given codex's path",
      findShipClass("claude-code"),
      { program: "C:\\npm\\codex.cmd" },
    ],
  ] as [string, ShipClass, LaunchOptions][])(
    "%s is refused in one plain sentence, and nothing is run",
    async (_route, cls, opts) => {
      const r = await start(cls, "win32", opts);
      expect(r.error).toBeInstanceOf(AdapterError);
      expect((r.error as AdapterError).message).toBe(CODEX_WINDOWS_REFUSAL);
      expect(r.runs).toBe(0);
    },
  );

  test("macOS and Linux still start it, and Windows still starts the others", async () => {
    for (const [cls, platform] of [
      [codex, "darwin"],
      [codex, "linux"],
      [findShipClass("claude-code"), "win32"],
    ] as const) {
      const r = await start(cls, platform);
      expect(r.error).toBeUndefined();
      expect(r.runs).toBe(1);
    }
  });

  test("the one switch turns it on again", async () => {
    codexOnWindows.allowed = true;
    const r = await start(codex, "win32");
    codexOnWindows.allowed = false;
    expect(r.error).toBeUndefined();
    expect(r.runs).toBe(1);
  });
});
