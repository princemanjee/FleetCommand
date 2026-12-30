// Message 0044 of P30.SS2.SH3.T5: with the store away, Spend counts a machine by what it last reported, "as of" then,
// and a Projects card does not say that no Commander is on a Task whose Commander cannot be heard.
import { describe, expect, it } from "bun:test";
import "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const mod = (name: string): Promise<Any> =>
  import(`../mods/fleet-view/${name}`);

describe("Spend with the store away", () => {
  const last = (fleet: string) =>
    fleet === "far"
      ? { spend: { panel: { total: {} } }, spendAt: Date.now() }
      : fleet === "mute"
        ? { spend: { panel: null }, spendAt: null }
        : null;

  it("counts a machine by its last report", async () => {
    const v = await mod("spendview.js");
    const got = v.withKept(["here"], ["far", "mute", "off"], last);
    expect(got.names).toEqual(["here", "far"]);
    expect(got.unread).toEqual(["mute", "off"]);
    expect(got.kept).toEqual(["far"]);
    expect(got.keptAt).toBeGreaterThan(0);
  });

  it("says of when that figure is", async () => {
    const v = await mod("spendview.js");
    const panel = { total: { requests: 2, cost_usd: 3 } };
    const tile = v.spendTile({ panel, kept: ["far"], keptAt: Date.now() });
    expect(tile.sub).toContain("far as of ");
  });
});

describe("A Projects card with the store away", () => {
  const row = {
    admiral: [],
    working: [],
    next: null,
    other: [
      { kind: "unstaffed", id: "A", title: "a", text: "no one" },
      { kind: "unstaffed", id: "B", title: "b", text: "no one" },
    ],
    state: "waiting",
  };

  it("does not say no Commander is on it", async () => {
    const v = await mod("projectsmodel.js");
    const card = v.notKnownNow(
      row,
      new Map([["A", "Its Commander was on it as of 21:24"]]),
    );
    expect(card.other.map((o: Any) => o.text)).toEqual([
      "Its Commander was on it as of 21:24: whether it works now is not known.",
      "In progress. Whether a Commander is on it is not known.",
    ]);
    expect(card.other.every((o: Any) => o.kind === "unheard")).toBe(true);
    expect(card.headline).not.toContain("no Commander");
  });
});
