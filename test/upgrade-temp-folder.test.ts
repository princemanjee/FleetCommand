// Task P30.SS1.SH1.T34: an installed mod that names a fleetctl in the temporary folder (a build unpacked and installed
// from there) kept the watcher and its login item running from that folder through every later upgrade.
import { afterAll, describe, expect, it } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FLEETCTL_FILE } from "../src/install.ts";
import type { Platform } from "../src/paths.ts";
import {
  installedProgram,
  runUpgradeCommand,
  upgradeTargets,
} from "../src/upgrade.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const platform = process.platform as Platform;
const base = mkdtempSync(join(tmpdir(), "fleetctl-t34-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

function program(path: string, bytes: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  chmodSync(path, 0o755);
  return path;
}

/** The Mac as seen: the mod names a fleetctl in `tmp`, which stands in for the system's temporary folder. */
function machine() {
  const dir = join(base, `m${n++}`);
  const tmp = join(dir, "tmp");
  const home = join(dir, "home");
  const herdrHome = join(home, ".config", "herdr-app");
  const local = join(home, ".local", "bin", "fleetctl");
  const inTmp = program(join(tmp, "fc.AcJ6", "fleetctl-macos-arm64"), "old");
  const mod = join(herdrHome, "mods", "fleet-view");
  cpSync(join(root, "mods", "fleet-view"), mod, { recursive: true });
  const names = (command: string) =>
    writeFileSync(
      join(mod, FLEETCTL_FILE),
      JSON.stringify({ command, args: [] }),
    );
  names(inTmp);
  return { dir, tmp, home, herdrHome, local, inTmp, mod, names };
}

const where = (m: ReturnType<typeof machine>, path?: string) => ({
  platform,
  home: m.home,
  herdrHome: m.herdrHome,
  env: { PATH: path ?? dirname(m.local) },
  tempRoots: [m.tmp],
});

// Windows is out of scope for this task: its behaviour is unchanged.
describe.skipIf(platform === "win32")(
  "P30.SS1.SH1.T34: the installed fleetctl is never one in the temporary folder",
  () => {
    it("the watcher's program is the fleetctl on PATH when the mod names one in the temporary folder", () => {
      const m = machine();
      program(m.local, "old");
      expect(installedProgram(where(m))).toBe(m.local);
    });

    it("and ~/.local/bin/fleetctl when PATH has none, as in a login item or an ssh session", () => {
      const m = machine();
      program(m.local, "old");
      expect(installedProgram(where(m, "/nowhere"))).toBe(m.local);
    });

    it("is undefined when the only fleetctl is in the temporary folder, also one on PATH", () => {
      const m = machine();
      program(join(m.tmp, "bin", "fleetctl"), "old");
      expect(installedProgram(where(m, join(m.tmp, "bin")))).toBeUndefined();
    });

    it("stays the mod's own when that is an installed place, and in a home that is itself temporary", () => {
      const m = machine();
      program(m.local, "old");
      const own = program(join(m.home, "apps", "fleetctl"), "old");
      m.names(own);
      expect(installedProgram(where(m))).toBe(own);
      m.names(m.inTmp);
      expect(installedProgram({ ...where(m), tempRoots: [m.dir] })).toBe(
        m.inTmp,
      );
    });

    it("an upgrade does not place the build in the temporary folder; with no other it goes to ~/.local/bin", () => {
      const m = machine();
      const running = join(m.dir, "dist", "fleetctl-macos-arm64");
      expect(upgradeTargets({ ...where(m), running })).toEqual([m.local]);
      program(m.local, "old");
      expect(upgradeTargets({ ...where(m), running })).toEqual([m.local]);
      expect(upgradeTargets({ ...where(m), running: m.local })).toEqual([]);
    });

    it("an upgrade points the screens at the installed fleetctl again and leaves the temporary one alone", () => {
      const m = machine();
      program(m.local, "old");
      const dist = join(m.dir, "dist");
      for (const c of ["layouts", "mods", "themes"])
        cpSync(join(root, c), join(dist, c), { recursive: true });
      const build = program(join(dist, "fleetctl-new"), "new");
      const out: string[] = [];
      const err: string[] = [];
      const fleetHome = join(m.dir, "fleet");
      const code = runUpgradeCommand(["--home", m.herdrHome], {
        platform,
        home: m.home,
        fleetHome,
        tempRoots: [m.tmp],
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        execPath: build,
        srcDir: "/$bunfs/root",
        env: { FLEET_HOME: fleetHome, PATH: dirname(m.local) },
        herdrApp: () => "herdr-app",
        check: () => ({ code: 0, lines: [] }),
        ask: () => false,
        version: () => "0.1.0",
        signature: () => undefined,
      });
      expect(err).toEqual([]);
      expect(code).toBe(0);
      expect(readFileSync(m.local, "utf8")).toBe("new");
      expect(readFileSync(m.inTmp, "utf8")).toBe("old");
      expect(
        JSON.parse(readFileSync(join(m.mod, FLEETCTL_FILE), "utf8")).command,
      ).toBe(m.local);
      expect(out.join("\n")).toContain(`${m.inTmp} is in the temporary folder`);
      expect(existsSync(`${m.local}.new`)).toBe(false);
    });
  },
);
