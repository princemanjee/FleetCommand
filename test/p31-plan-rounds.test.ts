// Task P31.SS1.SH1.T40: the window kept about 3.6 MiB more after each round of opening and leaving a large plan on the
// project's Plan page.
import { describe, expect, test } from "bun:test";

describe("the measuring script", () => {
  const run = (afters: (number | null)[]) =>
    [
      "window 1; trials of 60 s, 10 rounds: plan:10, idle:20",
      "idle               least 31.9 MiB, most 65.4 MiB, at the end 58.0 MiB",
      "(the first trial above is the opening)",
      ...afters.flatMap((n, i) => [
        `round ${i + 1}`,
        "   the plan came in 900 ms",
        "plan               least 58.0 MiB, most 120.0 MiB, at the end 99.0 MiB",
        n === null
          ? "idle               least unknown, most unknown, at the end unknown (no reader)"
          : `idle               least ${n.toFixed(1)} MiB, most ${(n + 30).toFixed(1)} MiB, at the end ${(n + 9).toFixed(1)} MiB`,
      ]),
    ].join("\n");

  test("reads what the window held after each round, and holds round ten against round two", async () => {
    const m = await import("../dev/p31-t40-plan-rounds.ts");
    const climbing = m.roundsIn(run([70, 74, 78, 81, 85, 88, 92, 96, 99, 103]));
    expect(climbing.map((r) => r.held)).toEqual([
      70, 74, 78, 81, 85, 88, 92, 96, 99, 103,
    ]);
    expect(climbing[0]).toEqual({ round: 1, peak: 120, held: 70, end: 79 });
    const j = m.judged(climbing);
    expect(j.over).toBeCloseTo(29);
    expect(j.perRound).toBeCloseTo(29 / 8);
    expect(j).toMatchObject({ known: true, ok: false });
    // What the first visit leaves is not the climb: round two is where the count begins.
    const flat = m.roundsIn(run([60, 74, 75, 73, 76, 75, 77, 74, 78, 78.5]));
    expect(m.judged(flat)).toMatchObject({ known: true, ok: true });
  });

  test("a run with a round missing or not read proves nothing", async () => {
    const m = await import("../dev/p31-t40-plan-rounds.ts");
    for (const text of [
      run([70, 71, 71, 71, 71, 71, 71, 71, 71]),
      run([70, 71, 71, 71, 71, 71, 71, 71, 71, null]),
      "",
    ])
      expect(m.judged(m.roundsIn(text))).toMatchObject({
        known: false,
        ok: false,
      });
  });
});
