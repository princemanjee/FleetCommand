// `fleetctl upgrade` (plan task 153): one command puts a new build in place of the installed
// fleetctl and upgrades the installed FleetView mod, pointing the screens at the installed path.
import { afterAll, describe, expect, it } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FLEETCTL_FILE } from "../src/install.ts";
import type { Platform } from "../src/paths.ts";
import {
  appendToPathScript,
  ensureOnWindowsPath,
  parseUpgradeArgs,
  placeProgram,
  runPowerShellWithFolder,
  runUpgradeCommand,
  UPGRADE_USAGE,
  upgradeTargets,
} from "../src/upgrade.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const platform = process.platform as Platform;
const exeName = platform === "win32" ? "fleetctl.exe" : "fleetctl";
const compiledSrc = "/$bunfs/root";

const base = mkdtempSync(join(tmpdir(), "fleetctl-upgrade-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const tempDir = (prefix: string): string => {
  const d = join(base, `${prefix}${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};

/** A new build: a stand-in program file with the UI package beside it, as `bun run release` leaves dist/. */
function newBuild(bytes: string): string {
  const dist = tempDir("dist-");
  for (const c of ["layouts", "mods", "themes"])
    cpSync(join(root, c), join(dist, c), { recursive: true });
  const exe = join(dist, `fleetctl-new${platform === "win32" ? ".exe" : ""}`);
  writeFileSync(exe, bytes);
  if (platform !== "win32") chmodSync(exe, 0o755);
  return exe;
}

/** An installed FleetCommand: an old binary in a bin folder and an older mod naming it. */
function oldInstall(): { bin: string; exe: string; home: string } {
  const bin = tempDir("bin-");
  const exe = join(bin, exeName);
  writeFileSync(exe, "old build");
  if (platform !== "win32") chmodSync(exe, 0o755);
  const home = tempDir("herdr-home-");
  const mod = join(home, "mods", "fleet-view");
  cpSync(join(root, "mods", "fleet-view"), mod, { recursive: true });
  writeFileSync(join(mod, "main.js"), "// an older mod\n");
  writeFileSync(
    join(mod, FLEETCTL_FILE),
    JSON.stringify({ command: exe, args: [] }),
  );
  return { bin, exe, home };
}

/** A stand-in for the Windows user and machine path, so no test touches the real one. */
function fakeWindowsPath(user: string, machine = "") {
  const added: string[] = [];
  return {
    added,
    read: () => ({ user, machine }),
    addToUser: (folder: string) => {
      added.push(folder);
    },
  };
}

function run(
  args: string[],
  o: {
    execPath: string;
    srcDir?: string;
    path: string;
    windowsPath?: ReturnType<typeof fakeWindowsPath>;
    env?: Record<string, string>;
    throwaway?: () => string | undefined;
  },
): { code: number; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  // A fleet home of its own: the real one registers a FleetCommand checkout, and a run from any
  // other clone of it is refused as a stray (task P10.SS1.SH1.T118).
  const fleetHome = tempDir("fleet-home-");
  const code = runUpgradeCommand(args, {
    fleetHome,
    windowsPath: o.windowsPath ?? fakeWindowsPath(o.path),
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    execPath: o.execPath,
    srcDir: o.srcDir ?? compiledSrc,
    env: {
      FLEET_HOME: fleetHome,
      PATH: o.path,
      PATHEXT: ".EXE;.CMD",
      ...o.env,
    },
    throwaway: o.throwaway ?? (() => undefined),
    herdrApp: () => "herdr-app",
    check: () => ({ code: 0, lines: ["check passed"] }),
    ask: () => false,
    version: () => "0.1.0",
  });
  return { code, out, err };
}

describe("fleetctl upgrade", () => {
  it("parses its flags and refuses anything else", () => {
    expect(parseUpgradeArgs([])).toEqual({});
    expect(parseUpgradeArgs(["--to", "/x/fleetctl", "--home=/h"])).toEqual({
      to: "/x/fleetctl",
      herdrHome: "/h",
    });
    expect(parseUpgradeArgs(["--force"])).toBeUndefined();
    expect(parseUpgradeArgs(["--to"])).toBeUndefined();
    const err: string[] = [];
    expect(
      runUpgradeCommand(["--bogus"], {
        out: () => {},
        err: (l) => err.push(l),
      }),
    ).toBe(1);
    expect(err).toEqual([UPGRADE_USAGE]);
  });

  it("finds the fleetctl on PATH and the one the screens run, once each, never itself", () => {
    const installed = "C:\\Users\\x\\bin\\fleetctl.exe";
    const isFile = (p: string) =>
      p.toLowerCase() === installed.toLowerCase() ||
      p === "C:\\dist\\fleetctl-windows-x64.exe";
    const home = tempDir("h-");
    mkdirSync(join(home, "mods", "fleet-view"), { recursive: true });
    writeFileSync(
      join(home, "mods", "fleet-view", FLEETCTL_FILE),
      JSON.stringify({ command: installed, args: [] }),
    );
    // The screens' fleetctl and the PATH one are the same file, spelled in another case: listed once.
    expect(
      upgradeTargets({
        platform: "win32",
        running: "C:\\dist\\fleetctl-windows-x64.exe",
        herdrHome: home,
        env: { PATH: "C:\\USERS\\X\\BIN", PATHEXT: ".EXE" },
        isFile,
      }),
    ).toHaveLength(1);
    // Run from the installed fleetctl itself: nothing to place.
    expect(
      upgradeTargets({
        platform: "win32",
        running: installed,
        herdrHome: home,
        env: { PATH: "C:\\Users\\x\\bin", PATHEXT: ".EXE" },
        isFile,
      }),
    ).toEqual([]);
    // --to wins alone.
    expect(
      upgradeTargets({
        platform: "win32",
        running: "C:\\dist\\fleetctl-windows-x64.exe",
        to: "D:\\tools\\fleetctl.exe",
        herdrHome: home,
        env: { PATH: "C:\\Users\\x\\bin" },
        isFile,
      }),
    ).toEqual(["D:\\tools\\fleetctl.exe"]);
  });

  it("places a program over an existing one; on Windows the old one is moved aside", () => {
    const d = tempDir("place-");
    const from = join(d, "new");
    const to = join(d, exeName);
    writeFileSync(from, "new bytes");
    writeFileSync(to, "old bytes");
    const { old } = placeProgram(from, to, platform);
    expect(readFileSync(to, "utf8")).toBe("new bytes");
    expect(existsSync(`${to}.new`)).toBe(false);
    if (platform === "win32") {
      expect(old).toBe(`${to}.old`);
      expect(readFileSync(`${to}.old`, "utf8")).toBe("old bytes");
    } else {
      expect(old).toBeUndefined();
      expect(statSync(to).mode & 0o111).not.toBe(0);
    }
    // Again, over the .old the first run left.
    writeFileSync(from, "newer bytes");
    placeProgram(from, to, platform);
    expect(readFileSync(to, "utf8")).toBe("newer bytes");
  });

  it("places a program into a folder that does not exist yet, as on a clean machine (T94)", () => {
    const d = tempDir("place-fresh-");
    const from = join(d, "new");
    const to = join(d, "Programs", "fleetctl", exeName);
    writeFileSync(from, "new bytes");
    const { old } = placeProgram(from, to, platform);
    expect(readFileSync(to, "utf8")).toBe("new bytes");
    expect(old).toBeUndefined();
  });

  it("one command: the installed binary and the installed mod both become the new build, and the screens run the installed path", () => {
    const { bin, exe, home } = oldInstall();
    const build = newBuild("new build");
    const r = run(["--home", home], { execPath: build, path: bin });
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(readFileSync(exe, "utf8")).toBe("new build");
    const mod = join(home, "mods", "fleet-view");
    expect(readFileSync(join(mod, "main.js"), "utf8")).toBe(
      readFileSync(join(root, "mods", "fleet-view", "main.js"), "utf8"),
    );
    expect(JSON.parse(readFileSync(join(mod, FLEETCTL_FILE), "utf8"))).toEqual({
      command: exe,
      args: [],
    });
    expect(r.out).toContain("mod fleet-view: upgraded");
    expect(r.out).toContain(`fleetctl: the screens run ${exe}`);
    expect(r.out.join("\n")).toContain(`fleetctl: ${exe} upgraded`);
    expect(r.out).toContain(`fleetctl: ${exe} answers 0.1.0`);
    // A second run changes nothing.
    const again = run(["--home", home], { execPath: build, path: bin });
    expect(again.code).toBe(0);
    expect(again.out).toContain(`fleetctl: ${exe} is already this build`);
    expect(again.out).toContain("mod fleet-view: up to date");
  });

  it.skipIf(platform !== "win32")(
    "on Windows it adds the program's folder to the user path when PowerShell would not find it",
    () => {
      const { bin, home } = oldInstall();
      const build = newBuild("new build");
      const winPath = fakeWindowsPath("C:\\Other", "C:\\Windows");
      const r = run(["--home", home], {
        execPath: build,
        path: bin,
        windowsPath: winPath,
      });
      expect(r.code).toBe(0);
      expect(winPath.added).toEqual([bin]);
      expect(r.out).toContain(
        `fleetctl: added ${bin} to your Windows user path; new PowerShell windows will find fleetctl`,
      );
    },
  );

  it.skipIf(platform !== "win32")(
    "on Windows it says so when the program's folder is already on the path, and adds nothing",
    () => {
      const { bin, home } = oldInstall();
      const build = newBuild("new build");
      // Another case and a trailing backslash still count as the same folder.
      const winPath = fakeWindowsPath(`C:\\Other;${bin.toUpperCase()}\\`);
      const r = run(["--home", home], {
        execPath: build,
        path: bin,
        windowsPath: winPath,
      });
      expect(r.code).toBe(0);
      expect(winPath.added).toEqual([]);
      expect(r.out).toContain(
        `fleetctl: ${bin} is on your Windows path, so PowerShell finds fleetctl`,
      );
    },
  );

  // Task P10.SS1.SH1.T100: a throwaway install never writes the user path (HKCU\Environment).
  it("leaves the Windows user path alone for a throwaway install, and says how to run fleetctl", () => {
    const winPath = fakeWindowsPath("C:\\Other", "C:\\Windows");
    const out: string[] = [];
    const problem = ensureOnWindowsPath(
      ["C:\\tmp\\bin", "C:\\Windows\\"],
      winPath,
      (l) => out.push(l),
      () => "FLEET_HOME is C:\\tmp\\fh, not this account's own fleet home",
    );
    expect(problem).toBeUndefined();
    expect(winPath.added).toEqual([]);
    expect(out).toEqual([
      "fleetctl: C:\\tmp\\bin is not on your Windows path; your user path was left as it is (FLEET_HOME is C:\\tmp\\fh, not this account's own fleet home), so run fleetctl from that folder",
      "fleetctl: C:\\Windows\\ is on your Windows path, so PowerShell finds fleetctl",
    ]);
    // The real install still adds it.
    const real = fakeWindowsPath("C:\\Other");
    ensureOnWindowsPath(
      ["C:\\Users\\x\\bin"],
      real,
      () => {},
      () => undefined,
    );
    expect(real.added).toEqual(["C:\\Users\\x\\bin"]);
  });

  it.skipIf(platform !== "win32")(
    "on Windows a throwaway install or FLEETCTL_NO_PATH_EDIT=1 adds nothing to the user path",
    () => {
      for (const o of [
        { throwaway: () => "FLEET_HOME is elsewhere" },
        { env: { FLEETCTL_NO_PATH_EDIT: "1" } },
      ]) {
        const { bin, home } = oldInstall();
        const build = newBuild("new build");
        const winPath = fakeWindowsPath("C:\\Other", "C:\\Windows");
        const r = run(["--home", home], {
          execPath: build,
          path: bin,
          windowsPath: winPath,
          ...o,
        });
        expect(r.code).toBe(0);
        expect(winPath.added).toEqual([]);
        expect(r.out.join("\n")).toContain("your user path was left as it is");
      }
    },
  );

  // The real Windows path code hands the folder to PowerShell; this runs real PowerShell with
  // a script that only prints what it received, so the user's path is never touched.
  it.skipIf(platform !== "win32")(
    "a folder reaches PowerShell as one exact value, never as code",
    () => {
      for (const folder of [
        "C:\\Program Files\\a b",
        "C:\\x; Write-Output INJECTED",
        "C:\\it's $(here)",
      ]) {
        const r = runPowerShellWithFolder(
          "Write-Output $env:FLEET_PATH_FOLDER",
          folder,
        );
        expect(r.status).toBe(0);
        expect(r.stdout.trim()).toBe(folder);
      }
    },
  );

  // The path-writing script, run for real against a throwaway registry key (never the user's
  // Environment key): it appends the folder, keeps an unexpanded entry unexpanded, and keeps
  // the value's type (Windows stores a user path as either kind).
  for (const kind of ["ExpandString", "String"])
    it.skipIf(platform !== "win32")(
      `the path script appends the folder and keeps a ${kind} path as it was`,
      () => {
        const key = `HKCU:\\Software\\FleetCommandTest-${process.pid}-${kind}`;
        const ps = (s: string) => runPowerShellWithFolder(s, "C:\\new dir; x");
        expect(
          ps(
            `New-Item -Path '${key}' -Force | Out-Null; New-ItemProperty -Path '${key}' -Name Path -Value '%USERPROFILE%\\bin;C:\\Other;' -PropertyType ${kind} | Out-Null`,
          ).status,
        ).toBe(0);
        try {
          expect(ps(appendToPathScript(key)).status).toBe(0);
          const r = ps(
            `(Get-Item -Path '${key}').GetValue('Path', '', 'DoNotExpandEnvironmentNames'); (Get-Item -Path '${key}').GetValueKind('Path')`,
          );
          expect(r.stdout.trim().split(/\r?\n/)).toEqual([
            "%USERPROFILE%\\bin;C:\\Other;C:\\new dir; x",
            kind,
          ]);
        } finally {
          ps(`Remove-Item -Path '${key}' -Recurse -Force`);
        }
      },
    );

  it("with no installed fleetctl it says to pass --to and changes nothing", () => {
    const home = tempDir("h-");
    const build = newBuild("new build");
    const r = run(["--home", home], { execPath: build, path: "" });
    expect(r.code).toBe(1);
    expect(r.err.join(" ")).toContain("--to");
    expect(existsSync(join(home, "mods"))).toBe(false);
  });

  it("on a clean machine with no Herdr app it places fleetctl, says FleetView was not installed and how to add it, and fails (T98)", () => {
    const home = tempDir("h-");
    const to = join(tempDir("fresh-"), ".local", "bin", exeName);
    const build = newBuild("new build");
    const out: string[] = [];
    const err: string[] = [];
    const code = runUpgradeCommand(["--to", to, "--home", home], {
      windowsPath: fakeWindowsPath(""),
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      execPath: build,
      srcDir: compiledSrc,
      env: {
        FLEET_HOME: tempDir("fleet-home-"),
        PATH: "",
        PATHEXT: ".EXE;.CMD",
      },
      herdrApp: () => undefined,
      check: () => ({ code: 0, lines: ["check passed"] }),
      ask: () => false,
      version: () => "0.1.0",
    });
    expect(code).toBe(1);
    // fleetctl is in place; FleetView is not, and nothing of it was copied.
    expect(readFileSync(to, "utf8")).toBe("new build");
    expect(existsSync(join(home, "mods", "fleet-view"))).toBe(false);
    const said = err.join("\n");
    expect(said).toContain("no herdr-app program");
    expect(said).toContain("so FleetView was not installed");
    expect(said).toContain("releases.herdr.dev/app/install");
    expect(said).toContain("then run: fleetctl install ui");
    // The last word is that FleetView is missing, after fleetctl's own lines.
    expect(err.at(-1)).toBe(
      `fleetctl upgrade: ${to} is in place, but FleetView was not installed (see above)`,
    );
  });

  it("from a source checkout it upgrades the UI and the screens run that checkout", () => {
    const { home } = oldInstall();
    const r = run(["--home", home], {
      execPath: process.execPath,
      srcDir: join(root, "src"),
      path: "",
    });
    expect(r.code).toBe(0);
    expect(r.out.join(" ")).toContain("source checkout");
    expect(r.out).toContain("mod fleet-view: upgraded");
    const inv = JSON.parse(
      readFileSync(join(home, "mods", "fleet-view", FLEETCTL_FILE), "utf8"),
    ) as { args: string[] };
    expect(inv.args).toEqual([join(root, "src", "cli.ts")]);
  });
});
