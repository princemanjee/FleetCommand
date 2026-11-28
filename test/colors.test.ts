// Tactical bridge colour setting (plan task 101, decision D11):
// Nightdrive and LCARS colour sets as Herdr theme files, one setting choosing
// Nightdrive, LCARS or neither, no feature depending on either, and an end-to-end
// check with `herdr-app shot` in a private session (skips where herdr-app or hc is absent).
import { afterAll, describe, expect, it } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";
import { main } from "../src/cli.ts";
import { holdForOwner, OWNER_HOLD_TEST_TIMEOUT_MS } from "../src/owner-wait.ts";
import {
  applyColorsToHerdr,
  BRIDGE_COLOR_THEMES,
  BRIDGE_COLOR_VALUES,
  COLORS_USAGE,
  getBridgeColors,
  parseColorsArgs,
  runColorsCommand,
  setBridgeColors,
  themeCommandsForColors,
} from "../src/colors.ts";
import { ensureFleetHome, readFleetSettings } from "../src/fleet-home.ts";
import { findHerdrApp, runInstallCommand } from "../src/install.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  resetSharedStore,
  runCalls,
  setExecHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";
import { findHc, startPrivateCore } from "./private-core.ts";
import { spawnHerdrApp } from "./ui-app.ts";

const here = dirname(fileURLToPath(import.meta.url));
const p = { platform: process.platform as Platform };
const root = joinPath(p, here, "..");

const base = mkdtempSync(join(tmpdir(), "fleetctl-colors-"));
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  return mkdtempSync(join(base, prefix));
}

interface ThemeFile {
  background: string;
  foreground: string;
  selection: string;
  cursor: string;
  ansi: string[];
  colors: Record<string, string>;
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

/** Decode an 8-bit RGB/RGBA PNG into raw RGBA bytes (standard zlib only, no native deps). */
function decodePng(buf: Buffer): {
  width: number;
  height: number;
  rgba: Uint8Array;
} {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) {
    throw new Error("not a PNG file");
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd > buf.length) break;
    if (type === "IHDR") {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8] ?? 0;
      colorType = buf[dataStart + 9] ?? 0;
    } else if (type === "IDAT") {
      idat.push(buf.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(
      `unsupported PNG format: depth=${bitDepth} colorType=${colorType}`,
    );
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);
  const paeth = (a: number, b: number, c: number): number => {
    const pVal = a + b - c;
    const pa = Math.abs(pVal - a);
    const pb = Math.abs(pVal - b);
    const pc = Math.abs(pVal - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const rowIn = y * (stride + 1);
    const filter = raw[rowIn] ?? 0;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[rowIn + 1 + x] ?? 0;
      const a = x >= bpp ? (recon[rowOut + x - bpp] ?? 0) : 0;
      const b = y > 0 ? (recon[rowOut - stride + x] ?? 0) : 0;
      const c = x >= bpp && y > 0 ? (recon[rowOut - stride + x - bpp] ?? 0) : 0;
      let out = v;
      if (filter === 1) out = (v + a) & 0xff;
      else if (filter === 2) out = (v + b) & 0xff;
      else if (filter === 3) out = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out = (v + paeth(a, b, c)) & 0xff;
      recon[rowOut + x] = out;
    }
  }
  if (bpp === 4) return { width, height, rgba: recon };
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
    rgba[j] = recon[i] ?? 0;
    rgba[j + 1] = recon[i + 1] ?? 0;
    rgba[j + 2] = recon[i + 2] ?? 0;
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

/** Share of pixels within `tol` per channel of any target RGB colour. */
function pixelMatchRatio(
  rgba: Uint8Array,
  targets: Array<[number, number, number]>,
  tol = 12,
): number {
  const total = rgba.length / 4;
  if (total === 0) return 0;
  let hits = 0;
  // Sample every 4th pixel for speed on high-DPI Retina screenshots.
  let sampled = 0;
  for (let i = 0; i < rgba.length; i += 16) {
    sampled++;
    const r = rgba[i] ?? 0;
    const g = rgba[i + 1] ?? 0;
    const b = rgba[i + 2] ?? 0;
    for (const [tr, tg, tb] of targets) {
      if (
        Math.abs(r - tr) <= tol &&
        Math.abs(g - tg) <= tol &&
        Math.abs(b - tb) <= tol
      ) {
        hits++;
        break;
      }
    }
  }
  return sampled === 0 ? 0 : hits / sampled;
}

describe("Nightdrive and LCARS theme files", () => {
  const requiredColorRoles = [
    "background",
    "foreground",
    "surface",
    "canvas",
    "chrome",
    "popover",
    "raised",
    "hover",
    "selected",
    "border",
    "input",
    "muted",
    "dim",
    "accent",
    "accent_foreground",
    "solid",
    "solid_foreground",
    "working",
    "blocked",
    "done",
    "idle",
    "unknown",
  ];

  for (const [name, file] of [
    ["nightdrive", "fleet-view-nightdrive.json"],
    ["lcars", "lcars-colours.json"],
  ] as const) {
    it(`${file} is a complete, valid Herdr theme file`, () => {
      const fullPath = joinPath(p, root, "themes", file);
      expect(existsSync(fullPath)).toBe(true);
      const data = JSON.parse(readFileSync(fullPath, "utf8")) as ThemeFile;
      expect(data.background).toMatch(HEX_COLOR);
      expect(data.foreground).toMatch(HEX_COLOR);
      expect(data.selection).toMatch(HEX_COLOR);
      expect(data.cursor).toMatch(HEX_COLOR);
      expect(Array.isArray(data.ansi)).toBe(true);
      expect(data.ansi).toHaveLength(16);
      for (const c of data.ansi) expect(c).toMatch(HEX_COLOR);
      for (const role of requiredColorRoles) {
        expect(data.colors[role]).toMatch(HEX_COLOR);
      }
      // Theme name must not match a layout name so Herdr offers it on fleet-view.
      const layouts = readdirSync(joinPath(p, root, "layouts")).map((f) =>
        f.replace(/\.json$/, ""),
      );
      const themeStem = file.replace(/\.json$/, "");
      expect(layouts).not.toContain(themeStem);
      expect(BRIDGE_COLOR_THEMES[name]).toBe(themeStem);
    });
  }

  it("Nightdrive, LCARS and default hyper-view-dark have distinct palettes", () => {
    const readTheme = (f: string) =>
      JSON.parse(
        readFileSync(joinPath(p, root, "themes", f), "utf8"),
      ) as ThemeFile;
    const nd = readTheme("fleet-view-nightdrive.json");
    const lcars = readTheme("lcars-colours.json");
    const def = readTheme("hyper-view-dark.json");

    expect(nd.colors.canvas).not.toBe(lcars.colors.canvas);
    expect(nd.colors.canvas).not.toBe(def.colors.canvas);
    expect(lcars.colors.canvas).not.toBe(def.colors.canvas);
    expect(nd.colors.accent).not.toBe(lcars.colors.accent);
    expect(nd.colors.accent).not.toBe(def.colors.accent);
    expect(lcars.colors.accent).not.toBe(def.colors.accent);
    // Nightdrive has purple-indigo night tones (blue > green); LCARS has pure black canvas & warm amber accent.
    const [ndR, ndG, ndB] = hexToRgb(nd.colors.surface as string);
    expect(ndB).toBeGreaterThan(ndG);
    expect(ndR).toBeGreaterThan(ndG);
    const [lcR, lcG, lcB] = hexToRgb(lcars.colors.accent as string);
    expect(lcR).toBeGreaterThan(200);
    expect(lcG).toBeGreaterThan(100);
    expect(lcB).toBeLessThan(40);
  });
});

describe("fleetctl colors setting", () => {
  it("defaults to none, persists nightdrive / lcars / none in settings.json, and rejects unknown values", () => {
    const fleetHome = tempDir("fleet-");
    ensureFleetHome({ fleetHome });
    expect(getBridgeColors({ fleetHome })).toBe("none");

    for (const val of ["nightdrive", "lcars", "none"] as const) {
      setBridgeColors(val, { fleetHome });
      expect(getBridgeColors({ fleetHome })).toBe(val);
      const saved = readFleetSettings(fleetHome);
      expect(saved?.bridge_colors).toBe(val);
    }

    expect(parseColorsArgs([])).toEqual({ noApply: false, json: false });
    expect(parseColorsArgs(["nightdrive", "--json"])).toEqual({
      value: "nightdrive",
      noApply: false,
      json: true,
    });
    expect(parseColorsArgs(["LCARS", "--no-apply"])).toEqual({
      value: "lcars",
      noApply: true,
      json: false,
    });
    expect("error" in parseColorsArgs(["neon"])).toBe(true);
    expect("error" in parseColorsArgs(["--bogus"])).toBe(true);
    expect("error" in parseColorsArgs(["lcars", "nightdrive"])).toBe(true);
  });

  it("builds pure argument lists for herdr-app and applies via a fake herdr-app", () => {
    expect(themeCommandsForColors("nightdrive")).toEqual([
      ["do", "app.theme", "--name", "fleet-view-nightdrive"],
    ]);
    expect(themeCommandsForColors("lcars")).toEqual([
      ["do", "app.theme", "--name", "lcars-colours"],
    ]);
    expect(themeCommandsForColors("none")).toEqual([
      ["do", "app.theme", "--name", "hyper-view-light"],
      ["do", "app.theme", "--name", "hyper-view-dark"],
    ]);

    const fakeDir = tempDir("fake-app-");
    const logFile = join(fakeDir, "calls.log");
    const js = join(fakeDir, "fake.js");
    writeFileSync(
      js,
      [
        `const fs = require("node:fs");`,
        `fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ home: process.env.HERDR_APP_HOME, args: process.argv.slice(2) }) + "\\n");`,
        `process.exit(0);`,
      ].join("\n"),
    );
    const exe = JSON.stringify(process.execPath);
    const prog =
      process.platform === "win32"
        ? join(fakeDir, "fake-herdr.cmd")
        : join(fakeDir, "fake-herdr");
    writeFileSync(
      prog,
      process.platform === "win32"
        ? `@echo off\r\n${exe} "${js}" %*\r\n`
        : `#!/bin/sh\nexec ${exe} "${js}" "$@"\n`,
    );
    if (process.platform !== "win32") chmodSync(prog, 0o755);

    const fleetHome = tempDir("fh-");
    const herdrHome = tempDir("hh-");

    for (const val of ["nightdrive", "lcars", "none"] as const) {
      const out: string[] = [];
      const err: string[] = [];
      const code = runColorsCommand([val, "--home", herdrHome, "--json"], {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        fleetHome,
        env: { HERDR_APP_PATH: prog, PATH: "" },
        includeDefault: false,
      });
      expect(code).toBe(0);
      expect(err).toEqual([]);
      const res = JSON.parse(out.join("\n")) as {
        color: string;
        theme: string | null;
        applied: boolean;
      };
      expect(res.color).toBe(val);
      expect(res.theme).toBe(BRIDGE_COLOR_THEMES[val]);
      expect(res.applied).toBe(true);
    }

    const calls = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { home: string; args: string[] });
    expect(calls).toEqual([
      {
        home: herdrHome,
        args: ["do", "app.theme", "--name", "fleet-view-nightdrive"],
      },
      {
        home: herdrHome,
        args: ["do", "app.theme", "--name", "lcars-colours"],
      },
      {
        home: herdrHome,
        args: ["do", "app.theme", "--name", "hyper-view-light"],
      },
      {
        home: herdrHome,
        args: ["do", "app.theme", "--name", "hyper-view-dark"],
      },
    ]);

    // When herdr-app is absent, saving the setting still succeeds with applied: false.
    const noApp = applyColorsToHerdr("lcars", {
      herdrHome,
      env: { PATH: "" },
      includeDefault: false,
    });
    expect(noApp.applied).toBe(false);
    expect(noApp.reason).toContain("herdr-app");
  });

  it("main() wires fleetctl colors read, write, --no-apply and error handling", () => {
    const fleetHome = tempDir("cli-fh-");
    const herdrHome = tempDir("cli-hh-");
    const saved = { ...process.env };
    try {
      process.env.FLEET_HOME = fleetHome;
      process.env.HERDR_APP_HOME = herdrHome;

      const out0: string[] = [];
      expect(main(["colors"], (l) => out0.push(l))).toBe(0);
      expect(out0).toEqual(["none"]);

      const out1: string[] = [];
      expect(
        main(["colors", "nightdrive", "--no-apply", "--json"], (l) =>
          out1.push(l),
        ),
      ).toBe(0);
      const parsed1 = JSON.parse(out1.join("\n")) as {
        color: string;
        theme: string;
        applied: boolean;
        available: string[];
      };
      expect(parsed1.color).toBe("nightdrive");
      expect(parsed1.theme).toBe("fleet-view-nightdrive");
      expect(parsed1.applied).toBe(false);
      expect(parsed1.available).toEqual([...BRIDGE_COLOR_VALUES]);

      const out2: string[] = [];
      expect(main(["colors"], (l) => out2.push(l))).toBe(0);
      expect(out2).toEqual(["nightdrive"]);

      const errBad: string[] = [];
      expect(
        main(
          ["colors", "rainbow"],
          () => {},
          (l) => errBad.push(l),
        ),
      ).toBe(1);
      expect(errBad.join(" ")).toContain("expected one of");
      expect(getBridgeColors({ fleetHome })).toBe("nightdrive");

      const errFlag: string[] = [];
      expect(
        main(
          ["colors", "--bogus"],
          () => {},
          (l) => errFlag.push(l),
        ),
      ).toBe(1);
      expect(errFlag.join(" ")).toContain(COLORS_USAGE);
    } finally {
      // Restore in place: assigning a new object to process.env cuts the link to the real
      // environment on Windows, so a later test setting TEMP no longer reached os.tmpdir().
      for (const key of Object.keys(process.env))
        if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });
});

describe("FleetView colour setting and panel independence", () => {
  const modDir = joinPath(p, root, "mods", "fleet-view");

  it("bridgecolours.js maps choices and theme names cleanly with no GUI imports", async () => {
    const bc = (await import(
      pathToFileURL(joinPath(p, modDir, "bridgecolours.js")).href
    )) as {
      BRIDGE_COLOURS: string[];
      BRIDGE_COLOUR_OPTIONS: Array<{
        id: string;
        label: string;
        theme: string | null;
      }>;
      normalizeBridgeColour: (v: unknown) => string;
      colourFromThemeName: (v: unknown) => string;
      themeActionsFor: (
        c: string,
        a?: string,
      ) => Array<{ name: string; args: { name: string } }>;
    };

    expect(bc.BRIDGE_COLOURS).toEqual(["none", "nightdrive", "lcars"]);
    expect(bc.BRIDGE_COLOUR_OPTIONS.map((o) => o.id)).toEqual([
      "none",
      "nightdrive",
      "lcars",
    ]);
    expect(bc.normalizeBridgeColour("nightdrive")).toBe("nightdrive");
    expect(bc.normalizeBridgeColour("fleet-view-nightdrive")).toBe(
      "nightdrive",
    );
    expect(bc.normalizeBridgeColour("LCARS")).toBe("lcars");
    expect(bc.normalizeBridgeColour("lcars-colours")).toBe("lcars");
    expect(bc.normalizeBridgeColour("anything-else")).toBe("none");
    expect(bc.colourFromThemeName("lcars-colours")).toBe("lcars");
    expect(
      bc.colourFromThemeName({
        light: "hyper-view-light",
        dark: "fleet-view-nightdrive",
      }),
    ).toBe("nightdrive");
    expect(bc.colourFromThemeName("hyper-view-dark")).toBe("none");

    expect(bc.themeActionsFor("nightdrive")).toEqual([
      { name: "app.theme", args: { name: "fleet-view-nightdrive" } },
    ]);
    expect(bc.themeActionsFor("lcars")).toEqual([
      { name: "app.theme", args: { name: "lcars-colours" } },
    ]);
    expect(bc.themeActionsFor("none", "light")).toEqual([
      { name: "app.theme", args: { name: "hyper-view-light" } },
    ]);
    expect(bc.themeActionsFor("none", "dark")).toEqual([
      { name: "app.theme", args: { name: "hyper-view-dark" } },
    ]);
    expect(bc.themeActionsFor("none", "system")).toEqual([
      { name: "app.theme", args: { name: "hyper-view-light" } },
      { name: "app.theme", args: { name: "hyper-view-dark" } },
    ]);
  });

  it("secrets.js and palette.js switch between Nightdrive, LCARS and none without affecting any panel", async () => {
    resetSharedStore();
    runCalls.length = 0;
    const cliCalls: string[][] = [];
    setExecHandler(async (_cmd, args) => {
      cliCalls.push(args ?? []);
      return { code: 0, stdout: "", stderr: "" };
    });

    const secrets = (await import(
      pathToFileURL(joinPath(p, modDir, "secrets.js")).href
    )) as {
      currentBridgeColour: () => string;
      applyBridgeColour: (
        c: string,
        opts?: { persist?: boolean },
      ) => { color: string; actions: unknown[] };
      settingsView: (ws: unknown, t: Record<string, string>) => unknown;
    };
    const palette = (await import(
      pathToFileURL(joinPath(p, modDir, "palette.js")).href
    )) as {
      runCommand: (cmd: string) => void;
    };

    expect(secrets.currentBridgeColour()).toBe("none");

    palette.runCommand("colors-nightdrive");
    expect(secrets.currentBridgeColour()).toBe("nightdrive");
    expect(sharedStore.get("mp.bridgeColors")).toBe("nightdrive");
    expect(runCalls).toContainEqual({
      name: "app.theme",
      args: { name: "fleet-view-nightdrive" },
    });

    palette.runCommand("colors-lcars");
    expect(secrets.currentBridgeColour()).toBe("lcars");
    expect(runCalls).toContainEqual({
      name: "app.theme",
      args: { name: "lcars-colours" },
    });

    palette.runCommand("colors-none");
    expect(secrets.currentBridgeColour()).toBe("none");
    expect(runCalls).toContainEqual({
      name: "app.theme",
      args: { name: "hyper-view-dark" },
    });

    palette.runCommand("colors:lcars");
    expect(secrets.currentBridgeColour()).toBe("lcars");

    // At most two fleetctl programs are alive at once (plan task 152): the later calls wait their turn.
    await new Promise((r) => setTimeout(r, 0));
    // Persistence calls pass --no-apply so the UI does not double-invoke herdr-app.
    expect(cliCalls).toContainEqual(["colors", "nightdrive", "--no-apply"]);
    expect(cliCalls).toContainEqual(["colors", "lcars", "--no-apply"]);
    expect(cliCalls).toContainEqual(["colors", "none", "--no-apply"]);

    // settingsView renders cleanly with each choice.
    const fakeWs = { metaRow: () => ({}) };
    const fakeTheme = {
      surface: "#222",
      foreground: "#fff",
      muted: "#aaa",
      dim: "#777",
      raised: "#282828",
      border: "#333",
      background: "#111",
    };
    for (const c of ["none", "nightdrive", "lcars"]) {
      secrets.applyBridgeColour(c, { persist: false });
      expect(() => secrets.settingsView(fakeWs, fakeTheme)).not.toThrow();
    }

    // No panel outside the colour setting modules depends on nightdrive or lcars.
    const settingFiles = new Set([
      "bridgecolours.js",
      "secrets.js",
      "palette.js",
    ]);
    for (const f of readdirSync(modDir).filter((n) => n.endsWith(".js"))) {
      if (settingFiles.has(f)) continue;
      const src = readFileSync(joinPath(p, modDir, f), "utf8");
      expect(src).not.toMatch(
        /mp\.bridgeColors|fleet-view-nightdrive|lcars-colours/,
      );
    }
  });
});

describe.skipIf(process.env.FLEET_UI_TESTS !== "1")(
  "acceptance: herdr-app shot in Nightdrive and LCARS colours (runs only when FLEET_UI_TESTS=1)",
  () => {
    it(
      "switching the colour setting to Nightdrive, LCARS and none renders the tactical bridge in those colours",
      async () => {
        const program = findHerdrApp({ includeDefault: true });
        const hc = findHc();
        if (program === undefined || hc === undefined) {
          console.log("skip: herdr-app or hc is not installed on this machine");
          return;
        }
        await holdForOwner(
          "the colours screenshot test (opens a Herdr window)",
        );

        const sleep = (ms: number): Promise<void> =>
          new Promise((r) => setTimeout(r, ms));
        // Short path under /tmp on POSIX so <home>/herdr-app.sock stays under the 104-byte socket limit.
        const homeParent = process.platform === "win32" ? tmpdir() : "/tmp";
        const herdrHome = mkdtempSync(join(homeParent, "fc-col-"));
        const fleetHome = tempDir("acc-fh-");
        const shotDir = tempDir("acc-shots-");
        const core = startPrivateCore(hc);
        const env: Record<string, string | undefined> = {
          ...core.env,
          HERDR_APP_HOME: herdrHome,
          FLEET_HOME: fleetHome,
        };
        // The private core moves LOCALAPPDATA, so the install cannot find herdr-app by its default spot: say where it is.
        env.HERDR_APP_PATH = program;

        // Install the layout, mod and both colour theme files into the isolated Herdr home.
        const installCode = runInstallCommand(["ui"], {
          out: () => {},
          err: () => {},
          uiDir: root,
          herdrHome,
          env,
          ask: () => false,
        });
        expect(installCode).toBe(0);
        expect(
          existsSync(join(herdrHome, "themes", "fleet-view-nightdrive.json")),
        ).toBe(true);
        expect(
          existsSync(join(herdrHome, "themes", "lcars-colours.json")),
        ).toBe(true);

        const { app, quit } = spawnHerdrApp({ program, env });

        const getStatus = (): {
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

        const takeShot = (name: string): { path: string; rgba: Uint8Array } => {
          const file = join(shotDir, `${name}.png`);
          const r = spawnSync(program, ["shot", file], {
            env,
            encoding: "utf8",
            windowsHide: true,
            timeout: 30_000,
          });
          expect(r.status).toBe(0);
          expect(existsSync(file)).toBe(true);
          const decoded = decodePng(readFileSync(file));
          expect(decoded.width).toBeGreaterThan(100);
          expect(decoded.height).toBeGreaterThan(100);
          return { path: file, rgba: decoded.rgba };
        };

        try {
          let up = false;
          for (let i = 0; i < 60 && !up; i++) {
            up = getStatus().code === 0;
            if (!up) await sleep(500);
          }
          expect(up).toBe(true);

          // Switch to the tactical bridge layout and wait for it to settle cleanly.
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

          let settled = false;
          for (let i = 0; i < 40 && !settled; i++) {
            const st = getStatus();
            if (st.layout === "fleet-view" && st.errors?.length === 0) {
              settled = true;
            } else {
              await sleep(400);
            }
          }
          expect(settled).toBe(true);
          await sleep(800);

          // 1. Switch colour setting to Nightdrive and take a shot.
          const ndOut: string[] = [];
          expect(
            runColorsCommand(["nightdrive", "--home", herdrHome, "--json"], {
              out: (l) => ndOut.push(l),
              err: () => {},
              fleetHome,
              env,
              includeDefault: true,
            }),
          ).toBe(0);
          expect(
            (JSON.parse(ndOut.join("\n")) as { applied: boolean }).applied,
          ).toBe(true);
          await sleep(1000);
          const ndShot = takeShot("nightdrive");
          expect(getStatus().errors).toEqual([]);

          // 2. Switch colour setting to LCARS and take a shot.
          const lcOut: string[] = [];
          expect(
            runColorsCommand(["lcars", "--home", herdrHome, "--json"], {
              out: (l) => lcOut.push(l),
              err: () => {},
              fleetHome,
              env,
              includeDefault: true,
            }),
          ).toBe(0);
          expect(
            (JSON.parse(lcOut.join("\n")) as { applied: boolean }).applied,
          ).toBe(true);
          await sleep(1000);
          const lcShot = takeShot("lcars");
          expect(getStatus().errors).toEqual([]);

          // 3. Switch back to neither (default) and take a shot.
          const defOut: string[] = [];
          expect(
            runColorsCommand(["none", "--home", herdrHome, "--json"], {
              out: (l) => defOut.push(l),
              err: () => {},
              fleetHome,
              env,
              includeDefault: true,
            }),
          ).toBe(0);
          expect(
            (JSON.parse(defOut.join("\n")) as { applied: boolean }).applied,
          ).toBe(true);
          await sleep(1000);
          const defShot = takeShot("default");
          expect(getStatus().errors).toEqual([]);

          // Verify the rendered screenshots actually carry each theme's colours.
          const ndTheme = JSON.parse(
            readFileSync(
              joinPath(p, root, "themes", "fleet-view-nightdrive.json"),
              "utf8",
            ),
          ) as ThemeFile;
          const lcTheme = JSON.parse(
            readFileSync(
              joinPath(p, root, "themes", "lcars-colours.json"),
              "utf8",
            ),
          ) as ThemeFile;

          const ndTargets = [
            hexToRgb(ndTheme.colors.canvas as string),
            hexToRgb(ndTheme.colors.chrome as string),
            hexToRgb(ndTheme.colors.surface as string),
          ];
          const lcTargets = [
            hexToRgb(lcTheme.colors.canvas as string),
            hexToRgb(lcTheme.colors.chrome as string),
            hexToRgb(lcTheme.colors.surface as string),
          ];

          const ndOnNd = pixelMatchRatio(ndShot.rgba, ndTargets, 14);
          const lcOnLc = pixelMatchRatio(lcShot.rgba, lcTargets, 14);
          const ndOnLc = pixelMatchRatio(lcShot.rgba, ndTargets, 10);
          const lcOnNd = pixelMatchRatio(ndShot.rgba, lcTargets, 10);

          expect(ndOnNd).toBeGreaterThan(0.35);
          expect(lcOnLc).toBeGreaterThan(0.35);
          expect(ndOnNd).toBeGreaterThan(ndOnLc);
          expect(lcOnLc).toBeGreaterThan(lcOnNd);

          // Default shot differs from both Nightdrive and LCARS.
          const defThemeDark = JSON.parse(
            readFileSync(
              joinPath(p, root, "themes", "hyper-view-dark.json"),
              "utf8",
            ),
          ) as ThemeFile;
          const defThemeLight = JSON.parse(
            readFileSync(
              joinPath(p, root, "themes", "hyper-view-light.json"),
              "utf8",
            ),
          ) as ThemeFile;
          const defTargets = [
            hexToRgb(defThemeDark.colors.canvas as string),
            hexToRgb(defThemeDark.colors.chrome as string),
            hexToRgb(defThemeLight.colors.canvas as string),
            hexToRgb(defThemeLight.colors.chrome as string),
          ];
          expect(pixelMatchRatio(defShot.rgba, defTargets, 14)).toBeGreaterThan(
            0.35,
          );

          quit();
        } finally {
          quit();
          core.stop();
          try {
            rmSync(herdrHome, { recursive: true, force: true, maxRetries: 5 });
          } catch {
            // Temporary home may still be releasing a file handle briefly.
          }
        }
      },
      OWNER_HOLD_TEST_TIMEOUT_MS,
    );
  },
);
