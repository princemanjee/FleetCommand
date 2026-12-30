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

describe("Limits", () => {
  const page = async (state: Any) => {
    // @ts-expect-error plain JS module of the FleetView mod
    const v = await import("../mods/fleet-view/limitsview.js");
    return having(
      (globalThis as Any).__fvLimits,
      { busy: true, at: Date.now(), err: "", planErr: "", ...state },
      () => said(() => v.limitsView({}, t, { spawn() {}, timer: {} })),
    );
  };
  const none = async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const M = await import("../mods/fleet-view/limitsmodel.js");
    return M.showOf({});
  };

  it("before its read says neither 'no override' nor 'no caps'", async () => {
    const text = await page({ show: null });
    expect(text).not.toContain("No override is active.");
    expect(text).not.toContain("The charter sets no caps.");
  });

  it("after a failed read says they are not known", async () => {
    expect(await page({ show: null, err: "no answer" })).toContain(
      "Could not read the agent limits: no answer",
    );
    const kept = await page({ show: await none(), err: "no answer" });
    expect(kept).not.toContain("No override is active.");
    expect(kept).not.toContain("The charter sets no caps.");
    expect(kept).toContain("could not be read again: no answer");
  });

  it("after a good empty read says there is none", async () => {
    const text = await page({ show: await none() });
    expect(text).toContain("No override is active.");
    expect(text).toContain("The charter sets no caps.");
  });
});

describe("Projects", () => {
  const counts = {
    total: 0,
    admiral: 0,
    asks: 0,
    working: 0,
    waiting: 0,
    idle: 0,
    unread: 0,
  };
  const page = async (state: Any) => {
    // @ts-expect-error plain JS module of the FleetView mod
    const v = await import("../mods/fleet-view/projectsview.js");
    return having(
      (globalThis as Any).__fvProjectsPage,
      { at: Date.now(), busy: Date.now(), errors: [], counts, ...state },
      () => ({
        text: said(() =>
          v.projectsView({}, t, { spawn() {}, timer: { after() {} } }),
        ),
        header: v.projectsHeader(),
      }),
    );
  };

  it("before its read counts nothing and says no 'none'", async () => {
    const before = await page({ rows: null, counts: null });
    expect(before.text).not.toContain("No projects");
    expect(before.header).not.toBe("No projects");
  });

  it("after a failed read gives no nought and no 'none'", async () => {
    const failed = await page({ rows: [], errors: ["The Mac did not answer"] });
    expect(failed.text).not.toContain("No projects registered");
    expect(failed.text.split(" | ")).not.toContain("0");
    expect(failed.text).toContain("is not known");
    expect(failed.header).not.toBe("No projects");
  });

  it("after a good empty read says there is none", async () => {
    const good = await page({ rows: [] });
    expect(good.text).toContain("No projects registered");
    expect(good.header).toBe("No projects");
  });
});

describe("Pull requests", () => {
  const p = { slug: "t5-prs", name: "t5-prs" };
  const page = async (answer: Any) => {
    // @ts-expect-error plain JS module of the FleetView mod
    const v = await import("../mods/fleet-view/prs.js");
    v.loadPrs({ spawn() {} }, p);
    if (answer) v.takePrs(v.prPanelState(p.slug), answer);
    return said(() => v.prList(t, p));
  };

  it("before its read says it is reading", async () => {
    expect(await page(null)).toBe("Loading pull requests…");
  });

  it("after a failed read never says there is none", async () => {
    for (const err of ["no answer", "", undefined]) {
      const text = await page({ ok: false, err });
      expect(text).not.toContain("No open pull requests.");
      expect(text).not.toBe("");
    }
  });

  it("after a good empty read says there is none", async () => {
    expect(await page({ ok: true, json: [] })).toBe("No open pull requests.");
  });
});

describe("Decisions", () => {
  const prompt = {
    fleet: "local",
    project: "t5-shop",
    items: [
      {
        key: "k1",
        kind: "permission",
        title: "May I?",
        options: [],
        details: [],
      },
    ],
  };
  const page = async (state: Any) => {
    // @ts-expect-error plain JS module of the FleetView mod
    const v = await import("../mods/fleet-view/decisions.js");
    return having(
      (globalThis as Any).__fvDec3,
      {
        busy: Date.now(),
        projects: [],
        filter: null,
        sel: "all",
        tab: "decisions",
        sugAt: Date.now(),
        ...state,
      },
      () =>
        said(() =>
          v.decisionsView(
            { projects: [] },
            t,
            { spawn() {}, timer: { after() {} }, notify() {} },
            () => {},
          ),
        ),
    );
  };

  it("before its read says neither 'none' nor 0", async () => {
    const text = await page({ at: 0, raw: [], error: null });
    expect(text).not.toContain("Nothing waits on you");
    expect(text).not.toContain("| 0 |");
  });

  it("after a failed read says it is not known", async () => {
    const text = await page({ at: Date.now(), raw: [], error: "no answer" });
    expect(text).toContain("is not known");
    expect(text).not.toContain("Nothing waits on you");
    const kept = await page({
      at: Date.now(),
      raw: [prompt],
      error: "no answer",
    });
    expect(kept).not.toContain("No decision waits on you");
    expect(kept.split(" | ")).not.toContain("0");
    expect(kept.split(" | ")).toContain("–");
  });

  it("after a good empty read says nothing waits", async () => {
    const text = await page({ at: Date.now(), raw: [], error: null });
    expect(text).toContain("Nothing waits on you");
  });
});

describe("an agent's Usage card", () => {
  const page = async (state: Any) => {
    // @ts-expect-error plain JS module of the FleetView mod
    const v = await import("../mods/fleet-view/activityview.js");
    return having((globalThis as Any).__fvActivity, state, () =>
      said(() =>
        v.usageCard(t, { slug: "t5-unread" }, { name: "a", app: "codex" }),
      ),
    ).split(" | ");
  };

  it("before its read gives no 0 and no 'none'", async () => {
    const text = await page({ polls: 0, err: null });
    expect(text).not.toContain("0");
    expect(text).not.toContain("No sessions recorded yet.");
    expect(text).toContain("Reading the session logs…");
  });

  it("after a failed read says the usage is not known", async () => {
    const text = await page({ polls: 3, err: "helper: exit 1" });
    expect(text).not.toContain("0");
    expect(text).not.toContain("No sessions recorded yet.");
    expect(text.join(" ")).toContain("the usage is not known");
  });

  it("after a good empty read says there is none", async () => {
    const text = await page({ polls: 3, err: null });
    expect(text).toContain("0");
    expect(text).toContain("No sessions recorded yet.");
  });
});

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
