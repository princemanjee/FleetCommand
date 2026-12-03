import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import {
  defaultFleetSettings,
  ensureFleetHome,
  getFleetHome,
  listSpacedocks,
  readFleetSettings,
  registerSpacedock,
  repoName,
  writeFleetSettings,
} from "../src/fleet-home.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-fleethome-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const gitEnv: Record<string, string | undefined> = {
  ...process.env,
  GIT_CONFIG_COUNT: "0",
};
delete gitEnv.GIT_CONFIG_KEY_0;
delete gitEnv.GIT_CONFIG_VALUE_0;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

let n = 0;
function sampleRepo(): string {
  const dir = join(base, `sample${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "sample\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

describe("fleet home location", () => {
  test("Windows default uses %LOCALAPPDATA%", () => {
    const loc = getFleetHome({
      platform: "win32",
      home: "C:\\Users\\test",
      env: { LOCALAPPDATA: "C:\\Users\\test\\AppData\\Local" },
      exists: () => false,
    });
    expect(loc).toBe("C:\\Users\\test\\AppData\\Local\\FleetCommand");
  });

  test("Windows default falls back to home when LOCALAPPDATA unset", () => {
    const loc = getFleetHome({
      platform: "win32",
      home: "C:\\Users\\test",
      env: {},
      exists: () => false,
    });
    expect(loc).toBe("C:\\Users\\test\\AppData\\Local\\FleetCommand");
  });

  test("macOS default uses ~/Library/Application Support/FleetCommand", () => {
    const loc = getFleetHome({
      platform: "darwin",
      home: "/Users/test",
      env: {},
    });
    expect(loc).toBe("/Users/test/Library/Application Support/FleetCommand");
  });

  test("Linux default uses $XDG_DATA_HOME when set", () => {
    const loc = getFleetHome({
      platform: "linux",
      home: "/home/test",
      env: { XDG_DATA_HOME: "/home/test/.custom-data" },
    });
    expect(loc).toBe("/home/test/.custom-data/fleetcommand");
  });

  test("Linux default falls back to ~/.local/share/fleetcommand", () => {
    const loc = getFleetHome({
      platform: "linux",
      home: "/home/test",
      env: {},
    });
    expect(loc).toBe("/home/test/.local/share/fleetcommand");
  });

  test("FLEET_HOME environment variable overrides OS defaults", () => {
    const override = join(base, "custom-fleet-home");
    expect(
      getFleetHome({
        platform: "win32",
        env: { FLEET_HOME: override },
      }),
    ).toBe(override);
    expect(
      getFleetHome({
        platform: "darwin",
        env: { FLEET_HOME: override },
      }),
    ).toBe(override);
    expect(
      getFleetHome({
        platform: "linux",
        env: { FLEET_HOME: override },
      }),
    ).toBe(override);
  });
});

describe("fleet settings", () => {
  test("defaultFleetSettings configures D17 defaults", () => {
    const win = defaultFleetSettings("win32");
    expect(win.fleet_name).toBe("windows");
    expect(win.memory_alpha_sector).toBe("windows");
    expect(win.starfleet_command).toBeNull();
    expect(win.schema_version).toBe(1);

    const mac = defaultFleetSettings("darwin");
    expect(mac.fleet_name).toBe("macos");
    expect(mac.memory_alpha_sector).toBe("windows");
    expect(mac.starfleet_command).toBeNull();
  });

  test("ensureFleetHome creates home dir and writes default settings and fleet.name", () => {
    const home = join(base, "init-test");
    const { homeDir, settings } = ensureFleetHome({
      fleetHome: home,
      platform: "win32",
    });
    expect(homeDir).toBe(home);
    expect(existsSync(join(home, "settings.json"))).toBe(true);
    expect(existsSync(join(home, "fleet.name"))).toBe(true);
    expect(readFileSync(join(home, "fleet.name"), "utf8").trim()).toBe(
      "windows",
    );
    expect(settings.memory_alpha_sector).toBe("windows");

    const readBack = readFleetSettings(home);
    expect(readBack).toEqual(settings);
  });

  // Task P2.SS1.SH1.T42: before commit 0c13ebd this test, run on the Mac, turned its temporary fleet home
  // into a Windows-style path ("\\private\\var\\folders\\...\\fleetctl-fleethome-*\\init-test") and wrote
  // it as one file name into the repository root, where it later stopped bun run pages:publish.
  test("a fleet home for another platform's defaults is written at the path given, never into the current folder", () => {
    const home = join(base, "other-platform-test");
    const platform = process.platform === "win32" ? "darwin" : "win32";
    const before = readdirSync(process.cwd());
    const { homeDir } = ensureFleetHome({ fleetHome: home, platform });
    expect(homeDir).toBe(home);
    expect(existsSync(join(home, "settings.json"))).toBe(true);
    const added = readdirSync(process.cwd()).filter((e) => !before.includes(e));
    expect(added).toEqual([]);
  });

  test("writeFleetSettings updates settings and fleet.name", () => {
    const home = join(base, "update-settings-test");
    ensureFleetHome({ fleetHome: home, platform: "win32" });
    writeFleetSettings(home, {
      schema_version: 1,
      fleet_name: "custom-sector",
      starfleet_command: "starfleet/custom",
      memory_alpha_sector: "custom-alpha",
    });
    const updated = readFleetSettings(home);
    expect(updated?.fleet_name).toBe("custom-sector");
    expect(updated?.starfleet_command).toBe("starfleet/custom");
    expect(updated?.memory_alpha_sector).toBe("custom-alpha");
    expect(readFileSync(join(home, "fleet.name"), "utf8").trim()).toBe(
      "custom-sector",
    );
  });
});

describe("spacedock registry", () => {
  test("registerSpacedock registers once and running twice does not duplicate", () => {
    const home = join(base, "reg-test");
    const r1 = registerSpacedock({
      fleetHome: home,
      spacedock: { name: "dock1", path: join(base, "dock1") },
    });
    expect(r1.registered).toBe(true);
    expect(r1.entry.name).toBe("dock1");

    const r2 = registerSpacedock({
      fleetHome: home,
      spacedock: { name: "dock1", path: join(base, "dock1") },
    });
    expect(r2.registered).toBe(false);

    const list = listSpacedocks({ fleetHome: home });
    expect(list).toHaveLength(1);
    expect(list[0]?.name).toBe("dock1");
  });

  test("listSpacedocks flags missing folders", () => {
    const home = join(base, "missing-test");
    const existingFolder = join(base, "existing-dock");
    mkdirSync(existingFolder);
    const missingFolder = join(base, "missing-dock");

    registerSpacedock({
      fleetHome: home,
      spacedock: { name: "existing", path: existingFolder },
    });
    registerSpacedock({
      fleetHome: home,
      spacedock: { name: "missing", path: missingFolder },
    });

    const list = listSpacedocks({ fleetHome: home });
    expect(list).toHaveLength(2);

    const existEntry = list.find((d) => d.name === "existing");
    expect(existEntry?.exists).toBe(true);
    expect(existEntry?.missing).toBe(false);

    const missingEntry = list.find((d) => d.name === "missing");
    expect(missingEntry?.exists).toBe(false);
    expect(missingEntry?.missing).toBe(true);
  });
});

describe("repoName helper", () => {
  test("extracts basename on win32 and posix paths", () => {
    expect(repoName("C:\\projects\\my-repo", "win32")).toBe("my-repo");
    expect(repoName("/home/user/my-repo", "darwin")).toBe("my-repo");
    expect(repoName("/home/user/my-repo/", "darwin")).toBe("my-repo");
  });
});

describe("acceptance test: commissioning two sample repositories and spacedock ls --json", () => {
  test("lists both sample repositories with correct absolute paths on Windows and on macOS", () => {
    const home = join(base, "acceptance-home");
    const prevFleetHome = process.env.FLEET_HOME;
    process.env.FLEET_HOME = home;

    try {
      const repoA = sampleRepo();
      const repoB = sampleRepo();

      const outA: string[] = [];
      const codeA = main(["commission", repoA], (l) => outA.push(l));
      expect(codeA).toBe(0);
      expect(outA.some((l) => l.includes("registered spacedock"))).toBe(true);

      const outB: string[] = [];
      const codeB = main(["commission", repoB], (l) => outB.push(l));
      expect(codeB).toBe(0);
      expect(outB.some((l) => l.includes("registered spacedock"))).toBe(true);

      // Commissioning again changes nothing and does not duplicate
      const outA2: string[] = [];
      const codeA2 = main(["commission", repoA], (l) => outA2.push(l));
      expect(codeA2).toBe(0);
      expect(outA2[0]).toContain("already commissioned");

      // Run `fleetctl spacedock ls --json`
      const jsonOut: string[] = [];
      const codeLs = main(["spacedock", "ls", "--json"], (l) =>
        jsonOut.push(l),
      );
      expect(codeLs).toBe(0);

      const parsed = JSON.parse(jsonOut.join("\n"));
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed).toHaveLength(2);

      const paths = parsed.map((p: { path: string }) => p.path);
      expect(paths).toContain(repoA);
      expect(paths).toContain(repoB);

      for (const item of parsed) {
        expect(item.exists).toBe(true);
        expect(item.missing).toBe(false);
        expect(item.name).toBeDefined();
        expect(typeof item.path).toBe("string");
      }

      // Plain text output
      const textOut: string[] = [];
      expect(main(["spacedock", "ls"], (l) => textOut.push(l))).toBe(0);
      expect(textOut).toHaveLength(2);
      expect(textOut[0]).toContain(parsed[0].name);
      expect(textOut[1]).toContain(parsed[1].name);
    } finally {
      if (prevFleetHome !== undefined) process.env.FLEET_HOME = prevFleetHome;
      else delete process.env.FLEET_HOME;
    }
  }, 15000);
});
