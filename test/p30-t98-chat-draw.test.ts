// Task P30.SS1.SH1.T98: on 25 Dec the chat in the owner's window stood still under "This view could not be re-rendered ...
// interrupted". Herdr stops a draw after about 50 ms of script time; every question on show went through every later line of
// the conversation and through every decision's title, at every draw. The pictures it was accepted on had 6 messages.
//
// Here the conversation has 2,000 lines and the plan 2,400 decisions, all made up. What a draw costs is counted, not timed:
// how often it reads a line's fields and a decision's title. The answers are held against the plain way of finding them.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as herdrMock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(new URL(`../mods/fleet-view/${f}`, import.meta.url).href);
const counts: Any = await load("counts.js");
const chat: Any = await load("chat.js");

// What this file leaves in the mod's globals goes with it: the next test file finds them as they were.
const undo = herdrMock.keepModState();
afterAll(() => undo());

const LINES = 2000;
const DECISIONS = 2400;
const START = Date.parse("2026-12-20T08:00:00.000Z");
const at = (i: number) => new Date(START + i * 60_000).toISOString();

/** A made-up conversation: the First Mate asks every fifth line, the owner answers now and then, agents write between. */
function conversation(n: number): Any[] {
  return Array.from({ length: n }, (_, i) => {
    const line = (o: Any) => ({
      id: `m${i}`,
      ts: at(i),
      type: "message",
      thread: `m${i}`,
      task: null,
      src: "local:FleetCommand",
      ...o,
    });
    if (i % 5 === 0)
      return line({
        from: "first-mate",
        to: "ty",
        text: `Shall I start part ${i} of the harbour now?`,
      });
    if (i % 40 === 3)
      return line({ from: "ty", to: "first-mate", text: `Yes, part ${i}.` });
    if (i % 5 === 1)
      return line({
        from: "first-mate",
        to: "ty",
        text: `Part ${i} of the harbour is built and stands.`,
      });
    return line({
      from: `cmd-P1.SS1.SH1.T${i % 30}`,
      to: "first-mate",
      text: `Report ${i}: the pier is measured.`,
    });
  });
}

const reads = { lines: 0, titles: 0 };
/** The same objects, each read of a field counted. */
function counted(list: Any[], key: "lines" | "titles", fields: string[]) {
  return list.map((x) => {
    const o: Any = {};
    for (const [k, v] of Object.entries(x))
      if (fields.includes(k))
        Object.defineProperty(o, k, {
          enumerable: true,
          get() {
            reads[key]++;
            return v;
          },
        });
      else o[k] = v;
    return o;
  });
}

const theme = {
  foreground: "#fff",
  muted: "#aaa",
  dim: "#888",
  accent: "#0af",
  accent_foreground: "#000",
  surface: "#111",
  raised: "#222",
  hover: "#333",
  border: "#444",
  input: "#555",
  background: "#000",
};
const project = {
  slug: "local:FleetCommand",
  name: "FleetCommand",
  fleet: "local",
  agents: [],
  tasks: [],
  machines: [],
};
function panel(events: Any[]): Any {
  const c: Any = Object.create(chat.Chat.prototype);
  return Object.assign(c, {
    project,
    events,
    eventsSlug: project.slug,
    sent: [],
    tab: "chat",
    filter: null,
    pair: null,
    fmTo: null,
    draft: "",
    doneIds: new Set(),
    thumbs: new Map(),
    scroll: { scroll_to_item: () => {} },
  });
}
/** What the chat's draw does with its lines (chat.js draw and conversationBody). */
const draw = (c: Any): Any[] => {
  const list = c.visible();
  list.forEach((e: Any, i: number) => {
    c.item(theme, e, i, list[i - 1], list);
  });
  return list;
};

describe("a draw of a conversation of 2,000 lines", () => {
  const G = () => (globalThis as Any).__fvDec3;
  let kept: Any;
  beforeAll(() => {
    kept = { ...G() };
    herdrMock.resetSharedStore();
    herdrMock.setAgentsList([]);
    herdrMock.setTerminalsList([]);
    G().raw = [
      {
        project: "FleetCommand",
        items: Array.from({ length: DECISIONS }, (_, i) => ({
          key: `P9.SS1.SH1.T${i}.D1`,
          title: `Which colour does lamp number ${i} get?`,
          answer: { at: at(i), option: "Red" },
        })),
      },
    ];
  });
  afterAll(() => {
    Object.assign(G(), kept);
  });

  test("the first draw goes through the lines a few times, not once per question; a redraw reads only the lines on show", () => {
    const c = panel(
      counted(conversation(LINES), "lines", ["from", "to", "thread", "type"]),
    );
    reads.lines = 0;
    const list = draw(c);
    expect(list).toHaveLength(chat.PAGE);
    // Nearly half of the lines on show are questions; the plain way read every later line for each.
    expect(
      list.filter((e: Any) => e.text.includes("?")).length,
    ).toBeGreaterThan(30);
    expect(reads.lines).toBeLessThan(LINES * 25);
    reads.lines = 0;
    draw(c);
    expect(reads.lines).toBeLessThan(chat.PAGE * 40);
  });

  test("a redraw costs the same with ten times the lines", () => {
    const cost = (n: number) => {
      const c = panel(
        counted(conversation(n), "lines", ["from", "to", "thread", "type"]),
      );
      draw(c);
      reads.lines = 0;
      draw(c);
      return reads.lines;
    };
    expect(cost(LINES * 10)).toBeLessThanOrEqual(cost(LINES) * 1.1);
  });

  test("a decision's title is read a fixed number of times, however many messages ask", () => {
    const decisions = counted(
      Array.from({ length: DECISIONS }, (_, i) => ({
        id: `P9.SS1.SH1.T${i}.D1`,
        title: `Which colour does lamp number ${i} get?`,
        open: false,
        at: at(i),
      })),
      "titles",
      ["title"],
    );
    reads.titles = 0;
    for (const e of conversation(400)) counts.decisionsPageAnswer(e, decisions);
    expect(reads.titles).toBeLessThanOrEqual(DECISIONS * 2);
  });

  test("a read that brings nothing new keeps the list, and one that does replaces it", () => {
    const a = conversation(50);
    expect(counts.sameLines(a, conversation(50))).toBe(true);
    expect(counts.sameLines(a, conversation(51))).toBe(false);
    const other = conversation(50);
    other[10].text = "changed";
    expect(counts.sameLines(a, other)).toBe(false);
  });

  test("a new line, a line sent from here and its failure each show at the next draw", () => {
    const c = panel(conversation(LINES));
    draw(c);
    c.events = [
      ...c.events,
      { ...c.events[0], id: "new", ts: at(LINES), text: "The newest line." },
    ];
    expect(draw(c).at(-1).text).toBe("The newest line.");
    const mine = {
      type: "message",
      from: "ty",
      to: "all",
      text: "Mine",
      ts: at(LINES + 1),
      before: 0,
      pending: true,
    } as Any;
    c.sent = [mine];
    expect(draw(c).at(-1)).toBe(mine);
    // It is in the ledger now: listed once, from there; were it failed, the window's own stays beside it.
    c.events = [...c.events, { ...mine, id: "led", pending: undefined }];
    expect(draw(c).filter((e: Any) => e.text === "Mine")).toHaveLength(1);
    mine.failed = "no answer";
    expect(draw(c)).toContain(mine);
  });
});

describe("one answer written once for each line that waited for it", () => {
  const said = (id: string, thread: string, ms: number, o: Any = {}) => ({
    id,
    thread,
    type: "message",
    from: "first-mate",
    to: "ty",
    text: "Removing it.",
    ts: new Date(START + ms).toISOString(),
    ...o,
  });
  const ids = (l: Any[]) => chat.answersOnce(l).map((e: Any) => e.id);
  test("is listed once", () => {
    expect(
      ids([
        said("a", "q1", 0),
        said("b", "q2", 500),
        said("c", "q3", 1700),
        said("d", "q4", 1750),
      ]),
    ).toEqual(["a"]);
  });
  test("the same words later, twice in one thread, or from the owner stay", () => {
    expect(ids([said("a", "q1", 0), said("b", "q2", 61_000)])).toHaveLength(2);
    expect(ids([said("a", "q1", 0), said("b", "q1", 500)])).toHaveLength(2);
    const ty = { from: "ty", to: "first-mate" };
    expect(ids([said("a", "a", 0, ty), said("b", "b", 500, ty)])).toHaveLength(
      2,
    );
  });
  test("the chat lists it once", () => {
    const four = ["q1", "q2", "q3", "q4"].map((q, i) =>
      said(`x${i}`, q, LINES * 60_000 + i * 400),
    );
    const list = panel([...conversation(200), ...four]).visible();
    expect(list.filter((e: Any) => e.text === "Removing it.")).toHaveLength(1);
  });
});

describe("a project's page on a long history", () => {
  const project: Any = {
    slug: "local:FleetCommand",
    name: "FleetCommand",
    agents: [],
    tasks: [],
  };
  const history = () => {
    const g = globalThis as Any;
    const items = Array.from({ length: 1500 }, (_, i) => ({
      t: START + i * 45_000,
      k: ["edit", "bash", "test", "commit", "error"][i % 5],
      l: `Edit pier${i % 9}.ts`,
      s: `s${i % 7}`,
      a: `cmd-P1.SS1.SH1.T${i % 30}`,
      x: i % 11 ? "ok" : "fail",
    }));
    g.__fvActivity.P[project.slug] = {
      items,
      sessions: {},
      files: {},
      days: {
        "2026-12-20": {
          "cmd-P1.SS1.SH1.T1\tclaude": [1, 2, 3, 4],
          "cmd-P1.SS1.SH1.T2\tcodex": [5, 0, 0, 0],
        },
        "2026-12-21": { "cmd-P1.SS1.SH1.T1\tclaude": [10, 0, 0, 0] },
      },
      models: { "cmd-P1.SS1.SH1.T1": { opus: [11, 2, 3, 4] } },
      errors: {},
    };
    return items;
  };

  test("its Activity reads a line's words before the draw, not in it, and lists the same runs", async () => {
    const act: Any = await load("activity.js");
    const view: Any = await load("projectactivity.js");
    const items = history();
    const events = counted(conversation(LINES), "lines", ["text", "ts"]);
    let rests = 0;
    await view.readyActivity(project, events, async () => {
      rests++;
    });
    expect(rests).toBeGreaterThan(10); // in parts: a step of the script is cut off as a draw is
    reads.lines = 0;
    const runs = view.projectRuns({ events }, project, null);
    expect(reads.lines).toBe(0);
    expect(view.projectItems({ events }, project)).toBe(
      view.projectItems({ events }, project),
    );
    const all = view.projectItems({ events }, project);
    expect(all).toHaveLength(items.length + LINES);
    expect(all.every((x: Any, i: number) => !i || all[i - 1].t >= x.t)).toBe(
      true,
    );
    const steps = runs.flatMap((r: Any) => r.steps);
    // Every step is in one run; the owner's own lines to the whole team are in none.
    expect(new Set(steps).size).toBe(steps.length);
    const edits = items.filter((x) => x.k === "edit").length;
    const sum = runs.reduce((n: number, r: Any) => n + r.edits, 0);
    expect(sum).toBe(edits);
    expect(act.actItems(project.slug, "cmd-P1.SS1.SH1.T3")).toEqual(
      items.filter((x) => x.a === "cmd-P1.SS1.SH1.T3").reverse(),
    );
  });

  test("an agent's tokens are its own, the project's are everyone's, and a new step is seen", async () => {
    const act: Any = await load("activity.js");
    const items = history();
    const one = act.actTokens(project.slug, "cmd-P1.SS1.SH1.T1");
    expect(one.total).toEqual([11, 2, 3, 4]);
    expect(one.models).toEqual({ opus: [11, 2, 3, 4] });
    expect(Object.keys(one.byDay)).toEqual(["2026-12-20", "2026-12-21"]);
    expect(act.actTokens(project.slug, null).total).toEqual([16, 2, 3, 4]);
    expect(act.actTokens(project.slug, "nobody").has).toBe(false);
    expect(act.actItems(project.slug, "new")).toHaveLength(0);
    items.push({ ...(items[0] as Any), a: "new" });
    expect(act.actItems(project.slug, "new")).toHaveLength(1);
  });

  test("a Task finds its agents by its own id, however many agents there were", async () => {
    const model: Any = await load("tasksmodel.js");
    const off = counted(
      Array.from({ length: 1300 }, (_, i) => ({
        repo: "FleetCommand",
        task: `T${i}`,
        say: `its agent ${i} ended`,
      })),
      "lines",
      ["task"],
    );
    reads.lines = 0;
    for (let i = 0; i < 100; i++)
      expect(
        model.taskAgent({ repo: "FleetCommand", id: `T${i}` }, off)?.say,
      ).toBe(`its agent ${i} ended`);
    expect(model.taskAgent({ repo: "Other", id: "T1" }, off)).toBeNull();
    expect(reads.lines).toBeLessThanOrEqual(1300 * 3);
  });

  test("a half-read plan's Tasks are put in the same order as before", async () => {
    const { idPlace, planView, workPlaces }: Any = await load("planedit.js");
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    for (let round = 0; round < 60; round++) {
      // Ships with their Tasks, and Tasks whose Ship is not read yet; some numbers twice or missing.
      const items: Any[] = [];
      for (let k = 0; k < 12; k++) {
        const under = rnd(3) > 0;
        if (under) items.push({ id: `P1.SS1.SH${k}`, level: "sprint" });
        for (let i = 0; i < rnd(6); i++)
          items.push({
            id: `P1.SS1.SH${k}.T${rnd(90)}x${i}`,
            parent: `P1.SS1.SH${k}`,
            level: "task",
            ref: rnd(5) ? rnd(40) : undefined,
          });
      }
      const view = planView(null, items);
      const num = (x: Any) => x.ref ?? Number.MAX_SAFE_INTEGER;
      const place = (x: Any) => idPlace(x.id);
      // The plain way: of all lists the one whose next Task comes first, the earlier list of two alike.
      const heads = view.mine
        .get("")
        .map((x: Any) =>
          x.level === "sprint" ? [...byRefOf(view.mine.get(x.id) ?? [])] : [x],
        )
        .filter((l: Any[]) => l.length);
      function byRefOf(l: Any[]) {
        return [...l].sort((x, y) =>
          num(x) !== num(y)
            ? num(x) - num(y)
            : place(x) < place(y)
              ? -1
              : place(x) > place(y)
                ? 1
                : 0,
        );
      }
      const want: string[] = [];
      while (heads.length) {
        let best = 0;
        for (let h = 1; h < heads.length; h++) {
          const x = heads[h][0];
          const y = heads[best][0];
          if (num(x) < num(y) || (num(x) === num(y) && place(x) < place(y)))
            best = h;
        }
        want.push(heads[best].shift().id);
        if (!heads[best].length) heads.splice(best, 1);
      }
      expect([...workPlaces(view).keys()]).toEqual(want);
    }
  });

  test("a plan with all of it open draws its first rows, and more on a press", async () => {
    const art: Any = await load("artifacts.js");
    const { ROWS }: Any = await load("planeditview.js");
    herdrMock.setRecordElements(true);
    const items = [
      { id: "P1", level: "epic", title: "Harbour", status: "todo" },
      ...Array.from({ length: 400 }, (_, i) => ({
        id: `P1.T${i}`,
        parent: "P1",
        level: "task",
        title: `Pier ${i}`,
        status: i < 100 ? "done" : "todo",
      })),
    ];
    const rowsIn = (el: Any) => {
      const found = new Set<string>();
      const words: string[] = [];
      let more: Any = null;
      const walk = function walk(x: Any) {
        if (typeof x === "string") words.push(x);
        else if (Array.isArray(x)) for (const c of x) walk(c);
        if (!x?.__ops) return;
        for (const [op, args] of x.__ops) {
          if (op === "id" && /^mp-pt-t98-P1(\.T\d+)?$/.test(args[0]))
            found.add(args[0]);
          if (op === "id" && args[0] === "mp-pe-t98-more-rows") more = x;
          if (op === "child" || op === "children") walk(args[0]);
        }
      };
      walk(el);
      return { rows: found.size, more, text: words.join(" ") };
    };
    const first = rowsIn(art.planTree(theme, items, "t98"));
    expect(first.rows).toBe(ROWS);
    expect(first.text).toContain("100 of 400 tasks done");
    expect(first.more).not.toBeNull();
    const press = first.more.__ops.find(([op]: Any) => op === "on_click")[1][0];
    press(null, { notify: () => {} });
    expect(rowsIn(art.planTree(theme, items, "t98")).rows).toBe(2 * ROWS);
    herdrMock.setRecordElements(false);
  });
});

// The plain way, as it stood before: each question against every later line. What the index gives must be the same.
const threadOf = (e: Any) => (e && (e.thread ?? e.msgId ?? e.id)) || undefined;
const loose = (x: Any) => !x?.thread || x.thread === x.id;
const asks = (q: Any) =>
  Boolean(q) &&
  q.from !== "ty" &&
  !q.fm &&
  q.to === "ty" &&
  counts.asksSomething(q);
function plainAnswer(list: Any[], i: number, answerer: string): Any {
  const e = list[i];
  const later = list.slice(i + 1);
  if (e.type === "approval")
    return (
      later.find(
        (x) =>
          x.answers === e.approvalId ||
          (x.from === "ty" &&
            x.to === e.from &&
            new RegExp(`^(Approved|Rejected) #${e.approvalId}\\b`).test(
              x.text,
            )),
      ) ?? null
    );
  const th = threadOf(e);
  return (
    later.find((x, off) => {
      if (x.from !== "ty") return false;
      if (th != null && threadOf(x) === th && !loose(x)) return true;
      if (x.thread === e.id && x.id !== e.id) return true;
      if (!loose(x)) return false;
      const team = e.from === answerer && (!x.to || x.to === "all");
      if (x.to !== e.from && !team) return false;
      return !list
        .slice(i + 1, i + 1 + off)
        .some((q) => asks(q) && (team || q.from === e.from));
    }) ?? null
  );
}
const flat = (s: Any) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
function plainPage(e: Any, list: Any[]): Any {
  const onPage = /\bon the Decisions page\b/i.test(e.text);
  const id = /\bP\d+\.D\d+\b/i.exec(e.text)?.[0]?.toLowerCase();
  const named = list.filter(
    (d) =>
      (id && d.id.toLowerCase() === id) ||
      (flat(d.title).length >= 12 && flat(e.text).includes(flat(d.title))),
  );
  if (named.length === 1)
    return named[0].at && !named[0].open ? named[0].id : onPage ? "page" : null;
  if (!onPage) return null;
  if (named.length > 1) return "page";
  const then = list.filter(
    (d) => d.open || Date.parse(d.at ?? "") > Date.parse(e.ts),
  );
  return then.length === 1 && !then[0].open ? then[0].id : "page";
}

describe("the index gives what the plain way gave", () => {
  // The same numbers at every run.
  let seed = 7;
  const pick = <T>(l: T[]): T => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return l[Math.floor((seed / 2147483648) * l.length)] as T;
  };
  test("which line answers a question, and whether a newer one replaced it: 300 conversations", () => {
    let answered = 0;
    let replaced = 0;
    for (let n = 0; n < 300; n++) {
      const list: Any[] = [];
      for (let i = 0; i < 25; i++) {
        const from = pick(["ty", "ty", "first-mate", "first-mate", "cmd-1"]);
        const type = from === "ty" ? "message" : pick(["message", "approval"]);
        const thread = pick([null, `m${i}`, "t1", "t2", `m${pick([0, 1, 2])}`]);
        list.push({
          id: `m${i}`,
          ts: at(i),
          type,
          from,
          to:
            from === "ty"
              ? pick(["first-mate", "cmd-1", "all", null])
              : pick(["ty", "ty", "all"]),
          thread,
          ...(type === "approval" ? { approvalId: `a${pick([1, 2])}` } : {}),
          ...(pick([0, 0, 0, 0, 1])
            ? { answers: `a${pick([1, 2])}`, from: "ty" }
            : {}),
          ...(from !== "ty" && pick([0, 0, 0, 1]) ? { fm: true } : {}),
          text: pick([
            "Shall I go on?",
            "It is done.",
            "Approved #a1 now",
            "Rejected #a2",
            "please confirm",
          ]),
        });
      }
      for (let i = 0; i < list.length; i++) {
        const want = plainAnswer(list, i, "first-mate");
        const got = counts.questionAnswer(list, i, { answerer: "first-mate" });
        expect(got?.event ?? null).toBe(want);
        const th = threadOf(list[i]);
        const newer = list
          .slice(i + 1)
          .some((x) => asks(x) && threadOf(x) === th);
        expect(counts.supersededInThread(list, i)).toBe(newer);
        if (want) answered++;
        if (newer) replaced++;
      }
    }
    expect(answered).toBeGreaterThan(1000);
    expect(replaced).toBeGreaterThan(1000);
  });

  test("which decision a message is about: 400 lists", () => {
    const seen: Record<string, number> = {};
    for (let n = 0; n < 400; n++) {
      const list = Array.from({ length: pick([0, 1, 2, 5]) }, (_, i) => ({
        id: `P${i}.D1`,
        title: pick([
          "Which  Lamp goes on the quay",
          "Which lamp goes",
          "Paint the boat house blue",
          "short",
        ]),
        open: pick([true, false, false]),
        at: pick([null, at(5), at(20), at(30)]),
        option: "Red",
      })).map((d) => (d.open ? d : { ...d, at: d.at ?? at(1) }));
      const e = {
        ts: at(10),
        text: pick([
          "My question is on the Decisions page.",
          "P1.D1 is on the Decisions page",
          "About p0.d1: done.",
          "I asked: which lamp goes on the quay? On the Decisions page.",
          "Paint the boat  house blue, or not?",
          "Nothing of the sort.",
        ]),
      };
      const got = counts.decisionsPageAnswer(e, list);
      const want = plainPage(e, list);
      expect(got?.kind === "hold" ? got.decision : (got?.kind ?? null)).toBe(
        want,
      );
      const k = want === null ? "none" : want === "page" ? "page" : "answer";
      seen[k] = (seen[k] ?? 0) + 1;
    }
    expect(Object.keys(seen).sort()).toEqual(["answer", "none", "page"]);
  });

  test("a plan's answered decision closes the question it was asked from", () => {
    const hold = (source: string, words: string) => ({
      state: "answered",
      source,
      answer: { option: "custom", words, at: at(9) },
    });
    const holds = [
      { id: "P1.D1", hold: { state: "open", source: "message:m0" } },
      { id: "P2.D1", hold: hold("message:m0", "first") },
      { id: "P3.D1", hold: hold("approval:a1", "approval") },
    ];
    const q = (o: Any) => ({
      id: "m0",
      ts: at(0),
      type: "message",
      from: "first-mate",
      to: "ty",
      text: "Shall I?",
      ...o,
    });
    const said = (o: Any) => counts.questionAnswer([q(o)], 0, { holds })?.text;
    expect(said({})).toBe("first");
    expect(said({ id: "m9" })).toBeUndefined();
    expect(said({ id: "m9", hold: "p3.d1" })).toBe("approval");
    expect(said({ id: "m9", text: "See P2.D1, shall I?" })).toBe("first");
    expect(said({ id: "m9", type: "approval", approvalId: "a1" })).toBe(
      "approval",
    );
  });
});
