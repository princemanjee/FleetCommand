// Bug B9 (plan task P10.SS1.SH1.T12): the Spacedocks list showed only this PC's spacedocks. The fleet selector
// had been left on "This fleet" (the shared, saved mp.fleet = local) and the list filtered by it with nothing on
// the page saying so. The list is built through FleetView's stub harness: with every fleet chosen it shows both
// machines' spacedocks and no filter line; with one fleet chosen the top row says so, counts what it hides, and
// one click on it brings every fleet back.
import { beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, sharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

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
// This PC's three spacedocks and the Mac's two.
const projects = [
  sd("local", "FleetCommand"),
  sd("local", "PRMLLMLibrary"),
  sd("local", "REA"),
  sd("macstudios-mac-studio", "FleetCommand"),
  sd("macstudios-mac-studio", "oMLX"),
];

describe("Spacedocks list shows every machine, and says when it does not (bug B9)", () => {
  let sidebar: Mod;
  let sel: Mod;
  beforeAll(async () => {
    sidebar = await load("sidebar.js");
    sel = await load("fleetsel.js");
  });
  beforeEach(() => resetSharedStore());

  const build = () => {
    const sb = new sidebar.Sidebar();
    sb.projects = projects;
    sb.machines = [];
    sb.detail = {};
    sb.expanded = new Set();
    sb.q = "";
    return sb.build(theme, { kind: "dashboard" }, "projects");
  };

  it("with nothing chosen (the default) both machines' spacedocks show and no filter line", () => {
    const built = build();
    expect(built.count).toBe(5);
    expect(built.rows.some((r: Mod) => r.filter)).toBe(false);
    expect(
      built.rows
        .filter((r: Mod) => r.level === 2 && String(r.key).startsWith("p:"))
        .map((r: Mod) => `${r.fleet}:${r.label}`),
    ).toEqual([
      // Task P10.SS1.SH1.T93: one order on every machine, by name ("This fleet" here, with no machine name given).
      "macstudios-mac-studio:FleetCommand",
      "macstudios-mac-studio:oMLX",
      "local:FleetCommand",
      "local:PRMLLMLibrary",
      "local:REA",
    ]);
  });

  it("a 'This fleet' choice is said on top, with what it hides, and one click shows all", () => {
    sel.setSelectedFleet("local"); // chosen in this session (bug B27: a saved one from an earlier session is "all")
    const built = build();
    const top = built.rows[0];
    expect(top.filter).toBe(true);
    expect(top.label).toBe(
      "Showing This fleet only · 2 spacedocks on other machines hidden · click to show all fleets",
    );
    expect(top.right.tip).toContain("Click to show every fleet's spacedocks");
    expect(
      built.rows.filter(
        (r: Mod) => r.level === 2 && String(r.key).startsWith("p:"),
      ),
    ).toHaveLength(3);

    // The row is a group row: the sidebar's click runs toggle(); Enter runs toggle() too.
    top.toggle();
    expect(sharedStore.get("mp.fleet")).toBe("all");
    const after = build();
    expect(after.rows.some((r: Mod) => r.filter)).toBe(false);
    expect(
      after.rows.filter(
        (r: Mod) => r.level === 2 && String(r.key).startsWith("p:"),
      ),
    ).toHaveLength(5);
  });

  it("another machine chosen names it and counts this PC's spacedocks as hidden", () => {
    sel.setSelectedFleet("macstudios-mac-studio");
    const built = build();
    expect(built.rows[0].label).toBe(
      "Showing macstudios-mac-studio only · 3 spacedocks on other machines hidden · click to show all fleets",
    );
    expect(
      built.rows.filter(
        (r: Mod) => r.level === 2 && String(r.key).startsWith("p:"),
      ),
    ).toHaveLength(2);
  });

  it("the note is null for all fleets and says so even when nothing is hidden", () => {
    expect(sel.fleetFilterNote("all", projects)).toBeNull();
    expect(sel.fleetFilterNote(undefined, projects)).toBeNull();
    const one = sel.fleetFilterNote("local", [
      sd("local", "A"),
      { loose: true, name: "x" },
    ]);
    expect(one.hidden).toBe(0);
    expect(one.label).toContain("Showing This fleet only");
    expect(one.label).toContain("no other machine's spacedocks hidden");
  });
});
