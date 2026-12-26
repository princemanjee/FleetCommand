// Task P4.SS1.SH1.T13: the owner, 11 Dec 2026, on the PC: "dashboard is not showing". Reproduced on the ROG, where
// the Dashboard showed Herdr's "This view could not be re-rendered; showing the last version that worked ...
// interrupted": Herdr stops a view's draw after about 50 ms of script time (task P4.SS1.SH1.T10). Timed inside
// the ROG's window, a Dashboard draw took 27-52 ms. The Needs you tile's decisionsWaiting() rebuilt every decision
// group on every draw (9-12 ms; filterByFleet's new array also made taskSets' cache miss), and series() worked
// the 30-day charts out from every task and event inside the first draw after each load (31-34 ms). A draw cut
// off there never kept its series, so on the PC's bigger plans each later draw started it again and the page
// never drew. Here the Dashboard is drawn by the center view from the screen check's fixed fleet, and the work
// each draw does is counted: the page shows its own parts, a redraw builds nothing, and the series after a load
// is worked out apart from the draw, which shows the last one meanwhile.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

setDefaultTimeout(120_000);

// biome-ignore lint/suspicious/noExplicitAny: JSON from the child program
type Any = any;
async function run(): Promise<Any> {
  const p = Bun.spawn(
    [process.execPath, join(import.meta.dir, "dashboard-draws-child.ts")],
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

// The Dashboard's own parts: its tiles, its list of what needs the owner, its charts and its board.
const OWN = [
  "Agents working",
  "Needs you",
  "Open tasks",
  "Tokens today",
  "Activity",
  "Tokens per day",
  "Tasks throughput",
];
const shows = (d: Any) => {
  const text = d.text.join("\n");
  return OWN.filter((w) => text.includes(w));
};

describe("the Dashboard page draws its own content (P4.SS1.SH1.T13)", () => {
  let r: Any;
  test("drawn by the center view, it shows its tiles, its list and its charts", async () => {
    r = await run();
    expect(shows(r.arrived)).toEqual(OWN);
    expect(r.arrived.ids).toEqual(
      expect.arrayContaining(["mp-dk", "mp-dk-main", "mp-dk-side"]),
    );
    // The fixed fleet's own numbers: Lantern and Orchard, their blocked and review tasks.
    expect(r.arrived.text.join("\n")).toMatch(/Lantern|Orchard/);
  });

  test("a redraw with nothing new builds no decision groups and no charts", () => {
    for (const d of r.redraws) {
      expect(d.builds).toBe(0);
      expect(d.series).toBe(0);
      expect(shows(d)).toEqual(OWN);
    }
  });

  test("after a load the draw shows the last charts; they are worked out apart from it", () => {
    // The draw right after the read: no series of its own, and still the whole page (not a skeleton).
    expect(r.afterLoad.series).toBe(0);
    expect(r.afterLoad.builds).toBe(0);
    expect(shows(r.afterLoad)).toEqual(OWN);
    // The work it left for later made the new series, and the draw after that showed it without working it out.
    expect(r.ranApart).toBe(1);
    expect(r.next.series).toBe(0);
    expect(shows(r.next)).toEqual(OWN);
  });

  test("a short draw has one half of the page, a click shows the other, and a full draw has it all", () => {
    const [top, lower] = [shows(r.top), shows(r.lower)];
    expect(top).toEqual(expect.arrayContaining(["Needs you", "Activity"]));
    expect(top).not.toContain("Tokens per day");
    expect(r.top.ids).toContain("mp-dk-main");
    expect(lower).toContain("Tokens per day");
    expect(r.lower.ids).toContain("mp-dk-side");
    expect(r.lower.ids).not.toContain("mp-dk-main");
    expect(shows(r.whole)).toEqual(OWN);
    expect(r.whole.ids).not.toContain("mp-dk-half");
  });
});
