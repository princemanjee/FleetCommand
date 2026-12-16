// Task P4.SS1.SH1.T2: the same name (FleetCommand) and the same insignia on Windows, the Mac and
// Linux desktops, kept after every Herdr update. Everything runs on stand-in bundles, launchers,
// program files and temporary folders; the real Herdr app is never touched and no window opens.

import { afterAll, describe, expect, it } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyInsignia,
  brandCheck,
  ensureBundleIcon,
  ensureBundleName,
  ensureExeIcon,
  herdrIconState,
  type InsigniaContext,
  LINUX_ICON_NAME,
  readInsigniaPngs,
  realContext,
  restoreInsignia,
  runPowerShell,
  setShortcutIcons,
  sha256,
} from "../src/insignia.ts";
import { herdrIconLine, keepBrand } from "../src/insignia-cli.ts";

const here = dirname(fileURLToPath(import.meta.url));
const assets = join(here, "..", "assets", "insignia");
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-brand-")));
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

/** A context whose tools are stand-ins: a plist held in memory, every program call recorded. */
function spyContext(platform: "win32" | "darwin" | "linux"): Spy {
  const root = tempDir();
  const spy: Spy = {
    out: [],
    err: [],
    commands: [],
    running: new Set(),
    waiters: [],
    plist: new Map([["CFBundleIconFile", "Herdr"]]),
    ctx: undefined as unknown as InsigniaContext,
  };
  spy.ctx = {
    platform,
    dir: join(root, "fleet-home", "insignia"),
    assetsDir: assets,
    env: {},
    home: root,
    out: (l) => spy.out.push(l),
    err: (l) => spy.err.push(l),
    runPowerShell,
    run: (command, args) => {
      spy.commands.push([command, ...args].join(" "));
      if (command === "/usr/libexec/PlistBuddy") {
        const m = /^(Print|Set|Add|Delete) :(\w+)(?: (.*))?$/.exec(
          args[1] ?? "",
        );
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
    swapWhileOpen: true,
    linuxSystemDataDirs: [join(root, "usr", "share")],
  };
  return spy;
}

// ---------------------------------------------------------------------------------------------
// The Mac: Dock, Finder, app name, menu bar.
// ---------------------------------------------------------------------------------------------

function macBundle(root: string): { bundle: string; app: string } {
  const bundle = join(root, "Herdr.app");
  mkdirSync(join(bundle, "Contents", "Resources"), { recursive: true });
  mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(bundle, "Contents", "Info.plist"), "<plist/>");
  writeFileSync(join(bundle, "Contents", "MacOS", "Herdr"), "program");
  writeFileSync(join(bundle, "Contents", "Resources", "Herdr.icns"), "vendor");
  return { bundle, app: join(bundle, "Contents", "MacOS", "Herdr") };
}

describe("the Mac app shows FleetCommand in Finder too", () => {
  it("keeps the plist's display name equal to the folder name, so Finder uses the localized FleetCommand", () => {
    const s = spyContext("darwin");
    s.plist.set("CFBundleName", "Herdr");
    s.plist.set("CFBundleDisplayName", "Herdr");
    const { bundle } = macBundle(tempDir());
    expect(ensureBundleName(s.ctx, bundle)).toBe("set");
    // Finder shows the localized name only when the plist's display name is the folder's name.
    expect(s.plist.get("CFBundleDisplayName")).toBe("Herdr");
    expect(s.plist.get("CFBundleName")).toBe("FleetCommand");
    expect(s.plist.get("LSHasLocalizedDisplayName")).toBe("true");
    expect(
      readFileSync(
        join(bundle, "Contents", "Resources", "en.lproj", "InfoPlist.strings"),
        "utf8",
      ),
    ).toBe(
      `"CFBundleName" = "FleetCommand";\n"CFBundleDisplayName" = "FleetCommand";\n`,
    );
    s.commands.length = 0;
    expect(ensureBundleName(s.ctx, bundle)).toBe("current");
    expect(s.commands.some((c) => c.startsWith("codesign"))).toBe(false);
  });

  it("corrects a bundle an earlier install named FleetCommand in the plist (Finder showed Herdr.app)", () => {
    const s = spyContext("darwin");
    s.plist.set("CFBundleName", "FleetCommand");
    s.plist.set("CFBundleDisplayName", "FleetCommand");
    s.plist.set("LSHasLocalizedDisplayName", "true");
    const { bundle } = macBundle(tempDir());
    mkdirSync(join(bundle, "Contents", "Resources", "en.lproj"));
    writeFileSync(
      join(bundle, "Contents", "Resources", "en.lproj", "InfoPlist.strings"),
      `"CFBundleName" = "FleetCommand";\n"CFBundleDisplayName" = "FleetCommand";\n`,
    );
    expect(ensureBundleName(s.ctx, bundle)).toBe("set");
    expect(s.plist.get("CFBundleDisplayName")).toBe("Herdr");
    // Its own names are still the vendor's for restore: never FleetCommand.
    restoreInsignia(s.ctx, {
      herdrApp: join(bundle, "Contents", "MacOS", "Herdr"),
    });
    expect(s.plist.get("CFBundleName")).not.toBe("FleetCommand");
  });

  it("names and icons the app while it is open, never waiting and never closing it", () => {
    const s = spyContext("darwin");
    s.plist.set("CFBundleName", "Herdr");
    const { bundle, app } = macBundle(tempDir());
    s.running.add(bundle);
    const r = applyInsignia(s.ctx, { herdrApp: app });
    expect(r).toEqual({ failed: false, waiting: false });
    expect(s.waiters).toEqual([]);
    expect(s.plist.get("CFBundleName")).toBe("FleetCommand");
    expect(
      readFileSync(join(bundle, "Contents", "Resources", "Herdr.icns"))
        .subarray(0, 4)
        .toString("ascii"),
    ).toBe("icns");
    expect(
      s.commands.some((c) => c.startsWith("kill") || c.includes("quit")),
    ).toBe(false);
    expect(s.out.join("\n")).toContain("after Herdr is reopened");
    expect(brandCheck(s.ctx, app).state).toBe("insignia");
  });

  it("finds a Herdr update by its name or its icon, and the next apply puts both back", () => {
    const s = spyContext("darwin");
    s.plist.set("CFBundleName", "Herdr");
    const { bundle, app } = macBundle(tempDir());
    applyInsignia(s.ctx, { herdrApp: app });
    expect(herdrIconState(s.ctx, app)).toBe("insignia");
    // The update: Herdr's names and icon are back.
    s.plist.set("CFBundleName", "Herdr");
    writeFileSync(
      join(bundle, "Contents", "Resources", "Herdr.icns"),
      "vendor 2",
    );
    const c = brandCheck(s.ctx, app);
    expect(c.state).toBe("herdr");
    expect(c.off).toEqual(["the app icon", "the app name"]);
    applyInsignia(s.ctx, { herdrApp: app });
    expect(brandCheck(s.ctx, app)).toEqual({ state: "insignia", off: [] });
  });

  it("an open app in a context that may not swap while open still waits (the old rule)", () => {
    const s = spyContext("darwin");
    s.ctx.swapWhileOpen = false;
    const { bundle } = macBundle(tempDir());
    s.running.add(bundle);
    expect(ensureBundleIcon(s.ctx, bundle)).toBe("waiting");
    expect(s.waiters).toEqual([bundle]);
  });
});

const macOnly = process.platform === "darwin" ? describe : describe.skip;

macOnly("the Mac, with the real tools on a stand-in bundle", () => {
  it("Finder names the bundle FleetCommand and its signature checks out", () => {
    const root = tempDir();
    const bundle = join(root, "Herdr.app");
    mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
    mkdirSync(join(bundle, "Contents", "Resources"), { recursive: true });
    copyFileSync("/usr/bin/true", join(bundle, "Contents", "MacOS", "Herdr"));
    writeFileSync(
      join(bundle, "Contents", "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Herdr</string>
<key>CFBundleIdentifier</key><string>dev.fleetcommand.test.${n}</string>
<key>CFBundleName</key><string>Herdr</string>
<key>CFBundleIconFile</key><string>Herdr</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`,
    );
    const ctx = realContext({
      platform: "darwin",
      dir: join(root, "insignia"),
      assetsDir: assets,
      home: root,
      out: () => {},
      err: (l) => {
        throw new Error(l);
      },
    });
    ctx.isRunning = () => true; // open: it is changed all the same
    const r = applyInsignia(ctx, {
      herdrApp: join(bundle, "Contents", "MacOS", "Herdr"),
    });
    expect(r.failed).toBe(false);
    const shown = spawnSync(
      "osascript",
      [
        "-l",
        "JavaScript",
        "-e",
        `ObjC.import("AppKit"); $.NSFileManager.defaultManager.displayNameAtPath(${JSON.stringify(bundle)}).js`,
      ],
      { encoding: "utf8" },
    ).stdout.trim();
    expect(shown.replace(/\.app$/, "")).toBe("FleetCommand");
    expect(spawnSync("codesign", ["--verify", "--deep", bundle]).status).toBe(
      0,
    );
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
// Linux desktops: the launcher (.desktop entry) and the icon the window class finds.
// ---------------------------------------------------------------------------------------------

const HERDR_ENTRY = (home: string): string => `[Desktop Entry]
Type=Application
Name=Herdr
Name[de]=Herdr
Comment=Terminals and coding agents that keep running
Exec=${home}/.local/bin/herdr-app
Icon=herdr-app
Terminal=false
Categories=Development;
StartupWMClass=herdr-app

[Desktop Action new-window]
Name=New Window
Exec=${home}/.local/bin/herdr-app --new-window
`;

function linuxHerdr(s: Spy): { entry: string; svg: string; app: string } {
  const home = s.ctx.home;
  const apps = join(home, ".local", "share", "applications");
  mkdirSync(apps, { recursive: true });
  const entry = join(apps, "herdr-app.desktop");
  writeFileSync(entry, HERDR_ENTRY(home));
  const svgDir = join(
    home,
    ".local",
    "share",
    "icons",
    "hicolor",
    "scalable",
    "apps",
  );
  mkdirSync(svgDir, { recursive: true });
  const svg = join(svgDir, "herdr-app.svg");
  writeFileSync(svg, "<svg>Herdr's own</svg>");
  const app = join(home, ".local", "share", "herdr-app", "herdr-app");
  mkdirSync(dirname(app), { recursive: true });
  writeFileSync(app, "program");
  return { entry, svg, app };
}

const field = (text: string, key: string): string | undefined => {
  const head = text.split(/\n\[/)[0] ?? "";
  const m = new RegExp(`^${key.replace(/[[\]]/g, "\\$&")}=(.*)$`, "m").exec(
    head,
  );
  return m?.[1];
};

describe("Linux desktops show FleetCommand with the insignia", () => {
  it("names Herdr's launcher FleetCommand with the insignia, keeping how it starts and the window class", () => {
    const s = spyContext("linux");
    const { entry, app } = linuxHerdr(s);
    const r = applyInsignia(s.ctx, { herdrApp: app });
    expect(r).toEqual({ failed: false, waiting: false });
    const text = readFileSync(entry, "utf8");
    expect(field(text, "Name")).toBe("FleetCommand");
    expect(field(text, "Name[de]")).toBeUndefined();
    expect(field(text, "Icon")).toBe(LINUX_ICON_NAME);
    expect(field(text, "Exec")).toBe(`${s.ctx.home}/.local/bin/herdr-app`);
    expect(field(text, "StartupWMClass")).toBe("herdr-app");
    // An action's own name is not the app's name.
    expect(text).toContain("Name=New Window");
    expect(s.out.join("\n")).toContain("FleetCommand");
  });

  it("puts the insignia in the icon theme under FleetCommand's name and under the window class's name", () => {
    const s = spyContext("linux");
    const { svg, app } = linuxHerdr(s);
    applyInsignia(s.ctx, { herdrApp: app });
    const hicolor = join(s.ctx.home, ".local", "share", "icons", "hicolor");
    for (const p of readInsigniaPngs(assets)) {
      const dir = join(hicolor, `${p.size}x${p.size}`, "apps");
      expect(
        readFileSync(join(dir, `${LINUX_ICON_NAME}.png`)).equals(p.bytes),
      ).toBe(true);
      expect(readFileSync(join(dir, "herdr-app.png")).equals(p.bytes)).toBe(
        true,
      );
    }
    const drawn = readFileSync(svg, "utf8");
    expect(drawn).toContain("data:image/png;base64,");
    expect(drawn).not.toContain("Herdr's own");
  });

  it("a second apply changes nothing and runs nothing", () => {
    const s = spyContext("linux");
    const { entry, app } = linuxHerdr(s);
    applyInsignia(s.ctx, { herdrApp: app });
    const before = readFileSync(entry, "utf8");
    s.commands.length = 0;
    s.out.length = 0;
    applyInsignia(s.ctx, { herdrApp: app });
    expect(readFileSync(entry, "utf8")).toBe(before);
    expect(s.commands).toEqual([]);
    expect(s.out.join("\n")).toContain("already");
  });

  it("overrides a launcher Herdr put in a system folder with a user one of the same name", () => {
    const s = spyContext("linux");
    const { app } = linuxHerdr(s);
    rmSync(
      join(s.ctx.home, ".local", "share", "applications", "herdr-app.desktop"),
    );
    const system = join(s.ctx.home, "usr", "share", "applications");
    mkdirSync(system, { recursive: true });
    writeFileSync(join(system, "herdr.desktop"), HERDR_ENTRY(s.ctx.home));
    applyInsignia(s.ctx, { herdrApp: app });
    const user = join(
      s.ctx.home,
      ".local",
      "share",
      "applications",
      "herdr.desktop",
    );
    expect(field(readFileSync(user, "utf8"), "Name")).toBe("FleetCommand");
    // The system file is never written.
    expect(
      field(readFileSync(join(system, "herdr.desktop"), "utf8"), "Name"),
    ).toBe("Herdr");
    restoreInsignia(s.ctx, { herdrApp: app });
    expect(existsSync(user)).toBe(false);
  });

  it("finds a Herdr update that rewrote the launcher or its icon, and the next apply puts them back", () => {
    const s = spyContext("linux");
    const { entry, svg, app } = linuxHerdr(s);
    applyInsignia(s.ctx, { herdrApp: app });
    expect(brandCheck(s.ctx, app)).toEqual({ state: "insignia", off: [] });
    writeFileSync(entry, HERDR_ENTRY(s.ctx.home)); // the update
    writeFileSync(svg, "<svg>Herdr's own, again</svg>");
    const c = brandCheck(s.ctx, app);
    expect(c.state).toBe("herdr");
    expect(c.off).toEqual(["the launcher herdr-app.desktop", "the icon"]);
    applyInsignia(s.ctx, { herdrApp: app });
    expect(brandCheck(s.ctx, app).state).toBe("insignia");
  });

  it("restore puts Herdr's launcher and icon back as they were", () => {
    const s = spyContext("linux");
    const { entry, svg, app } = linuxHerdr(s);
    applyInsignia(s.ctx, { herdrApp: app });
    restoreInsignia(s.ctx, { herdrApp: app });
    expect(readFileSync(entry, "utf8")).toBe(HERDR_ENTRY(s.ctx.home));
    expect(readFileSync(svg, "utf8")).toBe("<svg>Herdr's own</svg>");
    const png48 = join(
      s.ctx.home,
      ".local",
      "share",
      "icons",
      "hicolor",
      "48x48",
      "apps",
    );
    expect(existsSync(join(png48, "herdr-app.png"))).toBe(false);
  });

  it("an open Herdr makes no difference: nothing waits", () => {
    const s = spyContext("linux");
    const { app } = linuxHerdr(s);
    s.running.add(app);
    expect(applyInsignia(s.ctx, { herdrApp: app }).waiting).toBe(false);
    expect(s.waiters).toEqual([]);
  });

  it("with no Herdr launcher at all there is nothing to name, and the check says so", () => {
    const s = spyContext("linux");
    const app = join(s.ctx.home, "herdr-app");
    writeFileSync(app, "program");
    expect(applyInsignia(s.ctx, { herdrApp: app }).failed).toBe(false);
    expect(brandCheck(s.ctx, app).state).toBe("insignia");
  });
});

// ---------------------------------------------------------------------------------------------
// Windows: the program file while Herdr is open, the pinned taskbar button.
// ---------------------------------------------------------------------------------------------

const winOnly = process.platform === "win32" ? describe : describe.skip;

winOnly("Windows, while Herdr is open", () => {
  it("puts the insignia in the program file by moving the open one aside, never closing it", () => {
    const s = spyContext("win32");
    const sys = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    const exe = join(tempDir(), "herdr-app.exe");
    copyFileSync(join(sys, "ping.exe"), exe);
    const original = sha256(exe);
    const child = spawn(exe, ["-n", "60", "127.0.0.1"], {
      stdio: "ignore",
      windowsHide: true,
    });
    try {
      s.running.add(exe);
      expect(
        ensureExeIcon(s.ctx, exe, { label: "herdr-app", brandName: true }),
      ).toBe("set-open");
      expect(sha256(exe)).not.toBe(original);
      expect(s.waiters).toEqual([]);
      expect(child.exitCode).toBeNull(); // still running
      expect(herdrIconState(s.ctx, exe)).toBe("insignia");
    } finally {
      child.kill();
    }
    // The file moved aside is cleared on a later run once nothing has it open.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    ensureExeIcon(s.ctx, exe, { label: "herdr-app", brandName: true });
    expect(
      readdirSync(dirname(exe)).filter((f) => f.includes(".fleet-old-")),
    ).toEqual([]);
  }, 60_000);

  it("puts the insignia on a pinned taskbar button and keeps its name (the pin stays)", () => {
    const s = spyContext("win32");
    const sys = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    const exe = join(tempDir(), "herdr-app.exe");
    copyFileSync(join(sys, "ping.exe"), exe);
    const pinned = tempDir();
    const lnk = join(pinned, "Herdr.lnk");
    runPowerShell(
      "$l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:F); $l.TargetPath = $env:T; $l.Save()",
      { F: lnk, T: exe },
    );
    s.ctx.pinnedFolders = [pinned];
    const r = setShortcutIcons(s.ctx, [exe]);
    expect(r.changed).toEqual([lnk]);
    expect(existsSync(lnk)).toBe(true);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
// The watcher and doctor.
// ---------------------------------------------------------------------------------------------

describe("the watcher puts the name and icon back after a Herdr update", () => {
  const optsFor = (s: Spy, app: string) => ({
    out: () => {},
    err: () => {},
    platform: s.ctx.platform,
    home: s.ctx.home,
    env: { FLEET_HOME: dirname(s.ctx.dir) },
    srcDir: join(here, "..", "src"),
    herdrApp: app,
    context: () => s.ctx,
  });

  it("does nothing while everything carries FleetCommand's name and icon", () => {
    const s = spyContext("linux");
    const { app } = linuxHerdr(s);
    applyInsignia(s.ctx, { herdrApp: app });
    s.commands.length = 0;
    expect(keepBrand(optsFor(s, app))).toBeUndefined();
    expect(s.commands).toEqual([]);
  });

  it("re-applies when it finds Herdr's own launcher back, and says what it did", () => {
    const s = spyContext("linux");
    const { entry, app } = linuxHerdr(s);
    applyInsignia(s.ctx, { herdrApp: app });
    writeFileSync(entry, HERDR_ENTRY(s.ctx.home)); // the update
    const line = keepBrand(optsFor(s, app));
    expect(line).toContain("Herdr update");
    expect(field(readFileSync(entry, "utf8"), "Name")).toBe("FleetCommand");
  });

  it("re-applies on the Mac with Herdr open", () => {
    const s = spyContext("darwin");
    s.plist.set("CFBundleName", "Herdr");
    const { bundle, app } = macBundle(tempDir());
    s.running.add(bundle);
    expect(keepBrand(optsFor(s, app))).toContain("Herdr update");
    expect(s.plist.get("CFBundleName")).toBe("FleetCommand");
  });

  it("is off where FLEETCTL_NO_ICON=1", () => {
    const s = spyContext("linux");
    const { entry, app } = linuxHerdr(s);
    expect(
      keepBrand({ ...optsFor(s, app), env: { FLEETCTL_NO_ICON: "1" } }),
    ).toBeUndefined();
    expect(field(readFileSync(entry, "utf8"), "Name")).toBe("Herdr");
  });
});

describe("fleetctl doctor checks the name and the icon on each system", () => {
  const lineFor = (s: Spy, app: string) =>
    herdrIconLine({
      out: () => {},
      err: () => {},
      platform: s.ctx.platform,
      home: s.ctx.home,
      env: { FLEET_HOME: dirname(s.ctx.dir) },
      herdrApp: app,
      context: () => s.ctx,
    });

  it("Linux: ok when branded, and names what a Herdr update put back", () => {
    const s = spyContext("linux");
    const { entry, app } = linuxHerdr(s);
    applyInsignia(s.ctx, { herdrApp: app });
    expect(lineFor(s, app)).toEqual({
      ok: true,
      line: "herdr-app icon: ok, FleetCommand name and insignia",
    });
    writeFileSync(entry, HERDR_ENTRY(s.ctx.home));
    const back = lineFor(s, app);
    expect(back?.ok).toBe(false);
    expect(back?.line).toContain("the launcher herdr-app.desktop");
    expect(back?.line).toContain("fleetctl icon apply");
  });

  it("the Mac: names the app name when only the name went back", () => {
    const s = spyContext("darwin");
    s.plist.set("CFBundleName", "Herdr");
    const { app } = macBundle(tempDir());
    applyInsignia(s.ctx, { herdrApp: app });
    s.plist.set("CFBundleDisplayName", "FleetCommand");
    const back = lineFor(s, app);
    expect(back?.ok).toBe(false);
    expect(back?.line).toContain("the app name");
    expect(back?.line).not.toContain("the app icon");
  });
});
