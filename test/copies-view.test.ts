// Plan task P9.SS1.SH2.T6: a project on two machines shows as one project, the machine named on
// each copy and the copy with the in-flight Tasks marked.
import { describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const mod = await import(
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", "copies.js"))
    .href
);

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
