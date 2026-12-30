// Message 0029 of P30.SS2.SH3.T5: what six pages say before their read, after one that failed, and after a good one
// that found nothing. By the rule of mailbox.js a nought or a "none" is said only of what was read.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as mock from "./herdr-mod-mock.ts";

// What a test leaves in the mod is put back after it: left behind, it reached the next file of the same process.
let restore = () => {};
beforeEach(() => {
  restore = mock.keepModState();
});
afterEach(() => restore());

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

// Message 0030: the last pages that drew a nought or a "none" of what was not read.
const cx: Any = {
  spawn() {},
  notify() {},
  timer: { after() {} },
  focus_handle: () => ({}),
};
/** With the live store still on its way: nothing shared is read. */
const unread = <T>(run: () => T) => {
  const g = globalThis as Any;
  const was = g.__fvLive.pending;
  g.__fvLive.pending = true;
  try {
    return run();
  } finally {
    g.__fvLive.pending = was;
  }
};
const mod = (name: string): Promise<Any> =>
  import(`../mods/fleet-view/${name}`);

describe("Ship's Log", () => {
  const page = async (state: Any) => {
    const v = await mod("shipslog.js");
    const fleet = (await mod("fleetsel.js")).selectedFleet();
    const S = v.shipslogState();
    return having(
      S,
      {
        at: Date.now(),
        loadedFleet: fleet,
        loading: Date.now(),
        errors: [],
        failed: null,
        projectsFailed: false,
        readWhole: true,
        ...state,
      },
      () => said(() => v.shipslogView({}, t, cx)),
    );
  };

  it("before its read draws no count and no 'none'", async () => {
    const text = await page({ at: 0 });
    expect(text).not.toContain("0 lines");
    expect(text).not.toContain("Nobody has spoken here yet.");
  });

  it("after a failed read says it is not known", async () => {
    const text = await page({ sd: { name: "x" }, errors: ["local: no"] });
    expect(text).not.toContain("0 lines");
    expect(text).not.toContain("Nobody has spoken here yet.");
    expect(text).toContain("What was said is not known");
  });

  it("after a failed read of the projects says not 'no spacedock'", async () => {
    const text = await page({ sd: null, projectsFailed: true });
    expect(text).not.toContain("No spacedock to read a log from.");
    expect(text).toContain("Which spacedocks there are is not known");
  });

  it("after a good empty read says there is nothing", async () => {
    const text = await page({ sd: { name: "x" } });
    expect(text).toContain("Nobody has spoken here yet.");
    expect(text).toContain("0 lines, newest first");
  });
});

describe("Clipboard", () => {
  const page = async (clips: Any) => {
    const v = await mod("clipboard.js");
    return said(() =>
      v.clipboardView({ clips, contentW: () => 800 }, t, () => {}),
    );
  };

  it("before its read says it is reading", async () => {
    const text = await page(undefined);
    expect(text).not.toContain("Nothing saved yet.");
    expect(text).toContain("Reading the clipboard…");
  });

  it("after a failed read says it could not be read", async () => {
    const v = await mod("clipboard.js");
    mock.setReadTextFileHandler(async () => "{ broken");
    const read = await v.loadClips(true);
    mock.resetReadTextFileHandler();
    const text = await page(read.items);
    expect(text).not.toContain("Nothing saved yet.");
    expect(text).toContain("The clipboard file could not be read.");
  });

  it("after a good empty read says nothing is saved", async () => {
    expect(await page([])).toContain("Nothing saved yet.");
  });

  /** A new snippet saved over a clipboard.json that `read` gives: what was written. */
  const save = async (read: () => Promise<string | null>) => {
    const v = await mod("clipboard.js");
    mock.setReadTextFileHandler(read);
    mock.writeTextFileCalls.length = 0;
    try {
      const ok = await v.changeClips((all: Any[]) => [{ id: "n" }, ...all]);
      return { ok, writes: [...mock.writeTextFileCalls] };
    } finally {
      mock.resetReadTextFileHandler();
    }
  };

  // Herdr's own words for readTextFile (gpui-kit.d.ts): "Reads UTF-8 text (up to 1 MiB), or null if absent."
  it("with no file at all, says nothing is saved and saves the first snippet", async () => {
    const none = async () => null;
    const v = await mod("clipboard.js");
    mock.setReadTextFileHandler(none);
    const { items } = await v.loadClips(true);
    mock.resetReadTextFileHandler();
    expect(items.unread).toBeUndefined();
    expect(await page(items)).toContain("Nothing saved yet.");
    const { ok, writes } = await save(none);
    expect(ok).toBe(true);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.path).toEndWith("/clipboard.json");
    expect(writes[0]?.snapshot).toBeNull();
  });

  it("never writes over a file that cannot be parsed: it is set aside first", async () => {
    for (const broken of ["{ broken", "[1, 2]"]) {
      const { ok, writes } = await save(async () => broken);
      expect(ok).toBe(true);
      expect(writes[0]?.path).toMatch(/clipboard\.unreadable-[\dT-]+\.json$/);
      expect(writes[0]?.text).toBe(broken);
      expect(writes[0]?.snapshot).toBeNull();
      expect(writes[1]?.path).toEndWith("/clipboard.json");
      expect(writes[1]?.snapshot).toBe(broken);
      const text = await page([]);
      expect(text).toContain("could not be read. It is kept as");
      expect(text).toContain(String(writes[0]?.path));
    }
  });

  it("leaves a file that cannot be opened as it is", async () => {
    const refused = async () => {
      throw new Error("too large");
    };
    const { ok, writes } = await save(refused);
    expect(ok).toBe(false);
    expect(writes).toEqual([]);
    const v = await mod("clipboard.js");
    mock.setReadTextFileHandler(refused);
    const { items } = await v.loadClips(true);
    mock.resetReadTextFileHandler();
    const text = await page(items);
    expect(text).not.toContain("Nothing saved yet.");
    expect(text).toContain("It is left as it is.");
  });
});

/** With no agent left in the window by another test file. */
function nobody<T>(run: () => T) {
  mock.setTerminalsList([]);
  mock.setAgentsList([]);
  return having((globalThis as Any).__fvLastAll, { list: [] }, run);
}

describe("LCARS rail", () => {
  const side = async (failed: boolean) => {
    const v = await mod("lcars.js");
    const part = new v.LcarsSide();
    part.crewFailed = failed;
    // The rail's slabs are written in capitals.
    return nobody(() => said(() => part.render())).toLowerCase();
  };

  it("before its read counts no crew", async () => {
    const v = await mod("lcars.js");
    const part = new v.LcarsSide();
    const text = unread(() => nobody(() => said(() => part.render())));
    expect(text.toLowerCase()).toContain("crew – working");
  });

  it("after a failed read counts no crew", async () => {
    expect(await side(true)).toContain("crew – working");
  });

  it("after a good empty read counts none", async () => {
    expect(await side(false)).toContain("crew 00 working");
  });

  it("bottom bar counts nobody after a failed read", async () => {
    const v = await mod("lcars.js");
    const part = new v.LcarsBottom();
    part.fleetFailed = true;
    const text = nobody(() => said(() => part.render()));
    expect(text).toContain("– WORKING");
    expect(text).toContain("– FINISHED");
  });
});

describe("Map card", () => {
  const card = async (notRead: boolean, stopped = false) => {
    const v = await mod("mapview.js");
    const S = (globalThis as Any).__fvMap;
    return having(S, { pos: { k: { u: 0, v: 0 } } }, () =>
      said(() =>
        v.card(
          t,
          { ox: 0, oy: 0, iw: 100, ih: 100, g: 10, gh: 10, W: 900, H: 600 },
          {
            key: "k",
            p: { slug: "p", name: "p", agents: [] },
            a: { name: "a" },
            mine: [],
            cur: null,
            state: "waiting",
            why: "why",
            mach: "local",
          },
          notRead,
          stopped,
        ),
      ),
    );
  };

  it("before the plan is read says no 'none'", async () => {
    const text = await card(true);
    expect(text).not.toContain("No open tasks");
    expect(text).toContain("Its Tasks are not read yet");
  });

  it("after the store stopped says they could not be read", async () => {
    expect(await card(true, true)).toContain("Its Tasks could not be read");
  });

  it("after a good empty read says there is no open task", async () => {
    expect(await card(false)).toContain("No open tasks");
  });
});

describe("Editor card", () => {
  const card = async (ws: Any) => {
    const v = await mod("editorpick.js");
    return said(() => v.editorsCard(ws, t));
  };

  it("before its read says not 'no machines'", async () => {
    const ws = { machines: [], loadedKey: null, key: () => "secrets" };
    const text = await card(ws);
    expect(text).not.toContain("No machines yet.");
    expect(text).toContain("The machines are not read yet.");
  });

  it("after a failed read of the shared values says the same", async () => {
    await mod("editorpick.js");
    const v = await mod("editorpick.js");
    const text = unread(() => said(() => v.editorsCard({ machines: [] }, t)));
    expect(text).not.toContain("No machines yet.");
  });

  it("after a good empty read says there is none", async () => {
    expect(await card({ machines: [] })).toContain("No machines yet.");
  });
});

describe("New bug form's project", () => {
  const first = async (data: Any) => {
    const v = await mod("form.js");
    const s = v.spec(
      { kind: "bug-report" },
      { machines: [], projects: [], ...data },
    );
    return s.fields[0].choices[0][1];
  };

  it("before its read, after a failed one and after a good empty one", async () => {
    expect(await first({ projectsRead: false })).toBe("Reading the projects…");
    expect(await first({ projectsFailed: true })).toBe(
      "The projects could not be read",
    );
    expect(await first({ projectsRead: true })).toBe("No project yet");
  });
});

describe("New secret's projects", () => {
  it("before its read, after a failed one and after a good empty one", async () => {
    const v = await mod("secretwizard.js");
    const w = new v.SecretWizard({});
    w.projectsRead = false;
    expect(w.noProjects()).toBe("Reading the projects…");
    w.projectsFailed = true;
    expect(w.noProjects()).toBe("Which projects there are is not known");
    w.projectsFailed = false;
    w.projectsRead = true;
    expect(w.noProjects()).toBe("No projects yet");
  });
});

describe("Activity, full page", () => {
  it("counts no runs before they are read", async () => {
    const v = await mod("projectactivity.js");
    const n = (eventsOf: string | null, count: number) =>
      v.agentCount({ eventsOf }, { slug: "p" }, count);
    const A = (globalThis as Any).__fvActivity;
    // Another file's failed read of the session logs is put aside.
    having(A, { err: null }, () => {
      expect(n(null, 0)).toBe("–");
      expect(n("p", 0)).toBe("0");
      expect(n(null, 3)).toBe("3");
    });
    having(A, { err: "helper: no" }, () => expect(n("p", 0)).toBe("–"));
  });
});

describe("Header of the Machines page", () => {
  it("counts no machines before they are read", async () => {
    const v = await mod("toolbar.js");
    expect(v.machinesTitle(0, false)).toBe("Machines not read yet");
    expect(v.machinesTitle(0, true)).toBe("0 machines");
    expect(v.machinesTitle(2, false)).toBe("2 machines");
  });
});

describe("Machines page", () => {
  const overview = async (state: Any, ws: Any = {}) => {
    const v = await mod("vmview.js");
    const MS = (globalThis as Any).__fvMachinesOv;
    const many = `${false}:${false}`;
    return having(
      MS,
      { at: Date.now(), many, list: [], failed: false, q: "", ...state },
      () =>
        said(() =>
          v.machinesOverview(
            { machines: [], projects: [], contentW: () => 900, ...ws },
            t,
            cx,
          ),
        ),
    );
  };

  it("before its read counts nothing and says not 'none'", async () => {
    const text = await overview({ at: 0 });
    expect(text).not.toContain("No machines yet.");
    expect(text).not.toContain("0 machines");
  });

  it("after a failed read says they could not be read", async () => {
    const text = await overview({ failed: true });
    expect(text).not.toContain("No machines yet.");
    expect(text).not.toContain("0 machines");
    expect(text).toContain("The machines could not be read.");
  });

  it("after a good empty read says there is none", async () => {
    const text = await overview({});
    expect(text).toContain("No machines yet.");
    expect(text).toContain("0 machines");
  });

  const one = async (tab: string, loaded: boolean) => {
    const v = await mod("vmview.js");
    const ws = {
      machines: [{ name: "m", label: "m", here: true, user: "u", host: "h" }],
      projects: [],
      loadedKey: loaded ? "vm" : null,
      key: () => "vm",
      contentW: () => 900,
      metaRow: () => ({}),
    };
    return said(() => v.vmView(ws, t, { kind: "vm", name: "m", tab }, cx));
  };

  it("counts no projects of a machine before they are read", async () => {
    const over = await one("overview", false);
    expect(over).not.toContain("Not attached to a project.");
    expect(over).not.toContain("Projects | 0");
    const access = await one("access", false);
    expect(access).not.toContain("No projects yet.");
    expect(access).not.toContain("Agents with access | 0");
  });

  it("says there are none once they are read", async () => {
    const over = await one("overview", true);
    expect(over).toContain("Not attached to a project.");
    expect(over).toContain("Projects | 0");
    expect(await one("access", true)).toContain("No projects yet.");
  });

  const gone = async (loaded: boolean) => {
    const v = await mod("vmview.js");
    const ws = {
      machines: [],
      loadedKey: loaded ? "vm" : null,
      key: () => "vm",
    };
    return said(() => v.vmView(ws, t, { kind: "vm", name: "x" }, cx));
  };

  it("says a machine does not exist only once the machines are read", async () => {
    // Before the read and after a failed one the page's key is not set.
    const early = await gone(false);
    expect(early).not.toContain("does not exist");
    expect(early).toContain("The machines are not read yet.");
    expect(await gone(true)).toContain("Machine x does not exist.");
  });
});

describe("Side list", () => {
  const before = { read: false, failed: false };
  const failed = { read: false, failed: true };
  const good = { read: true, failed: false };

  it("counts nothing and says nothing matches only of what was read", async () => {
    const v = await mod("sidebar.js");
    const group = { count: 0 };
    expect(v.sideHead(group, before)).toBe("reading…");
    expect(v.sideHead(group, failed)).toBe("not known");
    expect(v.sideHead(group, good)).toBe("0");
    expect(v.sideNothing("q", before)).toBe("Reading…");
    expect(v.sideNothing("q", failed)).toContain("Not known");
    expect(v.sideNothing("q", good)).toBe('Nothing matches "q"');
    expect(v.sideFound(0, before)).toBe("–");
    expect(v.sideFound(0, failed)).toBe("–");
    expect(v.sideFound(0, good)).toBe("0");
  });

  it("knows each section's read", async () => {
    const v = await mod("sidebar.js");
    expect(v.sideState({}, "vms")).toEqual(before);
    expect(v.sideState({ machinesRead: true }, "vms")).toEqual(good);
    expect(v.sideState({ machinesFailed: true }, "vms")).toEqual(failed);
    expect(v.sideState({}, "projects").read).toBe(false);
    expect(v.sideState({ listsFailed: true }, "projects").failed).toBe(true);
  });
});

describe("Header title beside the window buttons", () => {
  /** The draw calls on the row that holds the title, in a header of two rows. */
  const titleRow = async (folded: boolean) => {
    const v = await mod("toolbar.js");
    const key = v.LEFT.key;
    const was = mock.sharedStore.get(key);
    mock.sharedStore.set(key, folded);
    mock.setWindowState({ buttons: true, active: true, platform: "macos" });
    mock.setRecordElements(true);
    try {
      const head = v.Header.prototype.frame.call(
        { two: true },
        t,
        "TITLE",
        null,
        null,
        null,
      );
      const kids = (el: Any): Any[] =>
        (el?.__ops ?? [])
          .filter(([n]: Any) => n === "child")
          .map(([, a]: Any) => a[0]);
      const row = kids(head).find((c) => texts(c).includes("TITLE"));
      const calls: string[] = [];
      for (const [name, args] of row.__ops) {
        if (name === "when" && args[0]) {
          args[1](
            new Proxy({}, { get: (_o, k) => () => calls.push(String(k)) }),
          );
        } else calls.push(name);
      }
      return calls;
    } finally {
      mock.setRecordElements(false);
      mock.resetWindowState();
      mock.sharedStore.set(key, was);
    }
  };

  it("stays on the buttons' line with the side list folded", async () => {
    const calls = await titleRow(true);
    expect(calls).toContain("flex_1");
    expect(calls).not.toContain("w_full");
  });

  it("has the whole first row with the side list open", async () => {
    expect(await titleRow(false)).toContain("w_full");
  });
});

describe("Palette", () => {
  it("says nothing matches only once everything was looked through", async () => {
    const v = await mod("palette.js");
    const said = (read: string) => {
      const p = new v.Palette();
      p.query = "zz";
      p.read = read;
      return p.noRows(null);
    };
    expect(said("reading")).toBe("Loading…");
    expect(said("failed")).toContain("not known");
    expect(said("read")).toBe('Nothing matches "zz".');
  });
});
