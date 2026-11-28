// LCARS frame as a setting (plan task 110, decision D11): verifies the upstream base
// record and licences, the fleet-view-lcars layout wrapping all tactical bridge panels,
// the single LCARS frame setting switching between fleet-view and fleet-view-lcars,
// the portable link opener (Windows, macOS, Linux), role rendering, and (where herdr-app
// and hc are installed) `herdr-app check` plus `herdr-app shot` with the frame on and off
// in an isolated HERDR_APP_HOME and private herdr-core session.
import { describe, expect, it } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkMod, findHerdrApp, runInstallCommand } from "../src/install.ts";
import { holdForOwner, OWNER_HOLD_TEST_TIMEOUT_MS } from "../src/owner-wait.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  resetSharedStore,
  resetWindowState,
  runCalls,
  setExecHandler,
  setWindowState,
  sharedStore,
} from "./herdr-mod-mock.ts";
import { findHc, startPrivateCore } from "./private-core.ts";
import { spawnHerdrApp } from "./ui-app.ts";

const p = { platform: process.platform as Platform };
const root = joinPath(p, import.meta.dir, "..");
const modDir = joinPath(p, root, "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const loadMod = (file: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, file)).href);

function collectIds(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== "object") return;
  const n = node as Record<string, unknown>;
  if (typeof n.id === "string") out.add(n.id);
  if (Array.isArray(n.children)) {
    for (const child of n.children) collectIds(child, out);
  }
}

function collectMods(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== "object") return;
  const n = node as Record<string, unknown>;
  if (n.content && typeof n.content === "object") {
    const mod = (n.content as Record<string, unknown>).mod;
    if (typeof mod === "string") out.add(mod);
  }
  if (Array.isArray(n.children)) {
    for (const child of n.children) collectMods(child, out);
  }
}

describe("LCARS base record and licences", () => {
  it("records upstream origin, base commit, MIT and OFL-1.1 licences in docs/lcars-base.md and NOTICE", () => {
    const baseDoc = readFileSync(
      joinPath(p, root, "docs", "lcars-base.md"),
      "utf8",
    );
    expect(baseDoc).toContain("https://github.com/jkuepker/herdr-layouts");
    expect(baseDoc).toContain("ea5a9c75e3242928bdc4a2571919a43ec977509b");
    expect(baseDoc).toContain("MIT");
    expect(baseDoc).toContain("OFL-1.1");

    const notice = readFileSync(joinPath(p, root, "NOTICE"), "utf8");
    expect(notice).toContain("https://github.com/jkuepker/herdr-layouts");
    expect(notice).toContain("ea5a9c75e3242928bdc4a2571919a43ec977509b");
    expect(notice).toContain("layouts/fleet-view-lcars.json");
    expect(notice).toContain("mods/fleet-view/lcars.js");
    expect(notice).toContain("mods/fleet-view/LICENSE-LCARS");
    expect(notice).toContain("mods/fleet-view/fonts/Antonio-Regular.ttf");
    expect(notice).toContain("mods/fleet-view/fonts/Antonio-Bold.ttf");
    expect(notice).toContain("mods/fleet-view/fonts/OFL.txt");

    for (const rel of [
      ["mods", "fleet-view", "LICENSE-LCARS"],
      ["mods", "fleet-view", "fonts", "OFL.txt"],
      ["mods", "fleet-view", "fonts", "Antonio-Regular.ttf"],
      ["mods", "fleet-view", "fonts", "Antonio-Bold.ttf"],
    ]) {
      const full = joinPath(p, root, ...rel);
      expect(existsSync(full)).toBe(true);
      expect(statSync(full).size).toBeGreaterThan(0);
    }
  });
});

describe("fleet-view-lcars layout", () => {
  it("places every tactical bridge panel inside the LCARS frame under the fleet-view mod", () => {
    const std = JSON.parse(
      readFileSync(joinPath(p, root, "layouts", "fleet-view.json"), "utf8"),
    );
    const lcars = JSON.parse(
      readFileSync(
        joinPath(p, root, "layouts", "fleet-view-lcars.json"),
        "utf8",
      ),
    );
    expect(lcars.id).toBe("root");
    expect(lcars.titlebar).toBe("none");
    expect(lcars.toast).toBe("fleet-view");

    const stdIds = new Set<string>();
    collectIds(std, stdIds);
    const lcarsIds = new Set<string>();
    collectIds(lcars, lcarsIds);

    // Outer LCARS frame blocks exist.
    for (const id of [
      "lcars-top",
      "lcars-body",
      "lcars-sidebar",
      "lcars-work",
      "lcars-bottom",
    ]) {
      expect(lcarsIds.has(id)).toBe(true);
    }

    // Every tactical bridge panel ID from fleet-view.json is preserved inside lcars-work.
    const work = lcars.children[1].children[1];
    expect(work.id).toBe("lcars-work");
    const workIds = new Set<string>();
    collectIds(work, workIds);
    for (const id of stdIds) {
      if (id === "root") continue;
      expect(workIds.has(id)).toBe(true);
    }

    // All layout blocks reference fleet-view (and shipped pane header).
    const mods = new Set<string>();
    collectMods(lcars, mods);
    expect(mods.has("fleet-view")).toBe(true);
    expect(mods.has("lcars")).toBe(false);
  });

  it("defines key bindings for layout:fleet-view-lcars matching layout:fleet-view", () => {
    const keys = JSON.parse(
      readFileSync(joinPath(p, modDir, "keys.json"), "utf8"),
    ) as Record<string, Record<string, string>>;
    expect(keys["layout:fleet-view-lcars"]).toEqual(keys["layout:fleet-view"]);
  });
});

describe("LCARS frame setting and portable link opener", () => {
  it("switches between fleet-view and fleet-view-lcars via one setting and palette commands", async () => {
    const lcars = await loadMod("lcars.js");
    const palette = await loadMod("palette.js");

    resetSharedStore();
    runCalls.length = 0;

    expect(lcars.isLcarsFrameOn()).toBe(false);

    const on = lcars.setLcarsFrame(true);
    expect(on).toEqual({ enabled: true, layout: "fleet-view-lcars" });
    expect(sharedStore.get("mp.lcarsFrame")).toBe(true);
    expect(runCalls.at(-1)).toEqual({
      name: "layout.switch",
      args: { name: "fleet-view-lcars" },
    });

    sharedStore.set("layout", "fleet-view-lcars");
    expect(lcars.isLcarsFrameOn()).toBe(true);

    const off = lcars.setLcarsFrame(false);
    expect(off).toEqual({ enabled: false, layout: "fleet-view" });
    expect(sharedStore.get("mp.lcarsFrame")).toBe(false);
    expect(runCalls.at(-1)).toEqual({
      name: "layout.switch",
      args: { name: "fleet-view" },
    });

    sharedStore.set("layout", "fleet-view");
    expect(lcars.isLcarsFrameOn()).toBe(false);

    // Palette / mod commands: on, off, and toggle.
    palette.runCommand("lcars-frame-on");
    expect(runCalls.at(-1)).toEqual({
      name: "layout.switch",
      args: { name: "fleet-view-lcars" },
    });
    sharedStore.set("layout", "fleet-view-lcars");
    palette.runCommand("lcars-frame-off");
    expect(runCalls.at(-1)).toEqual({
      name: "layout.switch",
      args: { name: "fleet-view" },
    });
    sharedStore.set("layout", "fleet-view");
    palette.runCommand("lcars-frame");
    expect(runCalls.at(-1)).toEqual({
      name: "layout.switch",
      args: { name: "fleet-view-lcars" },
    });
  });

  it("opens links through a portable call across Windows, macOS and Linux (no open/xdg-open hardcoding)", async () => {
    const src = readFileSync(joinPath(p, modDir, "lcars.js"), "utf8");
    expect(src).not.toContain("xdg-open");
    expect(src).not.toContain("explorer.exe");

    const lcars = await loadMod("lcars.js");
    const calls: Array<{ command: string; args: string[] }> = [];
    setExecHandler(async (command, args) => {
      calls.push({ command, args: args ?? [] });
      return { code: 0, stdout: "", stderr: "" };
    });
    try {
      await lcars.openUrl("https://example.test/win", "windows");
      await lcars.openUrl("https://example.test/win32", "win32");
      await lcars.openUrl("https://example.test/mac", "macos");
      await lcars.openUrl("https://example.test/darwin", "darwin");
      await lcars.openUrl("https://example.test/linux", "linux");
      expect(calls).toEqual([
        { command: "explorer.exe", args: ["https://example.test/win"] },
        { command: "explorer.exe", args: ["https://example.test/win32"] },
        { command: "open", args: ["https://example.test/mac"] },
        { command: "open", args: ["https://example.test/darwin"] },
        { command: "xdg-open", args: ["https://example.test/linux"] },
      ]);
    } finally {
      setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
    }
  });

  it("renders all LCARS roles and Settings view cleanly on macOS and Windows window shapes", async () => {
    const { default: FleetView } = await loadMod("main.js");
    const { settingsView } = await loadMod("secrets.js");
    const fakeCx = {
      timer: { every: () => {}, after: () => {} },
      spawn: () => {},
      notify: () => {},
    };

    try {
      for (const winState of [
        { buttons: false, active: true, platform: "macos" },
        { buttons: true, active: true, platform: "windows", maximized: false },
      ]) {
        setWindowState(winState);
        for (const role of [
          "lcars-top",
          "lcars-side",
          "lcars-tabs",
          "lcars-bottom",
          "lcars-machines",
        ]) {
          const v = new FleetView();
          v.init({ role }, fakeCx);
          expect(v.render(fakeCx)).toBeDefined();
        }
      }

      const ws = { metaRow: () => ({}) };
      const t = {
        foreground: "#fff",
        muted: "#aaa",
        dim: "#777",
        border: "#333",
        surface: "#222",
        raised: "#282828",
      };
      sharedStore.set("layout", "fleet-view");
      expect(settingsView(ws, t)).toBeDefined();
      sharedStore.set("layout", "fleet-view-lcars");
      expect(settingsView(ws, t)).toBeDefined();
    } finally {
      resetWindowState();
      resetSharedStore();
    }
  });
});

describe.skipIf(process.env.FLEET_UI_TESTS !== "1")(
  "LCARS frame: real herdr-app check and shot (runs only when FLEET_UI_TESTS=1)",
  () => {
    it("passes herdr-app check on mods/fleet-view", () => {
      const program = findHerdrApp({ includeDefault: true });
      if (program === undefined) {
        console.log("skip: herdr-app is not installed on this machine");
        return;
      }
      const r = checkMod(program, modDir);
      expect(r.code).toBe(0);
    });

    it(
      "takes herdr-app shot with the LCARS frame off and on in an isolated home",
      async () => {
        const program = findHerdrApp({ includeDefault: true });
        const hc = findHc();
        if (program === undefined || hc === undefined) {
          console.log("skip: herdr-app or hc is not installed on this machine");
          return;
        }
        await holdForOwner("the LCARS screenshot test (opens a Herdr window)");
        const sleep = (ms: number): Promise<void> =>
          new Promise((r) => setTimeout(r, ms));
        const homeParent = process.platform === "win32" ? tmpdir() : "/tmp";
        const home = mkdtempSync(join(homeParent, "fc-lcars-"));
        const core = startPrivateCore(hc);
        const env: Record<string, string | undefined> = { ...core.env };
        // The private core moves LOCALAPPDATA, so the install cannot find herdr-app by its default spot: say where it is.
        env.HERDR_APP_PATH = program;
        env.HERDR_APP_HOME = home;

        const code = runInstallCommand(["ui"], {
          out: () => {},
          err: () => {},
          uiDir: root,
          herdrHome: home,
          env,
          ask: () => false,
        });
        expect(code).toBe(0);
        // A new Herdr home opens its welcome over the window and `overlay.close` does not close it,
        // so both screenshots showed the welcome: say it was read before the window opens.
        writeFileSync(
          join(home, "shared.json"),
          JSON.stringify({ "frame.welcomed": "finished" }),
        );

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

        const waitLayout = async (want: string): Promise<void> => {
          const started = Date.now();
          let quiet = 0;
          let saw = false;
          while (Date.now() - started < 60_000) {
            const s = status();
            if (s.layout === want && s.errors !== null) {
              saw = true;
              expect(s.errors).toEqual([]);
              quiet++;
              if (quiet >= 4 && Date.now() - started > 2_000) break;
            }
            await sleep(400);
          }
          expect(saw).toBe(true);
        };

        try {
          let up = false;
          for (let i = 0; i < 60 && !up; i++) {
            up = status().code === 0;
            if (!up) await sleep(500);
          }
          expect(up).toBe(true);

          // Start on `fleet-view` so the fleet-view mod is loaded, dismiss any first-run welcome dialog,
          // then turn the LCARS frame setting ON and take a `herdr-app shot`.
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
          await waitLayout("fleet-view");
          spawnSync(program, ["do", "overlay.close"], {
            env,
            windowsHide: true,
            timeout: 15_000,
          });

          // Turn LCARS frame ON through the setting command (`fleet-view.lcars-frame-on`).
          expect(
            spawnSync(program, ["do", "fleet-view.lcars-frame-on"], {
              env,
              encoding: "utf8",
              windowsHide: true,
              timeout: 30_000,
            }).status,
          ).toBe(0);
          await waitLayout("fleet-view-lcars");
          spawnSync(program, ["do", "overlay.close"], {
            env,
            windowsHide: true,
            timeout: 15_000,
          });
          await sleep(300);

          const shotOn = join(home, "shot-on.png");
          expect(
            spawnSync(program, ["shot", shotOn], {
              env,
              encoding: "utf8",
              windowsHide: true,
              timeout: 30_000,
            }).status,
          ).toBe(0);
          const onBuf = readFileSync(shotOn);
          expect(onBuf.length).toBeGreaterThan(1024);
          expect(onBuf.subarray(0, 8)).toEqual(
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          );

          // Turn LCARS frame OFF through the setting command (`fleet-view.lcars-frame-off`) and take a `herdr-app shot`.
          expect(
            spawnSync(program, ["do", "fleet-view.lcars-frame-off"], {
              env,
              encoding: "utf8",
              windowsHide: true,
              timeout: 30_000,
            }).status,
          ).toBe(0);
          await waitLayout("fleet-view");
          await sleep(300);

          const shotOff = join(home, "shot-off.png");
          expect(
            spawnSync(program, ["shot", shotOff], {
              env,
              encoding: "utf8",
              windowsHide: true,
              timeout: 30_000,
            }).status,
          ).toBe(0);
          const offBuf = readFileSync(shotOff);
          expect(offBuf.length).toBeGreaterThan(1024);
          expect(offBuf.subarray(0, 8)).toEqual(
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          );
          expect(onBuf.equals(offBuf)).toBe(false);

          const saveDir = process.env.FLEET_LCARS_SHOT_DIR;
          if (saveDir) {
            mkdirSync(saveDir, { recursive: true });
            copyFileSync(shotOff, join(saveDir, "shot-off.png"));
            copyFileSync(shotOn, join(saveDir, "shot-on.png"));
          }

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
        // The waits above add up to more than the default 120 s on a loaded machine (several checks
        // running at once), so the outer limit covers their sum, as for the other tests that drive a real core.
      },
      OWNER_HOLD_TEST_TIMEOUT_MS,
    );
  },
);
