// Task P1.SS2.SH1.T14: the Mac's Activity fell hours behind because the fleet watcher, a loose terminal in the
// home folder, asked for every session log on the machine at each restart and used the whole read budget.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const loose = (slug: string, dir: string) => ({
  slug,
  name: "fleet-watcher",
  loose: true,
  dir,
  agents: [{ name: "fleet-watcher" }],
});

describe("Activity's session-log folders (task P1.SS2.SH1.T14)", () => {
  it("a loose terminal in a home folder asks for no logs; a spacedock and a loose terminal in a project do", async () => {
    const a = await load("activity.js");
    const { reqProjects } = a.requestProjects([
      {
        slug: "local:FleetCommand",
        path: "/Users/x/Documents/GitHub/FleetCommand",
      },
      loose("loose-t14n", "/Users/x"),
      loose("loose-t14p", "/Users/x/"),
      loose("loose-prince-desktop-t6s", "C:\\Users\\princ"),
      loose("loose-t200", "/home/x"),
      loose("loose-t201", "/Users/x/Documents/GitHub/REA"),
    ]);
    expect(reqProjects).toEqual([
      {
        slug: "local:FleetCommand",
        dir: "/Users/x/Documents/GitHub/FleetCommand",
      },
      { slug: "loose-t201", dir: "/Users/x/Documents/GitHub/REA" },
    ]);
  });
});
