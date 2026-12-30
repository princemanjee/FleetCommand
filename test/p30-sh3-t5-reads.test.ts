// Message 0029 of P30.SS2.SH3.T5: what six pages say before their read, after one that failed, and after a good one
// that found nothing. By the rule of mailbox.js a nought or a "none" is said only of what was read.
import { describe, expect, it } from "bun:test";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;

const t: Any = new Proxy({}, { get: () => "#000000" });

function texts(el: Any, out: string[] = []) {
  if (!el?.__ops) return out;
  for (const [name, args] of el.__ops) {
    if (name !== "child" && name !== "children") continue;
    for (const c of (args as Any[]).flat()) {
      if (typeof c === "string") out.push(c);
      else texts(c, out);
    }
  }
  return out;
}
/** Every text `make` draws, in one line. */
const said = (make: () => Any) => {
  mock.setRecordElements(true);
  try {
    return texts(make()).join(" | ");
  } finally {
    mock.setRecordElements(false);
  }
};
/** `run` with these values on the page's kept state, which is put back after. */
function having<T>(state: Any, values: Any, run: () => T) {
  const was = { ...state };
  Object.assign(state, values);
  try {
    return run();
  } finally {
    Object.assign(state, was);
  }
}

describe("Spend", () => {
  const none = { total: { requests: 0, cost_usd: 0 } };
  const empty = { ...none, week: none, month: none };
  const noLogs = { tokens: 0, costUsd: 0, unpriced: [] };
  const tiles = async (st: Any) => {
    // @ts-expect-error plain JS module of the FleetView mod
    const v = await import("../mods/fleet-view/spendview.js");
    return [v.spendTile(st), v.spendWeek(st), v.spendMonth(st)];
  };

  it("before its read gives no figure", async () => {
    for (const tile of await tiles({})) expect(tile.value).toBe("…");
  });

  it("after a failed read gives no nought and no 'no usage'", async () => {
    const failed = { err: "a: no answer", failed: ["a"] };
    for (const st of [
      failed,
      { ...failed, panel: empty },
      { ...failed, logs: noLogs, logsWeek: noLogs, logsMonth: noLogs },
    ])
      for (const tile of await tiles(st)) {
        expect(tile.value).not.toBe("$0");
        expect(tile.sub).not.toContain("No usage");
      }
  });

  it("after a good empty read says nothing was spent", async () => {
    for (const tile of await tiles({ panel: empty }))
      expect(tile.value).toBe("$0");
  });

  it("says in its cards that spend is not known where a read failed", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const v = await import("../mods/fleet-view/spendview.js");
    const S = (globalThis as Any).__fvSpend;
    const panel = { ...empty, by: { ship: [] }, ships: [], tasks: [] };
    const page = (err: string | null) =>
      having(S, { panel, err, at: Date.now(), loading: Date.now() }, () =>
        said(() => v.spendView({}, t, { spawn() {} })),
      );
    const failed = page("a: no answer");
    expect(failed).not.toContain("No requests recorded today.");
    expect(failed).not.toContain("No token records today.");
    expect(failed).toContain("is not known");
    expect(failed).not.toContain("No spend yet today");
    expect(failed).not.toContain("0 requests through");
    expect(failed).not.toContain("No Ship has launched yet.");
    const good = page(null);
    expect(good).toContain("No Ship has launched yet.");
    expect(good).toContain("No requests recorded today.");
    expect(good).toContain("No token records today.");
  });
});
