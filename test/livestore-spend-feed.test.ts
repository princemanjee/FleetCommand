// Task P26.SS4.SH1.T3 (decision D1, answered by the First Mate): the dollars, shields and gateway split the Spend page draws
// go into the store's spend keys: the watcher puts what `spend panel`, `spend --period history` and `usage` print on this
// machine, so the page reads them from memory.
import { describe, expect, test } from "bun:test";
import { spendReadChanges } from "../src/livestore-keys.ts";
import { readSpendValues, spendSince } from "../src/livestore-spend.ts";

const ok = (o: unknown) => ({ code: 0, stdout: JSON.stringify(o), stderr: "" });

describe("readSpendValues", () => {
  test("runs the three reads and keeps each answer or its error", async () => {
    const calls: string[] = [];
    const out = await readSpendValues(async (args) => {
      calls.push(args.join(" "));
      if (args[0] === "usage")
        return { code: 1, stdout: "", stderr: "usage: boom" };
      if (args[1] === "panel")
        return ok({ day: "2026-12-21", total: { cost_usd: 1.5 } });
      return ok({ days: [] });
    }, new Date("2026-12-21T10:00:00"));
    expect(calls).toEqual([
      "spend panel --json",
      "spend --period history --json",
      `usage --since ${spendSince(new Date("2026-12-21T10:00:00"))} --json`,
      "waste --json",
    ]);
    expect(out.waste).toEqual({ ok: true, json: { days: [] } });
    expect(out.panel).toEqual({
      ok: true,
      json: { day: "2026-12-21", total: { cost_usd: 1.5 } },
    });
    expect(out.history.ok).toBe(true);
    expect(out.usage).toEqual({ ok: false, err: "usage: boom" });
  });
  test("a panel the service could not give keeps the words fleetctl printed", async () => {
    const out = await readSpendValues(
      async () => ({
        code: 1,
        stdout: JSON.stringify({ status: "down", message: "x" }),
        stderr: "fleetctl spend panel: StarFleet Command is not reachable",
      }),
      new Date("2026-12-21T10:00:00"),
    );
    expect(out.panel).toEqual({
      ok: false,
      err: "fleetctl spend panel: StarFleet Command is not reachable",
    });
  });
  test("since is the earlier of the week's and the month's first local day", () => {
    expect(spendSince(new Date("2026-12-21T10:00:00"))).toBe("2026-12-01");
    expect(spendSince(new Date("2026-12-03T10:00:00"))).toBe("2026-11-27");
  });
});

describe("spendReadChanges", () => {
  test("one key per read on the machine, put only when it changed", () => {
    const v = { ok: true, json: { day: "2026-12-21" } };
    const first = spendReadChanges("mac", "panel", v, () => undefined);
    expect(first).toEqual([
      { bucket: "spend", key: "mac._.panel", op: "put", value: v },
    ]);
    expect(spendReadChanges("mac", "panel", v, () => v)).toEqual([]);
  });
});
