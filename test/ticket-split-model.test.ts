// Task P33.SS1.SH2.T9: the rules of the split dialog, without a window. What it reads of a ticket is held against the
// functions `task split` itself uses, and the file it makes is given to the real split.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { sameFiles, taskFiles } from "../src/clashes.ts";
import type { Plan, PlanItem } from "../src/plan-store.ts";
import { judgedSteps } from "../src/proof.ts";
import { parseSplit, split } from "../src/task-split.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const m: Any = await import(
  pathToFileURL(
    join(import.meta.dir, "..", "mods", "fleet-view", "ticketsplitmodel.js"),
  ).href
);

const ID = "P1.SS1.SH1.T1";
const TARGET = `${ID}.TG1`;
const DESC =
  "Draw the pier.\nWith a rail.\n\nTry it:\n1. Run `bun test test/a.test.ts`: it passes.\n2. The pier is drawn (by eye in the window).\n3. The rail is red (by eye in the window).\nFiles: src/pier.ts, src/rail.ts, docs/";
const item = (id: string, level: string, more = {}): PlanItem =>
  ({
    id,
    level,
    parent: id.includes(".") ? id.slice(0, id.lastIndexOf(".")) : null,
    title: `Title ${id}`,
    desc: "",
    status: "backlog",
    ...(level === "task" ? { after: [] } : {}),
    ...more,
  }) as PlanItem;
const plan = (one = {}, more: PlanItem[] = []): PlanItem[] => [
  item("P1", "epic"),
  item("P1.SS1", "feature"),
  item("P1.SS1.SH1", "sprint"),
  item(ID, "task", { title: "Pier", desc: DESC, ref: 1, ...one }),
  item(TARGET, "item", { title: "Rail" }),
  item(`${ID}.TG2`, "item", { title: "Planks", status: "done" }),
  item("P1.SS1.SH1.T2", "task", { ref: 2, after: [ID] }),
  ...more,
];
/** A draft that can be saved: steps 1 and 2 and the Target in the first ticket, step 3 in the second. */
function filled(items = plan()) {
  const f = m.factsOf(items, ID);
  const d = m.newDraft(f);
  d.tickets[0].title = "Deck";
  d.tickets[1].title = "Rail";
  m.put(d, "steps", 1, 0);
  m.put(d, "steps", 2, 0);
  m.put(d, "steps", 3, 1);
  m.put(d, "targets", TARGET, 0);
  m.tickFile(d, 0, "src/pier.ts");
  m.tickFile(d, 1, "src/rail.ts");
  return { f, d };
}
const real = (items: PlanItem[], d: Any) =>
  split(
    { project: "x", items } as unknown as Plan,
    ID,
    parseSplit(JSON.stringify(m.fileOf(d))),
    { commits: 0, uncommitted: 0 },
    "2026-12-31T21:00:00.000Z",
  );

describe("what the dialog reads of a ticket", () => {
  const texts = [
    DESC,
    "No steps at all",
    "Try it: just look at it",
    "Try it:\n(1) one `a 2. b` more\n(2) two\n\nFiles: a.ts",
    "Try it: 1. old one\nTry it:\n1) new one\n2) next\n## Notes\n3. not a step",
    "# Head\n\n## Try it\n1. a\n2. b\n\nDone when: it is",
    "**Try it:** 1. a 2. b\n\nSplit from P1.SS1.SH1.T9.",
    "Files: `a.ts`, b/c.d.ts. And a sentence.\nTry it.\n1. x",
    "files: none",
    "",
  ];
  test("the try-it steps, numbered as judgedSteps does", () => {
    for (const desc of texts)
      expect(m.judgedSteps({ desc })).toEqual(judgedSteps(desc));
    const prepared = { at: "x", try: ["one", "two"] };
    expect(m.judgedSteps({ desc: DESC, prepared })).toEqual(
      judgedSteps({ desc: DESC, prepared }),
    );
  });

  test("the Files line", () => {
    for (const desc of texts)
      expect(m.taskFiles(desc)).toEqual(taskFiles(desc));
  });

  test("two entries name one file where the Director says so", () => {
    const names = [
      "src/a.ts",
      "./src/A.ts",
      "src",
      "src/",
      "src/*.ts",
      "src/**",
      "**/a.ts",
      "docs/a.md",
      "src/ab.ts",
    ];
    for (const a of names)
      for (const b of names)
        expect([a, b, m.sameFiles(a, b)]).toEqual([a, b, sameFiles(a, b)]);
  });

  test("its details, with the steps and the files apart", () => {
    const f = m.factsOf(plan(), ID);
    expect(f.details).toBe("Draw the pier.\nWith a rail.");
    expect(f.steps).toEqual([
      "Run `bun test test/a.test.ts`: it passes.",
      "The pier is drawn (by eye in the window).",
      "The rail is red (by eye in the window).",
    ]);
    expect(f.files).toEqual(["src/pier.ts", "src/rail.ts", "docs/"]);
    expect(f.targets).toEqual([{ id: TARGET, title: "Rail" }]);
    expect(f.done).toEqual([{ id: `${ID}.TG2`, title: "Planks" }]);
    expect(f.followers).toEqual(["P1.SS1.SH1.T2"]);
  });

  test("a ticket that is not in the plan gives nothing", () => {
    expect(m.factsOf(plan(), "P9")).toBeNull();
  });
});

describe("what keeps the Split button grey", () => {
  test("nothing, once all is in its place", () => {
    const { d, f } = filled();
    expect(m.problems(d, f)).toEqual([]);
  });

  test("two empty tickets to begin with, and each lack by name", () => {
    const f = m.factsOf(plan(), ID);
    const d = m.newDraft(f);
    expect(d.tickets).toHaveLength(2);
    expect(m.problems(d, f)).toEqual([
      "Tickets 1 and 2 have no title.",
      "Steps 1, 2 and 3 have no ticket.",
      `Target ${TARGET} has no ticket.`,
    ]);
  });

  test("one step without a ticket is named, and Not needed is a place", () => {
    const { d, f } = filled();
    m.put(d, "steps", 2, 0);
    expect(m.problems(d, f)).toEqual(["Step 2 has no ticket."]);
    m.put(d, "steps", 2, "none");
    expect(m.problems(d, f)).toEqual([]);
    expect(m.placeOf(d, "steps", 2)).toBe("none");
  });

  test("a step goes to one ticket: a tick in another moves it", () => {
    const { d } = filled();
    m.put(d, "steps", 1, 1);
    expect(d.tickets.map((t: Any) => t.steps)).toEqual([[2], [1, 3]]);
  });

  test("details that hold a Files line or steps, and a long title", () => {
    const { d, f } = filled();
    d.tickets[0].desc = "Files: a.ts";
    d.tickets[1].desc = "Try it: look";
    d.tickets[1].title = "x".repeat(201);
    expect(m.problems(d, f)).toEqual([
      "The title of ticket 2 has 201 characters; 200 is the most.",
      "The details of ticket 1 have a Files line: put the files under Files.",
      "The details of ticket 2 have try-it steps: put them under Try it.",
    ]);
  });

  test("an open question, until it is ticked as not needed", () => {
    const asked = item("P1.SS1.SH1.T3", "task", {
      hold: { origin: ID, state: "open" },
    });
    const { d, f } = filled(plan({}, [asked]));
    expect(m.problems(d, f)).toEqual([
      "P1.SS1.SH1.T3 is an open question of this ticket: answer it, or tick that it is not needed.",
    ]);
    d.closeQuestions = true;
    expect(m.problems(d, f)).toEqual([]);
    expect(m.fileOf(d).close_questions).toBe(true);
  });

  test("a ticket taken away gives its steps back; two always stay", () => {
    const { d, f } = filled();
    m.addTicket(d);
    d.tickets[2].title = "Third";
    m.put(d, "steps", 3, 2);
    m.dropTicket(d, 2);
    expect(m.problems(d, f)).toEqual(["Step 3 has no ticket."]);
    m.dropTicket(d, 1);
    expect(d.tickets).toHaveLength(2);
  });
});

describe("the files of the new tickets", () => {
  test("two that share one are told so, a folder too", () => {
    const { d } = filled();
    expect(m.sharedWith(d, 0)).toBe("");
    m.tickFile(d, 1, "src/pier.ts");
    expect(m.sharedWith(d, 0)).toBe(
      "Shares src/pier.ts with ticket 2: the two will not run side by side.",
    );
    m.tickFile(d, 1, "src/pier.ts");
    d.tickets[1].more = "src/";
    expect(m.sharedWith(d, 1)).toBe(
      "Shares src/pier.ts with ticket 1: the two will not run side by side.",
    );
  });

  test("the box takes commas and lines, and none", () => {
    const { d } = filled();
    d.tickets[0].more = "a.ts, b.ts\nc.ts,";
    expect(m.filesOf(d.tickets[0])).toEqual([
      "src/pier.ts",
      "a.ts",
      "b.ts",
      "c.ts",
    ]);
    expect(m.filesOf({ files: [], more: "none" })).toEqual([]);
    expect(m.filesOf({ files: [], more: " " })).toBeUndefined();
  });
});

describe("the file", () => {
  test("is taken by the real split, and each new ticket has its own", () => {
    const items = plan({ priority: "high" });
    const { d } = filled(items);
    d.tickets[1].newSteps = "Look at it (by eye in the window)\n\n";
    d.tickets[1].after = true;
    const r = real(items, d);
    expect(r.closed).toBe(true);
    const [a, b] = r.made.map((x) =>
      r.plan.items.find((i) => i.id === x.id),
    ) as [PlanItem, PlanItem];
    expect(judgedSteps(a.desc)).toHaveLength(2);
    expect(judgedSteps(b.desc)).toHaveLength(2);
    expect(taskFiles(a.desc)).toEqual(["src/pier.ts"]);
    expect(b.after).toEqual([a.id]);
    expect(b.priority).toBe("high");
    expect(r.plan.items.find((i) => i.id === TARGET)?.parent).toBe(a.id);
  });

  test("carries the time of a prepared ticket", () => {
    const items = plan({
      prepared: { at: "2026-12-30T10:00:00Z", try: ["a"] },
    });
    const d = m.newDraft(m.factsOf(items, ID));
    d.tickets[0].title = "a";
    d.tickets[1].title = "b";
    m.put(d, "steps", 1, 0);
    m.put(d, "targets", TARGET, "none");
    expect(real(items, d).made).toHaveLength(2);
  });
});

describe("the draft", () => {
  test("comes back as it was; a text that is no draft gives none", () => {
    const { d } = filled();
    expect(m.unpack(m.pack(d))).toEqual(d);
    expect(m.unpack("")).toBeNull();
    expect(m.unpack("{}")).toBeNull();
  });

  test("one with nothing in it is empty", () => {
    expect(m.isEmpty(m.newDraft(m.factsOf(plan(), ID)))).toBe(true);
    expect(m.isEmpty(filled().d)).toBe(false);
  });

  test("a ticket that changed meanwhile says how, and each step still there keeps its ticket", () => {
    const { d } = filled();
    const now = m.factsOf(
      plan({
        status: "todo",
        desc: DESC.replace("3. The rail", "4. The rail")
          .replace("2. The pier", "3. The pier")
          .replace("1. Run", "1. A new first step\n2. Run"),
      }),
      ID,
    );
    expect(m.changes(d, now)).toEqual([
      "it is To Do now, and was Backlog",
      "its details are others",
    ]);
    m.rebase(d, now);
    expect(m.changes(d, now)).toEqual([]);
    expect(d.tickets.map((t: Any) => t.steps)).toEqual([[2, 3], [4]]);
    expect(d.tickets[0].title).toBe("Deck");
    expect(m.problems(d, now)).toEqual(["Step 1 has no ticket."]);
  });
});

describe("with an agent at work on it", () => {
  const agent = (more = {}) => ({
    address: "t7",
    machine: "mac",
    order: { from: ID, class: "claude-code", commit: "abcdef0123456789" },
    says: [],
    ...more,
  });
  /** Three tickets, the second of which stays with the agent. */
  function three(more = {}) {
    const items = plan({ status: "doing", started: "2026-12-31T10:00:00Z" });
    const { d } = filled(items);
    const f = m.factsOf(items, ID, agent(more));
    m.addTicket(d);
    d.tickets[2].title = "Paint";
    d.tickets[1].after = true;
    d.stays = 1;
    return { items, d, f };
  }

  test("the first stays unless another is marked, and one taken away moves the mark", () => {
    const { d } = filled();
    expect(m.staysAt(d)).toBe(0);
    expect(m.staysAt({ ...d, stays: undefined })).toBe(0);
    const t = three().d;
    m.dropTicket(t, 0);
    expect(m.staysAt(t)).toBe(0);
    const u = three().d;
    m.dropTicket(u, 1);
    expect([u.tickets[m.staysAt(u)].title, u.tickets.length]).toEqual([
      "Deck",
      2,
    ]);
  });

  test("the file is taken by the real split: the marked one is the original's, the others are to start", () => {
    const { items, d, f } = three({ says: ["Something is not pushed."] });
    const file = m.fileOf(d, f);
    expect(file.start_as_said).toBe(true);
    const r = split(
      { project: "x", items } as unknown as Plan,
      ID,
      parseSplit(JSON.stringify(file)),
      { commits: 1, uncommitted: 0 },
      "2026-12-31T21:00:00.000Z",
      f.agent,
    );
    expect(r.agent?.keeps).toBe("Rail");
    expect(r.made.map((x) => x.title)).toEqual(["Deck", "Paint"]);
    expect(m.agentsStarted(d, f)).toBe(r.made.length);
    // Without an agent nothing of it is in the file.
    const plainFile = JSON.stringify(m.fileOf(d, { ...f, agent: null }));
    expect(plainFile).not.toMatch(/stays|start_as_said/);
  });

  test("what happens says who goes on with what, how many start, and from where", () => {
    const { d, f } = three();
    const said = m.whatHappens(d, f).join("\n");
    expect(said).toContain(`goes on with ticket 2, as ${ID}`);
    expect(said).toContain("starts 2 agents");
    expect(said).toContain("copy of its conversation, from commit abcdef0");
    expect(said).not.toContain("closed as split");
    const fresh = three({ order: { from: ID, fresh: "it is ACP" } });
    expect(m.whatHappens(fresh.d, fresh.f).join("\n")).not.toContain("copy of");
  });

  test("a change of the agent is news only when the owner has to see it", () => {
    const says = agent({ says: ["x"] });
    expect(m.agentNews(null, null)).toBe("");
    expect(m.agentNews(null, agent())).toContain("at work on it now");
    expect(m.agentNews(agent(), null)).toContain("any more");
    expect(m.agentNews(agent(), says)).toContain("not the same");
    expect(m.agentNews(says, says)).toBe("");
    expect(m.agentNews(says, agent())).toBe("");
  });
});

test("what happens to the original, from its state", () => {
  const { d, f } = filled(
    plan({ authorized: { at: "2026-12-31T10:00:00Z" }, status: "blocked" }),
  );
  const said = m.whatHappens(d, f).join("\n");
  expect(said).toContain("closed as split");
  expect(said).toContain("P1.SS1.SH1.T2 waits for the new tickets");
  expect(said).toContain("word to start it is taken back");
  // Never started, so it can have no work of its own.
  expect(said).not.toContain("stays open");
  const begun = m.factsOf(plan({ started: "2026-12-30T10:00:00Z" }), ID);
  expect(m.whatHappens(m.newDraft(begun), begun).join("\n")).toContain(
    "stays open",
  );
});
