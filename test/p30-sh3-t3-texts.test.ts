// P30.SS2.SH3.T3: no text is cut off on a page. A long text wraps and its box grows with it.
import { beforeAll, describe, expect, it } from "bun:test";
import * as mock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;

const t: Any = new Proxy({}, { get: () => "#000000" });

type Node = { ops: [string, unknown[]][] };
/** Every text drawn, with the element that holds it. */
function texts(el: Any, out: [string, Node][] = []) {
  if (!el?.__ops) return out;
  for (const [name, args] of el.__ops) {
    if (name !== "child" && name !== "children") continue;
    for (const c of (args as Any[]).flat()) {
      if (typeof c === "string") out.push([c, { ops: el.__ops }]);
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
const whole = (drawn: [string, Node][], text: string) => {
  const found = drawn.filter(([s]) => s === text);
  expect(found.length).toBeGreaterThan(0);
  for (const [, n] of found)
    expect(n.ops.map(([name]) => name)).not.toContain("truncate");
};

describe("the project pages cut no words", () => {
  it("an agent's current task is whole", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const agents = await import("../mods/fleet-view/agentsview.js");
    const text =
      "#P1.SS2.SH1.T2 Write the install notes for Linux · In Progress";
    whole(
      draw(() => agents.taskText(t, {}, text)),
      text,
    );
  });

  it("a plan row's title wraps, stays in its row and is read whole when pointed at", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const plan = await import("../mods/fleet-view/planeditview.js");
    const title = "Fix bug B1: The cart total ignores the delivery cost";
    const drawn = draw(() => plan.rowTitle("x", title));
    whole(drawn, title);
    const ops = drawn[0]?.[1].ops.map(([op]) => op);
    expect(ops).toContain("tooltip");
    expect(ops).toContain("overflow_hidden");
  });
});

describe("the Machines tab and the Ship's Log cut no words", () => {
  it("a machine's line and the reply's address are whole", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const ws = await import("../mods/fleet-view/workspace.js");
    // @ts-expect-error plain JS module of the FleetView mod
    const log = await import("../mods/fleet-view/shipslog.js");
    const sub = "this machine · you are here · sample-shop lives here · macOS";
    whole(
      draw(() => ws.machineSub(t, sub)),
      sub,
    );
    const to = "→ p1.ss2.sh1.t2 · sample-shop · This fleet";
    whole(
      draw(() => log.replyTo(t, to)),
      to,
    );
  });
});

describe("the Spend page cuts no words", () => {
  it("a source's name, days and method are whole", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const spend = await import("../mods/fleet-view/spendview.js");
    const label = "Claude Code session logs (This fleet)";
    const drawn = draw(() =>
      spend.historyRow(
        t,
        { label, method: "session-logs", counted: true, cost_usd: 15.68 },
        0,
      ),
    );
    whole(drawn, label);
    whole(drawn, "session-log tokens");
    whole(drawn, "undated");
  });
});

describe("the Dashboard cuts no words", () => {
  let dash: Any;
  beforeAll(async () => {
    mock.resetSharedStore();
    // @ts-expect-error plain JS module of the FleetView mod
    dash = await import("../mods/fleet-view/dashboard.js");
  });

  it("a tile's lines are whole", () => {
    const label = "Agents working in every project of the fleet";
    const sub = "of 5 running · 1 waiting for orders · 1 asks a question";
    const drawn = draw(() =>
      dash.statTile(t, "x", { label, value: 3, sub, values: [] }),
    );
    whole(drawn, label);
    whole(drawn, sub);
  });

  it("a machine's row keeps its name beside a long state", () => {
    const state = "Not connected · its tunnel has been down since this morning";
    const drawn = draw(() =>
      dash.machineLine(
        t,
        { m: { name: "prince-rog", unheard: true }, on: false },
        0,
        state,
      ),
    );
    whole(drawn, "prince-rog");
    const name = drawn.find(([s]) => s === "prince-rog")?.[1];
    // It never gives up its room to the state: the state wraps instead.
    expect(name?.ops.map(([op]) => op)).toContain("flex_none");
  });

  it("a card of the board shows its whole title, on as many lines as it takes", () => {
    const title =
      "Grill, spec and tickets: Show the delivery date on the order page";
    const drawn = draw(() =>
      dash.boardCard(t, {
        x: { id: "P1.SS1.SH1.T1", title, status: "todo", priority: "normal" },
        p: { slug: "local:sample-shop", name: "sample-shop", agents: [] },
      }),
    );
    whole(drawn, title);
    const ops = drawn.find(([s]) => s === title)?.[1].ops.map(([op]) => op);
    expect(ops).toContain("whitespace_normal");
  });

  it("a row's agent name, project and line are whole", () => {
    const text = "The staging certificate ends on Friday. May I renew it?";
    const drawn = draw(() =>
      dash.row(
        t,
        {
          key: "k",
          name: "Decision",
          p: { slug: "local:sample-shop", name: "sample-shop", agents: [] },
          text,
          ts: 0,
          act: ["Open", () => {}],
        },
        0,
      ),
    );
    whole(drawn, "Decision");
    whole(drawn, "· sample-shop");
    whole(drawn, text);
  });
});
