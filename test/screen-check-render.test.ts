// Task P10.SS1.SH1.T60: `fleetctl screen check` draws the owner's FleetView pages (Decisions, Dashboard, Tasks,
// machine list) with the FleetView code the window runs, from live data, for every fleet choice, and reads back
// their numbers, rows and projects. This test draws this repo's FleetView in a child program (its host gives the
// mod its "herdr" module, which must not replace the other test files' mocks) from a fixed two-fleet fleet, and
// checks what each page showed, that the sidebar badge equals the page's rows, and that nothing was changed.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

setDefaultTimeout(120_000);

// biome-ignore lint/suspicious/noExplicitAny: JSON from the child program
type Any = any;
async function draw(choices = "all,local,b60-mac"): Promise<Any> {
  const p = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "screen-check-render-child.ts"),
      choices,
    ],
    { stdout: "pipe", stderr: "pipe", cwd: join(import.meta.dir, "..") },
  );
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  expect(code, err).toBe(0);
  return JSON.parse(out);
}
const page = (r: Any, name: string, choice: string) =>
  r.pages.find((x: Any) => x.page === name && x.choice === choice);

describe("screen check: the pages drawn by the window's own code", () => {
  test("every page is drawn for every fleet choice, and the numbers are the pages' own", async () => {
    const r = await draw();
    // Task P10.SS1.SH1.T93: every page that shows the whole fleet, not only the first four.
    const pages = [
      "decisions",
      "dashboard",
      "tasks",
      "machines",
      "map",
      "spacedocks",
      "shipslog",
      "topology",
      "bugs",
      "assimilations",
      "spend",
    ];
    expect(r.pages.map((x: Any) => `${x.page}:${x.choice}`)).toEqual(
      ["all", "local", "b60-mac"].flatMap((c) => pages.map((p) => `${p}:${c}`)),
    );
    for (const x of r.pages.filter(
      (x: Any) => !pages.slice(0, 4).includes(x.page),
    ))
      expect(
        x.text.length,
        `${x.page} ${x.choice} drew nothing`,
      ).toBeGreaterThan(0);
    for (const x of r.pages)
      expect(x.problems, `${x.page} ${x.choice}`).toEqual([]);
    // PC: one open hold, two blocked tasks, one in review; Mac: one open hold, one blocked, one in review.
    // Deferred and answered holds and tasks in review never wait.
    const all = page(r, "decisions", "all");
    expect(all.counts).toEqual({
      waiting: 5,
      pageRows: 5,
      header: 5,
      sidebarBadge: 5,
      sidebarTooltip: 5,
    });
    expect(all.rows).toEqual([
      "b60-mac|Orchard|P1.SS1.SH1.T1",
      "b60-mac|Orchard|P8.D1",
      "local|Lantern|P1.SS1.SH1.T1",
      "local|Lantern|P1.SS1.SH1.T2",
      "local|Lantern|P9.D1",
    ]);
    expect(all.projects).toEqual({
      "b60-mac": ["Orchard"],
      local: ["Lantern"],
    });
    expect(all.closed).toEqual(
      expect.arrayContaining(["local|Lantern|P9.D19", "local|Lantern|P9.D18"]),
    );
    // One fleet chosen: the badge, the header and the rows all count that fleet only.
    expect(page(r, "decisions", "local").counts.sidebarBadge).toBe(3);
    expect(page(r, "decisions", "local").counts.pageRows).toBe(3);
    expect(page(r, "decisions", "b60-mac").counts.sidebarBadge).toBe(2);
    expect(page(r, "decisions", "b60-mac").projects).toEqual({
      "b60-mac": ["Orchard"],
    });
    // The Tasks page lists every repo of both fleets with each task's state.
    const tasks = page(r, "tasks", "all");
    expect(tasks.counts.repos).toBe(2);
    expect(tasks.status["local|Lantern|P1.SS1.SH1.T2"]).toBe("blocked");
    expect(tasks.status["b60-mac|Orchard|P1.SS1.SH1.T5"]).toBe("doing");
    // The Dashboard's "needs you" lists the blocked and review tasks of both fleets.
    expect(page(r, "dashboard", "all").counts.needsYou).toBe(5);
    expect(page(r, "dashboard", "all").counts.decisionsTile).toBe(5);
    expect(page(r, "machines", "all").counts.machines).toBeGreaterThanOrEqual(
      1,
    );
  });

  test("the check never changes the fleet: suggestions and every other write are refused, not made", async () => {
    const r = await draw("all");
    expect(r.writes).toEqual([]);
    expect(r.refused.some((c: string) => /hold suggest/.test(c))).toBe(true);
  });
});
