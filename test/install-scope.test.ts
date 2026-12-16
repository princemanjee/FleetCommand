// Task P10.SS1.SH1.T100: an install into a throwaway home changes nothing outside it: no watcher login item
// (launchd job, Run key, systemd user timer) and no Windows user path edit. Stand-ins only; nothing real is read
// or written.
import { describe, expect, it } from "bun:test";
import {
  type ScopeInput,
  throwawayReason,
  watcherLoginItemStep,
} from "../src/install-scope.ts";

const mac = (over: Partial<ScopeInput>): ScopeInput => ({
  platform: "darwin",
  env: { HOME: "/Users/owner" },
  accountHome: () => "/Users/owner",
  defaultFleetHome: () =>
    "/Users/owner/Documents/GitHub/FleetCommand/.fleet/home",
  fleetHome: () => "/Users/owner/Documents/GitHub/FleetCommand/.fleet/home",
  ...over,
});

describe("throwawayReason", () => {
  it("is undefined for the real install", () => {
    expect(throwawayReason(mac({}))).toBeUndefined();
    // FLEET_HOME set to the account's own fleet home (another case, a trailing slash) is still the real one.
    expect(
      throwawayReason(
        mac({
          env: { HOME: "/Users/owner/", FLEET_HOME: "/users/owner/x/" },
          defaultFleetHome: () => "/Users/owner/x",
          fleetHome: () => "/users/owner/x/",
        }),
      ),
    ).toBeUndefined();
    // No system answer for the account's home: HOME is taken as it is.
    expect(
      throwawayReason(
        mac({ env: { HOME: "/tmp/h" }, accountHome: () => undefined }),
      ),
    ).toBeUndefined();
  });

  it("names a FLEET_HOME other than the account's own", () => {
    expect(
      throwawayReason(
        mac({
          env: { HOME: "/Users/owner", FLEET_HOME: "/tmp/fh" },
          fleetHome: () => "/tmp/fh",
        }),
      ),
    ).toBe("FLEET_HOME is /tmp/fh, not this account's own fleet home");
  });

  it("names a HOME other than the account's own on macOS and Linux", () => {
    expect(throwawayReason(mac({ env: { HOME: "/tmp/h" } }))).toBe(
      "HOME is /tmp/h, not this account's own home /Users/owner",
    );
    // Linux compares case and all.
    expect(
      throwawayReason(
        mac({
          platform: "linux",
          env: { HOME: "/home/Owner" },
          accountHome: () => "/home/owner",
        }),
      ),
    ).toBe("HOME is /home/Owner, not this account's own home /home/owner");
  });

  it("on Windows goes by FLEET_HOME, never HOME", () => {
    const win = (env: Record<string, string>, used: string) =>
      throwawayReason({
        platform: "win32",
        env,
        accountHome: () => {
          throw new Error("not asked on Windows");
        },
        defaultFleetHome: () =>
          "C:\\Users\\owner\\AppData\\Roaming\\FleetCommand",
        fleetHome: () => used,
      });
    expect(
      win(
        { HOME: "D:\\elsewhere" },
        "C:\\Users\\owner\\AppData\\Roaming\\FleetCommand",
      ),
    ).toBeUndefined();
    expect(win({ FLEET_HOME: "C:\\t\\fh" }, "C:\\t\\fh")).toBe(
      "FLEET_HOME is C:\\t\\fh, not this account's own fleet home",
    );
  });
});

describe("watcherLoginItemStep", () => {
  it("never touches the login item in a throwaway home", async () => {
    const enabled: string[] = [];
    const line = await watcherLoginItemStep({
      throwaway: () =>
        "HOME is /tmp/h, not this account's own home /Users/owner",
      program: "/tmp/h/.local/bin/fleetctl",
      enable: async (p) => {
        enabled.push(p);
        return { line: "watcher autostart: on" };
      },
    });
    expect(enabled).toEqual([]);
    expect(line).toBe(
      "watcher autostart: left as it is (HOME is /tmp/h, not this account's own home /Users/owner); a throwaway install changes no login item",
    );
  });

  it("puts it in place for the real install", async () => {
    const enabled: string[] = [];
    const line = await watcherLoginItemStep({
      throwaway: () => undefined,
      program: "/Users/owner/.local/bin/fleetctl",
      enable: async (p) => {
        enabled.push(p);
        return { line: "watcher autostart: on" };
      },
    });
    expect(enabled).toEqual(["/Users/owner/.local/bin/fleetctl"]);
    expect(line).toBe("watcher autostart: on");
    expect(
      await watcherLoginItemStep({
        throwaway: () => undefined,
        program: undefined,
        enable: async () => ({ line: "never" }),
      }),
    ).toBeUndefined();
  });
});
