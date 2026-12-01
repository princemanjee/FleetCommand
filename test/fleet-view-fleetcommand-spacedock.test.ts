// Plan task P9.SS2.SH2.T1: the FleetCommand repository is a Spacedock on every Sector without a manual
// commission. FleetView's screens run the real fleetctl (`screen fleet`) through the stub harness, against
// a throwaway fleet whose home lives in a FleetCommand checkout (`<root>/FleetCommand/.fleet/home`) with
// nothing in its registry; the Spacedocks list must still hold FleetCommand.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type ExecResult,
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setHomes,
  setReadTextFileHandler,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const here = joinPath(p, import.meta.dir, "..");
const cliPath = joinPath(p, here, "src", "cli.ts");
const modDir = joinPath(p, here, "mods", "fleet-view");

interface Dock {
  name: string;
  path: string;
  fleet: string;
}

describe("FleetCommand is always a Spacedock in FleetView (P9.SS2.SH2.T1)", () => {
  let base = "";
  let repo = "";
  let home = "";
  // An unused herdr-core session: `screen fleet` falls back to this fleet alone.
  const session = `fvfc${process.pid.toString(36)}${Date.now().toString(36)}`;
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  let lib: any;

  const fleetctl = (args: string[]): ExecResult => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      FLEET_HOME: home,
      HC_SESSION: session,
    };
    const r = spawnSync(process.execPath, [cliPath, ...args], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
      cwd: repo,
      timeout: 60000,
    });
    return {
      code: r.status ?? 1,
      stdout: r.stdout ?? "",
      stderr: r.stderr ?? "",
    };
  };

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fv-fc-dock-")));
    repo = joinPath(p, base, "Code", "FleetCommand");
    home = joinPath(p, repo, ".fleet", "home");
    mkdirSync(home, { recursive: true });
    const r = spawnSync("git", ["-C", repo, "init", "-q"], {
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`git init: ${r.stderr}`);
    mkdirSync(joinPath(p, base, "app", "mods", "fleet-view", ".gen"), {
      recursive: true,
    });
    setHomes({ home: base, appHome: joinPath(p, base, "app") });
    setReadTextFileHandler(async () => null);
    setExecHandler(
      (_cmd: string, args: string[] = []) =>
        Promise.resolve(fleetctl(args.map(String))),
      { raw: true },
    );
    lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
  });
  afterAll(() => {
    setHomes({ home: null, appHome: null });
    resetReadTextFileHandler();
    resetSharedStore();
    rmSync(base, { recursive: true, force: true });
  });

  it("lists FleetCommand under this fleet with nothing commissioned", async () => {
    lib.resetStore();
    const docks: Dock[] = await lib.listProjects();
    const fc = docks.find((d) => d.name === "FleetCommand");
    expect(fc).toBeDefined();
    expect(lib.isLocalFleet(fc?.fleet)).toBe(true);
    const fold = (s: string) => s.replaceAll("\\", "/").toLowerCase();
    expect(fold(String(fc?.path))).toBe(fold(repo));
    // And it is in the registry itself, so every other command sees it too.
    const ls = JSON.parse(fleetctl(["spacedock", "ls", "--json"]).stdout) as {
      name: string;
    }[];
    expect(ls.filter((s) => s.name === "FleetCommand")).toHaveLength(1);
  }, 120000);
});
