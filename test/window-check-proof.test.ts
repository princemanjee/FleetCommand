// Task P30.SS2.SH1.T1, after the review: what must be proven before a page of the window check may be green.
import { describe, expect, test } from "bun:test";
import { READINGS } from "../src/window-check.ts";
import {
  clockAge,
  isCutOff,
  isLoading,
  mergeRead,
  proveNumbers,
  provePicture,
  type RawLine,
  type Read,
  type ReadLine,
  rawError,
  secondLook,
  staleBesideLive,
  textsInPicture,
  wholeButLetters,
} from "../src/window-check-proof.ts";

describe("window check proofs: the three readings of a picture joined into one", () => {
  const raw = (
    text: string,
    x: number,
    y: number,
    w: number,
    pass: string,
    tx: number,
    ty: number,
    tw = 1900,
    th = 200,
  ): RawLine => ({ text, x, y, w, h: 14, sure: 1, pass, tx, ty, tw, th });
  const pic = (lines: RawLine[]) =>
    mergeRead({ width: 1900, height: 986, lines });
  test("a text read by two readings is one line; every reading's text is kept for looking up", () => {
    const r = pic([
      raw("Pull requests", 500, 165, 100, "whole", 0, 0, 1900, 986),
      raw("Pull requests", 501, 166, 99, "band", 0, 140),
      raw("Show the delivery date", 570, 207, 290, "band", 0, 140),
    ]);
    expect(r.lines.map((l) => l.text)).toEqual([
      "Pull requests",
      "Show the delivery date",
    ]);
    expect(r.texts?.length).toBe(3);
  });
  test("a line that touches the cut edge of its piece is dropped: the piece ends there, not the text", () => {
    const r = pic([
      raw("Show the delivery da", 800, 207, 298, "half", 0, 140, 1100, 200),
      raw("half a line of letters", 300, 141, 200, "band", 0, 140),
      raw("at the picture's own edge", 4, 400, 200, "band", 0, 280),
    ]);
    expect(r.lines.map((l) => l.text)).toEqual(["at the picture's own edge"]);
  });
  test("two lines of one piece that lie on each other are both kept: the texts lie on each other", () => {
    const r = pic([
      raw("cmd-p1.ss1", 900, 300, 140, "band", 0, 280),
      raw("READY ZONE", 960, 302, 120, "band", 0, 280),
    ]);
    expect(r.lines.length).toBe(2);
    expect(r.lines[0]?.tile).toBe(r.lines[1]?.tile);
  });
  test("of two readings of one line the one that holds all of it is kept", () => {
    const r = pic([
      raw("sample-mac >", 606, 83, 90, "half", 0, 0, 1000, 300),
      raw("sample-mac > Overview", 607, 83, 154, "half", 450, 0, 1000, 300),
    ]);
    expect(r.lines.map((l) => l.text)).toEqual(["sample-mac > Overview"]);
  });
});

describe("window check proofs: letters the reader leaves out or puts in", () => {
  const text =
    "an empty email now asks for the email the server refuses it too 3 tests added the check passes";
  test("a long text with one letter in twenty read wrongly is whole", () => {
    expect(
      wholeButLetters(
        "done an empty email now asks for the emaili the server refuses it too 3 tests added the check passes",
        text,
      ),
    ).toBe(true);
  });
  test("a text that is cut, even by two letters, or whose beginning is covered is not; nor is a short text", () => {
    expect(wholeButLetters(text.slice(0, -2), text)).toBe(false);
    expect(wholeButLetters(text.slice(0, 40), text)).toBe(false);
    expect(wholeButLetters(`ready zone${text.slice(12)}`, text)).toBe(false);
    expect(wholeButLetters("sample shap", "sample shop")).toBe(false);
  });
  test("in the picture such a text is neither cut nor covered, and a label of two short words may wrap", () => {
    const line = (t: string, x: number, y: number, w: number): ReadLine => ({
      text: t,
      x,
      y,
      w,
      h: 13,
      sure: 0.9,
    });
    const said =
      "An empty email now asks for the email; the server refuses it too. 3 tests added, the check passes.";
    const t = textsInPicture(
      {
        width: 1900,
        height: 1100,
        lines: [
          line(
            "An empty email now asks for the emaili the server refuses it too. 3 tests added, the check passes.",
            700,
            592,
            640,
          ),
          line("Other", 379, 418, 35),
          line("options", 380, 436, 47),
          line("3 reguests : through StarFleet..", 523, 209, 205),
        ],
      },
      [said, "Other options", "Starfleet Command"],
      [],
      [
        said,
        "Other options",
        "Starfleet Command",
        "3 requests · through StarFleet Command",
      ],
    );
    expect([t.cut, t.covered]).toEqual([[], []]);
    // the page's cut line is no cut title of the frame: it is said of the page
    expect(t.dotted).toEqual([]);
    expect(t.unseen).toEqual(["Starfleet Command"]);
  });
});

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
  test("a Task's row names it by its number or by its own id; another Task's id is wrong", () => {
    const row = (name: string) =>
      proveNumbers(
        { part: "view dashboard", words: ["Write the notes", `#${name}`] },
        {
          ...o,
          truth: { ...o.truth, "ref:P1.SS1.SH1.T2": 6 },
          lines: [["Write the notes", "#{ref:P1.SS1.SH1.T2}"]],
        },
      );
    expect(row("6").wrong).toEqual([]);
    expect(row("P1.SS1.SH1.T2")).toEqual({ wrong: [], open: [], right: 1 });
    expect(row("P1.SS1.SH1.T3").wrong.length).toBe(1);
  });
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
  test("a Task's number broken into lines on the chat's strip is no count; on a page such a figure still is", () => {
    const got = (part: string) =>
      proveNumbers(
        { part, words: ["1.1", "2.1"] },
        { ...o, readings: READINGS },
      ).open.length;
    expect(got("chat")).toBe(0);
    expect(got("view dashboard")).toBe(2);
  });
  // Task P30.SS2.SH1.T14: the Berth sandbox's note on Settings in dark mode, as the reader gave it: no piece holds the
  // whole line, so it was said to be cut off. The two half pieces say the same words where they lap over each other.
  test("a line longer than a piece is joined from the two halves that lap", () => {
    const raw = (
      pass: string,
      text: string,
      x: number,
      w: number,
      tx: number,
      tw: number,
    ) => ({
      pass,
      text,
      x,
      y: 654,
      w,
      h: 12,
      sure: 1,
      tx,
      ty: 560,
      tw,
      th: 200,
    });
    const read = mergeRead({
      width: 1900,
      height: 986,
      lines: [
        raw(
          "band",
          "On: a Commander started from now on can write onlv inside",
          85,
          377,
          0,
          1900,
        ),
        raw(
          "half",
          "On: a Commander started from now on can write only inside its Berth, the repository's git folder, the ledger, the temp folders and its harness's own folde",
          86,
          1012,
          0,
          1100,
        ),
        raw(
          "half",
          ", the temp folders and its harness's own folders. Off: Commanders start as before.",
          800,
          542,
          800,
          1100,
        ),
      ],
    });
    expect(read.lines.map((l) => l.text)).toEqual([
      "On: a Commander started from now on can write only inside its Berth, the repository's git folder, the ledger, the temp folders and its harness's own folders. Off: Commanders start as before.",
    ]);
    // Two halves that say different words are two texts.
    expect(
      mergeRead({
        width: 1900,
        height: 986,
        lines: [
          raw(
            "half",
            "The first of two texts that lie beside each othe",
            620,
            478,
            0,
            1100,
          ),
          raw(
            "half",
            "nother one altogether, of the other column",
            800,
            500,
            800,
            1100,
          ),
        ],
      }).lines.length,
    ).toBe(0);
  });
  // The dark Board's chat strip of 29 Dec: two agents "P1.2.1", both whole, and one reading that ends one in dots.
  test("a short name read in dots is no cut when an enlarged reading has it whole as often as it is drawn", () => {
    const at = (text: string, y: number) => ({
      text,
      x: 1837,
      y,
      w: 41,
      h: 11,
      sure: 1,
    });
    // Each enlarged reading has a line that ends in dots, as the real ones had, beside what it reads whole.
    const big = (...whole: ReturnType<typeof at>[]) => {
      const lines = [...whole, at("P1.2…", 320)];
      return {
        width: 1900,
        height: 986,
        lines,
        texts: lines.map((l) => l.text),
      };
    };
    const first = {
      cut: [],
      covered: [],
      dotted: ['P1.2… (of "P1.2.1")'],
    };
    const words = ["P1.2.1", "T1", "P1.2.1", "T2"];
    const both = big(at("P1.2.1", 183), at("P1.2.1", 261));
    expect(secondLook(first, words, [both, both]).dotted).toEqual([]);
    // One of the two is not read whole anywhere: it may be the cut one.
    const one = big(at("P1.2.1", 261));
    expect(secondLook(first, words, [one, one]).dotted).toEqual(first.dotted);
  });
  test("the line under a week's tile: the estimate and what was routed both have their true values", () => {
    const got = proveNumbers(
      {
        part: "view spend",
        words: [
          "~$13.44 from session logs, last 7 days, outside StarFleet Command · $2.00 in 6 requests through StarFleet Command",
          "~$13.44 from session logs, this month, outside StarFleet Command · $2.00 in 6 requests through StarFleet Command",
        ],
      },
      {
        ...o,
        readings: READINGS,
        truth: {
          spendWeek: "13.44",
          spendMonth: "13.44",
          routerWeek: "2.00",
          routerMonth: "2.00",
          routerWeekRequests: 6,
          routerMonthRequests: 6,
        },
      },
    );
    expect(got).toEqual({ wrong: [], open: [], right: 6 });
  });
  test("a row of the page is held against the made-up fleet: each value in its place, by the words around it", () => {
    const rows = {
      ...o,
      truth: { ...o.truth, "done:P1": 2, "tasks:P1": 6, "done:P2": 0 },
      lines: [
        ["P1", "Checkout", "{done:P1}/{tasks:P1} done"],
        ["P2", "Bugs", "{done:P2}/{tasks:P2} done"],
        ["P3", "Later", "{done:P3}/{tasks:P3} done"],
      ],
    };
    const words = (p1: string) => [
      "Planet",
      "P1",
      "Checkout",
      p1,
      "Planet",
      "P2",
      "Bugs",
      "0/2 done",
    ];
    const ok = proveNumbers(
      { part: "view project/plan", words: words("2/6 done") },
      rows,
    );
    expect(ok.wrong).toEqual([]);
    expect(ok.right).toBe(3);
    // the row's own words are accounted for; a value with no true value, and a row that is not there, are not proven
    expect(ok.open).toEqual([
      'P2, Bugs: "2" (no true value "tasks:P2" was read)',
      'the row "P3 · Later · {done:P3}/{tasks:P3} done" is not on the page as written',
    ]);
    const bad = proveNumbers(
      { part: "view project/plan", words: words("5/6 done") },
      rows,
    );
    expect(bad.wrong).toEqual([
      "P1, Checkout: the window says 5, and the made-up fleet has 2",
    ]);
  });
  test('in a row "*" is any one word, which the row does not account for, and "{*}" a place it does not judge', () => {
    const p = proveNumbers(
      {
        part: "view dashboard",
        words: [
          "sample-shop",
          "changed 3 runs ago",
          "All Tasks",
          "0.9600 spent · read 15:21:42",
        ],
      },
      {
        ...o,
        truth: { ...o.truth, spent: "0.96" },
        lines: [["sample-shop", "*", "All Tasks", "{spent} spent · read {*}"]],
      },
    );
    // "0.9600" is 0.96; the word under "*" is still asked about
    expect(p).toEqual({
      wrong: [],
      open: ['"changed 3 runs ago"'],
      right: 1,
    });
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
      "no text of the page is cut off in the picture",
      "the picture shows 6 of the page's 6 texts",
      "no text lies over another",
    ]);
  });
  test("a text the page drew and the picture does not show is NOT PROVEN: covered, crushed or further down", () => {
    const more = ["Alpha crew", "Bravo crew", "Delta crew"];
    const ws = [...words, ...more];
    const p = provePicture(good, { ...o, words: ws, all: ws });
    expect(p.wrong).toEqual([]);
    // Which texts they are differs from run to run: it stands beside the sentence, never in it.
    const said =
      "the picture does not show every text that was drawn (covered, crushed, off the edge, or further down than the window shows), so cut text is not checked for those";
    expect(p.open).toEqual([said]);
    expect(p.details[said]).toBe('3: "Alpha crew", "Bravo crew", "Delta crew"');
    expect(p.missed).toBeUndefined();
  });
  test("one or two texts that the reader did not find are handed over by name, never dropped", () => {
    const p = provePicture(
      { ...good, lines: good.lines.filter((l) => l.text !== "sample-pc") },
      o,
    );
    expect(p.wrong).toEqual([]);
    expect(p.open).toEqual([]);
    expect(p.missed).toEqual(["sample-pc"]);
  });
  test("a text of any length is looked for; one that wraps is found line by line", () => {
    const long =
      "The courier's date is read; the order page shows it by Friday, and the customer is told by email.";
    const ws = [...words, long];
    const wrapped = provePicture(
      {
        ...good,
        lines: [
          ...good.lines,
          line("The courier's date is read; the order", 300, 300, 400),
          line("page shows it by Friday, and the customer", 300, 320, 400),
          line("is told by email.", 300, 340, 200),
        ],
      },
      { ...o, words: ws, all: ws },
    );
    expect(wrapped.wrong).toEqual([]);
    expect(wrapped.open).toEqual([]);
    const absent = provePicture(good, { ...o, words: ws, all: ws });
    expect(absent.missed).toEqual([long]);
  });
  test("a text whose beginning only is in the picture is cut off: red, with dots and without", () => {
    const ws = [
      ...words,
      "Check for outdated packages every night",
      "Message the team (@ to ask one agent)",
    ];
    const p = provePicture(
      {
        ...good,
        lines: [
          ...good.lines,
          line("Check for outdated pa...", 900, 400, 260),
          line("Message the team (@ to ask o", 900, 500, 260),
        ],
      },
      { ...o, words: ws, all: ws },
    );
    expect(p.wrong).toEqual([
      // One finding for each: a line for one cut text excuses no other.
      'a text is cut off in the picture, only its beginning is shown: "Check for outdated packages every night"',
      'a text is cut off in the picture, only its beginning is shown: "Message the team (@ to ask one agent)"',
    ]);
    expect(p.open).toEqual([]);
  });
  test("a choice of a closed list is handed over and not drawn: it is not looked for", () => {
    const ws = [...words, "All agents"];
    expect(provePicture(good, { ...o, words: ws, all: ws }).missed).toEqual([
      "All agents",
    ]);
    expect(
      provePicture(good, { ...o, words: ws, all: ws, hidden: ["All agents"] })
        .missed,
    ).toBeUndefined();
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
      "the picture shows too few of the page's texts: it is not a picture of the words that were read",
    ]);
  });
  test("a header read a little wrongly over the page's own texts is that page; over other texts it is another", () => {
    const wrong = { ...good, lines: [...good.lines] };
    wrong.lines[0] = line("Sett1nqs", 283, 82);
    expect(provePicture(wrong, o).wrong).toEqual([]);
    const other = {
      ...wrong,
      lines: [wrong.lines[0] as ReadLine, line("Spent today", 300, 180)],
    };
    expect(provePicture(other, o).wrong[0]).toContain("of another page");
  });
  test("the two lines of one wrapped name, their boxes touching, are not texts over each other", () => {
    const name = "Write the getting-started page";
    const two = (a: string, b: string) =>
      provePicture(
        { ...good, whole: [line(a, 900, 300, 200), line(b, 960, 307, 40)] },
        { ...o, all: [...words, name] },
      ).wrong;
    expect(two("Write the getting-started", "page")).toEqual([]);
    // Another text over one of its lines is still found.
    expect(two("Write the getting-started", "Blocked")).toHaveLength(1);
  });
  test("texts over each other are named by the text the window drew there: a listed place excuses no other", () => {
    const at = (a: string, b: string) =>
      provePicture(
        { ...good, whole: [line(a, 900, 300, 200), line(b, 960, 302, 120)] },
        { ...o, all: [...words, "Build script for staging"] },
      ).wrong;
    expect(at("P1.SS2.SH Build script for staging", "1.T1.T61")).toEqual([
      'texts lie over each other in the picture, at "Build script for staging"',
    ]);
    expect(at("some other label", "1.T1.T61")).toEqual([
      "texts lie over each other in the picture",
    ]);
  });
  test("a list whose ids take two lines and touch the next row is one finding; anything else over a row is its own", () => {
    const at = (a: string, b: string) =>
      provePicture(
        { ...good, whole: [line(a, 900, 300, 200), line(b, 960, 302, 120)] },
        {
          ...o,
          words: [...words, "P1.SS1.SH1.T1.TG1"],
          all: [...words, "Build script for staging"],
        },
      ).wrong;
    const ids =
      "texts lie over each other in the picture: the ids that take two lines, and the rows beside them";
    expect(at("P1.SS2.SH Build script for staging", "© 1.T1.T61")).toEqual([
      ids,
    ]);
    expect(at("1.T3.TG1", "P1.SS1.SH")).toEqual([ids]);
    expect(at("Build script for staging", "some other label")).toEqual([
      'texts lie over each other in the picture, at "Build script for staging"',
    ]);
  });
  test("a line that ends in more of another text is not this one cut", () => {
    const ws = [...words, "sample-site"];
    const p = provePicture(
      {
        ...good,
        lines: [...good.lines, line("2 working in sample…", 300, 960)],
      },
      { ...o, words: ws, all: [...ws, "2 working in sample-shop"] },
    );
    expect(p.wrong).toEqual([]);
    expect(p.missed).toEqual(["sample-site"]);
  });
  test("a cut line is said of the row's whole text wherever the reader begins it, and with any dots after it", () => {
    const title = "Write the install notes for Linux";
    const row = `#P1.SS2.SH1.T2 ${title}`;
    const ws = [...words, title, row];
    const at = (read: string) =>
      provePicture(
        { ...good, lines: [...good.lines, line(read, 900, 400, 260)] },
        { ...o, words: ws, all: ws },
      ).wrong;
    const said = [
      `a text is cut off in the picture, only its beginning is shown: "${row}"`,
    ];
    expect(at("#P1.SS2.SH1.T2 Write the inst...")).toEqual(said);
    expect(at("Write the inst...")).toEqual(said);
    expect(at("Write the inst.…")).toEqual(said);
  });
  test("an id cut in the page is seen as cut when the reader takes its 1 for an l and its dots for one", () => {
    const ws = [...words, "cmd-p1.ss1.sh1.t3"];
    const p = provePicture(
      { ...good, lines: [...good.lines, line("cmd-pl.ss.", 900, 400, 80)] },
      { ...o, words: ws, all: ws },
    );
    expect(p.wrong).toEqual([
      'a text is cut off in the picture, only its beginning is shown: "cmd-p1.ss1.sh1.t3"',
    ]);
    expect(p.missed).toBeUndefined();
  });
  test("two texts that the reading of the whole picture saw over each other are red; one text read twice is not", () => {
    const two = [
      line("cmd-p1.ss1", 900, 300, 120),
      line("READY ZONE", 960, 302, 120),
    ];
    const over = provePicture({ ...good, whole: two }, o);
    const said = "texts lie over each other in the picture";
    expect(over.wrong).toEqual([said]);
    expect(over.details[said]).toBe('"cmd-p1.ss1" and "READY ZONE"');
    // The same text from the whole picture and from a band: two lines in `lines`, one in `whole`.
    const twice = provePicture(
      {
        ...good,
        lines: [
          ...good.lines,
          two[0] as ReadLine,
          line("cmd-pl.ssl", 901, 301, 120),
        ],
        whole: [two[0] as ReadLine],
      },
      o,
    );
    expect(twice.wrong).toEqual([]);
    // A line and a part of it, both from the whole picture, are one text.
    const part = provePicture(
      {
        ...good,
        whole: [
          line("Board By agent Search tasks", 500, 130, 400),
          line("Board By agent", 500, 131, 140),
        ],
      },
      o,
    );
    expect(part.wrong).toEqual([]);
  });
  test("a text drawn over the beginning of another is read as one line of mixed letters: red", () => {
    const body =
      "Review the diff for missing tests, error handling and naming.";
    const words = ["Review checklist", body, "Staging rule", "Copy this"];
    const mixed = line(
      "Reviewithechirklfsr missing tests, error handling and naming.",
      303,
      139,
      442,
    );
    const rest = [line("Staging rule", 1100, 140), line("Copy this", 300, 220)];
    const over = textsInPicture({ ...good, lines: [mixed, ...rest] }, words);
    expect(over.covered).toEqual([body]);
    expect(over.unseen).toEqual(["Review checklist"]);
    // a letter read wrongly at the beginning is not that; nor is an end that another text of the window shares
    const misread = line(`Meta ${body.replace("Review", "Reviev")}`, 303, 139);
    expect(
      textsInPicture({ ...good, lines: [misread, ...rest] }, words).covered,
    ).toEqual([]);
    const shared = line(`Decision ${body.slice(11)}`, 303, 139);
    expect(
      textsInPicture({ ...good, lines: [shared, ...rest] }, [
        ...words,
        body.slice(11),
      ]).covered,
    ).toEqual([]);
  });
  test('a title cut to "Show the deli" is not whole because the chat beside it holds its other words (third review)', () => {
    const title = "Show the delivery date on the order page";
    const chat = [
      line("When will the delivery date show", 1568, 172, 220),
      line("on the order page?", 1568, 190, 130),
    ];
    const cutRow = textsInPicture(
      { ...good, lines: [line("Show the deli", 569, 214, 95), ...chat] },
      [title],
    );
    expect(cutRow.cut).toEqual([title]);
    // whole on one line: shown
    const wholeRow = textsInPicture(
      { ...good, lines: [line(title, 569, 214, 290), ...chat] },
      [title],
    );
    expect([wholeRow.cut, wholeRow.unseen]).toEqual([[], []]);
    // wrapped, the next line under the first: shown
    const wrapped = textsInPicture(
      {
        ...good,
        lines: [
          line("Show the delivery date", 569, 214, 160),
          line("on the order page", 569, 232, 125),
        ],
      },
      [title],
    );
    expect([wrapped.cut, wrapped.unseen]).toEqual([[], []]);
    // its words in lines that do not follow each other: not shown, so not proven
    const apart = textsInPicture(
      {
        ...good,
        lines: [
          line("Show the delivery date", 569, 214, 160),
          line("on the order page", 1568, 600, 125),
        ],
      },
      [title],
    );
    expect(apart.unseen.length + apart.cut.length).toBe(1);
  });
  test('a line cut with dots in the picture is red where the window handed the text over whole ("This f...")', () => {
    const words = ["This fleet", "sample-shop", "Message the team…"];
    const shown = [
      line("This fleet", 300, 150),
      line("sample-shop", 300, 180),
      line("Message the team...", 300, 240),
    ];
    const cutOne = line("sample-docs · This f...", 300, 210);
    expect(
      textsInPicture({ ...good, lines: [...shown, cutOne] }, words).dotted,
    ).toEqual(['sample-docs · This f… (of "This fleet")']);
    // the chat field's hint, which is not among the window's words, is no cut "The First Mate is not running"
    expect(
      textsInPicture(
        { ...good, lines: [line("Message the First Mate… (typed", 300, 240)] },
        ["The First Mate is not running."],
      ).dotted,
    ).toEqual([]);
    // a field's own hint ends in dots in the window's words too: not cut
    expect(textsInPicture({ ...good, lines: shown }, words).dotted).toEqual([]);
  });
  test("a line that holds another text whole is no beginning of a text; letters a reader mixes up are read", () => {
    const every = [
      "Starfleet Command",
      "commander · claude-code · opus · high",
      "CMD-P1 · PC · P1.SS1.SH1.T1",
      "$1.00 TODAY · $1.00 THIS WEEK · ~$15.68 SINCE DEC 2026",
    ];
    const t = textsInPicture(
      {
        ...good,
        lines: [
          line("Starfileet Command", 260, 84),
          line("CMD-P1 - PC - P1.SS1.SH1.11", 20, 204),
          line(
            "$1.00 T0DAY - S1.00 THIS WEEK - ~$15.68 SINCE DEC 2026",
            520,
            1064,
          ),
        ],
      },
      every,
    );
    expect(t.cut).toEqual([]);
    // one is further down than the picture shows, and one is misread: both are said as not seen, never as whole
    expect(t.unseen).toEqual([
      "Starfleet Command",
      "commander · claude-code · opus · high",
    ]);
    // a text that really stops in the middle of a word is still cut
    expect(
      textsInPicture(
        { ...good, lines: [line("commander . claude-code . op", 520, 330)] },
        every,
      ).cut,
    ).toEqual(["commander · claude-code · opus · high"]);
  });
  test("a small graph or an icon read as letters is no text of the page: nothing is said", () => {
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
  // Task P30.SS2.SH2.T1: the reader makes the same mistake each time in the same pixels, so a cut or covered text is looked
  // for in the same picture at two other sizes.
  const long = "sample-mac · first in the spawn order of two";
  const withLine = (text: string): Read => ({
    ...good,
    lines: [...good.lines, line(text, 300, 330, 300)],
  });
  const asked = { ...o, words: [...words, long], all: [...words, long] };
  const cutLine = withLine("sample-mac · first in the sp…");
  const covered = withLine("xqzv kwjy · first in the spawn order of two");
  const whole = withLine(long);
  test("a text that one reading alone shows cut or covered is no finding, and is named as seen once", () => {
    for (const [read, how] of [
      [cutLine, "cut off"],
      [covered, "covered at its beginning"],
    ] as const) {
      expect(provePicture(read, asked).wrong.length).toBe(1);
      const p = provePicture(read, { ...asked, again: [whole, whole] });
      expect(p.wrong).toEqual([]);
      expect(p.once).toEqual([`"${long}" was read as ${how}`]);
    }
  });
  // Every letter read at the cut line's own place at any size shows the reader's miss: a cut text can never be read
  // whole there (task P30.SS2.SH6.T1).
  test("a text read whole at its own place at one size is no finding", () => {
    expect(
      provePicture(cutLine, { ...asked, again: [whole, cutLine] }).wrong,
    ).toEqual([]);
  });
  test("a really cut text is a finding: cut at every size, or not found there", () => {
    const said = provePicture(cutLine, asked).wrong;
    expect(said[0]).toContain("cut off in the picture");
    for (const again of [[cutLine, cutLine], [good, good], []]) {
      const p = provePicture(cutLine, { ...asked, again });
      expect(p.wrong).toEqual(said);
      expect(p.once).toEqual([]);
    }
  });
  test("with no reader the picture proves nothing", () => {
    const p = provePicture(undefined, o);
    expect(p.wrong).toEqual([]);
    expect(p.open.length).toBe(1);
    expect(p.proven).toEqual([]);
  });
});

describe('a "&" in the header as the reader gives it', () => {
  const at = (title: string) =>
    provePicture(
      {
        width: 1900,
        height: 986,
        lines: [{ text: title, x: 400, y: 16, w: 215, h: 8, sure: 1 }],
      },
      { head: "Grilling & Spec", words: [], all: [] },
    ).proven;
  const proven = 'the picture\'s header says "Grilling & Spec"';

  test("is taken as any one sign, as one saved picture read it", () => {
    expect(at("sample-shop > 6r\u0131ll\u0131nq d spec")).toContain(proven);
    expect(at("sample-shop > Grilling & Spec")).toContain(proven);
  });

  test("another page's header is still not taken for it", () => {
    expect(at("sample-shop > Pull requests")).not.toContain(proven);
  });
});
