// Task P9.SS2.SH3.T1: FleetView's Settings shows the Berth sandbox and saves it with
// `fleetctl sandbox on|off`. A stand-in fleetctl answers; nothing real is changed.
//   bun test test/fleet-view-sandbox.test.ts
import { beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  notifyCalls,
  resetSharedStore,
  setExecHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

let calls: string[][] = [];
let value: "on" | "off" = "off";
let available = true;

beforeEach(() => {
  resetSharedStore();
  notifyCalls.length = 0;
  calls = [];
  value = "off";
  available = true;
  setExecHandler(async (_cmd, args) => {
    const a = args ?? [];
    calls.push(a);
    const i = a.indexOf("sandbox");
    if (i < 0) return { code: 1, stdout: "", stderr: "not here" };
    const want = a[i + 1];
    if (want === "on" && !available)
      return {
        code: 1,
        stdout: "",
        stderr:
          "fleetctl sandbox: Windows has no Berth sandbox yet; the setting stays off",
      };
    if (want === "on" || want === "off") value = want;
    return {
      code: 0,
      stdout: JSON.stringify({
        sandbox: value,
        available,
        ...(available ? {} : { reason: "Windows has no Berth sandbox yet" }),
      }),
      stderr: "",
    };
  });
});

describe("Settings › Berth sandbox", () => {
  it("reads the setting from fleetctl and shows it off by default", async () => {
    const m = await load("sandboxpick.js");
    const st = await m.loadSandbox(true);
    expect(st).toEqual({ value: "off", available: true });
    expect(
      calls.some((a) => a.includes("sandbox") && a.includes("--json")),
    ).toBe(true);
    expect(() => m.sandboxCard({})).not.toThrow();
    const secrets = await load("secrets.js");
    expect(() =>
      secrets.settingsView({ machines: [], metaRow: () => null }, {}),
    ).not.toThrow();
  });

  it("turns it on and off with fleetctl sandbox", async () => {
    const m = await load("sandboxpick.js");
    expect(await m.chooseSandbox(true)).toBe(true);
    expect(calls.some((a) => a.slice(-2).join(" ") === "sandbox on")).toBe(
      true,
    );
    expect((sharedStore.get(m.SANDBOX_KEY) as { value: string }).value).toBe(
      "on",
    );
    expect(await m.chooseSandbox(false)).toBe(true);
    expect((sharedStore.get(m.SANDBOX_KEY) as { value: string }).value).toBe(
      "off",
    );
  });

  it("a refusal (no boundary on Windows) shows as an error and leaves it off", async () => {
    available = false;
    const m = await load("sandboxpick.js");
    await m.loadSandbox(true);
    expect(await m.chooseSandbox(true)).toBe(false);
    const last = notifyCalls.at(-1) as { level?: string; body?: string };
    expect(last?.level).toBe("error");
    expect(last?.body).toContain("Windows has no Berth sandbox yet");
    expect(value).toBe("off");
    expect(() => m.sandboxCard({})).not.toThrow();
  });
});
