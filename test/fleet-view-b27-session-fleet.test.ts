// Bug B27 (PC task P10.SS1.SH1.T32): the PC had the fleet selector saved as "This fleet" (shared mp.fleet = local
// in its shared.json), so every FleetView page showed the PC alone and the Mac stayed hidden. A one-fleet choice
// now lasts only for the app session it was made in: a saved one from an earlier session, or one left from before
// an upgrade's hot reload of the mod, reads as "All fleets" and is written back as "all", with no click.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, sharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);
// biome-ignore lint/suspicious/noExplicitAny: the mod's session mark on globalThis
const g = globalThis as any;
// A new app session: the mark on globalThis is gone, only shared.json's value is left.
const newSession = () => {
  if (g.__fvFleetSession) g.__fvFleetSession.chosen = null;
};

const theme = {
  muted: "#aaa",
  dim: "#777",
  foreground: "#fff",
  border: "#333",
  chrome: "#181818",
};
const sd = (fleet: string, name: string) => ({
  slug: fleet === "local" ? name : `${fleet}:${name}`,
  name,
  fleet,
  fleetLabel: fleet === "local" ? "This fleet" : fleet,
  local: fleet === "local",
  agents: [],
  machines: [],
});
const MAC = "macstudios-mac-studio";
const projects = [
  sd("local", "FleetCommand"),
  sd("local", "REA"),
  sd(MAC, "FleetCommand"),
  sd(MAC, "oMLX"),
];

describe("the PC shows both fleets: a saved one-fleet choice lasts one session (bug B27)", () => {
  let sel: Mod;
  let lib: Mod;
  let sidebar: Mod;
  const reloadDir = mkdtempSync(joinPath(p, tmpdir(), "fc-b27-"));
  afterAll(() => rmSync(reloadDir, { recursive: true, force: true }));
  beforeAll(async () => {
    sel = await load("fleetsel.js");
    lib = await load("lib.js");
    sidebar = await load("sidebar.js");
  });
  beforeEach(() => {
    resetSharedStore();
    newSession();
  });

  const spacedockRows = () => {
    const sb = new sidebar.Sidebar();
    sb.projects = projects;
    sb.machines = [];
    sb.detail = {};
    sb.expanded = new Set();
    const built = sb.build(theme, { kind: "dashboard" }, "projects");
    return built.rows
      .filter((r: Mod) => r.level === 2 && String(r.key).startsWith("p:"))
      .map((r: Mod) => r.fleet);
  };

  it("a saved 'local' from an earlier session shows All fleets and is written back as all", () => {
    sharedStore.set("mp.fleet", "local");
    expect(sel.selectedFleet()).toBe("all");
    expect(sharedStore.get("mp.fleet")).toBe("all");
  });

  it("the Spacedocks list shows the Mac's spacedocks with no click and no filter line", () => {
    sharedStore.set("mp.fleet", "local");
    // Task P10.SS1.SH1.T93: one order on every machine, by name ("This fleet" here, with no machine name given).
    expect(spacedockRows()).toEqual([MAC, MAC, "local", "local"]);
  });

  it("a saved other machine's name is put back to all too; pageFleet is this fleet", () => {
    sharedStore.set("mp.fleet", MAC);
    expect(lib.pageFleet({ kind: "dashboard" })).toBe("local");
    expect(sharedStore.get("mp.fleet")).toBe("all");
  });

  it("a choice made in this session holds for the session, then the next session starts on All fleets", () => {
    sel.setSelectedFleet("local");
    expect(sel.selectedFleet()).toBe("local");
    expect(spacedockRows()).toEqual(["local", "local"]);
    expect(lib.pageFleet({ kind: "dashboard" })).toBe("local");
    sel.setSelectedFleet(MAC);
    expect(lib.pageFleet({ kind: "dashboard" })).toBe(MAC);
    newSession();
    expect(sel.selectedFleet()).toBe("all");
    expect(spacedockRows()).toEqual([MAC, MAC, "local", "local"]);
  });

  it("the mod loading (an upgrade's hot reload) puts a saved 'local' back to all, before any page reads it", () => {
    // A fresh load of the mod needs its own process: a second copy of it in this one would end the first copy's
    // loops as an older build (tasks 154, 161). The child has the same stand-in app (bunfig's preload).
    const repo = joinPath(p, import.meta.dir, "..");
    const file = joinPath(p, reloadDir, "reload.test.ts");
    const url = (...f: string[]) => pathToFileURL(joinPath(p, repo, ...f)).href;
    writeFileSync(
      file,
      [
        'import { expect, it } from "bun:test";',
        `import { sharedStore } from ${JSON.stringify(url("test", "herdr-mod-mock.ts"))};`,
        'it("load", async () => {',
        '  sharedStore.set("mp.fleet", "local");',
        `  await import(${JSON.stringify(url("mods", "fleet-view", "lib.js"))});`,
        '  expect(sharedStore.get("mp.fleet")).toBe("all");',
        "});",
        "",
      ].join("\n"),
    );
    const r = spawnSync(process.execPath, ["test", file], {
      cwd: repo,
      encoding: "utf8",
      timeout: 60000,
    });
    expect(`${r.stdout}${r.stderr}`).toContain("1 pass");
    expect(r.status).toBe(0);
  });

  it("the default with nothing saved is All fleets", () => {
    expect(sel.selectedFleet()).toBe("all");
    expect(sharedStore.has("mp.fleet")).toBe(false);
  });
});
