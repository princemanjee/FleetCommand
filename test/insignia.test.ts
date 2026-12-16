// Ticket 34: the Starfleet insignia as the icon of the install. Everything runs on stand-in
// program files and temporary folders; the real herdr-app is never touched and nothing here
// opens a window. The Windows cases use a copy of a system program as the stand-in.

import { afterAll, describe, expect, it } from "bun:test";
import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyInsignia,
  applyWhenClosed,
  brandCheck,
  buildIcns,
  buildIco,
  bundleOf,
  ensureBundleIcon,
  ensureExeIcon,
  type InsigniaContext,
  processCountsAsOpen,
  readInsigniaPngs,
  restoreExe,
  runPowerShell,
  setShortcutIcons,
  sha256,
} from "../src/insignia.ts";

const here = dirname(fileURLToPath(import.meta.url));
const assets = join(here, "..", "assets", "insignia");
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-insignia-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const tempDir = (): string => {
  const d = join(base, `t${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};

interface Spy {
  ctx: InsigniaContext;
  out: string[];
  err: string[];
  waiters: string[];
  running: Set<string>;
  commands: string[];
}

function spyContext(platform: "win32" | "darwin"): Spy {
  const spy: Spy = {
    out: [],
    err: [],
    waiters: [],
    running: new Set(),
    commands: [],
    ctx: undefined as unknown as InsigniaContext,
  };
  const dir = tempDir();
  spy.ctx = {
    platform,
    dir: join(dir, "insignia"),
    assetsDir: assets,
    env: {},
    home: dir,
    out: (l) => spy.out.push(l),
    err: (l) => spy.err.push(l),
    runPowerShell,
    run: (command, args) => {
      spy.commands.push([command, ...args].join(" "));
      if (args[0] === "-c" && args[1]?.includes("CFBundleIconFile"))
        return { status: 0, stdout: "Herdr\n", stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    },
    isRunning: (p) => spy.running.has(p),
    spawnWaiter: (t) => spy.waiters.push(t),
    shortcutFolders: [],
  };
  return spy;
}

describe("icon files", () => {
  it("builds an ico and an icns from the committed pictures", () => {
    const pngs = readInsigniaPngs(assets);
    expect(pngs.map((p) => p.size)).toEqual([
      16, 24, 32, 48, 64, 128, 256, 512,
    ]);
    const ico = buildIco(pngs);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(7); // 512 does not fit an ico
    const icns = buildIcns(pngs);
    expect(icns.subarray(0, 4).toString("ascii")).toBe("icns");
    expect(icns.readUInt32BE(4)).toBe(icns.length);
  });
});

const winOnly = process.platform === "win32" ? describe : describe.skip;

function standIn(): string {
  const candidates = ["winver.exe", "notepad.exe"];
  const sys = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const src = candidates.map((c) => join(sys, c)).find((f) => existsSync(f));
  if (src === undefined) throw new Error("no stand-in program file");
  const exe = join(tempDir(), "herdr-app.exe");
  copyFileSync(src, exe);
  return exe;
}

winOnly("Windows program icon (stand-in program file)", () => {
  it("swaps the icon, backs the original up once, and a second run changes nothing", () => {
    const s = spyContext("win32");
    const exe = standIn();
    const original = sha256(exe);
    expect(ensureExeIcon(s.ctx, exe, { label: "herdr-app" })).toBe("set");
    expect(sha256(exe)).not.toBe(original);
    const backup = join(s.ctx.dir, "backups");
    expect(existsSync(backup)).toBe(true);
    const before = { sha: sha256(exe), m: statSync(exe).mtimeMs };
    expect(ensureExeIcon(s.ctx, exe, { label: "herdr-app" })).toBe("current");
    expect({ sha: sha256(exe), m: statSync(exe).mtimeMs }).toEqual(before);
    expect(s.err).toEqual([]);
  }, 60_000);

  it("restores the original with one call", () => {
    const s = spyContext("win32");
    const exe = standIn();
    const original = sha256(exe);
    ensureExeIcon(s.ctx, exe, { label: "herdr-app" });
    expect(restoreExe(s.ctx, exe)).toBe("restored");
    expect(sha256(exe)).toBe(original);
  }, 60_000);

  it("waits while the program is open: nothing is changed, a helper is started", () => {
    const s = spyContext("win32");
    const exe = standIn();
    const original = sha256(exe);
    s.running.add(exe);
    const r = applyInsignia(s.ctx, { herdrApp: exe });
    expect(r.waiting).toBe(true);
    expect(sha256(exe)).toBe(original);
    expect(s.waiters).toEqual([exe]);
    expect(s.out.join("\n")).toContain("shows after Herdr is reopened");
    // Herdr is closed: the helper's call swaps it.
    s.running.clear();
    const done = applyWhenClosed(
      s.ctx,
      { herdrApp: exe, only: exe },
      { pollMs: 1 },
    );
    expect(done.failed).toBe(false);
    expect(sha256(exe)).not.toBe(original);
  }, 60_000);

  it("swaps again after a Herdr update puts its own icon back", () => {
    const s = spyContext("win32");
    const exe = standIn();
    const original = readFileSync(exe);
    ensureExeIcon(s.ctx, exe, { label: "herdr-app" });
    writeFileSync(exe, original); // the update
    expect(ensureExeIcon(s.ctx, exe, { label: "herdr-app" })).toBe("set");
    expect(ensureExeIcon(s.ctx, exe, { label: "herdr-app" })).toBe("current");
  }, 60_000);

  it("writes FleetCommand into FileDescription and ProductName, and a second run changes nothing (task P4.SS1.SH1.T7)", () => {
    const s = spyContext("win32");
    const exe = standIn();
    const read = (f: string) =>
      runPowerShell(
        "$v = (Get-Item -LiteralPath $env:F).VersionInfo; $v.FileDescription + '|' + $v.ProductName",
        { F: f },
      ).stdout.trim();
    expect(read(exe)).not.toContain("FleetCommand");
    expect(
      ensureExeIcon(s.ctx, exe, { label: "herdr-app", brandName: true }),
    ).toBe("set");
    expect(read(exe)).toBe("FleetCommand|FleetCommand");
    const digest = sha256(exe);
    expect(
      ensureExeIcon(s.ctx, exe, { label: "herdr-app", brandName: true }),
    ).toBe("current");
    expect(sha256(exe)).toBe(digest);
    expect(brandCheck(s.ctx, exe).state).toBe("insignia");
  }, 120_000);

  it("a program swapped for the icon only reads as not branded until its name is written", () => {
    const s = spyContext("win32");
    const exe = standIn();
    expect(ensureExeIcon(s.ctx, exe, { label: "herdr-app" })).toBe("set");
    expect(brandCheck(s.ctx, exe).off).toContain("the program name");
    expect(
      ensureExeIcon(s.ctx, exe, { label: "herdr-app", brandName: true }),
    ).toBe("set");
    expect(brandCheck(s.ctx, exe).state).toBe("insignia");
  }, 120_000);

  it("leaves a program that cannot take the icon as it was", () => {
    const s = spyContext("win32");
    const exe = join(tempDir(), "herdr-app.exe");
    writeFileSync(exe, "not a program");
    expect(ensureExeIcon(s.ctx, exe, { label: "herdr-app" })).toBe("failed");
    expect(readFileSync(exe, "utf8")).toBe("not a program");
    expect(existsSync(`${exe}.fleet-icon.tmp`)).toBe(false);
  }, 60_000);

  it("sets the icon of the shortcuts that point at the program", () => {
    const s = spyContext("win32");
    const exe = standIn();
    const folder = tempDir();
    const lnk = join(folder, "Herdr.lnk");
    const other = join(folder, "Other.lnk");
    const make = (file: string, target: string) =>
      runPowerShell(
        "$l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:F); $l.TargetPath = $env:T; $l.Save()",
        { F: file, T: target },
      );
    make(lnk, exe);
    make(
      other,
      join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe"),
    );
    s.ctx.shortcutFolders = [folder];
    const first = setShortcutIcons(s.ctx, [exe]);
    expect(first.changed).toEqual([lnk]);
    const read = (f: string) =>
      runPowerShell(
        "(New-Object -ComObject WScript.Shell).CreateShortcut($env:F).IconLocation",
        { F: f },
      ).stdout.trim();
    expect(read(lnk)).toBe(`${join(s.ctx.dir, "insignia.ico")},0`);
    expect(read(other)).not.toContain("insignia");
    const second = setShortcutIcons(s.ctx, [exe]);
    expect(second.changed).toEqual([]);
    expect(second.current).toEqual([lnk]);
  }, 60_000);
});

describe("macOS app bundle icon (stand-in bundle, stand-in tools)", () => {
  function bundle(): string {
    const b = join(tempDir(), "Herdr.app");
    mkdirSync(join(b, "Contents", "Resources"), { recursive: true });
    mkdirSync(join(b, "Contents", "MacOS"), { recursive: true });
    writeFileSync(join(b, "Contents", "Info.plist"), "<plist/>");
    writeFileSync(join(b, "Contents", "MacOS", "Herdr"), "program");
    writeFileSync(
      join(b, "Contents", "Resources", "Herdr.icns"),
      "vendor icon",
    );
    return b;
  }

  it("finds the bundle of a program inside it", () => {
    const b = bundle();
    expect(bundleOf(join(b, "Contents", "MacOS", "Herdr"))).toBe(b);
    expect(bundleOf("/usr/local/bin/herdr-app")).toBeUndefined();
  });

  it("swaps the icon, backs up the vendor icon, signs and touches, then changes nothing", () => {
    const s = spyContext("darwin");
    const b = bundle();
    expect(ensureBundleIcon(s.ctx, b)).toBe("set");
    const icns = join(b, "Contents", "Resources", "Herdr.icns");
    expect(readFileSync(icns).subarray(0, 4).toString("ascii")).toBe("icns");
    expect(
      s.commands.some((c) => c.startsWith("codesign --force --deep --sign -")),
    ).toBe(true);
    expect(s.commands.some((c) => c === `touch ${b}`)).toBe(true);
    const state = readFileSync(join(s.ctx.dir, "state.json"), "utf8");
    const backup = JSON.parse(state)[b].backup as string;
    expect(readFileSync(backup, "utf8")).toBe("vendor icon");
    s.commands.length = 0;
    expect(ensureBundleIcon(s.ctx, b)).toBe("current");
    expect(
      s.commands.filter((c) => !c.startsWith("/usr/libexec/PlistBuddy")),
    ).toEqual([]);
  });

  it("waits while Herdr is open and starts a helper", () => {
    const s = spyContext("darwin");
    const b = bundle();
    s.running.add(b);
    const r = applyInsignia(s.ctx, {
      herdrApp: join(b, "Contents", "MacOS", "Herdr"),
    });
    expect(r.waiting).toBe(true);
    expect(
      readFileSync(join(b, "Contents", "Resources", "Herdr.icns"), "utf8"),
    ).toBe("vendor icon");
    expect(s.waiters).toEqual([b]);
  });

  it("puts the vendor icon back when signing fails", () => {
    const s = spyContext("darwin");
    const b = bundle();
    const run = s.ctx.run;
    s.ctx.run = (c, a) =>
      c === "codesign" ? { status: 1, stdout: "", stderr: "no" } : run(c, a);
    expect(ensureBundleIcon(s.ctx, b)).toBe("failed");
    expect(
      readFileSync(join(b, "Contents", "Resources", "Herdr.icns"), "utf8"),
    ).toBe("vendor icon");
  });
});

describe("an open program whose path cannot be read", () => {
  it("counts a same-named process with an empty path as open, and a different path as closed", () => {
    const exe = "C:\\Herdr\\herdr-app.exe";
    expect(processCountsAsOpen(exe, "")).toBe(true);
    expect(processCountsAsOpen(exe, undefined)).toBe(true);
    expect(processCountsAsOpen(exe, null)).toBe(true);
    expect(processCountsAsOpen(exe, "c:/herdr/HERDR-APP.exe")).toBe(true);
    expect(processCountsAsOpen(exe, "D:\\Other\\herdr-app.exe")).toBe(false);
  });
});

winOnly("Windows swap that meets an open program", () => {
  it("treats EPERM on the swap as open: waiting, helper started, program untouched, no failure", () => {
    const s = spyContext("win32");
    const sys = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    const exe = join(tempDir(), "herdr-app.exe");
    copyFileSync(join(sys, "ping.exe"), exe);
    const original = sha256(exe);
    // A running stand-in: its image is locked, but the check says "not running".
    const child = spawn(exe, ["-n", "60", "127.0.0.1"], {
      stdio: "ignore",
      windowsHide: true,
    });
    try {
      const r = applyInsignia(s.ctx, { herdrApp: exe });
      expect(r.failed).toBe(false);
      expect(r.waiting).toBe(true);
      expect(s.waiters).toEqual([exe]);
      expect(s.err).toEqual([]);
      expect(s.out.join("\n")).toContain("shows after Herdr is reopened");
      expect(sha256(exe)).toBe(original);
      expect(existsSync(`${exe}.fleet-icon.tmp`)).toBe(false);
    } finally {
      child.kill();
    }
  }, 60_000);
});

describe("install ui and upgrade call the insignia hooks", () => {
  const root = join(here, "..");
  const hooks = (failInstall = false) => {
    const calls: string[] = [];
    return {
      calls,
      icons: {
        install: (i: { herdrApp?: string; quiet: boolean }) => {
          calls.push(
            `install ${i.herdrApp === undefined ? "none" : "app"} quiet=${i.quiet}`,
          );
          return { failed: failInstall, waiting: false };
        },
        placed: (i: { target: string }) => {
          calls.push(`placed ${i.target}`);
          return true;
        },
        isIconedCopy: () => false,
      },
    };
  };
  const fakeApp = (): string => {
    const f = join(
      tempDir(),
      process.platform === "win32" ? "herdr-app.cmd" : "herdr-app",
    );
    writeFileSync(
      f,
      process.platform === "win32"
        ? "@echo off\r\nexit /b 0\r\n"
        : "#!/bin/sh\nexit 0\n",
      {
        mode: 0o755,
      },
    );
    return f;
  };

  it("install ui puts the insignia on herdr-app and a failed icon never fails the install", async () => {
    const { runInstallCommand } = await import("../src/install.ts");
    const app = fakeApp();
    for (const fail of [false, true]) {
      const h = hooks(fail);
      const code = runInstallCommand(["ui", "--json"], {
        out: () => {},
        err: () => {},
        uiDir: root,
        herdrHome: tempDir(),
        env: { HERDR_APP_PATH: app, PATH: "" },
        check: () => ({ code: 0, lines: [] }),
        icons: h.icons,
      });
      expect(h.calls).toEqual(["install app quiet=true"]);
      expect(code).toBe(0);
    }
  });

  it("upgrade puts the insignia on a placed fleetctl and skips one that already is the iconed build", async () => {
    const { runUpgradeCommand } = await import("../src/upgrade.ts");
    const dist = tempDir();
    for (const c of ["layouts", "mods", "themes"])
      (await import("node:fs")).cpSync(join(root, c), join(dist, c), {
        recursive: true,
      });
    const running = join(dist, "fleetctl-new.exe");
    writeFileSync(running, "new build");
    const bin = tempDir();
    const target = join(bin, "fleetctl.exe");
    writeFileSync(target, "old build");
    const run = (iconed: boolean) => {
      const h = hooks();
      const out: string[] = [];
      const code = runUpgradeCommand(
        ["--to", target, "--home", tempDir(), "--ui-dir", dist],
        {
          out: (l) => out.push(l),
          err: () => {},
          platform: "linux",
          srcDir: "/$bunfs/root",
          execPath: running,
          check: () => ({ code: 0, lines: [] }),
          herdrApp: () => fakeApp(),
          version: () => "1.0.0",
          icons: { ...h.icons, isIconedCopy: () => iconed },
          isFile: (f) => existsSync(f),
        },
      );
      return { h, out, code };
    };
    const first = run(false);
    expect(first.code).toBe(0);
    expect(first.h.calls.filter((c) => c.startsWith("placed"))).toEqual([
      `placed ${target}`,
    ]);
    writeFileSync(target, "iconed new build"); // what the swap leaves
    const second = run(true);
    expect(second.h.calls.filter((c) => c.startsWith("placed"))).toEqual([]);
    expect(second.out.join("\n")).toContain("already this build");
    expect(readFileSync(target, "utf8")).toBe("iconed new build");
  });
});
