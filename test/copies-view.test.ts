// Plan tasks P9.SS1.SH2.T6 and P1.SS2.SH1.T9: a project on two machines shows as one project,
// the machine named on each copy and the copy with the in-flight Tasks marked; duplicate stray
// clones on the same machine are flagged across the sidebar, Overview, Settings, Dashboard and
// Topology, naming which copy is registered and which are strays, with no automatic removal.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const modDir = join(import.meta.dir, "..", "mods", "fleet-view");
const mod = await import(pathToFileURL(join(modDir, "copies.js")).href);
const src = (name: string) => readFileSync(join(modDir, name), "utf8");

const pc = {
  slug: "local:FleetCommand",
  name: "FleetCommand",
  fleet: "local",
  fleetLabel: "PC",
  remote: "github.com/o/fc",
  path: "W:/a",
};
const mac = {
  slug: "mac:FleetCommand",
  name: "FleetCommand",
  fleet: "mac",
  fleetLabel: "Mac",
  remote: "github.com/o/fc",
  path: "/srv/fc",
};
const other = {
  slug: "local:Other",
  name: "Other",
  fleet: "local",
  fleetLabel: "PC",
  remote: "github.com/o/other",
  path: "W:/b",
};

describe("projectCopies", () => {
  test("two registrations of one remote are one project with both machines named", () => {
    const g = mod.projectCopies([pc, mac, other]);
    expect(g).toHaveLength(1);
    expect(g[0].copies.map((c: { machine: string }) => c.machine)).toEqual([
      "PC",
      "Mac",
    ]);
  });
  test("the copy with the in-flight Tasks is marked, and says so on both", () => {
    const g = mod.projectCopies([pc, mac], { [mac.slug]: 3 });
    expect(
      g[0].copies.find((c: { slug: string }) => c.slug === mac.slug).holdsWork,
    ).toBe(true);
    expect(mod.copyNote(mac.slug, g).text).toBe("has the work");
    expect(mod.copyNote(pc.slug, g).tip).toContain(
      "Mac (holds the in-flight Tasks)",
    );
    expect(mod.copyNote(other.slug, g)).toBeNull();
  });
  test("with nothing in flight no copy is marked", () => {
    const g = mod.projectCopies([pc, mac]);
    expect(g[0].copies.some((c: { holdsWork: boolean }) => c.holdsWork)).toBe(
      false,
    );
    expect(mod.copyNote(pc.slug, g).text).toBe("also on Mac");
  });
  test("a project with no remote is matched by name", () => {
    const a = { ...pc, remote: undefined };
    const b = { ...mac, remote: "" };
    expect(mod.projectCopies([a, b])).toHaveLength(1);
  });
  test("inFlightCount counts Tasks being worked", () => {
    expect(
      mod.inFlightCount([
        { level: "task", status: "doing" },
        { level: "task", status: "todo" },
        { level: "sprint", status: "doing" },
      ]),
    ).toBe(1);
  });
});

describe("stray clones on the screens (P1.SS2.SH1.T9)", () => {
  const pcWithStray = {
    ...pc,
    path: "W:/Code/Github/FleetCommand",
    strays: ["W:/Code/Github/firstmate/projects/FleetCommand"],
  };
  const colors = { WARN: "#warn", BAD: "#bad", OK: "#ok" };

  test("straySummary names the registered copy, every stray clone, and the owner-word rule", () => {
    expect(mod.straySummary(pc)).toBeNull();
    const s = mod.straySummary(pcWithStray);
    expect(s).not.toBeNull();
    expect(s.count).toBe(1);
    expect(s.registered).toBe("W:/Code/Github/FleetCommand");
    expect(s.strays).toEqual([
      "W:/Code/Github/firstmate/projects/FleetCommand",
    ]);
    expect(s.badge).toBe("1 stray clone");
    expect(s.tip).toContain("Registered: W:/Code/Github/FleetCommand");
    expect(s.tip).toContain("W:/Code/Github/firstmate/projects/FleetCommand");
    expect(s.notice).toContain("needs your word");
  });

  test("projectsWithStrays skips loose projects and returns spacedocks with strays", () => {
    const loose = {
      slug: "loose:a",
      name: "a",
      loose: true,
      strays: ["/tmp/x"],
    };
    const list = mod.projectsWithStrays([pcWithStray, mac, other, loose]);
    expect(list).toHaveLength(1);
    expect(list[0].slug).toBe(pcWithStray.slug);
    expect(list[0].strays).toEqual(pcWithStray.strays);
  });

  test("sidebarProjectRight flags stray clones even alongside multi-machine copy notes, working agents, or waiting items", () => {
    const groups = mod.projectCopies([pcWithStray, mac], {
      [pcWithStray.slug]: 2,
    });
    const copy = mod.copyNote(pcWithStray.slug, groups);
    const r = mod.sidebarProjectRight(pcWithStray, copy, {
      working: 1,
      colors,
    });
    expect(r.dot).toBe(colors.WARN);
    expect(r.text).toContain("1 stray clone");
    expect(r.text).toContain("has the work");
    expect(r.tip).toContain("Registered: W:/Code/Github/FleetCommand");
    expect(r.tip).toContain("W:/Code/Github/firstmate/projects/FleetCommand");

    // Even when items are waiting (badge shown), the warning dot and tooltip keep the stray info.
    const rNeed = mod.sidebarProjectRight(pcWithStray, copy, {
      needN: 3,
      colors,
    });
    expect(rNeed.badge).toBe(3);
    expect(rNeed.dot).toBe(colors.WARN);
    expect(rNeed.tip).toContain(
      "W:/Code/Github/firstmate/projects/FleetCommand",
    );
  });

  test("sidebar, workspace (Overview and Settings), dashboard, and topology wire stray clone warnings with no auto-delete", () => {
    expect(src("sidebar.js")).toContain("sidebarProjectRight(");
    const ws = src("workspace.js");
    expect(ws).toContain("straysCard(t, p)");
    expect(ws).toContain('card(t, "mp-strays")');
    expect(ws).toContain('"registered"');
    expect(ws).toContain('"stray"');
    const dash = src("dashboard.js");
    expect(dash).toContain("projectsWithStrays(S.projects)");
    expect(dash).toContain('panel(t, "mp-dk-strays")');
    const topo = src("topologyview.js");
    expect(topo).toContain("arr(d.strays)");
  });
});
