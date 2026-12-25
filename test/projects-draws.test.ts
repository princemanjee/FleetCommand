// Task P4.SS1.SH1.T16: the Projects page, drawn by the center view from the screen check's fixed fleet (the PC's
// Lantern and the Mac's Orchard, each with blocked, review and in-progress Tasks and an open decision). Herdr stops a
// view's draw after about 50 ms (tasks P4.SS1.SH1.T10 and T13): the summaries are worked out after each read, apart
// from the draw, and a draw only lays them out.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

setDefaultTimeout(120_000);

// biome-ignore lint/suspicious/noExplicitAny: JSON from the child program
type Any = any;
async function run(): Promise<Any> {
  const p = Bun.spawn(
    [process.execPath, join(import.meta.dir, "projects-draws-child.ts")],
    {
      stdout: "pipe",
      stderr: "pipe",
      cwd: join(import.meta.dir, ".."),
    },
  );
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  expect(code, err).toBe(0);
  return JSON.parse(out);
}

describe("the Projects page draws (P4.SS1.SH1.T16)", () => {
  let r: Any;
  test("one card per project on each machine, what waits on the Fleet Admiral named and leading", async () => {
    r = await run();
    const text = r.arrived.text.join("\n");
    expect(r.arrived.ids).toEqual(
      expect.arrayContaining(["mp-pj", "mp-pj-counts", "mp-pj-list"]),
    );
    expect(text).toContain("Lantern");
    expect(text).toContain("Orchard");
    expect(text).toContain("on b60-mac");
    // Each has an open decision, which waits on the Fleet Admiral, and a finished Task with no proof, which does not.
    expect(text).toContain("Waiting on you");
    expect(text).toContain("P9.D1?");
    expect(text).toContain("With the First Mate: no proof on record");
    expect(text).not.toContain("ready for your sign-off");
    // The progress as a number, and the Ship in hand.
    expect(text).toMatch(/0 of 4 done · 0%/);
    expect(text).toContain("Release P1.SS1.SH1");
    // The deferred decision does not wait on the Fleet Admiral.
    expect(text).not.toContain("P9.D19?");
    expect(r.header).toBe("2 projects: 2 waiting on you");
    // Every Sector's reports were read with fleetctl status.
    expect(r.statusCalls.length).toBeGreaterThanOrEqual(2);
  });

  test("a redraw works nothing out and stays well inside Herdr's 50 ms", () => {
    for (const d of r.redraws) {
      expect(d.computes).toBe(0);
      expect(d.text).toEqual(r.arrived.text);
    }
    // The same draw five times: the shortest is the draw's own cost, the rest is a busy machine's (test/least-time.ts).
    expect(Math.min(...r.redraws.map((d: Any) => d.ms))).toBeLessThan(50);
  });
});
