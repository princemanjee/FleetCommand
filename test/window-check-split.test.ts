// `fleetctl window check --split <n>` (task P30.SS2.SH1.T5): the pages of one check shared out over windows side by
// side. Nothing may be lost by it: every page, every button of the frame and every fault put in is in one share, and
// the records put together are judged as one window's would be.
import { afterAll, describe, expect, test } from "bun:test";
import type { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProofWindow, WINDOW_MARK } from "../dev/proof-window.ts";
import {
  frameRules,
  joinRecords,
  type RunRecord,
  readRecord,
  shareOut,
  writeRecord,
} from "../dev/window-check-split.ts";
import { type Capture, judgeRun, type PageSpec } from "../src/window-check.ts";
import {
  type ButtonRule,
  type ButtonsRow,
  RULES,
} from "../src/window-check-buttons.ts";
import { WINDOW_FAULTS } from "../src/window-check-faults.ts";
import { PAGE_LINES } from "../src/window-check-list.ts";

const dir = mkdtempSync(join(tmpdir(), "wc-split-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PAGES = PAGE_LINES.map((l) => l.page).filter((p) => p !== "frame");
const FAULTS = WINDOW_FAULTS.map((f) => f.id);

const cap = (view: string, status: string[], header = "Head"): Capture => ({
  second: 10,
  at: 10,
  picture: `${view}.png`,
  parts: [
    { part: `view ${view}`, words: ["a", "b", "c"] },
    { part: "header", words: [header] },
    { part: "sidebar", words: ["side"] },
    { part: "chat", words: ["chat"] },
    { part: "status", words: status },
    { part: "lcars-bottom", words: ["bottom"] },
  ] as Capture["parts"],
  cut: [],
});
const spec = (id: string): PageSpec => ({ id, title: id, go: id, view: id });
const emptyRow = (): ButtonsRow => ({
  pressed: [],
  skipped: [],
  alike: new Map(),
  unwritten: [],
  notSeen: [],
});
const record = (over: Partial<RunRecord>): RunRecord => ({
  tree: "/t",
  notes: [],
  runFaults: [],
  truth: {},
  known: { texts: [] },
  agents: [],
  results: [],
  inLooks: [],
  broken: [],
  buttons: new Map(),
  ...over,
});

describe("window check --split: the shares", () => {
  test("every page, frame button and fault is in exactly one share, for any number of windows", () => {
    for (const n of [1, 2, 3, 5, 8, 16]) {
      const shares = shareOut(n, PAGES, { press: "all", faults: FAULTS });
      expect(shares.length).toBe(n);
      expect(shares.flatMap((s) => s.pages).sort()).toEqual([...PAGES].sort());
      expect(shares.flatMap((s) => s.faults).sort()).toEqual(
        [...FAULTS].sort(),
      );
      // The frame's buttons stay in their order: each stretch begins where the one before ends.
      let from = 0;
      for (const s of shares) {
        expect(s.frame[0]).toBe(from);
        expect(s.frame[1]).toBeGreaterThanOrEqual(from);
        from = s.frame[1];
      }
      expect(from).toBe(frameRules().length);
    }
  });

  // The Mailbox's "Approve" answers the made-up fleet's one question. In a run of three windows the arrow up in the chat came
  // after it in the same window and found no question to mark (28 Dec 2026).
  test("no window answers the one question before a button of the frame that needs it", () => {
    const names = frameRules().map((r) => r.name);
    expect(names).toContain("keys:HvChatList");
    expect(names).toContain("mp-c-qa-*");
    for (const n of [3, 4, 5, 6, 8]) {
      const shares = shareOut(n, PAGES, { press: "all", faults: [] });
      const mail = shares.find((s) => s.pages.includes("mailbox"));
      const mine = names.slice(...(mail?.frame ?? [0, 0]));
      expect([n, mine.includes("keys:HvChatList")]).toEqual([n, false]);
      expect([n, mine.includes("mp-c-qa-*")]).toEqual([n, false]);
      expect(shares.map((s) => s.n)).toEqual(shares.map((_, i) => i + 1));
    }
  });

  test("no more windows than pages, and no frame buttons where only the pages' are pressed", () => {
    const shares = shareOut(8, ["bugs", "map"], { press: "page", faults: [] });
    expect(shares.length).toBe(2);
    expect(shares.every((s) => s.frame[0] === s.frame[1])).toBe(true);
  });
});

describe("window check --split: windows side by side", () => {
  test("a hidden Mac window knows its own program among those opened in the same second, and never another", () => {
    const APP = "/x/Herdr.app/Contents/MacOS/herdr-app";
    // Each `open` starts one program, and somebody else's (41) starts in the same moment.
    const open = (mine: boolean) => {
      let env = "";
      const run = (cmd: string, args: string[]) => {
        let stdout = "";
        if (cmd === "open")
          env = args.find((a) => a.startsWith(`${WINDOW_MARK}=`)) ?? "";
        else if (cmd === "ps" && args.includes("-axo"))
          stdout = env ? `41 ${APP}\n42 ${APP}\n` : "";
        else if (cmd === "ps")
          stdout =
            args.at(-1) === "42" && mine
              ? `${APP} HOME=/x ${env}`
              : `${APP} HOME=/x ${WINDOW_MARK}=another`;
        return { status: 0, stdout, stderr: "" };
      };
      return openProofWindow({
        app: APP,
        env: {},
        name: "wc",
        platform: "darwin",
        spawnSync: run as unknown as typeof spawnSync,
        helper: { file: "/x/helper.dylib", isIn: () => true },
        appCopy: (b) => b,
      });
    };
    expect(open(true).pid).toBe(42);
    expect(open(false).pid).toBeUndefined();
  });
});

describe("window check --split: the records", () => {
  test("a record is read back as it was written, its buttons with the check's own lines", () => {
    const rule = RULES.find((r) => r.page === "bugs") as ButtonRule;
    const buttons: ButtonsRow = {
      ...emptyRow(),
      pressed: [
        {
          rule,
          control: { kind: "button", name: "x" },
          out: [],
          wrong: ["nothing changed"],
        },
      ],
      alike: new Map([[rule, 2]]),
      notSeen: [rule],
    };
    const file = join(dir, "record.json");
    writeRecord(
      file,
      record({
        results: [{ spec: spec("bugs"), captures: [cap("bugs", ["s"])] }],
        inLooks: [
          [{ spec: spec("bugs@plain"), captures: [cap("bugs", ["s"])] }],
        ],
        buttons: new Map([["bugs", buttons]]),
      }),
    );
    const specs = new Map(
      ["bugs", "bugs@plain"].map((id) => [id, spec(id)] as const),
    );
    const back = readRecord(file, specs);
    expect(back.results[0]?.spec).toBe(specs.get("bugs") as PageSpec);
    expect(back.inLooks[0]?.[0]?.spec.id).toBe("bugs@plain");
    const b = back.buttons.get("bugs") as ButtonsRow;
    expect(b.pressed[0]?.rule).toBe(rule);
    expect(b.pressed[0]?.wrong).toEqual(["nothing changed"]);
    expect(b.alike.get(rule)).toBe(2);
    expect(b.notSeen).toEqual([rule]);
    expect(() => readRecord(file, new Map())).toThrow("no page bugs");
  });

  test("the frame's row sees every window's pages, and each page is held against its own window's fleet", () => {
    const bad = ["CPU –"];
    const parts = [
      record({
        truth: { bugs: 1 },
        results: [{ spec: spec("bugs"), captures: [cap("bugs", ["fine"])] }],
      }),
      record({
        truth: { bugs: 2 },
        results: [{ spec: spec("map"), captures: [cap("map", bad)] }],
      }),
    ];
    const one = joinRecords(parts, ["map", "bugs"]);
    expect(one.results.map((r) => [r.spec.id, r.truth.bugs])).toEqual([
      ["map", 2],
      ["bugs", 1],
    ]);
    const frame = judgeRun(one.results, one.truth, one.known).rows[0];
    const dash = frame?.findings.find((f) => f.rule === "no value");
    expect(dash?.text).toBe("the status bar shows a dash for a value");
    expect(dash?.on).toContain("map");
  });

  test("a fault of the header on three pages is the frame's, also where three windows saw one each", () => {
    const old = "Updating…";
    const ids = ["bugs", "map", "topology"];
    const parts = ids.map((id) =>
      record({
        results: [{ spec: spec(id), captures: [cap(id, ["s"], old)] }],
      }),
    );
    const whole = record({ results: parts.flatMap((p) => p.results) });
    const rows = (rs: RunRecord[]) => {
      const j = joinRecords(rs, ids);
      return judgeRun(j.results, j.truth, j.known).rows.map((r) => [
        r.spec.id,
        r.findings.map((f) => f.text),
      ]);
    };
    expect(rows(parts)).toEqual(rows([whole]));
    expect(JSON.stringify(rows(parts)[0])).toContain("Updating");
  });

  test("the frame's buttons of several windows are one row; what one of them saw is not 'not on the page'", () => {
    const [a, b] = frameRules() as [ButtonRule, ButtonRule];
    const skip = RULES.find(
      (r) => r.page === "frame" && r.skip !== undefined,
    ) as ButtonRule;
    const pressed = (rule: ButtonRule) => ({
      rule,
      control: { kind: "button", name: rule.name },
      out: [],
      wrong: [],
    });
    const parts = [
      record({
        buttons: new Map([
          ["frame", { ...emptyRow(), pressed: [pressed(a)], notSeen: [skip] }],
        ]),
      }),
      record({
        buttons: new Map([
          [
            "frame",
            {
              ...emptyRow(),
              notSeen: [b],
              skipped: [
                { rule: skip, control: { kind: "button", name: skip.name } },
              ],
            },
          ],
        ]),
      }),
    ];
    const row = joinRecords(parts, []).buttons.get("frame") as ButtonsRow;
    expect(row.pressed.map((p) => p.rule)).toEqual([a]);
    expect(row.skipped.map((s) => s.rule)).toEqual([skip]);
    expect(row.notSeen).toEqual([b]);
  });

  test("what failed in any window is a fault of the whole check", () => {
    const j = joinRecords(
      [record({ runFaults: ["x"] }), record({ runFaults: ["x", "y"] })],
      [],
    );
    expect(j.runFaults).toEqual(["x", "y"]);
  });
});
