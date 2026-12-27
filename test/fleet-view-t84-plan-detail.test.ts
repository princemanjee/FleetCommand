// Task P10.SS1.SH1.T84: the plans page drills down Planet > Space Station > Ship > Task > work item, and clicking a
// Task or a work item shows its detail: what it requires, why, the problem, the expected result, then the run's
// machine, agent, inference tool, models, tools, worktree, branch, times, time taken, tests and tokens, each with
// where it came from, and "not recorded" where nothing has it. A work item takes its run from its Task.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type RecordedElement,
  type RecordedOp,
  setRecordElements,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const arg = (e: unknown, name: string) =>
  ops(e).find(([n]) => n === name)?.[1][0];
const children = (e: unknown): unknown[] =>
  ops(e)
    .filter(([n]) => n === "child" || n === "children")
    .flatMap(([n, a]) => (n === "children" ? (a[0] as unknown[]) : [a[0]]));
const byId = (e: unknown, id: string): unknown =>
  arg(e, "id") === id
    ? e
    : children(e)
        .map((c) => (c && typeof c !== "string" ? byId(c, id) : undefined))
        .find(Boolean);
const texts = (e: unknown): string[] =>
  children(e).flatMap((c) => (typeof c === "string" ? [c] : c ? texts(c) : []));
const click = (e: unknown) => {
  const fn = arg(e, "on_click") as
    | ((ev: unknown, cx: { notify: () => void }) => void)
    | undefined;
  if (!fn) throw new Error("no click handler");
  fn(null, { notify: () => {} });
};

const DESC =
  'Owner, 16 Dec 2026 08:47: "tasks should show work items". Today the plans page stops at Tasks. Show each level\'s children. Acceptance: tests for the tree and the detail fields.';
const ITEMS = [
  { id: "P1", level: "epic", parent: null, title: "Core", status: "doing" },
  {
    id: "P1.SS1",
    level: "feature",
    parent: "P1",
    title: "Plans",
    status: "doing",
  },
  {
    id: "P1.SS1.SH1",
    level: "sprint",
    parent: "P1.SS1",
    title: "Drill",
    status: "doing",
  },
  {
    id: "P1.SS1.SH1.T1",
    level: "task",
    parent: "P1.SS1.SH1",
    title: "Drill-down",
    status: "done",
    desc: DESC,
    machine: "windows",
    started: "2026-12-16T14:44:17.000Z",
    completed: "2026-12-16T16:23:46.000Z",
    detail: {
      agent: "cmd-p1.ss1.sh1.t1",
      agent_class: "claude-code",
      harness: "Claude Code",
      models: ["claude-opus-5-5"],
      tools: ["Bash (171)", "Read (9)"],
      worktree: "W:\\x\\cmd-P1.SS1.SH1.T1",
      branch: "fleet/cmd/P1.SS1.SH1.T1",
      started: "2026-12-16T14:44:17.000Z",
      finished: "2026-12-16T16:21:01.000Z",
      tests: ["bun run check: 3427 pass, 0 fail"],
      tokens: 43616165,
      tokens_input: 382,
      tokens_output: 121666,
      tokens_cache_read: 43010736,
      tokens_cache_write: 483381,
    },
    detail_sources: {
      agent: "recorded",
      harness: "ledger:abc",
      tokens: "transcript:D:/t/projects/W--x/e22.jsonl",
      tests: "transcript:D:/t/projects/W--x/e22.jsonl#5000",
      started: "recorded",
      finished: "recorded",
    },
  },
  {
    id: "P1.SS1.SH1.T1.TG1",
    level: "item",
    parent: "P1.SS1.SH1.T1",
    title: "Tasks open to their work items",
    status: "done",
    desc: "",
  },
  {
    id: "P1.SS1.SH1.T2",
    level: "task",
    parent: "P1.SS1.SH1",
    title: "Old work",
    status: "done",
    desc: "",
  },
];

describe("the plan model: drill-down and detail rows", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
  let pm: any;
  beforeAll(async () => {
    pm = await load("planmodel.js");
  });

  test("each level opens to the next: Planet, Space Station, Ship, Task, work item", () => {
    const model = pm.buildPlanModel(ITEMS, null);
    const open = new Set<string>();
    const ids = () =>
      pm.treeRows(model, open).map((r: { item: { id: string } }) => r.item.id);
    expect(ids()).toEqual(["P1"]);
    for (const id of ["P1", "P1.SS1", "P1.SS1.SH1"]) open.add(id);
    expect(ids()).toEqual([
      "P1",
      "P1.SS1",
      "P1.SS1.SH1",
      "P1.SS1.SH1.T1",
      "P1.SS1.SH1.T2",
    ]);
    const task = pm
      .treeRows(model, open)
      .find((r: { item: { id: string } }) => r.item.id === "P1.SS1.SH1.T1");
    expect(task.hasKids).toBe(true);
    open.add("P1.SS1.SH1.T1");
    expect(ids()).toContain("P1.SS1.SH1.T1.TG1");
  });

  test("descParts: the owner's words, the problem, the expected result and what it requires", () => {
    const d = pm.descParts(DESC, "Drill-down");
    expect(d.why).toBe(
      'Owner, 16 Dec 2026 08:47: "tasks should show work items".',
    );
    expect(d.problem).toBe("Today the plans page stops at Tasks.");
    expect(d.expected).toBe("tests for the tree and the detail fields.");
    expect(d.requires).toBe(
      "Today the plans page stops at Tasks. Show each level's children.",
    );
    expect(pm.descParts("", "Fix bug B9: x").problem).toBe("Fix bug B9: x");
    expect(pm.descParts("", "Title only").requires).toBe("Title only");
    expect(
      pm.descParts(
        "Owner 2026-11-27 21:32: 'I WANT THIS DONE'; run more agents.",
        "x",
      ).why,
    ).toBe("Owner 2026-11-27 21:32: 'I WANT THIS DONE';");
  });

  test("detailRows: every field, in order, with its value and where it came from", () => {
    const model = pm.buildPlanModel(ITEMS, null);
    const rows = pm.detailRows(model, model.byId.get("P1.SS1.SH1.T1"));
    expect(rows.map((r: { key: string }) => r.key)).toEqual(
      pm.DETAIL_FIELDS.map(([k]: [string]) => k),
    );
    const at = (k: string) => rows.find((r: { key: string }) => r.key === k);
    expect(at("machine").value).toBe("windows");
    expect(at("agent").value).toBe("cmd-p1.ss1.sh1.t1 (claude-code)");
    expect(at("agent").source).toBe("recorded by fleetctl");
    expect(at("harness").value).toBe("Claude Code");
    expect(at("harness").source).toBe("ledger");
    expect(at("models").value).toBe("claude-opus-5-5");
    expect(at("tools").value).toBe("Bash (171), Read (9)");
    expect(at("worktree").value).toBe("W:\\x\\cmd-P1.SS1.SH1.T1");
    expect(at("branch").value).toBe("fleet/cmd/P1.SS1.SH1.T1");
    expect(at("duration").value).toBe("1 h 37 min");
    expect(at("tests").value).toBe("bun run check: 3427 pass, 0 fail");
    expect(at("tests").source).toBe("chat transcript W--x/e22.jsonl#5000");
    expect(at("tokens").value).toBe(
      "43,616,165 (input 382 · output 122K · cache read 43.0M · cache write 483K)",
    );
    expect(at("why").source).toBe("plan description");
    expect(at("landed").value).toBe(pm.NOT_RECORDED);
    expect(at("landed").missing).toBe(true);
  });

  test("a work item takes its run from its Task; work from before recording says not recorded", () => {
    const model = pm.buildPlanModel(ITEMS, null);
    const rows = pm.detailRows(model, model.byId.get("P1.SS1.SH1.T1.TG1"));
    const at = (k: string) => rows.find((r: { key: string }) => r.key === k);
    expect(at("requires").value).toBe("Tasks open to their work items");
    expect(at("agent").value).toBe("cmd-p1.ss1.sh1.t1 (claude-code)");
    expect(at("agent").source).toBe(
      "from its task P1.SS1.SH1.T1, recorded by fleetctl",
    );
    expect(at("machine").value).toBe("windows");
    const old = pm.detailRows(model, model.byId.get("P1.SS1.SH1.T2"));
    for (const k of [
      "machine",
      "agent",
      "harness",
      "models",
      "tools",
      "tokens",
      "tests",
    ])
      expect(old.find((r: { key: string }) => r.key === k).value).toBe(
        pm.NOT_RECORDED,
      );
  });

  test("times and durations read as people say them", () => {
    expect(
      pm.durationText("2026-12-16T10:00:00Z", "2026-12-16T10:42:00Z"),
    ).toBe("42 min");
    expect(
      pm.durationText("2026-12-14T10:00:00Z", "2026-12-16T13:00:00Z"),
    ).toBe("2 d 3 h");
    expect(
      pm.durationText("2026-12-16T10:00:00Z", "2026-12-15T10:00:00Z"),
    ).toBe("");
    expect(pm.whenText("not a time")).toBe("not a time");
    expect(pm.whenText("2026-12-16T10:20:00")).toBe("16 Dec 2026 10:20");
  });
});

describe("the plans page tree: click to drill down and to see the detail", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
  let art: any;
  const t = {
    foreground: "#fff",
    muted: "#aaa",
    dim: "#666",
    surface: "#111",
    raised: "#222",
    border: "#333",
    hover: "#444",
    accent: "#58a6ff",
    selected: "#223",
  };
  beforeAll(async () => {
    art = await load("artifacts.js");
    setRecordElements(true);
  });
  afterAll(() => setRecordElements(false));

  test("a Task opens to its work items; clicking a Task, then a work item, shows each one's detail", () => {
    const ns = "t84";
    let tree = art.planTree(t, ITEMS, ns);
    // Planets start open; open the Space Station and the Ship.
    click(byId(tree, `mp-pt-${ns}-P1.SS1`));
    tree = art.planTree(t, ITEMS, ns);
    click(byId(tree, `mp-pt-${ns}-P1.SS1.SH1`));
    tree = art.planTree(t, ITEMS, ns);
    expect(byId(tree, `mp-pt-${ns}-P1.SS1.SH1.T1.TG1`)).toBeUndefined();
    // Task P30.SS1.SH1.T62: a Ship opens too, with its title and details and no run of its own.
    const ship = texts(byId(tree, `mp-pt-${ns}-detail`));
    expect(ship).toContain("Drill");
    expect(ship).toContain("Details");
    expect(ship).not.toContain("Inference tool");
    click(byId(tree, `mp-pt-${ns}-P1.SS1.SH1.T1`));
    tree = art.planTree(t, ITEMS, ns);
    expect(byId(tree, `mp-pt-${ns}-P1.SS1.SH1.T1.TG1`)).toBeDefined();
    const card = byId(tree, `mp-pt-${ns}-detail`);
    expect(card).toBeDefined();
    const words = texts(card);
    for (const label of [
      "What it requires",
      "Why it is being done",
      "Problem it solves",
      "Expected result",
      "Machine",
      "Agent",
      "Inference tool",
      "Models",
      "Tools used",
      "Worktree",
      "Branch",
      "Started",
      "Finished",
      "Time taken",
      "Test results",
      "Tokens spent",
    ])
      expect(words).toContain(label);
    expect(words).toContain("Claude Code");
    expect(words).toContain("Drill-down");
    click(byId(tree, `mp-pt-${ns}-P1.SS1.SH1.T1.TG1`));
    tree = art.planTree(t, ITEMS, ns);
    const item = texts(byId(tree, `mp-pt-${ns}-detail`));
    expect(item).toContain("Tasks open to their work items");
    expect(item).toContain("from its task P1.SS1.SH1.T1, recorded by fleetctl");
    click(byId(tree, `mp-pe-${ns}-close`));
    expect(
      byId(art.planTree(t, ITEMS, ns), `mp-pt-${ns}-detail`),
    ).toBeUndefined();
  });
});

describe("the detail card keeps long descriptions short", () => {
  test("cardText cuts a long description at a word; other fields and short text are whole", async () => {
    const art = await load("artifacts.js");
    const long = "word ".repeat(200).trim();
    const cut = art.cardText({ key: "requires", value: long });
    expect(cut.length).toBeLessThanOrEqual(321);
    expect(cut.endsWith("…")).toBe(true);
    expect(art.cardText({ key: "tools", value: long })).toBe(long);
    expect(art.cardText({ key: "why", value: "short" })).toBe("short");
  });
});

describe("a done Task never shows open work items (supervisor 16 Dec)", () => {
  test("rollUpStatuses reads a work item under a done Task as done; under an open Task it keeps its status", async () => {
    const pm = await load("planmodel.js");
    const rows = pm.rollUpStatuses([
      {
        id: "T1",
        level: "task",
        parent: null,
        title: "done task",
        status: "done",
      },
      {
        id: "T1.TG1",
        level: "item",
        parent: "T1",
        title: "stale",
        status: "backlog",
      },
      {
        id: "T2",
        level: "task",
        parent: null,
        title: "open task",
        status: "doing",
      },
      {
        id: "T2.TG1",
        level: "item",
        parent: "T2",
        title: "open",
        status: "todo",
      },
    ]);
    const at = (id: string) =>
      rows.find((r: { id: string }) => r.id === id).status;
    expect(at("T1.TG1")).toBe("done");
    expect(at("T2.TG1")).toBe("todo");
  });
});
