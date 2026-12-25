// Task P21.SS2.SH1.T2: the Comments tab of a board card. A comment goes out as `task note`, and the owner's notes, the
// agent's reports and the system's lines come back from `task comments`, with the receipts in words.
// The same on macOS and Windows: bun test test/fleet-view-card-comments.test.ts
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { commentKind } from "../src/task-comments.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const gpuiBase = "gpui-base"; // the stand-in from herdr-mod-mock.ts; no types for it here
const base: Any = await import(gpuiBase);
const m: Any = await import(mod("planmodel.js"));
const plan: Any = await import(mod("planview.js"));
const keep: Any = await import(mod("ownerkeep.js"));

describe("the model", () => {
  test("the calls", () => {
    expect(m.commentsCall("T1", "/r")).toEqual([
      ["task", "comments", "T1"],
      { json: true, root: "/r" },
    ]);
    // The words are one argument with their option, so no word of them is ever read as one.
    expect(
      m.commentCall("T1", "--hello", "/r", "2026-12-25T10:00:00.000Z"),
    ).toEqual([
      ["task", "note", "T1", "--text=--hello"],
      {
        at: "2026-12-25T10:00:00.000Z",
        by: "admiral",
        root: "/r",
      },
    ]);
    expect(m.commentCountsCall("/r")).toEqual([
      ["task", "comments"],
      { counts: true, json: true, root: "/r" },
    ]);
  });
  test("the kind of a comment is the one fleetctl gives", () => {
    for (const by of [
      "admiral",
      "ty",
      "Owner",
      "fleet-admiral",
      "system",
      "fleetctl",
      "watcher",
      "cmd-T1",
      "alice",
      "proof",
    ])
      expect(`${by} ${m.commentKind(by)}`).toBe(`${by} ${commentKind(by)}`);
  });
  test("an owner's comment says where it has got to, a report its state", () => {
    const row = (c: object) => m.commentRows([c])[0];
    const mine = { kind: "owner", by: "ty", text: "x", source: "note" };
    expect(row(mine)).toMatchObject({
      who: "Fleet Admiral",
      foot: "on the card; not sent through the inbox",
    });
    // Not sent, or stuck: the reason, in normal text.
    expect(row({ ...mine, notSent: "no agent is running" })).toMatchObject({
      foot: "Saved on the card, not sent: no agent is running",
      warn: true,
    });
    expect(
      row({ ...mine, receipt: { state: "accepted", stuck: "it has ended" } }),
    ).toMatchObject({ foot: "Not delivered yet: it has ended", warn: true });
    expect(row({ ...mine, receipt: { state: "accepted" } }).warn).toBe(false);
    expect(row({ ...mine, receipt: { state: "delivered" } }).foot).toBe(
      "delivered to the agent",
    );
    expect(
      row({ kind: "agent", by: "cmd-T1", source: "report", state: "done" }),
    ).toMatchObject({ who: "cmd-T1", foot: "report: done" });
    expect(row({ kind: "system", by: "system", text: "s" }).foot).toBe("");
    expect(m.commentRows(null)).toEqual([]);
  });
});

test("the toast after a comment says what fleetctl did with it", () => {
  expect(
    m.commentToast("T1", "ok\nsent to T1's agent on pc as message 0001"),
  ).toEqual([
    "Comment sent",
    "Sent to T1's agent on pc as message 0001",
    "success",
  ]);
  expect(
    m.commentToast("T1", "ok\nnot sent: no agent is running on this Task"),
  ).toEqual([
    "Comment saved, not sent",
    "No agent is running on this Task. It is on the card of T1.",
    "info",
  ]);
  expect(m.commentToast("T1", "ok")[0]).toBe("Comment saved, not sent");
});

test("a failure is told in plain words, with what to do; the raw text is kept apart", () => {
  const plain = /[/\\{}]|JSON|ENO|EACC|exit code|fleetctl/;
  for (const [err, what] of [
    [
      "/x/plan.json is not valid JSON: JSON Parse error: Expected '}'",
      "damaged",
    ],
    ["fleetctl task note on pc did not answer within 60 s (exit 124).", "time"],
    ["EACCES: permission denied, open '/x/plan.json'", "save"],
    ["ENOSPC: no space left on device, write", "save"],
    ["no such item: T1", "no longer in the plan"],
    ["exit code 1", "could not be saved"],
    ["", "could not be saved"],
  ] as const) {
    const s = m.commentTrouble(err, "send");
    expect(s.what).toContain(what);
    expect(`${s.what} ${s.todo}`).not.toMatch(plain);
    expect(s.todo).toContain("still in the box");
    expect(s.raw).toBe(err);
    const r = m.commentTrouble(err, "read");
    expect(`${r.what} ${r.todo}`).not.toMatch(plain);
    expect(r.todo).not.toContain("in the box");
  }
  // The same for a comment that was saved but not sent.
  const why =
    "could not see whether an agent is running (connect ENOENT /x/hc.sock)";
  const c = { kind: "owner", by: "ty", text: "x", source: "note" };
  expect(m.commentRows([{ ...c, notSent: why }])[0]).toMatchObject({
    foot: "Saved on the card, not sent: could not see whether an agent is running",
    raw: "connect ENOENT /x/hc.sock",
  });
  expect(m.commentToast("T1", `ok\nnot sent: ${why}`)[1]).toBe(
    "Could not see whether an agent is running. It is on the card of T1.",
  );
});

describe("the tab", () => {
  const items = [
    { id: "P1", level: "epic", title: "Planet" },
    { id: "F1", level: "feature", parent: "P1", title: "Station" },
    { id: "S1", level: "sprint", parent: "F1", title: "Ship" },
    {
      id: "T1",
      level: "task",
      parent: "S1",
      title: "Card",
      status: "doing",
      notes: [{ ts: "2026-12-01T00:00:00Z", by: "ty", text: "old words" }],
    },
  ];
  const calls: string[][] = [];
  const made = base.InputState.new;
  let answer: Any[] = [];
  let failNote = false;
  let failKeep = false;
  const RAW = "/r/plan.json is not valid JSON: JSON Parse error";
  let counts: Any = {};
  beforeEach(() => {
    calls.length = 0;
    answer = [];
    failNote = false;
    failKeep = false;
    counts = {};
    const down = () => {
      throw new Error("EROFS: /k/inputs.jsonl");
    };
    keep.setBackupForTest({
      append: async (rec: Any) =>
        failKeep ? down() : calls.push(["KEPT", rec.text]),
      read: async () => [],
    });
    base.InputState.new = () => {
      let v = "";
      return {
        value: () => v,
        set_value: (x: string) => {
          v = x;
        },
        on: () => {},
        focus: () => {},
      };
    };
    mock.setExecHandler(async (_c: string, args: string[] = []) => {
      const a = [...args];
      calls.push(a);
      if (a.includes("first"))
        return failKeep
          ? { code: 1, stdout: "", stderr: "EROFS: /k/inputs.jsonl" }
          : { code: 0, stdout: '{"first":true}', stderr: "" };
      if (a.includes("note"))
        return failNote
          ? { code: 1, stdout: "", stderr: `fleetctl task note: ${RAW}` }
          : { code: 0, stdout: "ok\nsent to T1's agent as message 0001" };
      if (a.includes("--counts"))
        return { code: 0, stdout: JSON.stringify(counts), stderr: "" };
      if (a.includes("comments"))
        return { code: 0, stdout: JSON.stringify(answer), stderr: "" };
      return { code: 0, stdout: "[]", stderr: "" };
    });
  });
  afterAll(() => {
    base.InputState.new = made;
    mock.setRecordElements(false);
    mock.sharedStore.delete("mp.planCmd");
  });

  const cx: Any = {
    notify() {},
    timer: { after() {} },
    spawn: (f: Any) => f(cx),
  };
  const t = new Proxy({}, { get: () => "#000000" });
  const p = { slug: "local:D", name: "D", path: "/r", planItems: items };
  const settle = () => new Promise((r) => setTimeout(r, 60));
  const words = (el: Any): string =>
    typeof el === "string"
      ? el
      : Array.isArray(el)
        ? el.map(words).join("\n")
        : (el?.__ops ?? [])
            .filter(([n]: Any) => n === "child" || n === "children")
            .map(([, a]: Any) => words(a[0]))
            .join("\n");
  const command = (c: object) =>
    mock.sharedStore.set("mp.planCmd", { id: "T1", at: Date.now(), ...c });
  const opened = async (c: object) => {
    const host: Any = {};
    plan.planTab(host, t, p, cx);
    await settle();
    command(c);
    plan.planTab(host, t, p, cx);
    await settle();
    return host;
  };
  const shown = (host: Any) => {
    mock.setRecordElements(true);
    try {
      return words(plan.planTab(host, t, p, cx));
    } finally {
      mock.setRecordElements(false);
    }
  };

  // The element with this id, as drawn.
  const byId = (el: Any, id: string): Any => {
    if (Array.isArray(el)) {
      for (const x of el) {
        const got = byId(x, id);
        if (got) return got;
      }
      return null;
    }
    const ops = el?.__ops ?? [];
    if (ops.some(([n, a]: Any) => n === "id" && a[0] === id)) return el;
    for (const [n, a] of ops)
      if (n === "child" || n === "children") {
        const got = byId(a[0], id);
        if (got) return got;
      }
    return null;
  };
  const press = (el: Any) =>
    el.__ops.find(([n]: Any) => n === "on_click")[1][0](null, cx);
  /** The words are in the box and the owner presses Comment. */
  const send = async (host: Any, text: string) => {
    host.planStates["local:D"].commentBoxes.T1.set_value(text);
    mock.setRecordElements(true);
    let drawn: Any;
    try {
      drawn = plan.planTab(host, t, p, cx);
    } finally {
      mock.setRecordElements(false);
    }
    press(byId(drawn, "mp-plan-comment-send"));
    await settle();
  };

  test("a line comment of the Changes tab is said once: its note asks for no second send", async () => {
    const review: Any = await import(mod("review.js"));
    const was = base.TextareaState.new;
    let submit: Any;
    base.TextareaState.new = () => ({
      value: () => "why?",
      set_value: () => {},
      set_auto_grow: () => {},
      focus: () => {},
      on: (_e: string, f: Any) => {
        submit = f;
      },
    });
    const diff = {
      branch: "b",
      files: [
        {
          path: "a.txt",
          status: "modified",
          additions: 1,
          deletions: 0,
          diff: "@@ -0,0 +1 @@\n+x",
        },
      ],
    };
    mock.setExecHandler(async (_c: string, args: string[] = []) => {
      calls.push([...args]);
      return args.includes("diff")
        ? { code: 0, stdout: JSON.stringify(diff), stderr: "" }
        : { code: 0, stdout: "ok", stderr: "" };
    });
    try {
      const x = {
        id: "T1",
        agent: "cmd-T1",
        worktree: { branch: "b" },
        notes: [],
      };
      (globalThis as Any).__fvSpacedocks.set(p.slug, { ...p, local: true });
      review.devChanges(p.slug, "T1", "open");
      await settle();
      mock.setRecordElements(true);
      const drawn = review.worktreeDiff({}, t, p, x);
      mock.setRecordElements(false);
      press(byId(drawn, "mp-wt-l-1"));
      submit({}, cx);
      await settle();
    } finally {
      mock.setRecordElements(false);
      base.TextareaState.new = was;
      (globalThis as Any).__fvSpacedocks.delete(p.slug);
    }
    const notes = calls.filter((a) => a.includes("note"));
    expect(notes.length).toBe(1);
    expect(notes[0]).toContain("Comment on a.txt:1: why?");
    expect(notes[0]).toContain("--no-send");
  });

  test("shows what fleetctl answers: the owner's words, the agent's report and the system's line", async () => {
    answer = [
      { kind: "system", by: "system", text: "Dispatched", source: "dispatch" },
      {
        kind: "owner",
        by: "ty",
        text: "blue please",
        source: "note",
        receipt: { state: "completed" },
      },
      {
        kind: "agent",
        by: "cmd-T1",
        text: "it is blue",
        source: "report",
        state: "done",
      },
    ];
    const host = await opened({ tab: "comments" });
    expect(host.planStates["local:D"].tab).toBe("comments");
    shown(host); // the draw that asks for the comments
    await settle();
    const text = shown(host);
    for (const w of [
      "Dispatched",
      "blue please",
      "the agent has finished with it",
      "it is blue",
      "report: done",
    ])
      expect(text).toContain(w);
  });

  test("a comment is kept, sent as the owner's note, and leaves the box empty", async () => {
    const host = await opened({ tab: "comments" });
    await send(host, "use blue");
    const note = calls.find((a) => a.includes("note")) ?? [];
    expect(note.join(" ")).toContain("task note T1 --text=use blue");
    expect(note.join(" ")).toContain("--by admiral");
    const kept = calls.findIndex((a) => a[0] === "KEPT" && a[1] === "use blue");
    expect(kept).toBeGreaterThanOrEqual(0);
    expect(kept).toBeLessThan(calls.indexOf(note));
    expect(host.planStates["local:D"].commentBoxes.T1.value()).toBe("");
  });

  test("a comment that cannot be kept is not sent, and stays in the box", async () => {
    failKeep = true;
    const host = await opened({ tab: "comments" });
    await send(host, "use blue");
    expect(calls.some((a) => a.includes("note"))).toBe(false);
    expect(host.planStates["local:D"].commentBoxes.T1.value()).toBe("use blue");
    const text = shown(host);
    expect(text).toContain("could not be kept on this computer");
    expect(text).not.toContain("inputs.jsonl");
  });

  test("no window command sends words as the owner: only his typing and his press do", async () => {
    const palette: Any = await import(mod("palette.js"));
    const host = await opened({ tab: "comments" });
    for (const c of ["plan-comment:T1|not his", "plan-comments:T1|not his"]) {
      palette.runCommand(c);
      plan.planTab(host, t, p, cx);
      await settle();
    }
    // Nor words put straight into what the command leaves for the page.
    command({ tab: "comments", text: "not his" });
    plan.planTab(host, t, p, cx);
    await settle();
    expect(calls.some((a) => a.includes("note"))).toBe(false);
    expect(host.planStates["local:D"].commentBoxes.T1.value()).toBe("");
    // The button, as he presses it.
    await send(host, "his own");
    expect(calls.filter((a) => a.includes("note")).length).toBe(1);
  });

  test("a comment that was refused stays in the box", async () => {
    failNote = true;
    const host = await opened({ tab: "comments" });
    await send(host, "use blue");
    expect(host.planStates["local:D"].commentBoxes.T1.value()).toBe("use blue");
    // Sent again, it carries the same time, so fleetctl writes it once; other words are another comment.
    const at = () => {
      const a = calls.filter((x) => x.includes("note")).at(-1) ?? [];
      return a[a.indexOf("--at") + 1];
    };
    const first = at();
    expect(new Date(first as string).toISOString()).toBe(first as string);
    await send(host, "use blue");
    expect(at()).toBe(first);
    await send(host, "use red");
    expect(at()).not.toBe(first);
  });

  test("a refused comment is told in plain words on the card, and Details shows the raw text", async () => {
    failNote = true;
    const host = await opened({ tab: "comments" });
    await send(host, "use blue");
    const before = shown(host);
    expect(before).toContain("plan file is damaged");
    expect(before).toContain("still in the box");
    expect(before).toContain("Details");
    expect(before).not.toContain("plan.json");
    command({ tab: "comments", details: true });
    plan.planTab(host, t, p, cx);
    await settle();
    expect(shown(host)).toContain(RAW);
    // Sent at last: the error goes.
    failNote = false;
    await send(host, "use blue");
    const after = shown(host);
    expect(after).not.toContain("damaged");
    expect(after).not.toContain("Details");
  });

  test("the card's number is the number of rows in its tab, and follows it", async () => {
    const row = (text: string) => ({
      kind: "agent",
      by: "cmd-T1",
      text,
      source: "report",
      state: "done",
    });
    counts = { T1: 3 };
    answer = [row("a"), row("b"), row("c")];
    const host = await opened({ tab: "comments" });
    shown(host);
    await settle();
    expect(shown(host)).toContain("Comments (3)");
    // One more arrives while the tab is open: its own read counts.
    answer = [...answer, row("d")];
    host.planStates["local:D"].comments.T1.at = 1;
    shown(host);
    await settle();
    expect(shown(host)).toContain("Comments (4)");
    // The tab is left; the board's own read is the later one.
    counts = { T1: 6 };
    host.planStates["local:D"].commentCounts.at = 1;
    host.planStates["local:D"].comments.T1.at = 1;
    host.planStates["local:D"].tab = "detail";
    shown(host);
    await settle();
    expect(shown(host)).toContain("Comments (6)");
  });
});
