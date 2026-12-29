// Task P30.SS1.SH1.T134: every shell command of Codex 0.172 hung on Windows. Before each command
// its sandbox setup gives its sandbox users write access to the whole of `%TEMP%`, which Windows
// passes down to every file there; with 164,000 entries in Temp that never ended. FleetCommand
// starts Codex with a TEMP folder of its own, so the grant covers that small folder only.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  findShipClass,
  type LaunchDeps,
  launchAgent,
} from "../src/adapters.ts";

const base = mkdtempSync(join(tmpdir(), "fc-p30-t134-"));
const temp = join(base, "temp");
const berth = join(base, "berth");
const other = join(base, "other-berth");
for (const d of [temp, berth, other]) mkdirSync(d);
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** The environment a start hands the core. */
async function startedEnv(
  className: string,
  platform: "win32" | "linux",
  opts: { cwd?: string; env?: Record<string, string> } = {},
): Promise<Record<string, string>> {
  let env: Record<string, string> = {};
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      if (method === "terminal.run") {
        env = params.env ?? {};
        return { address: "t1" };
      }
      if (method === "terminal.read") return { text: "" };
      return {
        address: "t1",
        state: "live",
        turn: 1,
        labels: {},
        status: {
          app: className === "codex" ? "codex" : "claude",
          state: "idle",
        },
      };
    }) as never,
  };
  process.env.FLEETCTL_NO_SIGNIN_CHECK = "1";
  const deps: LaunchDeps = {
    platform,
    tempRoot: temp,
    which: (p) => p,
    unwrapShim: () => null,
    probe: () => null,
    caEnv: {},
    linuxEnv: {},
    sleep: async () => {},
    now: () => 0,
  };
  await launchAgent(
    client,
    findShipClass(className),
    { cwd: berth, ...opts },
    deps,
  );
  return env;
}

describe("Codex on Windows starts with a small TEMP of its own", () => {
  test("TEMP and TMP name one existing folder under the machine's temp folder", async () => {
    const env = await startedEnv("codex", "win32");
    const own = env.TEMP as string;
    expect(env.TMP).toBe(own);
    expect(own).not.toBe(temp);
    expect(own.startsWith(temp)).toBe(true);
    expect(existsSync(own)).toBe(true);
  });

  test("the same folder again for the same copy, another for another copy", async () => {
    const first = (await startedEnv("codex", "win32")).TEMP;
    expect((await startedEnv("codex", "win32")).TEMP).toBe(first);
    expect((await startedEnv("codex", "win32", { cwd: other })).TEMP).not.toBe(
      first,
    );
  });

  test("a TEMP the caller gives stays", async () => {
    const env = await startedEnv("codex", "win32", {
      env: { TEMP: "D:\\mine", TMP: "D:\\mine" },
    });
    expect(env.TEMP).toBe("D:\\mine");
    expect(env.TMP).toBe("D:\\mine");
  });

  test("other systems and other harnesses keep their TEMP", async () => {
    expect((await startedEnv("codex", "linux")).TEMP).toBeUndefined();
    expect((await startedEnv("claude-code", "win32")).TEMP).toBeUndefined();
  });

  test("a folder that is not on this machine gets none", async () => {
    const env = await startedEnv("codex", "win32", {
      cwd: join(base, "elsewhere"),
    });
    expect(env.TEMP).toBeUndefined();
  });
});
