// Task P30.SS2.SH1.T1, after the review: what must be proven before a page of the window check may be green.
import { describe, expect, test } from "bun:test";
import {
  clockAge,
  isCutOff,
  isLoading,
  proveNumbers,
  provePicture,
  type Read,
  rawError,
  staleBesideLive,
} from "../src/window-check-proof.ts";

describe("window check proofs: raw errors", () => {
  test("an error name, undefined, NaN, [object, a parser's message and a path are raw errors", () => {
    for (const w of [
      "TypeError: x is not a function",
      "Owner: undefined",
      "NaN%",
      "[object Object]",
      "Unexpected token < in JSON at position 0",
      "/opt/some/place/file.json could not be opened",
      "C:\\Users\\someone\\file.json",
      "connect ECONNREFUSED 127.0.0.1:1",
      "null",
    ])
      expect([w, rawError(w) !== undefined]).toEqual([w, true]);
  });
  test("plain words are not, nor a folder the driver made itself", () => {
    for (const w of [
      "agents/templates/back-end.toml",
      "Nothing blocked",
      "3 decisions · 1 asking",
      "No definition yet",
    ])
      expect([w, rawError(w)]).toEqual([w, undefined]);
    expect(
      rawError("/made/up/fleet/sample-shop", {
        texts: ["/made/up/fleet/sample-shop"],
      }),
    ).toBeUndefined();
  });
});

describe("window check proofs: loading and cut-off text", () => {
  test("a loading line, and a text cut short, are told apart; a field's hint is neither", () => {
    expect(isLoading("Reading the failure log…")).toBe(true);
    expect(isLoading("…")).toBe(true);
    expect(isLoading("Loading...")).toBe(true);
    expect(isLoading("cmd-p1…t3")).toBe(false);
    expect(isCutOff("cmd-p1…t3")).toBe(true);
    expect(isCutOff("Deploy to staging on every merge · In Progres…")).toBe(
      true,
    );
    expect(isCutOff("Check for outdated pa...")).toBe(true);
    expect(isCutOff("Reading the failure log…")).toBe(false);
    expect(isCutOff("Filter…")).toBe(false);
    expect(isCutOff("Message the team… (@ to ask one agent)")).toBe(false);
    expect(isCutOff("Sample Shop plan")).toBe(false);
  });
});

describe("window check proofs: every number has an expected value", () => {
  const o = {
    truth: { working: 3, agents: 5, machines: 2, online: 2, today: "2.24" },
    known: { texts: ["P1.SS1.SH1.T1", "19 Dec 2026"], began: 0 },
    readings: [
      {
        what: "agents",
        find: /(\d+) agents? · (\d+) working/,
        truth: ["agents", "working"],
      },
    ],
    under: {
      "Agents working": "working",
      "Machines online": "online/machines",
    },
    fixed: [/\bCtrl K\b/, /\b30 days\b/],
  };
  test("a number equal to the made-up fleet's is right; one that differs is wrong", () => {
    const ok = proveNumbers(
      {
        part: "view dashboard",
        words: [
          "Agents working",
          "3",
          "Machines online",
          "2/2",
          "5 agents · 3 working",
        ],
      },
      o,
    );
    expect(ok).toEqual({ wrong: [], open: [], right: 5 });
    const bad = proveNumbers(
      {
        part: "view dashboard",
        words: ["Agents working", "4", "6 agents · 3 working"],
      },
      o,
    );
    expect(bad.wrong).toEqual([
      "Agents working: the window says 4, and the made-up fleet has 3",
      "agents: the window says 6, and the made-up fleet has 5",
    ]);
  });
  test("a number nothing says the true value of is not proven, and is listed with its label", () => {
    const p = proveNumbers(
      {
        part: "view dashboard",
        words: ["Open tasks", "10", "7 runs", "Tokens today", "1.1M"],
      },
      o,
    );
    expect(p.wrong).toEqual([]);
    expect(p.open).toEqual([
      '"Open tasks" "10"',
      '"7 runs"',
      '"Tokens today" "1.1M"',
    ]);
  });
  test("a number inside a text the driver wrote, or a fixed label of the product, is accounted for", () => {
    const p = proveNumbers(
      {
        part: "view tasks",
        words: [
          "#P1.SS1.SH1.T1 Cart summary",
          "Since 19 Dec 2026",
          "Ctrl K",
          "Activity · 30 days",
        ],
      },
      o,
    );
    expect(p).toEqual({ wrong: [], open: [], right: 0 });
  });
  test("a clock time must lie between the start of the run and the picture; an age may not be longer than the run", () => {
    const at = new Date(2026, 11, 25, 11, 50, 30).getTime();
    const began = at - 5 * 60_000;
    const k = { ...o, clock: at, known: { texts: [], began } };
    expect(
      proveNumbers(
        { part: "chat", words: ["You → team 11:47", "3m", "as of 11:50"] },
        k,
      ),
    ).toEqual({ wrong: [], open: [], right: 0 });
    const bad = proveNumbers(
      { part: "chat", words: ["You → team 09:12", "4h ago"] },
      k,
    );
    expect(bad.wrong).toEqual([
      'the time 09:12 in "You → team 09:12" is older than anything in the made-up fleet',
      'the age 4h ago in "4h ago" is longer than the made-up fleet has been there',
    ]);
    // with no clock nothing about a time is proven
    expect(
      proveNumbers({ part: "chat", words: ["as of 11:50"] }, o).open,
    ).toEqual(['"as of 11:50"']);
  });
});

describe("window check proofs: an old value shown as live", () => {
  test("a time more than a minute old beside Live is said; a fresh one is not", () => {
    const at = new Date(2026, 11, 25, 11, 31, 40).getTime();
    expect(clockAge(at, 11, 31)).toBeLessThan(0);
    expect(
      staleBesideLive(
        { part: "status", words: ["Live", "74 values", "as of 11:31"] },
        at,
      ),
    ).toEqual([]);
    expect(
      staleBesideLive(
        { part: "status", words: ["Live", "74 values", "as of 11:28"] },
        at,
      ),
    ).toEqual(['"as of 11:28" is 160 seconds old beside "Live"']);
    // no live sign: an old time is a plain fact
    expect(
      staleBesideLive({ part: "status", words: ["Away", "as of 11:28"] }, at),
    ).toEqual([]);
  });
});

describe("window check proofs: the picture is read", () => {
  const line = (
    text: string,
    x: number,
    y: number,
    w = 100,
    h = 14,
    sure = 1,
  ) => ({
    text,
    x,
    y,
    w,
    h,
    sure,
  });
  const words = [
    "Settings",
    "Fleet name",
    "sample-mac",
    "Machines",
    "sample-pc",
    "Editor",
  ];
  const good: Read = {
    width: 1900,
    height: 986,
    lines: [
      line("Settings", 283, 82),
      line("Fleet name", 300, 150),
      line("sample-mac", 300, 180),
      line("Machines", 300, 210),
      line("sample-pc", 300, 240),
      line("Editor", 300, 270),
    ],
  };
  const o = { head: "Settings", words, all: words };
  test("a picture that shows the page asked for, with nothing over anything and nothing cut, proves it", () => {
    const p = provePicture(good, o);
    expect(p.wrong).toEqual([]);
    expect(p.open).toEqual([]);
    expect(p.proven).toEqual([
      'the picture\'s header says "Settings"',
      "the picture shows 6 of the page's 6 texts",
      "no text lies over another",
      "no text in the picture is cut off",
    ]);
  });
  test("a picture of another page is red: by its header, and by its words", () => {
    const spend: Read = {
      ...good,
      lines: [
        line("Spend", 283, 82),
        line("Spent today", 300, 180),
        line("~$2.24", 300, 210),
        line("Spent this week", 700, 180),
      ],
    };
    expect(provePicture(spend, o).wrong).toEqual([
      'the picture\'s header does not say "Settings": the picture is of another page',
      "the picture shows 0 of the page's 6 texts: it is not a picture of the words that were read",
    ]);
  });
  test("two texts over each other, and a text that ends in dots, are red", () => {
    const p = provePicture(
      {
        ...good,
        lines: [
          ...good.lines,
          line("cmd-p1.ss1", 900, 300, 120),
          line("READY ZONE", 960, 302, 120),
          line("Check for outdated pa...", 900, 400, 260),
        ],
      },
      o,
    );
    expect(p.wrong).toEqual([
      'texts lie over each other in the picture: "cmd-p1.ss1" and "READY ZONE"',
      'text is cut off in the picture: "Check for outdated pa..."',
    ]);
  });
  test("a field's hint with dots is not cut off; a line the reader cannot read leaves the page not proven", () => {
    const p = provePicture(
      {
        ...good,
        lines: [
          ...good.lines,
          line("Message the team... (@ to ask o", 1548, 845, 190),
          line("aeTaUcE noaeL", 1742, 344, 80, 6, 0.3),
        ],
      },
      { ...o, all: [...words, "Message the team… (@ to ask one agent)"] },
    );
    expect(p.wrong).toEqual([]);
    expect(p.open).toEqual([
      "the reader could not read 1 line of the picture (text under other text, or too small): at 1742,344",
    ]);
  });
  test("a small graph beside a text, read as letters after it, is not an unread line", () => {
    const p = provePicture(
      {
        ...good,
        lines: [...good.lines, line("CPU 19% IIHt.", 1319, 916, 85, 16, 0.3)],
      },
      { ...o, all: [...words, "CPU 19%"] },
    );
    expect(p.wrong).toEqual([]);
    expect(p.open).toEqual([]);
  });
  test("with no reader the picture proves nothing", () => {
    const p = provePicture(undefined, o);
    expect(p.wrong).toEqual([]);
    expect(p.open.length).toBe(1);
    expect(p.proven).toEqual([]);
  });
});
