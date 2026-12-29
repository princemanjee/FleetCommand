// P30.SS2.SH3.T5: the agent strip's names and a Templates row are whole, and Activity says what it could not read in plain words.
import { afterEach, describe, expect, it } from "bun:test";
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
const opsOf = (drawn: [string, Node][], want: (s: string) => boolean) => {
  const found = drawn.find(([s]) => want(s));
  expect(found).toBeDefined();
  return found?.[1].ops.map(([name]) => name) ?? [];
};

describe("the agent strip", () => {
  it("draws the lines of an agent's name whole, on one line each", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const chat = await import("../mods/fleet-view/chat.js");
    const drawn = draw(() => chat.labelLines(t, false, ["P1.2.1", "T1"], "x"));
    for (const line of ["P1.2.1", "T1"]) {
      const ops = opsOf(drawn, (s) => s === line);
      expect(ops).not.toContain("truncate");
      expect(ops).not.toContain("max_w");
      expect(ops).toContain("whitespace_nowrap");
    }
  });
});

describe("Agents, Templates", () => {
  const S = () => (globalThis as Any).__fvTemplates;
  let was: Any;
  afterEach(() => Object.assign(S(), was));

  it("a row's rank, program, model and effort wrap and are whole", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const view = await import("../mods/fleet-view/templatesview.js");
    was = { ...S() };
    const slug = view.templatesProject() ?? "sample";
    Object.assign(S(), {
      first: slug,
      slug,
      listAt: Date.now(),
      listErr: "",
      draft: null,
      sel: null,
      rows: [
        {
          slug: "planner",
          rank: "commander",
          class: "claude-code",
          model: "opus",
          effort: "high",
          source: "built-in",
          ok: true,
        },
      ],
    });
    const drawn = draw(() => view.templatesView({}, t, { spawn() {} }));
    const ops = opsOf(
      drawn,
      (s) => s === "commander · claude-code · opus · high",
    );
    expect(ops).toContain("whitespace_normal");
    expect(ops).not.toContain("truncate");
  });
});

describe("an agent's tokens, when the session logs could not be read", () => {
  let was: Any;
  afterEach(() => {
    (globalThis as Any).__fvActivity.err = was;
  });

  it("says why in plain words", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const ws = await import("../mods/fleet-view/workspace.js");
    const state = (globalThis as Any).__fvActivity;
    was = state.err;
    const err = "`/x/activity-resp.txt` is outside every granted read root";
    state.err = err;
    expect(ws.logsWhy()).toBe(
      "FleetView is not allowed to open the folder it is kept in",
    );
  });
});

describe("Activity, when it could not be read", () => {
  let was: Any;
  afterEach(() => {
    (globalThis as Any).__fvActivity.err = was;
  });

  const said = async (err: string) => {
    // @ts-expect-error plain JS module of the FleetView mod
    const page = await import("../mods/fleet-view/projectactivity.js");
    const state = (globalThis as Any).__fvActivity;
    was = state.err;
    state.err = err;
    const p = { slug: "t5-none", name: "t5-none", agents: [] };
    const drawn = draw(() =>
      page.activitySection({ eventsOf: p.slug, events: [] }, t, p),
    );
    const line = drawn.find(([s]) => s.startsWith("Could not read"));
    expect(line).toBeDefined();
    const ops = line?.[1].ops.map(([name]) => name);
    expect(ops).toContain("whitespace_normal");
    expect(ops).not.toContain("truncate");
    expect(drawn.map(([s]) => s).join(" ")).not.toContain(err);
    return line?.[0];
  };

  it("says in plain words that a folder may not be opened", async () => {
    expect(
      await said("`/x/activity-resp.txt` is outside every granted read root"),
    ).toBe(
      "Could not read the agents' activity: FleetView is not allowed to open the folder it is kept in.",
    );
  });

  it("says it for the other failures too", async () => {
    expect(await said("parse: Unexpected token")).toBe(
      "Could not read the agents' activity: a session log holds something that cannot be read.",
    );
    expect(await said("save: EACCES")).toBe(
      "Could not read the agents' activity: what was read could not be saved.",
    );
    expect(await said("helper: exit 1")).toBe(
      "Could not read the agents' activity: fleetctl could not read this computer's session logs.",
    );
    expect(await said("boom")).toBe(
      "Could not read the agents' activity: reading this computer's session logs failed.",
    );
  });
});
