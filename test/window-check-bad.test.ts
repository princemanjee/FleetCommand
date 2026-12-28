// The bad days of `fleetctl window check` (task P30.SS2.SH1.T4): what is judged from the words of each part of the window
// while the store is slow, silent and back, after a restart, under load and with the First Mate busy; and the stand-in
// screens of the two idle agents. No window is opened here.
import { describe, expect, test } from "bun:test";
import { promptHolds } from "../src/prompt-idle.ts";
import {
  badVerdict,
  cutDraws,
  idleScreen,
  judgeBad,
  newNothing,
  PLAYS,
  renderBadReport,
  settled,
} from "../src/window-check-bad.ts";

// The chat of these pictures is open: it has its box to write in.
const part = (name: string, words: string[]) => ({
  part: name,
  words,
  drawing: false,
  ...(name === "chat" && words.length > 2
    ? { controls: [{ kind: "field", name: "field:Message the team" }] }
    : {}),
});
const PAGE = [
  "Decisions",
  "2 waiting on you",
  "Deploy to staging on every merge?",
  "Record decision",
  "Keep the old home page?",
];
const CHAT = ["team", "When will the delivery date show?", "Friday."];
const LIVE = "Live · 812 values · as of 10:02";
const AWAY = "Live store not answering, last values as of 10:02";
const BANNER =
  "as of 10:02 · the live store is not answering; these are the last values";

const shot = (view: string[], chat: string[], status: string) => [
  part("view decisions", view),
  part("chat", chat),
  part("status", [status]),
];
const BASE = shot(PAGE, CHAT, LIVE);
const rules = (name: Parameters<typeof judgeBad>[0], now: typeof BASE) =>
  judgeBad(name, BASE, now).map((f) => f.rule);

describe("the plays", () => {
  test("every bad day the ticket names is played, each said in one line", () => {
    expect(PLAYS.map((p) => p.id)).toEqual([
      "normal",
      "slow",
      "silent",
      "back",
      "restart",
      "restart-silent",
      "load",
      "busy",
    ]);
    for (const p of PLAYS) expect(p.how).not.toContain("\n");
  });
});

describe("while the store is away", () => {
  test("last content, its time and the status bar's word are green", () => {
    const now = shot([BANNER, ...PAGE], [BANNER, ...CHAT], AWAY);
    expect(rules("silent", now)).toEqual([]);
  });
  test("an empty page or chat is red", () => {
    expect(rules("silent", shot([BANNER], [BANNER], AWAY))).toContain("empty");
    expect(rules("silent", shot(["Reading…"], CHAT, AWAY))).toContain("empty");
  });
  test("a page that lost most of what it showed is red", () => {
    const now = shot([BANNER, "Decisions"], [BANNER, ...CHAT], AWAY);
    expect(rules("silent", now)).toContain("content lost");
  });
  test("figures that only moved on are still the same content", () => {
    const moved = PAGE.map((w) => w.replace("2", "1"));
    const now = shot([BANNER, ...moved], [BANNER, ...CHAT], AWAY);
    expect(rules("silent", now)).toEqual([]);
  });
  test("a new claim of nothing is red", () => {
    const now = shot([BANNER, ...PAGE, "No decisions yet"], CHAT, AWAY);
    expect(rules("silent", now)).toContain("none");
  });
  test("a count of none that is true of the plan is not a claim of nothing", () => {
    const counts = [...PAGE, "Nothing blocked", "no task"];
    const now = shot([BANNER, ...counts], [BANNER, ...CHAT], AWAY);
    expect(rules("silent", now)).toEqual([]);
    const gone = shot(
      [BANNER, ...PAGE, "sample-mac hosts no service."],
      [BANNER, ...CHAT],
      AWAY,
    );
    expect(rules("silent", gone)).toEqual(["none"]);
  });
  test("on the good day only a new claim of nothing is held against the first visit", () => {
    const later = shot(["Other tab", "Loading…"], CHAT, LIVE);
    expect(newNothing(BASE, later)).toEqual([]);
    const none = shot(["sample-mac hosts no service."], CHAT, LIVE);
    expect(newNothing(BASE, none).map((f) => f.rule)).toEqual(["none"]);
  });
  test("a page or chat that does not say how old it is, is red", () => {
    const found = judgeBad("silent", BASE, shot(PAGE, CHAT, AWAY));
    expect(
      found.filter((f) => f.rule === "no time").map((f) => f.part),
    ).toEqual(["view", "chat"]);
  });
  test("a status bar that still says Live is red", () => {
    const now = shot([BANNER, ...PAGE], [BANNER, ...CHAT], LIVE);
    expect(rules("restart-silent", now)).toEqual(["still live"]);
  });
  test("grey bars in place of the page are an empty page, also on the good day", () => {
    const grey = [
      { ...part("view decisions", []), marks: ["skeleton"] },
      BASE[1],
      BASE[2],
    ] as typeof BASE;
    expect(judgeBad("normal", grey, grey).map((f) => f.rule)).toEqual([
      "empty",
    ]);
    expect(settled(grey)).toBe(false);
    expect(settled(BASE)).toBe(true);
  });
  test("a chat folded to its strip of agents, with no box to write in, is not judged", () => {
    const strip = [
      BASE[0],
      part("chat", ["P1", "team"]),
      BASE[2],
    ] as typeof BASE;
    const now = shot([BANNER, ...PAGE], ["team"], AWAY);
    expect(judgeBad("silent", strip, now)).toEqual([]);
  });
  test("a chat the page's layout hides is not judged", () => {
    const now = [
      part("view decisions", [BANNER, ...PAGE]),
      part("status", [AWAY]),
    ];
    const base = [BASE[0], BASE[2]] as typeof BASE;
    expect(judgeBad("silent", base, now)).toEqual([]);
  });
});

describe("when the store answers", () => {
  test("back: Live again, with no banner left", () => {
    expect(rules("back", BASE)).toEqual([]);
    expect(rules("back", shot([BANNER, ...PAGE], CHAT, AWAY))).toEqual([
      "not live",
    ]);
  });
  test("a part cut off while drawing is red", () => {
    const now = shot(
      [...PAGE, "This view could not be re-rendered: interrupted"],
      CHAT,
      LIVE,
    );
    expect(rules("load", now)).toContain("interrupted");
  });
  test("a draw Herdr stopped while the page was open is red, though the words say nothing of it", () => {
    const before = { header: 1, "view dashboard": 2 };
    const after = {
      header: 1,
      "view dashboard": 3,
      "view tasks": 1,
      chat: 1,
    };
    expect(cutDraws(before, after, "dashboard").map((f) => f.part)).toEqual([
      "view dashboard",
      "chat",
    ]);
    expect(cutDraws(after, after, "dashboard")).toEqual([]);
  });
  test("a loading line that stands on the page is red, though not under a slow store", () => {
    const now = shot([...PAGE, "Loading plans…"], CHAT, LIVE);
    expect(rules("load", now)).toEqual(["loading"]);
    expect(rules("slow", now)).toEqual([]);
  });
});

describe("the two idle agents", () => {
  const plain = (s: string) =>
    s
      // biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences are what is removed
      .replace(/\x1b\[[0-9;:?]*[A-Za-z]/g, "")
      .replaceAll("\r\n", "\n");
  test("one screen holds nothing, the other only a grey suggested line", () => {
    const empty = idleScreen("");
    const grey = idleScreen("run the tests again");
    expect(promptHolds(plain(empty), empty)).toBe("nothing");
    expect(promptHolds(plain(grey), grey)).toBe("suggestion");
  });
});

describe("the report", () => {
  test("a row is red when anything is wrong, and the report names each row", () => {
    const rows = [
      { title: "Decisions", cells: { silent: { findings: [] } } },
      {
        title: "message to an idle agent",
        cells: {
          normal: {
            findings: [{ rule: "late", part: "agent", text: "not in 60 s" }],
          },
        },
      },
    ];
    expect(rows.map((r) => badVerdict(r))).toEqual(["green", "red"]);
    const html = renderBadReport({ rows, commit: "abc", notes: ["a <note>"] });
    expect(html).toContain("message to an idle agent");
    expect(html).toContain("not in 60 s");
    expect(html).toContain("a &lt;note&gt;");
  });
});
