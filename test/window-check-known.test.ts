// `fleetctl window check` (task P30.SS2.SH1.T1): the known-faults file. A line names one page, one place, one exact
// text and an open Task that exists. The fault it names stays red and does not fail the run; anything else fails it.
// No pattern and no blanket: the second review showed a pattern line excuse a raw error and a wrong count.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type Finding,
  faultKey,
  heldPasses,
  holdKnown,
  type KnownFault,
  knownFaultsGrew,
  type PageResult,
  renderReport,
  rowVerdict,
} from "../src/window-check.ts";
import { notSeenText } from "../src/window-check-buttons.ts";
import {
  type CheckResult,
  judgeRuns,
  KNOWN_FAULTS_FILE,
} from "../src/window-check-result.ts";

const finding = (text: string, more: Partial<Finding> = {}): Finding => ({
  rule: "count",
  second: 10,
  part: "view bugs",
  text,
  ...more,
});
const row = (id: string, findings: Finding[]): PageResult => ({
  spec: { id, title: id, go: `fleet-view.go:${id}` },
  captures: [],
  findings,
});
const ZERO = "bugs reported: the window says 0, and fleetctl says 2";
const line = (
  page: string,
  text: string,
  more: Partial<KnownFault> = {},
): KnownFault => ({
  page,
  part: "view bugs",
  text,
  task: "P30.SS2.SH2.T2",
  ...more,
});
/** The plan's Tasks and their status. */
const plan = { "P30.SS2.SH2.T2": "backlog", "P30.SS2.SH9.T1": "done" };

describe("window check: the known-faults file", () => {
  test("a listed fault stays red, is marked with its Task and does not fail the run", () => {
    const rows = [row("bugs", [finding(ZERO)])];
    const held = holdKnown(rows, [line("bugs", ZERO)], plan);
    expect(heldPasses(held)).toBe(true);
    expect(held.used).toEqual([{ line: line("bugs", ZERO), findings: 1 }]);
    expect(rows[0]?.findings[0]?.known).toBe("P30.SS2.SH2.T2");
    expect(rowVerdict(rows[0] as PageResult)).toBe("red");
  });

  test("the text is held word for word: a pattern, a beginning or a dot excuses nothing", () => {
    for (const text of [
      "^bugs reported",
      "bugs reported: the window says 0",
      ".",
      ".*",
      "bugs reported: the window says ., and fleetctl says 2",
    ]) {
      const rows = [row("bugs", [finding(ZERO)])];
      const held = holdKnown(rows, [line("bugs", text)], plan);
      expect(held.fresh).toEqual([
        { page: "bugs", part: "view bugs", text: ZERO },
      ]);
      expect(rows[0]?.findings[0]?.known).toBeUndefined();
      expect(heldPasses(held)).toBe(false);
    }
  });

  test("a line is for its own page and its own place only", () => {
    const rows = [row("tokens", [finding(ZERO)])];
    expect(holdKnown(rows, [line("bugs", ZERO)], plan).fresh.length).toBe(1);
    const side = [row("bugs", [finding(ZERO, { part: "sidebar bugs" })])];
    expect(holdKnown(side, [line("bugs", ZERO)], plan).fresh.length).toBe(1);
  });

  test("a fault no line lists fails the run, also on a page that has a listed one", () => {
    const raw = 'the page (bugs) shows a raw error: "TypeError"';
    const rows = [row("bugs", [finding(ZERO), finding(raw)])];
    const held = holdKnown(rows, [line("bugs", ZERO)], plan);
    expect(held.fresh).toEqual([
      { page: "bugs", part: "view bugs", text: raw },
    ]);
    expect(heldPasses(held)).toBe(false);
  });

  test("a listed fault that is gone is named and holds nothing up; not so for a page that was not visited", () => {
    const held = holdKnown([row("bugs", [])], [line("bugs", ZERO)], plan);
    expect(held.gone).toEqual([line("bugs", ZERO)]);
    expect(heldPasses(held)).toBe(true);
    const other = holdKnown([row("tokens", [])], [line("bugs", ZERO)], plan);
    expect(other.gone).toEqual([]);
    expect(heldPasses(other)).toBe(true);
  });

  test("something not proven fails the run unless a line names it; its row stays not proven", () => {
    const text =
      '2 numbers in the page (bugs) with no expected value: "7", "4"';
    const rows = [row("bugs", [finding(text, { level: "unproven" })])];
    const none = holdKnown(rows, [], plan);
    expect(none.unproven).toEqual([{ page: "bugs", part: "view bugs", text }]);
    expect(none.fresh).toEqual([]);
    expect(heldPasses(none)).toBe(false);
    const held = holdKnown(rows, [line("bugs", text)], plan);
    expect(held.unproven).toEqual([]);
    expect(heldPasses(held)).toBe(true);
    expect(rows[0]?.findings[0]?.known).toBe("P30.SS2.SH2.T2");
    expect(rowVerdict(rows[0] as PageResult)).toBe("not proven");
  });

  test("the check and the landing gate say the same of the same run", () => {
    const aged = (n: number) => `an agent said ${n} m ago is cut off`;
    const at = { part: "view bugs", text: ZERO };
    const open = { "P30.SS2.SH2.T2": "backlog" };
    for (const [found, listed, tasks] of [
      [at, line("bugs", ZERO), open],
      [{ ...at, text: aged(3) }, line("bugs", aged(7)), open],
      [{ ...at, unproven: true as const }, line("bugs", ZERO), open],
      [at, line("bugs", ZERO), { "P30.SS2.SH2.T2": "done" }],
      [at, line("bugs", ZERO), undefined],
      [at, line("bugs@dark", ZERO), open],
      [{ ...at, part: "run" }, line("bugs", ZERO, { part: "run" }), open],
      [undefined, line("bugs", ZERO), open],
      [undefined, line("bugs", ZERO), { "P30.SS2.SH2.T2": "done" }],
    ] as const) {
      const check = holdKnown(
        [
          row(
            "bugs",
            found === undefined
              ? []
              : [
                  finding(found.text, {
                    part: found.part,
                    ...("unproven" in found ? { level: "unproven" } : {}),
                  }),
                ],
          ),
        ],
        [listed],
        tasks,
      );
      const gate = judgeRuns(
        [
          {
            file: "a",
            name: "a",
            text: "",
            result: {
              listed: [{ id: "bugs", title: "Bugs", buttons: [] }],
              rows: ["bugs", "bugs@plain", "bugs@dark"].map((id) => ({
                id,
                title: id,
                picture: { file: "p", sha256: "", bytes: 1 },
                pressed: [],
                findings: id === "bugs" && found !== undefined ? [found] : [],
              })),
            } as unknown as CheckResult,
          },
        ],
        ["bugs"],
        { lines: [listed] },
        tasks,
      );
      expect({ listed, found, passes: heldPasses(check) }).toEqual({
        listed,
        found,
        passes: gate.passes,
      });
    }
  });

  test("a line of yesterday still names today's finding: days, times and shares do not count", () => {
    const text = (day: string, month: string) =>
      `"${day} to 2026-12-28 · 6 requests" (${month}) at 04:39:16, 36%`;
    const at = { page: "project-overview", part: "view" };
    expect(faultKey({ ...at, text: text("2026-12-22", "Dec 22") })).toBe(
      faultKey({ ...at, text: text("2026-12-23", "Dec 23") }),
    );
    expect(faultKey({ ...at, text: "6 requests" })).not.toBe(
      faultKey({ ...at, text: "7 requests" }),
    );
  });

  test("a button that was looked for and not found needs a line, and a line is enough", () => {
    const key = JSON.stringify(["bugs", "view", "mp-x", "", "The x"]);
    const text = notSeenText({ name: "mp-x", what: "The x" });
    const gate = (found: boolean, lines: KnownFault[]) =>
      judgeRuns(
        [
          {
            file: "a",
            name: "a",
            text: "",
            result: {
              listed: [{ id: "bugs", title: "Bugs", buttons: [key] }],
              rows: ["bugs", "bugs@plain", "bugs@dark"].map((id) => ({
                id,
                title: id,
                picture: { file: "p", sha256: "", bytes: 1 },
                pressed: [],
                findings:
                  id === "bugs" && found
                    ? [{ part: "view", text, unproven: true }]
                    : [],
              })),
            } as unknown as CheckResult,
          },
        ],
        ["bugs"],
        { lines },
        { "P30.SS2.SH2.T2": "backlog" },
      );
    const listed = line("bugs", text, { part: "view" });
    // Never looked for: no line covers that.
    expect(gate(false, [listed]).noButton.map((b) => b.what)).toEqual([
      "The x",
    ]);
    expect(gate(true, []).passes).toBe(false);
    expect(gate(true, []).fresh.length).toBe(1);
    expect(gate(true, [listed]).passes).toBe(true);
  });

  test("a fault of the run itself is never excused", () => {
    const text = "the picture after 10 seconds was not taken";
    const rows = [row("bugs", [finding(text, { part: "run" })])];
    const held = holdKnown(rows, [line("bugs", text, { part: "run" })], plan);
    expect(held.fresh.length).toBe(1);
    expect(heldPasses(held)).toBe(false);
  });

  test("a line needs a page, a place, a text and a Task; the Task must be in the plan and open", () => {
    const rows = [row("bugs", [finding(ZERO)])];
    const none = { ...line("bugs", ZERO), task: " " };
    const unknown = line("bugs", ZERO, { task: "P99.SS1.SH1.T1" });
    const closed = line("bugs", ZERO, { task: "P30.SS2.SH9.T1" });
    const place = { page: "bugs", text: ZERO, task: "P30.SS2.SH2.T2" };
    const held = holdKnown(
      rows,
      [none, unknown, closed, place as unknown as KnownFault],
      plan,
    );
    expect(held.bad).toEqual([
      `${JSON.stringify(none)}: a line needs a page, a place, a text and a Task`,
      `${JSON.stringify(unknown)}: the plan has no Task P99.SS1.SH1.T1`,
      `${JSON.stringify(closed)}: the Task P30.SS2.SH9.T1 is done: a closed Task excuses nothing`,
      `${JSON.stringify(place)}: a line needs a page, a place, a text and a Task`,
    ]);
    expect(held.fresh.length).toBe(1);
  });

  test("with no plan to look in, no line can be used", () => {
    const rows = [row("bugs", [finding(ZERO)])];
    const held = holdKnown(rows, [line("bugs", ZERO)], undefined);
    expect(held.bad).toEqual([
      `${JSON.stringify(line("bugs", ZERO))}: the plan could not be read, so the Task could not be looked up`,
    ]);
    expect(held.fresh.length).toBe(1);
  });

  test("a fault of the frame is named once, without the pages it was seen on", () => {
    const text =
      "agents waiting for orders: the window says 2, and the made-up fleet has 1";
    const rows = [
      row("frame", [
        finding(text, { part: "status", on: "on 3 of 37 pages: A, B, C" }),
      ]),
    ];
    const listed = line("frame", text, { part: "status" });
    expect(heldPasses(holdKnown(rows, [listed], plan))).toBe(true);
  });

  test("the report says every excuse, what is new and gone, and what is not proven", () => {
    const open = '1 number in the page (bugs) with no expected value: "7"';
    const rows = [
      row("bugs", [finding(ZERO), finding(open, { level: "unproven" })]),
      row("tokens", [
        finding("secrets: the window says 0", { part: "view secrets" }),
      ]),
    ];
    const held = holdKnown(
      rows,
      [line("bugs", ZERO), line("bugs", "a fault that is gone")],
      plan,
    );
    const html = renderReport({
      at: "2026-12-25T12:00:00.000Z",
      machine: "sample-mac",
      commit: "abc1234",
      truth: {},
      pages: rows,
      held,
    });
    expect(html).toContain("known fault, P30.SS2.SH2.T2");
    expect(html).toContain("The run fails");
    expect(html).toContain("a fault that is gone");
    expect(html).toContain("secrets: the window says 0");
    expect(html).toContain("Not proven");
  });
});

/** The lines of `mine` that main's file, as git has it in `root`, does not have. Undefined: main's cannot be read. */
function grownOnMain(
  root: string,
  mine: KnownFault[],
): KnownFault[] | undefined {
  const got = spawnSync("git", ["show", `origin/main:${KNOWN_FAULTS_FILE}`], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });
  if (got.status !== 0) return undefined;
  return knownFaultsGrew(mine, JSON.parse(got.stdout) as KnownFault[]);
}

describe("window check: the known-faults file may not grow", () => {
  const main = [line("bugs", ZERO)];
  test("the same lines, or fewer, are fine", () => {
    expect(knownFaultsGrew(main, main)).toEqual([]);
    expect(knownFaultsGrew([], main)).toEqual([]);
  });
  test("a new line, a changed text, another page or place is refused", () => {
    const more = [
      line("bugs", ZERO),
      line("bugs", "another fault"),
      line("tokens", ZERO),
      line("bugs", ZERO, { part: "sidebar bugs" }),
    ];
    expect(knownFaultsGrew(more, main)).toEqual(more.slice(1));
  });
  test("a line whose only change is its Task is handed on, and is allowed", () => {
    expect(
      knownFaultsGrew([line("bugs", ZERO, { task: "P31.SS1.SH1.T3" })], main),
    ).toEqual([]);
  });
  test("a changed text under another Task is refused", () => {
    const changed = line("bugs", `${ZERO}!`, { task: "P31.SS1.SH1.T3" });
    expect(knownFaultsGrew([changed], main)).toEqual([changed]);
  });
  test("a line doubled under a second Task is refused, each line of main's counting once", () => {
    const handed = line("bugs", ZERO, { task: "P31.SS1.SH1.T3" });
    const kept = line("bugs", ZERO);
    expect(knownFaultsGrew([kept, handed], main)).toEqual([handed]);
    expect(knownFaultsGrew([handed, kept], main)).toEqual([handed]);
    const second = line("bugs", ZERO, { task: "P31.SS1.SH1.T4" });
    expect(knownFaultsGrew([handed, second], main)).toEqual([second]);
  });

  const file = join(
    import.meta.dir,
    "..",
    "dev",
    "window-check-known-faults.json",
  );
  const mine = JSON.parse(readFileSync(file, "utf8")) as KnownFault[];
  test("the file in dev/ is a list of lines, each with a page, a place, an exact text and a Task", () => {
    expect(Array.isArray(mine)).toBe(true);
    for (const l of mine) {
      expect(Object.keys(l).sort()).toEqual(["page", "part", "task", "text"]);
      expect(l.task).toMatch(/^P\d+(\.[A-Z]+\d+)+$/);
      expect(l.text.length).toBeGreaterThan(10);
      expect(l.part).not.toBe("run");
    }
    expect(new Set(mine.map((l) => JSON.stringify(l))).size).toBe(mine.length);
  });
  test("the file in dev/ has no line that main's file does not have", () => {
    // Skipped only where git has no main to read.
    expect(grownOnMain(join(import.meta.dir, ".."), mine) ?? []).toEqual([]);
  });
  test("a line is growth when main's list is empty too, and only a main that cannot be read is skipped", () => {
    const root = mkdtempSync(join(tmpdir(), "known-faults-"));
    const git = (...args: string[]) => {
      const r = spawnSync("git", args, {
        cwd: root,
        encoding: "utf8",
        windowsHide: true,
      });
      if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
    };
    try {
      git("init", "-q");
      const added = line("bugs", ZERO);
      expect(grownOnMain(root, [added])).toBeUndefined();
      const list = join(root, KNOWN_FAULTS_FILE);
      mkdirSync(dirname(list), { recursive: true });
      writeFileSync(list, "[]\n");
      git("add", "-A");
      const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
      git(...who, "commit", "-q", "--no-verify", "-m", "an empty list");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      expect(grownOnMain(root, [added])).toEqual([added]);
      expect(grownOnMain(root, [])).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
