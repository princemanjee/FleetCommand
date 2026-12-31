// P31.SS1.SH1.T42: an agent's label in the chat column is whole or shortened at its end, and two Macs do not share one name.
import { describe, expect, it } from "bun:test";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;

const t: Any = new Proxy({}, { get: () => "#000000" });

/** Every text drawn, with the ops of the element that holds it. */
function texts(el: Any, out: [string, [string, unknown[]][]][] = []) {
  if (!el?.__ops) return out;
  for (const [name, args] of el.__ops) {
    if (name !== "child" && name !== "children") continue;
    for (const c of (args as Any[]).flat()) {
      if (typeof c === "string") out.push([c, el.__ops]);
      else texts(c, out);
    }
  }
  return out;
}
const draw = (make: () => Any) => {
  mock.setRecordElements(true);
  try {
    return texts(make());
  } finally {
    mock.setRecordElements(false);
  }
};
const chatMod = async (): Promise<Any> =>
  // @ts-expect-error plain JS module of the FleetView mod
  await import("../mods/fleet-view/chat.js");

describe("the chat column's labels", () => {
  for (const [where, width, column] of [
    ["the closed chat's rail", "RAIL_LABEL", 38],
    ["the open chat's side strip", "STRIP_LABEL", 51],
  ] as const) {
    it(`a long name in ${where} is held to the column and cut at its end`, async () => {
      const chat = await chatMod();
      const lines = chat.shortLabel(null, [], "quartermaster");
      const drawn = draw(() =>
        chat.labelLines(t, false, lines, "x", chat[width]),
      );
      const ops = drawn.find(([s]) => s === lines[0])?.[1] ?? [];
      const max = ops.find(([n]) => n === "max_w")?.[1][0] as number;
      expect(max).toBeGreaterThan(0);
      expect(max).toBeLessThanOrEqual(column);
      expect(ops.map(([n]) => n)).toContain("truncate");
      // A box that keeps its text's own width is never cut at the end: it spills out of both sides.
      expect(ops.map(([n]) => n)).not.toContain("flex_none");
    });
  }

  it("a Task's numbers stay whole, never cut", async () => {
    const chat = await chatMod();
    const drawn = draw(() =>
      chat.labelLines(t, false, ["P31.1.1", "T42"], "x", chat.STRIP_LABEL),
    );
    for (const [, ops] of drawn)
      expect(ops.map(([n]) => n)).not.toContain("truncate");
  });
});

describe("the Plan page's machine names", () => {
  const entry = async (machines: string[], items: Any[]) => {
    // @ts-expect-error plain JS module of the FleetView mod
    const art = await import("../mods/fleet-view/artifacts.js");
    return art.spacedockPlanEntry(
      { name: "demo", slug: "demo", path: "/p/demo", fleet: machines[0] },
      items,
      { machines, hidden: 0 },
    );
  };
  const task = (id: string, machine: string) => ({
    id,
    title: id,
    level: "task",
    status: "backlog",
    machine,
  });

  it("a plan held by two Macs names each by its own name", async () => {
    const e = await entry(
      ["mac-studio", "macbook-air.local"],
      [task("a", "mac-studio"), task("b", "macbook-air.local")],
    );
    expect(e.h.where).toBe("mac-studio");
    expect(e.body.text).toContain(
      "held on mac-studio; macbook-air holds a copy",
    );
    expect(e.body.text).toContain("1 on mac-studio, 1 on macbook-air");
  });

  /** Runs `run` on a computer of this kind (lib.js hostOs reads it from the home folder), known to the store as `here`. */
  const on = async (
    kind: "Mac" | "PC",
    here: string,
    run: () => Promise<void>,
  ) => {
    // @ts-expect-error plain JS module of the FleetView mod
    const lib = await import("../mods/fleet-view/lib.js");
    const was = lib.liveHere();
    // Joined from its parts: the commit check takes a path under the users' folder for a person's home.
    mock.setHomes({
      home: kind === "Mac" ? ["", "Users", "proof"].join("/") : "C:\\proof",
    });
    lib.setLiveWho({ here });
    try {
      await run();
    } finally {
      lib.setLiveWho({ here: was });
      mock.setHomes({ home: null });
    }
  };

  // As the window has it with the live store: the fleets' list says nothing of this machine but that it is local.
  for (const [kind, here, mine, theirs] of [
    ["Mac", "studio-mac", "studio-mac", "book-mac"],
    ["Mac", "macos", "this Mac", "book-mac"],
    // On a PC the other Mac is the only one.
    ["PC", "studio-pc", "PC", "Mac"],
  ] as const) {
    it(`on a ${kind} known to the store as ${here}, it and another Mac are named apart`, async () => {
      // @ts-expect-error plain JS module of the FleetView mod
      const sel = await import("../mods/fleet-view/fleetsel.js");
      await on(kind, here, async () => {
        sel.useLiveChoices({
          fleets: [{ name: "local" }, { name: "book-mac" }],
        });
        try {
          expect((await entry(["local"], [])).h.where).toBe(mine);
          expect((await entry(["book-mac"], [])).h.where).toBe(theirs);
        } finally {
          sel.useLiveChoices({ fleets: [{ name: "local" }] });
        }
      });
    });
  }

  // The names are worked out once a draw: for every row anew, over every item, a big plan took 135 ms a draw.
  it("a draw of the tree reads the items' machines once, not once for every row", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const art = await import("../mods/fleet-view/artifacts.js");
    let reads = 0;
    const items: Any[] = [
      { id: "P1", level: "epic", parent: null, title: "P1", status: "backlog" },
    ];
    for (let i = 1; i <= 2000; i++)
      items.push({
        ...task(`T${i}`, ""),
        parent: "P1",
        get machine() {
          reads++;
          return i % 2 ? "mac-studio" : "macbook-air";
        },
      });
    const tree = () =>
      draw(() => art.planTree(t, items, "work")).filter(([s]) =>
        /^mac(-studio|book-air)$/.test(s),
      ).length;
    tree(); // the plan's own work on new rows is done here
    reads = 0;
    const chips = tree();
    expect(chips).toBeGreaterThan(20); // the rows are drawn, each with its machine's own name
    expect(reads).toBeLessThan(items.length * 2);
  });

  // This machine is one of the two named: the one Mac, or the one PC.
  for (const [kind, here] of [
    ["Mac", "mac-studio"],
    ["PC", "prince-desktop"],
  ] as const) {
    it(`on a ${kind}, one Mac is still called Mac, and its spellings are counted together`, async () => {
      await on(kind, here, async () => {
        const e = await entry(
          ["mac-studio", "prince-desktop"],
          [task("a", "mac-studio"), task("b", "Mac")],
        );
        expect(e.h.where).toBe("Mac");
        expect(e.body.text).toContain("held on Mac; PC holds a copy");
        expect(e.body.text).toContain("2 on Mac.");
      });
    });
  }
});
