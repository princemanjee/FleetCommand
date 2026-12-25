// Ticket 36: the product shows as FleetCommand. Everything runs on stand-in shortcuts and a
// stand-in app bundle in temporary folders; the real Start menu and Applications are never
// touched and nothing here opens a window.
import { afterAll, describe, expect, it } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  applyInsignia,
  ensureBundleName,
  type InsigniaContext,
  restoreInsignia,
  runPowerShell,
} from "../src/insignia.ts";

const here = dirname(fileURLToPath(import.meta.url));
const assets = join(here, "..", "assets", "insignia");
const base = mkdtempSync(join(tmpdir(), "fleetctl-branding-"));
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
  commands: string[];
  running: Set<string>;
  waiters: string[];
  plist: Map<string, string>;
}

function spyContext(platform: "win32" | "darwin"): Spy {
  const root = tempDir();
  const spy: Spy = {
    out: [],
    err: [],
    commands: [],
    running: new Set(),
    waiters: [],
    plist: new Map(),
    ctx: undefined as unknown as InsigniaContext,
  };
  spy.ctx = {
    platform,
    dir: join(root, "insignia"),
    assetsDir: assets,
    env: {},
    home: root,
    out: (l) => spy.out.push(l),
    err: (l) => spy.err.push(l),
    runPowerShell,
    run: (command, args) => {
      spy.commands.push([command, ...args].join(" "));
      if (command === "/usr/libexec/PlistBuddy") {
        const c = args[1] ?? "";
        const m = /^(Print|Set|Add|Delete) :(\w+)(?: (.*))?$/.exec(c);
        if (m !== null) {
          const [, verb, key, value] = m;
          const k = key as string;
          if (verb === "Print")
            return spy.plist.has(k)
              ? { status: 0, stdout: `${spy.plist.get(k)}\n`, stderr: "" }
              : { status: 1, stdout: "", stderr: "Does Not Exist" };
          if (verb === "Delete") spy.plist.delete(k);
          else spy.plist.set(k, (value ?? "").replace(/^(string|bool) /, ""));
        }
      }
      return { status: 0, stdout: "", stderr: "" };
    },
    isRunning: (p) => spy.running.has(p),
    spawnWaiter: (t) => spy.waiters.push(t),
    shortcutFolders: [],
  };
  return spy;
}

const winOnly = process.platform === "win32" ? describe : describe.skip;

function makeLnk(file: string, target: string, icon?: string): void {
  const r = runPowerShell(
    "$l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:F); $l.TargetPath = $env:T; $l.Arguments = 'x y'; if ($env:I) { $l.IconLocation = $env:I }; $l.Save()",
    { F: file, T: target, I: icon ?? "" },
  );
  if (r.status !== 0) throw new Error(r.stderr);
}
function readLnk(file: string): { target: string; icon: string; args: string } {
  const r = runPowerShell(
    "$l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:F); $l.TargetPath + '|' + $l.IconLocation + '|' + $l.Arguments",
    { F: file },
  );
  const [target, icon, args] = r.stdout.trim().split("|");
  return { target: target ?? "", icon: icon ?? "", args: args ?? "" };
}

winOnly("Windows shortcuts named FleetCommand (stand-in shortcuts)", () => {
  const sys = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  // A copy in a temporary folder stands in for herdr-app.exe, as in insignia.test.ts (task P30.SS1.SH1.T79).
  // The real System32\cmd.exe was used before, so the swap was tried on System32 itself: without rights the
  // copy beside it was refused (EPERM, taken as "waiting") and the test passed; over ssh on the ROG an
  // administrator's session is elevated, the copy was made, and cmd.exe, whose resources sit in a MUI file,
  // refused the icon (win32 error 50), so the test failed. winver.exe and notepad.exe take the icon.
  const exe = join(tempDir(), "herdr-app.exe");
  // Bun runs a skipped describe's body too, so the copy is made on Windows only.
  if (process.platform === "win32") {
    const src = ["winver.exe", "notepad.exe"]
      .map((c) => join(sys, c))
      .find((f) => existsSync(f));
    if (src === undefined) throw new Error("no stand-in program file");
    copyFileSync(src, exe);
  }
  const setup = () => {
    const s = spyContext("win32");
    const start = tempDir();
    const desktop = tempDir();
    s.ctx.shortcutFolders = [start, desktop];
    s.ctx.startMenuFolder = start;
    return { s, start, desktop };
  };

  it("replaces Herdr.lnk with FleetCommand.lnk (insignia, same target), and a second run changes nothing", () => {
    const { s, start } = setup();
    makeLnk(join(start, "Herdr.lnk"), exe);
    const r = applyInsignia(s.ctx, { herdrApp: exe });
    expect(r.failed).toBe(false);
    expect(existsSync(join(start, "Herdr.lnk"))).toBe(false);
    const l = readLnk(join(start, "FleetCommand.lnk"));
    expect(l.target.toLowerCase()).toBe(exe.toLowerCase());
    expect(l.args).toBe("x y");
    expect(l.icon).toContain("insignia.ico");
    const before = readFileSync(join(start, "FleetCommand.lnk"));
    s.out.length = 0;
    applyInsignia(s.ctx, { herdrApp: exe });
    expect(readFileSync(join(start, "FleetCommand.lnk")).equals(before)).toBe(
      true,
    );
    expect(s.out.join("\n")).toContain("already");
    expect(s.err).toEqual([]);
  }, 90_000);

  it("names the desktop shortcut FleetCommand where a Herdr one exists, and creates none where it does not", () => {
    const { s, start, desktop } = setup();
    makeLnk(join(start, "Herdr.lnk"), exe);
    makeLnk(join(desktop, "Herdr.lnk"), exe);
    applyInsignia(s.ctx, { herdrApp: exe });
    expect(existsSync(join(desktop, "FleetCommand.lnk"))).toBe(true);
    expect(existsSync(join(desktop, "Herdr.lnk"))).toBe(false);
    const s2 = setup();
    makeLnk(join(s2.start, "Herdr.lnk"), exe);
    applyInsignia(s2.s.ctx, { herdrApp: exe });
    expect(existsSync(join(s2.desktop, "FleetCommand.lnk"))).toBe(false);
  }, 90_000);

  it("creates a Start-menu FleetCommand shortcut when no Herdr one exists", () => {
    const { s, start } = setup();
    applyInsignia(s.ctx, { herdrApp: exe });
    const l = readLnk(join(start, "FleetCommand.lnk"));
    expect(l.target.toLowerCase()).toBe(exe.toLowerCase());
    expect(l.icon).toContain("insignia.ico");
    restoreInsignia(s.ctx, { herdrApp: exe });
    expect(existsSync(join(start, "FleetCommand.lnk"))).toBe(false);
  }, 90_000);

  it("removes a Herdr shortcut a Herdr update puts back", () => {
    const { s, start } = setup();
    makeLnk(join(start, "Herdr.lnk"), exe);
    applyInsignia(s.ctx, { herdrApp: exe });
    makeLnk(join(start, "Herdr.lnk"), exe); // the update
    applyInsignia(s.ctx, { herdrApp: exe });
    expect(existsSync(join(start, "Herdr.lnk"))).toBe(false);
    expect(existsSync(join(start, "FleetCommand.lnk"))).toBe(true);
  }, 90_000);

  it("leaves other shortcuts alone and never replaces a FleetCommand.lnk that is not ours", () => {
    const { s, start } = setup();
    makeLnk(join(start, "Other.lnk"), join(sys, "notepad.exe"));
    makeLnk(join(start, "FleetCommand.lnk"), join(start, "elsewhere.exe"));
    const other = readFileSync(join(start, "Other.lnk"));
    applyInsignia(s.ctx, { herdrApp: exe });
    expect(readFileSync(join(start, "Other.lnk")).equals(other)).toBe(true);
    expect(readLnk(join(start, "FleetCommand.lnk")).target).toContain(
      "elsewhere.exe",
    );
  }, 90_000);

  it("restore puts Herdr.lnk back as it was and removes FleetCommand.lnk", () => {
    const { s, start, desktop } = setup();
    makeLnk(join(start, "Herdr.lnk"), exe, `${exe},0`);
    makeLnk(join(desktop, "Herdr.lnk"), exe);
    const original = readFileSync(join(start, "Herdr.lnk"));
    applyInsignia(s.ctx, { herdrApp: exe });
    restoreInsignia(s.ctx, { herdrApp: exe });
    expect(readFileSync(join(start, "Herdr.lnk")).equals(original)).toBe(true);
    expect(existsSync(join(desktop, "Herdr.lnk"))).toBe(true);
    expect(existsSync(join(start, "FleetCommand.lnk"))).toBe(false);
    expect(existsSync(join(desktop, "FleetCommand.lnk"))).toBe(false);
  }, 90_000);

  it("changes shortcuts even while Herdr is open", () => {
    const { s, start } = setup();
    makeLnk(join(start, "Herdr.lnk"), exe);
    s.running.add(exe);
    applyInsignia(s.ctx, { herdrApp: exe });
    expect(existsSync(join(start, "FleetCommand.lnk"))).toBe(true);
  }, 90_000);
});

describe("the window title", () => {
  it("is written on apply and removed on restore", () => {
    const s = spyContext("darwin");
    const bundle = join(tempDir(), "Herdr.app");
    mkdirSync(join(bundle, "Contents"), { recursive: true });
    writeFileSync(join(bundle, "Contents", "Info.plist"), "x");
    const app = join(bundle, "Contents", "MacOS", "herdr-app");
    applyInsignia(s.ctx, { herdrApp: app });
    expect(readFileSync(join(s.ctx.dir, "title.txt"), "utf8").trim()).toBe(
      "FleetCommand",
    );
    restoreInsignia(s.ctx, { herdrApp: app });
    expect(existsSync(join(s.ctx.dir, "title.txt"))).toBe(false);
  });
});

describe("Mac app name (stand-in bundle and plist tool)", () => {
  const bundleWithPlist = () => {
    const bundle = join(tempDir(), "Herdr.app");
    mkdirSync(join(bundle, "Contents", "Resources"), { recursive: true });
    writeFileSync(join(bundle, "Contents", "Info.plist"), "x");
    return bundle;
  };

  it("sets the bundle names to FleetCommand, re-signs, and a second run changes nothing", () => {
    const s = spyContext("darwin");
    s.plist.set("CFBundleName", "Herdr");
    const bundle = bundleWithPlist();
    expect(ensureBundleName(s.ctx, bundle)).toBe("set");
    expect(s.plist.get("CFBundleName")).toBe("FleetCommand");
    // Finder uses the localized FleetCommand only when the plist's display name is the folder's
    // name (task P4.SS1.SH1.T2).
    expect(s.plist.get("CFBundleDisplayName")).toBe("Herdr");
    expect(s.plist.get("LSHasLocalizedDisplayName")).toBe("true");
    expect(
      readFileSync(
        join(bundle, "Contents", "Resources", "en.lproj", "InfoPlist.strings"),
        "utf8",
      ),
    ).toBe(
      `"CFBundleName" = "FleetCommand";\n"CFBundleDisplayName" = "FleetCommand";\n`,
    );
    expect(s.commands.some((c) => c.startsWith("codesign"))).toBe(true);
    s.commands.length = 0;
    expect(ensureBundleName(s.ctx, bundle)).toBe("current");
    expect(s.commands.some((c) => c.startsWith("codesign"))).toBe(false);
  });

  it("waits while the app is open and changes nothing", () => {
    const s = spyContext("darwin");
    s.plist.set("CFBundleName", "Herdr");
    const bundle = bundleWithPlist();
    s.running.add(bundle);
    expect(ensureBundleName(s.ctx, bundle)).toBe("waiting");
    expect(s.plist.get("CFBundleName")).toBe("Herdr");
    expect(s.waiters).toEqual([bundle]);
  });

  it("applyInsignia names the bundle and says what waits; restore puts the names back (an absent key is removed)", () => {
    const s = spyContext("darwin");
    s.plist.set("CFBundleName", "Herdr");
    const bundle = bundleWithPlist();
    const app = join(bundle, "Contents", "MacOS", "herdr-app");
    s.running.add(bundle);
    const r = applyInsignia(s.ctx, { herdrApp: app });
    expect(r.waiting).toBe(true);
    expect(s.out.join("\n")).toContain("FleetCommand");
    s.running.clear();
    applyInsignia(s.ctx, { herdrApp: app });
    expect(s.plist.get("CFBundleName")).toBe("FleetCommand");
    restoreInsignia(s.ctx, { herdrApp: app });
    expect(s.plist.get("CFBundleName")).toBe("Herdr");
    expect(s.plist.has("CFBundleDisplayName")).toBe(false);
    expect(s.plist.has("LSHasLocalizedDisplayName")).toBe(false);
    expect(
      existsSync(
        join(bundle, "Contents", "Resources", "en.lproj", "InfoPlist.strings"),
      ),
    ).toBe(false);
  });
});

describe("the window title the mod sets", () => {
  it("reads title.txt from the insignia folder and is null when it is gone", async () => {
    // The shared host mock, not installStubs(): installStubs replaces the mock for every later file in the run.
    await import("./herdr-mod-mock.ts");
    // biome-ignore lint/suspicious/noExplicitAny: a mod module without types
    const { readWindowTitle }: any = await import(
      pathToFileURL(join(here, "..", "mods", "fleet-view", "windowtitle.js"))
        .href
    );
    const home = tempDir();
    expect(await readWindowTitle(home)).toBeNull();
    mkdirSync(join(home, "insignia"), { recursive: true });
    writeFileSync(join(home, "insignia", "title.txt"), "FleetCommand\n");
    expect(await readWindowTitle(home)).toBe("FleetCommand");
  });
});
