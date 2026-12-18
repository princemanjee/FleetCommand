// P2.SS1.SH1.T71: a new machine opens on FleetView, a member with no checkout is upgraded, and
// doctor names a window on Herdr's own layout and a member on another build.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkEssentials, machineProbe } from "../src/doctor-essentials.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { runInstallCommand } from "../src/install.ts";
import { runOnOtherMachines } from "../src/land-sectors.ts";
import { installedUiDigest, memberBuildLines } from "../src/sector-builds.ts";

const REPO = join(import.meta.dir, "..");

function withHome(run: (home: string) => void): void {
  const home = mkdtempSync(join(tmpdir(), "fc-window-"));
  try {
    run(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Install into `home`; returns the homes whose window was switched, and what was said. */
function install(home: string, code = 0) {
  const switched: string[] = [];
  const out: string[] = [];
  const exit = runInstallCommand(["ui", "--home", home, "--ui-dir", REPO], {
    out: (l) => out.push(l),
    err: (l) => out.push(l),
    herdrApp: () => "herdr-app",
    check: () => ({ code: 0, lines: [] }),
    window: (_program, h) => {
      switched.push(h);
      return { code, lines: code === 0 ? [] : ["no window"] };
    },
  });
  return { exit, switched, text: out.join("\n") };
}

const shows = (home: string, layout: string): void => {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "shared.json"), JSON.stringify({ layout }));
};

describe("install ui puts FleetView on screen", () => {
  test("a first install switches a window on Herdr's own layout", () => {
    withHome((home) => {
      const r = install(home);
      expect(r.switched).toHaveLength(1);
      expect(r.text).toContain("switched from layout main to fleet-view");
    });
  });

  test("a window on a FleetCommand layout is left alone", () => {
    withHome((home) => {
      shows(home, "fleet-view-lcars");
      expect(install(home).switched).toEqual([]);
    });
  });

  test("a window on Herdr's own layout is switched when the FleetView there is the person's own copy", () => {
    withHome((home) => {
      install(home);
      writeFileSync(join(home, "mods", "fleet-view", "lib.js"), "// mine");
      shows(home, "main");
      const r = install(home);
      expect(r.text).toContain("already present, kept");
      expect(r.switched).toHaveLength(1);
    });
  });

  test("a window that cannot be reached is said and never fails the install", () => {
    withHome((home) => {
      const r = install(home, 1);
      expect(r.exit).toBe(0);
      expect(r.text).toContain("herdr-app do layout.switch --name fleet-view");
    });
  });

  test("doctor reports a window that is not on a FleetCommand layout", async () => {
    const home = mkdtempSync(join(tmpdir(), "fc-window-"));
    try {
      mkdirSync(join(home, "mods", "fleet-view"), { recursive: true });
      const probe = machineProbe({
        env: { HERDR_APP_HOME: home, PATH: "" },
      });
      expect(probe.window?.()?.line).toContain("on layout main, not a");
      shows(home, "fleet-view");
      expect(probe.window?.()?.ok).toBe(true);
      const r = await checkEssentials(
        {
          ...probe,
          core: async () => ({ running: true, line: "up" }),
          herdrApp: () => "herdr-app",
          herdrIcon: undefined,
          watcher: () => undefined,
          secretStore: undefined,
          members: async () => [
            { name: "sector rog", ok: false, line: "sector rog: different" },
          ],
          strayCpu: async () => [],
        },
        [],
      );
      const lines = r.lines.map((l) => l.line);
      expect(lines).toContain("herdr window: ok, layout fleet-view");
      expect(lines).toContain("sector rog: different");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

interface Machine {
  name: string;
  os?: string;
  state?: string;
  here?: object;
}

function core(machines: Machine[]) {
  const execs: string[][] = [];
  const request = async (method: string, params?: unknown) => {
    if (method === "machine.list")
      return {
        machines: machines.map((m) => ({
          name: m.name,
          state: m.state ?? "connected",
          target: `user@${m.name}`,
        })),
      };
    const p = params as { on: string; argv: string[] };
    const m = machines.find((x) => x.name === p.on) as Machine;
    execs.push(p.argv);
    let out = "";
    if (p.argv[1] === "--version") out = "0.7.3 (aaaaaaa 2026-12-01)";
    else if (p.argv[1] === "sector")
      out = JSON.stringify({ os: m.os, ...m.here });
    else if (p.argv[1] === "spacedock") out = "[]";
    return {
      code: 0,
      stdout: Buffer.from(out).toString("base64"),
      stderr: "",
      timed_out: false,
      ms: 1,
    };
  };
  const session = { request, close: () => {} } as unknown as HcSession;
  return { execs, client: createHcClient(session) };
}

describe("a member with no checkout", () => {
  for (const os of ["Windows", "Linux"])
    test(`${os}: the repository is cloned, then upgraded there`, async () => {
      const c = core([{ name: "rog", os }]);
      const runs = await runOnOtherMachines(c.client, {
        command: "git pull --ff-only && bun run upgrade",
        dock: "FleetCommand",
        covered: [],
        cloneUrl: "https://example.test/FleetCommand.git",
      });
      expect(runs).toMatchObject([{ sector: "rog", code: 0 }]);
      expect(runs[0]?.skipped).toBeUndefined();
      const scripts = c.execs.map((a) => a.at(-1) as string);
      const clone = scripts.findIndex((s) => s.includes("git clone"));
      expect(clone).toBeGreaterThanOrEqual(0);
      expect(clone).toBeLessThan(
        scripts.findIndex((s) => s.includes("bun run upgrade")),
      );
    });
});

describe("doctor lists members on a different build", () => {
  test("the type files Herdr rewrites per machine are not a different build", () => {
    withHome((home) => {
      const mod = join(home, "mods", "fleet-view");
      mkdirSync(mod, { recursive: true });
      writeFileSync(join(mod, "lib.js"), "a");
      writeFileSync(join(mod, "gpui-kit.d.ts"), "mac");
      const first = installedUiDigest(home);
      writeFileSync(join(mod, "gpui-kit.d.ts"), "windows");
      expect(installedUiDigest(home)).toBe(first as string);
      writeFileSync(join(mod, "lib.js"), "b");
      expect(installedUiDigest(home)).not.toBe(first);
    });
  });

  test("a member on this commit with no FleetView installed is a different build", async () => {
    const c = core([
      { name: "bare", here: { version: "0.7.3 (bbbbbbb 2026-12-07)" } },
    ]);
    const lines = await memberBuildLines(
      c.client,
      { version: "0.7.3 (bbbbbbb 2026-12-07)", ui: "111" },
      {},
    );
    expect(lines).toEqual([
      {
        name: "sector bare",
        ok: false,
        line: "sector bare: different build: no FleetView installed there, here 111",
      },
    ]);
  });

  test("same commit, other commit, other FleetView, unreachable", async () => {
    const c = core([
      {
        name: "same",
        here: { version: "0.7.3 (bbbbbbb 2026-12-09)", ui: "111" },
      },
      { name: "old" },
      {
        name: "ui",
        here: { version: "0.7.3 (bbbbbbb 2026-12-07)", ui: "222" },
      },
      { name: "gone", state: "unreachable" },
    ]);
    const lines = await memberBuildLines(
      c.client,
      { version: "0.7.3 (bbbbbbb 2026-12-07)", ui: "111" },
      {},
    );
    expect(lines.map((l) => l.ok)).toEqual([true, false, false, false]);
    expect(lines[1]?.line).toContain(
      "different build: fleetctl 0.7.3 (aaaaaaa",
    );
    expect(lines[2]?.line).toContain("different build: FleetView 222");
    expect(lines[3]?.line).toContain("not checked, it is unreachable");
  });
});
