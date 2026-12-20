// `fleetctl install ui` (plan task 100): the layout and mods go into the Herdr home without
// overwriting, the keys merge with a question before a key is replaced, and `herdr-app
// check` runs on each installed mod. The acceptance case — a clean Herdr home, an install,
// a `herdr-app status` with no mod errors — runs against the real herdr-app in a private
// herdr-core session where both are found, and skips cleanly where either is absent.
import { afterAll, describe, expect, it } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli.ts";
import {
  FLEETCTL_FILE,
  findHerdrApp,
  fleetctlInvocation,
  herdrHomeDir,
  type InstallOptions,
  type KeyMap,
  mergeKeys,
  noHerdrAppLines,
  readKeyMap,
  readUiHistory,
  runInstallCommand,
  UI_HISTORY_FILE,
  UI_INSTALL_USAGE,
  type UiCopyEntry,
  uiCopyPlan,
  uiPackageRoot,
} from "../src/install.ts";
import { holdForOwner, OWNER_HOLD_TEST_TIMEOUT_MS } from "../src/owner-wait.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { findHc, startPrivateCore } from "./private-core.ts";
import { spawnHerdrApp } from "./ui-app.ts";

const here = dirname(fileURLToPath(import.meta.url));
const p = { platform: process.platform as Platform };
const root = joinPath(p, here, "..");

let base = "";
afterAll(() => {
  if (base) rmSync(base, { recursive: true, force: true });
});
base = mkdtempSync(join(tmpdir(), "fleetctl-install-ui-"));

function tempDir(prefix: string): string {
  return mkdtempSync(join(base, prefix));
}

/** Every file under one folder, as sorted paths relative to it, forward-slash. */
function relFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const full = join(d, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else out.push(full.slice(dir.length + 1).replace(/\\/g, "/"));
    }
  };
  walk(dir);
  return out.sort();
}

/** A fake herdr-app: a shim that runs a bun script which records its calls in a log file. */
function fakeHerdrApp(
  dir: string,
  opts: { failCheck?: boolean } = {},
): { program: string; log: string } {
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "herdr-app-args.log");
  const js = join(dir, "fake-herdr-app.js");
  const fail = opts.failCheck === true;
  writeFileSync(
    js,
    [
      `const fs = require("node:fs");`,
      `const path = require("node:path");`,
      `const args = process.argv.slice(2);`,
      `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");`,
      `if (args[0] === "status") {`,
      `  process.stdout.write('{"layout":"fleet-view","errors":[]}\\n');`,
      `  process.exit(0);`,
      `}`,
      `if (args[0] === "check") {`,
      `  if (${fail ? "true" : "false"} || !fs.existsSync(path.join(args[1] || "", "mod.json"))) {`,
      `    process.stderr.write("check failed: fake failure\\n");`,
      `    process.exit(1);`,
      `  }`,
      `  process.stdout.write("check passed: " + (args[1] || "") + "\\n");`,
      `  process.exit(0);`,
      `}`,
      `process.stderr.write("fake herdr-app: no such command\\n");`,
      `process.exit(2);`,
    ].join("\n"),
  );
  const exe = JSON.stringify(process.execPath);
  let program: string;
  if (process.platform === "win32") {
    program = join(dir, "fake-herdr-app.cmd");
    writeFileSync(program, `@echo off\r\n${exe} "${js}" %*\r\n`);
  } else {
    program = join(dir, "fake-herdr-app");
    writeFileSync(program, `#!/bin/sh\nexec ${exe} "${js}" "$@"\n`);
    chmodSync(program, 0o755);
  }
  return { program, log };
}

function logLines(log: string): string[][] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as string[]);
}

interface RunUiExtra extends Partial<InstallOptions> {
  /** The folder the fake herdr-app is built in (default: a new temporary folder). */
  fakeDir?: string;
  /** The check exits 1. */
  failCheck?: boolean;
  /** Extra words after `ui`. */
  argsExtra?: string[];
}

/** Run `fleetctl install ui` in-process with a clean environment and a fake herdr-app. */
function runUi(
  home: string,
  extra: RunUiExtra = {},
): { code: number; out: string[]; err: string[]; log: string } {
  const out: string[] = [];
  const err: string[] = [];
  const fake = fakeHerdrApp(extra.fakeDir ?? tempDir("fake-herdr-"), {
    failCheck: extra.failCheck === true,
  });
  const { fakeDir, failCheck, argsExtra, ...rest } = extra;
  void fakeDir;
  void failCheck;
  const code = runInstallCommand(["ui", ...(argsExtra ?? [])], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    uiDir: root,
    herdrHome: home,
    env: { HERDR_APP_PATH: fake.program, PATH: "" },
    ...rest,
  });
  return { code, out, err, log: fake.log };
}

const packageKeys = readKeyMap(
  join(root, "mods", "fleet-view", "keys.json"),
) as KeyMap;
const fleetViewKeyCount = Object.keys(
  packageKeys["layout:fleet-view"] ?? {},
).length;
const packageKeyCount = Object.values(packageKeys).reduce(
  (sum, section) => sum + Object.keys(section).length,
  0,
);

// Each of these tests starts several child processes; under a full check on a loaded PC the 5s
// default is too tight. A real hang still fails, at 120s.
const SLOW_CHILD_TEST_TIMEOUT_MS = 120_000;

describe("fleetctl install ui", () => {
  it("a clean home: installs the layout, the mod and the themes, merges the keys and checks the mod", () => {
    const home = tempDir("home-");
    const r = runUi(home);
    expect(r.code).toBe(0);
    for (const line of [
      "layout fleet-view: installed",
      "mod fleet-view: installed",
      "theme hyper-view-light: installed",
      "theme hyper-view-dark: installed",
      `keys: added ${packageKeyCount} binding(s)`,
      `check passed: ${join(home, "mods", "fleet-view")}`,
    ])
      expect(r.out).toContain(line);

    // Byte for byte what the package holds.
    expect(readFileSync(join(home, "layouts", "fleet-view.json"), "utf8")).toBe(
      readFileSync(join(root, "layouts", "fleet-view.json"), "utf8"),
    );
    expect(relFiles(join(home, "mods", "fleet-view"))).toEqual(
      relFiles(join(root, "mods", "fleet-view")),
    );
    for (const t of ["hyper-view-light", "hyper-view-dark"]) {
      expect(existsSync(join(home, "themes", `${t}.json`))).toBe(true);
    }

    // The keys merged into the home's keys.json.
    const keys = readKeyMap(join(home, "keys.json")) as KeyMap;
    const bindings = keys["layout:fleet-view"] ?? {};
    expect(Object.keys(bindings)).toHaveLength(fleetViewKeyCount);
    expect(bindings["ctrl-k"]).toBe("fleet-view.palette");
    expect(bindings["ctrl-`"]).toBe("fleet-view.toggle-terminals");

    // The check ran once, on the installed mod.
    expect(logLines(r.log)).toEqual([
      ["check", join(home, "mods", "fleet-view")],
    ]);
  });

  it("a second run changes nothing", () => {
    const home = tempDir("home-");
    const r = runUi(home);
    expect(r.code).toBe(0);
    const keysBefore = readFileSync(join(home, "keys.json"), "utf8");
    const modBefore = relFiles(join(home, "mods", "fleet-view")).join("\n");
    const second = runUi(home, {
      fakeDir: tempDir("fake-herdr-"),
      ask: () => false,
    });
    expect(second.code).toBe(0);
    expect(second.out).toContain("layout fleet-view: up to date");
    expect(second.out).toContain("mod fleet-view: up to date");
    expect(readFileSync(join(home, "keys.json"), "utf8")).toBe(keysBefore);
    expect(relFiles(join(home, "mods", "fleet-view")).join("\n")).toBe(
      modBefore,
    );
    // No check: the mod was not installed by the second run.
    expect(logLines(second.log)).toHaveLength(0);
  });

  it("a key the person already uses is asked; a no answer keeps it, the rest is added", () => {
    const home = tempDir("home-");
    writeFileSync(
      join(home, "keys.json"),
      JSON.stringify({
        terminal: { "alt-left": "send:\u001bb" },
        "layout:fleet-view": { "ctrl-k": "app.palette" },
      }),
      "utf8",
    );
    const asked: string[] = [];
    const r = runUi(home, {
      ask: (q) => {
        asked.push(q);
        return false;
      },
    });
    expect(r.code).toBe(0);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("layout:fleet-view");
    expect(asked[0]).toContain("ctrl-k");
    expect(r.out).toContain(
      'keys: kept your binding layout:fleet-view "ctrl-k" (the mod wants "fleet-view.palette")',
    );
    const keys = readKeyMap(join(home, "keys.json")) as KeyMap;
    expect(keys["layout:fleet-view"]?.["ctrl-k"]).toBe("app.palette");
    expect(keys.terminal).toEqual({ "alt-left": "send:\u001bb" });
    expect(Object.keys(keys["layout:fleet-view"] ?? {})).toHaveLength(
      fleetViewKeyCount,
    );
  });

  it("a yes answer replaces the key", () => {
    const home = tempDir("home-");
    writeFileSync(
      join(home, "keys.json"),
      JSON.stringify({ "layout:fleet-view": { "ctrl-k": "app.palette" } }),
      "utf8",
    );
    const r = runUi(home, { ask: () => true });
    expect(r.code).toBe(0);
    expect(r.out).toContain("keys: replaced 1 binding(s)");
    const keys = readKeyMap(join(home, "keys.json")) as KeyMap;
    expect(keys["layout:fleet-view"]?.["ctrl-k"]).toBe("fleet-view.palette");
  });

  it("--force replaces a taken mod folder and a taken key, without asking", () => {
    const home = tempDir("home-");
    mkdirSync(join(home, "mods", "fleet-view"), { recursive: true });
    writeFileSync(
      join(home, "mods", "fleet-view", "sentinel.txt"),
      "old\n",
      "utf8",
    );
    writeFileSync(
      join(home, "keys.json"),
      JSON.stringify({ "layout:fleet-view": { "ctrl-k": "app.palette" } }),
      "utf8",
    );
    let asked = 0;
    const r = runUi(home, {
      argsExtra: ["--force"],
      ask: () => {
        asked++;
        return false;
      },
    });
    expect(r.code).toBe(0);
    expect(asked).toBe(0);
    expect(r.out).toContain("mod fleet-view: replaced");
    expect(existsSync(join(home, "mods", "fleet-view", "sentinel.txt"))).toBe(
      false,
    );
    expect(relFiles(join(home, "mods", "fleet-view"))).toEqual(
      relFiles(join(root, "mods", "fleet-view")),
    );
    const keys = readKeyMap(join(home, "keys.json")) as KeyMap;
    expect(keys["layout:fleet-view"]?.["ctrl-k"]).toBe("fleet-view.palette");
  });

  it("a taken name is refused without --force and the kept mod is not re-checked", () => {
    const home = tempDir("home-");
    mkdirSync(join(home, "mods", "fleet-view"), { recursive: true });
    writeFileSync(
      join(home, "mods", "fleet-view", "sentinel.txt"),
      "old\n",
      "utf8",
    );
    const r = runUi(home);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      "mod fleet-view: already present, kept (use --force to replace it)",
    );
    expect(existsSync(join(home, "mods", "fleet-view", "sentinel.txt"))).toBe(
      true,
    );
    expect(existsSync(join(home, "layouts", "fleet-view.json"))).toBe(true);
    // The mod was not installed by this run: no check, no key merge.
    expect(logLines(r.log)).toHaveLength(0);
    expect(existsSync(join(home, "keys.json"))).toBe(false);
  });

  it("a failing mod check exits 1 and says which mod failed", () => {
    const home = tempDir("home-");
    const r = runUi(home, { failCheck: true });
    expect(r.code).toBe(1);
    expect(r.out).toContain("check failed: fake failure");
    expect(r.err.join(" ")).toContain("mod check failed: fleet-view");
    expect(existsSync(join(home, "keys.json"))).toBe(false);
  });

  it("B40: a check herdr-app cannot run without a desktop (a PC over ssh) is not checked, not failed", () => {
    // What herdr-app said on the ROG laptop when fleetctl sector add ran the installer over ssh.
    const home = tempDir("home-");
    const r = runUi(home, {
      check: () => ({
        code: 1,
        lines: [
          "cannot open windows while headless",
          `check failed: ${join(home, "mods", "fleet-view")}`,
        ],
      }),
    });
    expect(r.code).toBe(0);
    expect(r.err.join(" ")).not.toContain("mod check failed");
    expect(r.out.join("\n")).toContain(
      "mod fleet-view: not checked: herdr-app cannot run its check without a desktop",
    );
  });

  it("a real check failure that is not about the desktop still fails", () => {
    const home = tempDir("home-");
    const r = runUi(home, {
      check: () => ({ code: 1, lines: ["check failed: bad manifest"] }),
    });
    expect(r.code).toBe(1);
    expect(r.err.join(" ")).toContain("mod check failed: fleet-view");
  });

  it("the way to add the Herdr app fits the system, and Linux names its desktop libraries (T98)", () => {
    expect(noHerdrAppLines("linux").join("\n")).toContain(
      "curl -fsSL https://releases.herdr.dev/app/install.sh | sh (it needs its desktop libraries",
    );
    expect(noHerdrAppLines("darwin").join("\n")).toContain(
      "curl -fsSL https://releases.herdr.dev/app/install.sh | sh",
    );
    expect(noHerdrAppLines("darwin").join("\n")).not.toContain(
      "desktop libraries",
    );
    expect(noHerdrAppLines("win32").join("\n")).toContain(
      "irm https://releases.herdr.dev/app/install.ps1 | iex",
    );
  });

  it("no herdr-app program is a blocker", () => {
    const home = tempDir("home-");
    const out: string[] = [];
    const err: string[] = [];
    const code = runInstallCommand(["ui"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      uiDir: root,
      herdrHome: home,
      env: { PATH: "" },
      includeDefault: false,
      ask: () => false,
    });
    expect(code).toBe(1);
    expect(err.join(" ")).toContain("no herdr-app program");
    // It says plainly that FleetView was skipped, and how to add it (T98).
    expect(err.join(" ")).toContain("so FleetView was not installed");
    expect(err.join(" ")).toContain("then run: fleetctl install ui");
    // The check could not run: nothing was installed either.
    expect(existsSync(join(home, "mods", "fleet-view"))).toBe(false);
    expect(existsSync(join(home, "layouts", "fleet-view.json"))).toBe(false);
  });

  it("no package is refused", () => {
    const home = tempDir("home-");
    const empty = tempDir("no-package-");
    const out: string[] = [];
    const err: string[] = [];
    const code = runInstallCommand(["ui"], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      uiDir: empty,
      herdrHome: home,
      env: {},
      ask: () => false,
    });
    expect(code).toBe(1);
    expect(err.join(" ")).toContain("no layout and mod package found");
  });

  it("an unknown subcommand and a stray flag print the usage", () => {
    for (const args of [["nope"], ["ui", "--bogus"], ["ui", "--ui-dir"]]) {
      const err: string[] = [];
      const code = runInstallCommand(args, {
        out: () => {},
        err: (l) => err.push(l),
        uiDir: root,
        herdrHome: tempDir("home-"),
        env: {},
      });
      expect(code).toBe(1);
      expect(err.join(" ")).toContain(UI_INSTALL_USAGE);
    }
  });

  it("the source tree is the package when the program runs from src/", () => {
    const home = tempDir("home-");
    const r = runUi(home, { uiDir: undefined, srcDir: join(root, "src") });
    expect(r.code).toBe(0);
    expect(r.out).toContain("mod fleet-view: installed");
  });

  it("the folder beside the binary is the package for a compiled program", () => {
    const beside = tempDir("dist-");
    for (const c of ["layouts", "mods", "themes"]) {
      cpSync(join(root, c), join(beside, c), { recursive: true });
    }
    writeFileSync(join(beside, "fleetctl"), "", "utf8");
    const home = tempDir("home-");
    const r = runUi(home, {
      uiDir: undefined,
      // Even when a compiled bundle reports a virtual src path, it falls through to execPath.
      srcDir: "/$bunfs/root/src",
      execPath: join(beside, "fleetctl"),
    });
    expect(r.code).toBe(0);
    expect(r.out).toContain("mod fleet-view: installed");
  });

  it(
    "main() wires install ui: the flags, the environment and --json",
    () => {
      const home = tempDir("home-");
      const fake = fakeHerdrApp(tempDir("fake-herdr-"));
      // Only the variables this test sets are saved and restored; replacing process.env as a
      // whole would replace the preload's wrapper on it and let later FLEET_HOME values go
      // unnoted (test/preload.ts).
      const saved: Record<string, string | undefined> = {
        HERDR_APP_HOME: process.env.HERDR_APP_HOME,
        HERDR_APP_PATH: process.env.HERDR_APP_PATH,
        FLEETCTL_UI_DIR: process.env.FLEETCTL_UI_DIR,
      };
      try {
        process.env.HERDR_APP_HOME = home;
        process.env.HERDR_APP_PATH = fake.program;
        process.env.FLEETCTL_UI_DIR = root;
        const out: string[] = [];
        expect(
          main(
            ["install", "ui"],
            (l) => out.push(l),
            () => {},
          ),
        ).toBe(0);
        expect(out).toContain("mod fleet-view: installed");
        // A second run through the command line: the no-op.
        const out2: string[] = [];
        expect(
          main(
            ["install", "ui"],
            (l) => out2.push(l),
            () => {},
          ),
        ).toBe(0);
        expect(out2).toContain("mod fleet-view: up to date");
        // --json prints one object.
        const out3: string[] = [];
        expect(
          main(
            ["install", "ui", "--json"],
            (l) => out3.push(l),
            () => {},
          ),
        ).toBe(0);
        const json = JSON.parse(out3.join("\n")) as {
          home: string;
          entries: { state: string }[];
          keys: { added: string[] };
        };
        expect(json.home).toBe(home);
        expect(new Set(json.entries.map((e) => e.state))).toEqual(
          new Set(["current"]),
        );
        expect(json.keys.added).toHaveLength(0);
      } finally {
        for (const [name, value] of Object.entries(saved))
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
      }
    },
    SLOW_CHILD_TEST_TIMEOUT_MS,
  );
});

describe("install ui: pure pieces", () => {
  it("mergeKeys adds, keeps the same, and asks on a different action", () => {
    const current: KeyMap = {
      global: { "ctrl-p": "app.palette" },
      "layout:fleet-view": { "ctrl-k": "fleet-view.palette", f6: "zone.next" },
    };
    const incoming: KeyMap = {
      "layout:fleet-view": {
        "ctrl-k": "fleet-view.palette",
        f6: "fleet-view.zone-next",
      },
      "layout:other": { f1: "x" },
    };
    const decisions: string[] = [];
    const r = mergeKeys(current, incoming, (s, k) => {
      decisions.push(`${s}:${k}`);
      return "replace";
    });
    expect(r.changed).toBe(true);
    expect(r.added.map((m) => `${m.section}:${m.key}`)).toEqual([
      "layout:other:f1",
    ]);
    expect(r.replaced.map((m) => `${m.section}:${m.key}`)).toEqual([
      "layout:fleet-view:f6",
    ]);
    expect(r.kept).toHaveLength(0);
    expect(decisions).toEqual(["layout:fleet-view:f6"]);
    expect(r.keys.global).toEqual({ "ctrl-p": "app.palette" });
    expect(r.keys["layout:fleet-view"]).toEqual({
      "ctrl-k": "fleet-view.palette",
      f6: "fleet-view.zone-next",
    });
    // The input map is not mutated.
    expect(current["layout:fleet-view"]?.f6).toBe("zone.next");

    // A decision to keep leaves the person's binding.
    const r2 = mergeKeys(current, incoming, () => "keep");
    expect(r2.keys["layout:fleet-view"]?.f6).toBe("zone.next");
    expect(r2.kept).toHaveLength(1);
    expect(r2.changed).toBe(true); // the new section still counts as a change

    // Nothing new: no change at all.
    const r3 = mergeKeys(incoming, incoming, () => "keep");
    expect(r3.changed).toBe(false);
    expect([...r3.added, ...r3.replaced, ...r3.kept]).toHaveLength(0);
  });

  it("herdrHomeDir: HERDR_APP_HOME, a flag, and the default", () => {
    expect(herdrHomeDir({ platform: "win32", home: "C:\\u", env: {} })).toBe(
      "C:\\u\\.config\\herdr-app",
    );
    expect(herdrHomeDir({ platform: "darwin", home: "/u", env: {} })).toBe(
      "/u/.config/herdr-app",
    );
    expect(
      herdrHomeDir({
        platform: "darwin",
        home: "/u",
        env: { HERDR_APP_HOME: "~/h" },
      }),
    ).toBe("/u/h");
    expect(
      herdrHomeDir({
        platform: "darwin",
        home: "/u",
        env: { HERDR_APP_HOME: "~/h" },
        herdrHome: "/x",
      }),
    ).toBe("/x");
  });

  it("uiPackageRoot: a flag wins, then the source tree, then the folder beside the binary", () => {
    const probe =
      (dir: string): ((path: string) => boolean) =>
      (path) =>
        path.toLowerCase() === `${dir}\\mods`;
    expect(
      uiPackageRoot({
        platform: "win32",
        home: "C:\\u",
        uiDir: "C:\\ui",
        srcDir: "C:\\repo\\src",
        isDir: probe("c:\\ui"),
      }),
    ).toBe("C:\\ui");
    // A folder that was named on purpose is authoritative: empty is an error, no fallback.
    expect(
      uiPackageRoot({
        platform: "win32",
        home: "C:\\u",
        uiDir: "C:\\empty",
        srcDir: "C:\\repo\\src",
        isDir: probe("c:\\repo"),
      }),
    ).toBeUndefined();
    expect(
      uiPackageRoot({
        platform: "win32",
        home: "C:\\u",
        srcDir: "C:\\repo\\src",
        isDir: probe("c:\\repo"),
      }),
    ).toBe("C:\\repo");
    expect(
      uiPackageRoot({
        platform: "win32",
        home: "C:\\u",
        srcDir: "B:\\~BUN\\root\\src",
        execPath: "C:\\dist\\fleetctl.exe",
        isDir: probe("c:\\dist"),
      }),
    ).toBe("C:\\dist");
    expect(
      uiPackageRoot({
        platform: "win32",
        home: "C:\\u",
        execPath: "C:\\dist\\fleetctl.exe",
        isDir: probe("c:\\elsewhere"),
      }),
    ).toBeUndefined();
    expect(
      uiPackageRoot({
        platform: "win32",
        home: "C:\\u",
        isDir: probe("c:\\x"),
      }),
    ).toBeUndefined();
  });

  it("the copy plan lists the layout and theme files and the mod folders, in order", () => {
    const plan = uiCopyPlan(root, "/home", {
      platform: p.platform,
      home: "/u",
    });
    expect(
      plan.filter((e) => e.category === "layouts").map((e) => e.name),
    ).toEqual(["fleet-view-lcars.json", "fleet-view.json"]);
    expect(
      plan.filter((e) => e.category === "mods").map((e) => e.name),
    ).toEqual(["fleet-view"]);
    expect(
      plan
        .filter((e) => e.category === "themes")
        .map((e) => e.name)
        .sort(),
    ).toEqual([
      "fleet-view-nightdrive.json",
      "hyper-view-dark.json",
      "hyper-view-light.json",
      "lcars-colours.json",
    ]);
    const mod = plan.find((e) => e.category === "mods") as UiCopyEntry;
    expect(mod.to).toBe(
      joinPath(
        { platform: p.platform, home: "/u" },
        "/home",
        "mods",
        "fleet-view",
      ),
    );
  });

  it("findHerdrApp: HERDR_APP_PATH, PATH, platform defaults, and a missing program", () => {
    const dir = tempDir("bin-");
    const file = join(
      dir,
      process.platform === "win32" ? "herdr-app.cmd" : "herdr-app",
    );
    writeFileSync(
      file,
      process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\nexit 0\n",
      "utf8",
    );
    if (process.platform !== "win32") chmodSync(file, 0o755);
    expect(
      findHerdrApp({ platform: p.platform, env: { HERDR_APP_PATH: file } }),
    ).toBe(file);
    expect(
      findHerdrApp({
        platform: p.platform,
        env: { PATH: dir, PATHEXT: ".cmd" },
        includeDefault: false,
      }),
    ).toBe(file);
    expect(
      findHerdrApp({
        platform: p.platform,
        env: { PATH: "" },
        includeDefault: false,
      }),
    ).toBeUndefined();

    // Pure simulated platform checks for Windows and macOS default install spots.
    const winDefault = "C:\\local\\Programs\\herdr-app\\herdr-app.exe";
    expect(
      findHerdrApp({
        platform: "win32",
        home: "C:\\u",
        env: { LOCALAPPDATA: "C:\\local", PATH: "" },
        isFile: (f) => f === winDefault,
      }),
    ).toBe(winDefault);
    const macLocal = "/u/.local/bin/herdr-app";
    expect(
      findHerdrApp({
        platform: "darwin",
        home: "/u",
        env: { PATH: "" },
        isFile: (f) => f === macLocal,
      }),
    ).toBe(macLocal);
  });
});

describe.skipIf(process.env.FLEET_UI_TESTS !== "1")(
  "install ui: the real herdr-app (runs only when FLEET_UI_TESTS=1)",
  () => {
    it(
      "a clean home: install, open the window, switch to the layout, status holds no mod errors",
      async () => {
        const program = findHerdrApp({ includeDefault: true });
        const hc = findHc();
        if (program === undefined || hc === undefined) {
          console.log("skip: herdr-app or hc is not installed on this machine");
          return;
        }
        await holdForOwner("the install ui window test (opens a Herdr window)");
        const sleep = (ms: number): Promise<void> =>
          new Promise((r) => setTimeout(r, ms));
        // Short path under /tmp on POSIX so <home>/herdr-app.sock stays under the 104-byte socket limit.
        const homeParent = process.platform === "win32" ? tmpdir() : "/tmp";
        const home = mkdtempSync(join(homeParent, "fc-ui-"));
        const core = startPrivateCore(hc);
        const env: Record<string, string | undefined> = { ...core.env };
        // The private core moves LOCALAPPDATA, so the install cannot find herdr-app by its default spot: say where it is.
        env.HERDR_APP_PATH = program;
        env.HERDR_APP_HOME = home;

        const out: string[] = [];
        const code = runInstallCommand(["ui"], {
          out: (l) => out.push(l),
          err: (l) => l,
          uiDir: root,
          herdrHome: home,
          env,
          ask: () => false,
        });
        expect(code).toBe(0);
        expect(out).toContain(
          `check passed: ${join(home, "mods", "fleet-view")}`,
        );

        // Open the window in the clean home against the private core and watch it come up.
        const { app, quit } = spawnHerdrApp({ program, env });
        const status = (): {
          code: number | null;
          layout: string | null;
          errors: string[] | null;
        } => {
          const r = spawnSync(program, ["status"], {
            env,
            encoding: "utf8",
            windowsHide: true,
            timeout: 30_000,
          });
          if (r.status !== 0)
            return { code: r.status, layout: null, errors: null };
          try {
            const d = JSON.parse(r.stdout ?? "") as {
              layout?: string;
              errors?: string[];
            };
            return {
              code: r.status,
              layout: d.layout ?? null,
              errors: d.errors ?? null,
            };
          } catch {
            return { code: -1, layout: null, errors: null };
          }
        };
        try {
          let up = false;
          for (let i = 0; i < 60 && !up; i++) {
            up = status().code === 0;
            if (!up) await sleep(500);
          }
          expect(up).toBe(true);
          expect(
            spawnSync(
              program,
              ["do", "layout.switch", "--name", "fleet-view"],
              {
                env,
                encoding: "utf8",
                windowsHide: true,
                timeout: 30_000,
              },
            ).status,
          ).toBe(0);
          // The mod loads shortly after the switch; any error it reports is a mod error.
          let quiet = 0;
          let saw = false;
          const started = Date.now();
          while (Date.now() - started < 60_000) {
            const s = status();
            if (s.layout === "fleet-view" && s.errors !== null) {
              saw = true;
              if (s.errors.length > 0) {
                quit();
                expect(s.errors).toEqual([]);
              }
              if (s.errors.length === 0) quiet++;
              if (quiet >= 6 && Date.now() - started > 5_000) break;
            }
            await sleep(500);
          }
          expect(saw).toBe(true);
          quit();
        } finally {
          quit();
          core.stop();
          try {
            rmSync(home, { recursive: true, force: true, maxRetries: 5 });
          } catch {
            // Temporary home may still be releasing a file handle briefly.
          }
        }
      },
      OWNER_HOLD_TEST_TIMEOUT_MS,
    );
  },
);

describe("fleetctl install ui tells the mod which fleetctl installed it", () => {
  it("a compiled binary names itself; a source run names the runtime and cli.ts", () => {
    const files = new Set(["/repo/src/cli.ts"]);
    const isFile = (f: string) => files.has(f);
    expect(
      fleetctlInvocation({
        platform: "darwin",
        home: "/Users/x",
        srcDir: "/$bunfs/root/src",
        execPath: "/Users/x/bin/fleetctl",
        isFile,
      }),
    ).toEqual({ command: "/Users/x/bin/fleetctl", args: [] });
    expect(
      fleetctlInvocation({
        platform: "darwin",
        home: "/Users/x",
        srcDir: "/repo/src",
        execPath: "/Users/x/.bun/bin/bun",
        isFile,
      }),
    ).toEqual({ command: "/Users/x/.bun/bin/bun", args: ["/repo/src/cli.ts"] });
    expect(
      fleetctlInvocation({ platform: "darwin", home: "/Users/x", isFile }),
    ).toBeUndefined();
  });

  it("writes fleetctl.json into the installed mod, and into an up-to-date one on a second run", () => {
    const home = tempDir("home-");
    const exe = join(tempDir("bin-"), "fleetctl");
    const first = runUi(home, { execPath: exe, srcDir: "/$bunfs/root/src" });
    expect(first.code).toBe(0);
    expect(first.out).toContain(`fleetctl: the screens run ${exe}`);
    const file = join(home, "mods", "fleet-view", FLEETCTL_FILE);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      command: exe,
      args: [],
    });

    // A second run keeps the mod and its keys, and names the fleetctl that ran this time.
    const exe2 = join(tempDir("bin2-"), "fleetctl");
    const second = runUi(home, { execPath: exe2, srcDir: "/$bunfs/root/src" });
    expect(second.code).toBe(0);
    expect(second.out).toContain("mod fleet-view: up to date");
    expect(JSON.parse(readFileSync(file, "utf8")).command).toBe(exe2);
  });

  it("never copies a package's own fleetctl.json, and says what to do when it cannot tell", () => {
    const pkg = tempDir("pkg-");
    cpSync(join(root, "mods"), join(pkg, "mods"), { recursive: true });
    writeFileSync(
      join(pkg, "mods", "fleet-view", FLEETCTL_FILE),
      '{"command":"/somewhere/else/fleetctl","args":[]}',
    );
    const home = tempDir("home-");
    const r = runUi(home, { uiDir: pkg });
    expect(r.code).toBe(0);
    expect(existsSync(join(home, "mods", "fleet-view", FLEETCTL_FILE))).toBe(
      false,
    );
    expect(r.out.join(" ")).toContain("put it on PATH and restart Herdr");
  });
});

/** A copy of the package (layouts, mods, themes) that a test may change. */
function packageCopy(): string {
  const pkg = tempDir("pkg-");
  for (const c of ["layouts", "mods", "themes"])
    cpSync(join(root, c), join(pkg, c), { recursive: true });
  return pkg;
}

describe("install ui: upgrading an installed FleetCommand", () => {
  it(
    "an older FleetCommand mod is upgraded in place: new files, stale ones gone, the app's own names kept",
    () => {
      const home = tempDir("home-");
      const exe = join(tempDir("bin-"), "fleetctl");
      expect(runUi(home, { execPath: exe, srcDir: "/$bunfs/root" }).code).toBe(
        0,
      );
      const mod = join(home, "mods", "fleet-view");
      // What an older install leaves: other code, a file the package no longer has, the app's .gen.
      writeFileSync(join(mod, "main.js"), "// an older build\n");
      writeFileSync(join(mod, "retired.js"), "// gone from the package\n");
      mkdirSync(join(mod, ".gen"), { recursive: true });
      writeFileSync(join(mod, ".gen", "activity-debug.json"), "{}");

      const r = runUi(home, { execPath: exe, srcDir: "/$bunfs/root" });
      expect(r.code).toBe(0);
      expect(r.out).toContain("mod fleet-view: upgraded");
      expect(readFileSync(join(mod, "main.js"), "utf8")).toBe(
        readFileSync(join(root, "mods", "fleet-view", "main.js"), "utf8"),
      );
      expect(existsSync(join(mod, "retired.js"))).toBe(false);
      expect(existsSync(join(mod, ".gen", "activity-debug.json"))).toBe(true);
      expect(
        JSON.parse(readFileSync(join(mod, FLEETCTL_FILE), "utf8")),
      ).toEqual({
        command: exe,
        args: [],
      });
      // The upgraded mod is checked once.
      expect(logLines(r.log)).toEqual([["check", mod]]);
      // A third run: nothing left to do.
      expect(runUi(home, { execPath: exe }).out).toContain(
        "mod fleet-view: up to date",
      );
    },
    SLOW_CHILD_TEST_TIMEOUT_MS,
  );

  it(
    "a layout an earlier install put there is upgraded; one changed by hand is kept",
    () => {
      const pkg = packageCopy();
      const home = tempDir("home-");
      expect(runUi(home, { uiDir: pkg }).code).toBe(0);
      expect(
        Object.keys(
          JSON.parse(readFileSync(join(home, "fleetcommand-ui.json"), "utf8")),
        ),
      ).toContain("layouts/fleet-view.json");
      // The next release changes both layouts; the person edited one of them meanwhile.
      for (const l of ["fleet-view.json", "fleet-view-lcars.json"])
        writeFileSync(join(pkg, "layouts", l), `{"next":"${l}"}\n`);
      writeFileSync(
        join(home, "layouts", "fleet-view-lcars.json"),
        '{"mine":true}\n',
      );
      const r = runUi(home, { uiDir: pkg });
      expect(r.code).toBe(0);
      expect(r.out).toContain("layout fleet-view: upgraded");
      expect(r.out).toContain(
        "layout fleet-view-lcars: already present, kept (use --force to replace it)",
      );
      expect(
        readFileSync(join(home, "layouts", "fleet-view.json"), "utf8"),
      ).toBe('{"next":"fleet-view.json"}\n');
      expect(
        readFileSync(join(home, "layouts", "fleet-view-lcars.json"), "utf8"),
      ).toBe('{"mine":true}\n');
    },
    SLOW_CHILD_TEST_TIMEOUT_MS,
  );

  it(
    "a theme of the same name that FleetCommand never installed is kept while the mod upgrades",
    () => {
      const home = tempDir("home-");
      // Another mod's themes under the names this package also ships, and an old FleetCommand mod.
      mkdirSync(join(home, "themes"), { recursive: true });
      writeFileSync(join(home, "themes", "hyper-view-dark.json"), '{"a":1}\n');
      writeFileSync(join(home, "themes", "hyper-view-light.json"), '{"b":2}\n');
      const mod = join(home, "mods", "fleet-view");
      cpSync(join(root, "mods", "fleet-view"), mod, { recursive: true });
      writeFileSync(join(mod, "main.js"), "// older\n");
      writeFileSync(join(mod, FLEETCTL_FILE), '{"command":"x","args":[]}\n');

      const r = runUi(home);
      expect(r.code).toBe(0);
      expect(r.out).toContain("mod fleet-view: upgraded");
      expect(r.out).toContain(
        "theme hyper-view-dark: already present, kept (use --force to replace it)",
      );
      expect(
        readFileSync(join(home, "themes", "hyper-view-dark.json"), "utf8"),
      ).toBe('{"a":1}\n');
      expect(
        readFileSync(join(home, "themes", "hyper-view-light.json"), "utf8"),
      ).toBe('{"b":2}\n');
      // Kept entries are not recorded as FleetCommand's, so the next run keeps them too.
      const manifest = JSON.parse(
        readFileSync(join(home, "fleetcommand-ui.json"), "utf8"),
      ) as Record<string, string>;
      expect(manifest["themes/hyper-view-dark.json"]).toBeUndefined();
      expect(manifest["mods/fleet-view"]).toBeDefined();
    },
    SLOW_CHILD_TEST_TIMEOUT_MS,
  );

  it(
    "a key a new release adds is merged when the mod upgrades",
    () => {
      const pkg = packageCopy();
      const home = tempDir("home-");
      expect(runUi(home, { uiDir: pkg, execPath: "/x/fleetctl" }).code).toBe(0);
      const keysFile = join(pkg, "mods", "fleet-view", "keys.json");
      const next = readKeyMap(keysFile) as KeyMap;
      next["layout:fleet-view"] = {
        ...(next["layout:fleet-view"] ?? {}),
        "ctrl-alt-shift-f12": "fleet-view.dashboard",
      };
      writeFileSync(keysFile, JSON.stringify(next));
      const r = runUi(home, { uiDir: pkg, execPath: "/x/fleetctl" });
      expect(r.code).toBe(0);
      expect(r.out).toContain("mod fleet-view: upgraded");
      expect(r.out).toContain("keys: added 1 binding(s)");
      const keys = readKeyMap(join(home, "keys.json")) as KeyMap;
      expect(keys["layout:fleet-view"]?.["ctrl-alt-shift-f12"]).toBe(
        "fleet-view.dashboard",
      );
    },
    SLOW_CHILD_TEST_TIMEOUT_MS,
  );
});

describe("install ui: a FleetCommand copy older than the installer", () => {
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  /** A package whose history lists the given older file contents (package path -> text). */
  function packageWithHistory(older: Record<string, string>): string {
    const pkg = packageCopy();
    // Every file as the package has it now, plus the older contents given.
    const history: Record<string, string[]> = {};
    const modDir = join(pkg, "mods", "fleet-view");
    for (const rel of relFiles(modDir))
      history[`mods/fleet-view/${rel}`] = [
        createHash("sha256")
          .update(readFileSync(join(modDir, rel)))
          .digest("hex"),
      ];
    for (const [path, text] of Object.entries(older))
      history[path] = [...(history[path] ?? []), sha(text)];
    writeFileSync(join(pkg, UI_HISTORY_FILE), JSON.stringify(history));
    return pkg;
  }
  /** A mod and layout copied by hand from an earlier FleetCommand: no fleetctl file, no manifest. */
  function handCopy(home: string, pkg: string, mainJs: string): string {
    const mod = join(home, "mods", "fleet-view");
    cpSync(join(pkg, "mods", "fleet-view"), mod, { recursive: true });
    writeFileSync(join(mod, "main.js"), mainJs);
    mkdirSync(join(home, "layouts"), { recursive: true });
    writeFileSync(join(home, "layouts", "fleet-view.json"), '{"old":1}\n');
    return mod;
  }

  it(
    "is upgraded when every file holds a version FleetCommand shipped, and the screens are pointed at fleetctl",
    () => {
      const pkg = packageWithHistory({
        "mods/fleet-view/main.js": "// first build\n",
        "layouts/fleet-view.json": '{"old":1}\n',
      });
      const home = tempDir("home-");
      const mod = handCopy(home, pkg, "// first build\n");
      const exe = join(tempDir("bin-"), "fleetctl");
      const r = runUi(home, { uiDir: pkg, execPath: exe });
      expect(r.code).toBe(0);
      expect(r.out).toContain("mod fleet-view: upgraded");
      expect(r.out).toContain("layout fleet-view: upgraded");
      expect(r.out).toContain(`fleetctl: the screens run ${exe}`);
      expect(readFileSync(join(mod, "main.js"), "utf8")).toBe(
        readFileSync(join(pkg, "mods", "fleet-view", "main.js"), "utf8"),
      );
      expect(existsSync(join(mod, FLEETCTL_FILE))).toBe(true);
    },
    SLOW_CHILD_TEST_TIMEOUT_MS,
  );

  it(
    "is upgraded when a shipped copy carries CRLF line endings, and kept when it also holds an edit",
    () => {
      const pkg = packageWithHistory({
        "mods/fleet-view/main.js": "// first build\n// two\n",
        "layouts/fleet-view.json": '{"old":1}\n',
      });
      const exe = join(tempDir("bin-"), "fleetctl");
      const home = tempDir("home-");
      const mod = handCopy(home, pkg, "// first build\r\n// two\r\n");
      const r = runUi(home, { uiDir: pkg, execPath: exe });
      expect(r.out).toContain("mod fleet-view: upgraded");
      expect(existsSync(join(mod, FLEETCTL_FILE))).toBe(true);
      const home2 = tempDir("home-");
      const mod2 = handCopy(home2, pkg, "// first build\r\n// my edit\r\n");
      const r2 = runUi(home2, { uiDir: pkg, execPath: exe });
      expect(r2.out).not.toContain("mod fleet-view: upgraded");
      expect(readFileSync(join(mod2, "main.js"), "utf8")).toBe(
        "// first build\r\n// my edit\r\n",
      );
    },
    SLOW_CHILD_TEST_TIMEOUT_MS,
  );

  it(
    "is kept when one file holds content FleetCommand never shipped, and says the screens were not pointed",
    () => {
      const pkg = packageWithHistory({
        "mods/fleet-view/main.js": "// first build\n",
      });
      const home = tempDir("home-");
      const mod = handCopy(home, pkg, "// edited by hand\n");
      const r = runUi(home, { uiDir: pkg, execPath: "/x/fleetctl" });
      expect(r.code).toBe(0);
      expect(r.out).toContain(
        "mod fleet-view: already present, kept (use --force to replace it)",
      );
      expect(r.out).toContain(
        "layout fleet-view: already present, kept (use --force to replace it)",
      );
      expect(r.out.some((l) => l.startsWith("fleetctl: the screens run"))).toBe(
        false,
      );
      expect(r.out.some((l) => l.startsWith("fleetctl: not recorded"))).toBe(
        true,
      );
      expect(readFileSync(join(mod, "main.js"), "utf8")).toBe(
        "// edited by hand\n",
      );
      expect(existsSync(join(mod, FLEETCTL_FILE))).toBe(false);
    },
    SLOW_CHILD_TEST_TIMEOUT_MS,
  );

  it(
    "the committed history knows the first FleetView, and never a shared theme",
    () => {
      const history = readUiHistory(join(root, UI_HISTORY_FILE));
      expect(history["mods/fleet-view/main.js"]?.length ?? 0).toBeGreaterThan(
        1,
      );
      expect(history["layouts/fleet-view.json"]?.length ?? 0).toBeGreaterThan(
        0,
      );
      expect(Object.keys(history).some((k) => k.includes("hyper-view"))).toBe(
        false,
      );
    },
    SLOW_CHILD_TEST_TIMEOUT_MS,
  );
});

describe("install ui: an upgrade touches only what changed", () => {
  it(
    "writes only the changed files and never rewrites an unchanged fleetctl file (a saved file reloads the live mod)",
    () => {
      const home = tempDir("home-");
      const exe = join(tempDir("bin-"), "fleetctl");
      expect(runUi(home, { execPath: exe }).code).toBe(0);
      const mod = join(home, "mods", "fleet-view");
      const old = new Date(2020, 0, 1);
      const stamp = (f: string) => statSync(join(mod, f)).mtimeMs;
      for (const f of ["lib.js", "mod.json", FLEETCTL_FILE])
        utimesSync(join(mod, f), old, old);
      writeFileSync(join(mod, "main.js"), "// older\n");

      const r = runUi(home, { execPath: exe });
      expect(r.out).toContain("mod fleet-view: upgraded");
      expect(stamp("lib.js")).toBe(old.getTime());
      expect(stamp("mod.json")).toBe(old.getTime());
      expect(stamp(FLEETCTL_FILE)).toBe(old.getTime());
      // A written file carries the time it was written (a Windows copy keeps the source's), so the app sees it.
      expect(stamp("main.js")).toBeGreaterThan(Date.now() - 60_000);
      // Nothing to do at all: nothing is written.
      utimesSync(join(mod, "main.js"), old, old);
      expect(runUi(home, { execPath: exe }).out).toContain(
        "mod fleet-view: up to date",
      );
      expect(stamp("main.js")).toBe(old.getTime());
      expect(stamp(FLEETCTL_FILE)).toBe(old.getTime());
    },
    SLOW_CHILD_TEST_TIMEOUT_MS,
  );
});
