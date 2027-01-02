// Task P30.SS2.SH1.T1 (ticket G1): what `fleetctl window check` holds against each page, and its report.
import { describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, hostname, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import {
  nameNotHidden,
  preloadOption,
  standIn,
  VM_STAT,
} from "../dev/window-check-preload.ts";
import {
  pythonsToTry,
  readerOf,
  readersFor,
} from "../dev/window-check-read.ts";
import { osSecretBackend } from "../src/secret-store.ts";
import { collectStats, vmStatFree } from "../src/stats.ts";
import {
  appHomeIn,
  type Capture,
  gatherLooks,
  inLook,
  judgePage,
  judgeRun,
  machineRunOn,
  NOT_JUDGED,
  namesTwice,
  needsSecondLook,
  type PageResult,
  type PageSpec,
  type Part,
  refusedReads,
  renderReport,
  rowVerdict,
  SIDE_LIST,
  sameTwice,
  sampleLogTimes,
  showing,
  spendTile,
  stillReading,
  stoppedShort,
  tabsAgainstRows,
  terminalOver,
  totalsAgainstRows,
  twoStates,
  type UsageDay,
  waitingValues,
  within,
} from "../src/window-check.ts";
import { ALL_RULES, rulesOn } from "../src/window-check-buttons.ts";
import { NOT_PAGES, pagesFor, planFacts } from "../src/window-check-pages.ts";
import { proveNumbers } from "../src/window-check-proof.ts";

describe("the two figures the report column and the PC tag brought (P30.SS2.SH3.T3)", () => {
  const pages = pagesFor({ shop: "sample-shop", here: "sample-mac" });
  const prove = (id: string, words: string[]) => {
    const p = pages.find((x) => x.id === id) as PageSpec;
    const plan = planFacts([
      { id: "P1.SS1.SH1.T1", level: "task", machine: "sample-pc" },
      { id: "P1.SS1.SH1.T2", level: "task" },
      { id: "P1.SS1.SH1.T3", level: "task", machine: "sample-pc", hold: true },
    ]);
    return proveNumbers(
      { part: "view", words },
      {
        truth: { "on:sample-pc@sample-docs": plan["on:sample-pc"] as number },
        readings: [],
        under: {},
        fixed: p.fixed ?? [],
        lines: (p.lines ?? []).filter((l) => l[0]?.includes("by machine")),
      },
    );
  };
  test("the Tasks on the PC are the plan's own count; a wrong one is caught", () => {
    const said = (n: number) =>
      prove("artifacts", [`Tasks and work items by machine: ${n} on PC.`]);
    expect(said(1)).toEqual({ wrong: [], open: [], right: 1 });
    expect(said(2).wrong.length).toBe(1);
  });
  test("the Agents table's keys are 1-9; another range has no expected value", () => {
    expect(prove("project-agents", ["1-9"]).open).toEqual([]);
    expect(prove("project-agents", ["1-8"]).open.length).toBe(1);
  });
});

describe("a made-up page with a cut text (task P30.SS2.SH2.T1)", () => {
  const title = "The staging certificate ends on Friday, renew it";
  const texts = ["Settings", "Fleet name", "sample-mac", "Machines", "Editor"];
  const read = (last: string) => ({
    width: 1900,
    height: 986,
    lines: [...texts, last].map((text, i) => ({
      text,
      x: 300,
      y: 82 + 40 * i,
      w: 9 * text.length,
      h: 14,
      sure: 1,
    })),
  });
  const spec: PageSpec = {
    id: "settings",
    title: "Settings",
    go: "x",
    view: "settings",
    head: "Settings",
  };
  const cut = read("The staging certificate en…");
  const shot = (again?: ReturnType<typeof read>[]): Capture => ({
    second: 10,
    picture: "settings-10s.png",
    cut: [],
    parts: [
      { part: "header", words: ["Settings"], drawing: false },
      { part: "view settings", words: [...texts, title], drawing: false },
    ],
    read: cut,
    ...(again === undefined ? {} : { again }),
  });
  const judged = (c: Capture) => {
    const { rows } = judgeRun([{ spec, captures: [c] }], {});
    const row = rows.find((r) => r.spec.id === "settings") as PageResult;
    return {
      cut: row.findings.filter((f) => /cut off in the picture/.test(f.text)),
      row,
      rows,
    };
  };
  test("it is looked at again, and is red when the other sizes show it too", () => {
    expect(needsSecondLook(spec, shot())).toBe(true);
    const { cut: found, row } = judged(shot([cut, cut]));
    expect(found.length).toBe(1);
    expect(rowVerdict(row)).toBe("red");
    expect(row.once).toBeUndefined();
  });
  test("whole at both other sizes it is no finding, and the report says it was seen once", () => {
    const { cut: found, row, rows } = judged(shot([read(title), read(title)]));
    expect(found).toEqual([]);
    expect(row.once).toEqual([`"${title}" was read as cut off`]);
    const html = renderReport({
      at: "2026-12-28T10:00:00.000Z",
      machine: "sample-mac",
      commit: "abc1234",
      truth: {},
      pages: rows,
    });
    expect(html).toContain("Seen once");
    expect(html).toContain("was read as cut off");
  });
  test("a page with no cut text needs no second look", () => {
    expect(needsSecondLook(spec, { ...shot(), read: read(title) })).toBe(false);
  });
});

describe("a filter's count against the rows under it", () => {
  const page = (degraded: string) => [
    "All",
    "2",
    "Online",
    "2",
    "Degraded",
    degraded,
    "Not connected",
    "0",
    "Machine",
    "Status",
    "sample-mac",
    "Degraded",
    "35%",
    "sample-pc",
    "Degraded",
    "29%",
    "Showing 2 of 2",
  ];
  test("Degraded 0 above two rows that say Degraded is wrong", () => {
    expect(tabsAgainstRows(page("0"))).toEqual([
      '"Degraded 0" beside 2 rows that say "Degraded"',
    ]);
  });
  test("Degraded 2 above two such rows is right; a state no row has may be 0", () => {
    expect(tabsAgainstRows(page("2"))).toEqual([]);
  });
  test("the same page must give the same answer twice: a visit in another look that says something else is red", () => {
    const spec: PageSpec = { id: "bugs", title: "Bugs", go: "x" };
    const look = { id: "plain", name: "plain look" };
    const cap: Capture = {
      second: 10,
      at: 10,
      picture: "",
      parts: [],
      cut: [],
    };
    const row = (s: PageSpec, texts: string[]): PageResult => ({
      spec: s,
      captures: [cap],
      findings: texts.map((text) => ({
        rule: "count",
        second: 10,
        part: "view bugs",
        text,
      })),
      proven: [],
    });
    const same = row(spec, ["2 reported, at 14:23"]);
    sameTwice([same], [row(inLook(spec, look), ["2 reported, at 14:31"])]);
    expect(same.findings.map((f) => f.rule)).toEqual(["count"]);
    expect(same.proven).toEqual([
      "the page gave the same answer when visited again (plain look)",
    ]);
    const other = row(spec, ["grey bars after 10 seconds"]);
    sameTwice([other], [row(inLook(spec, look), ['it says "Checking…"'])]);
    expect(other.findings[1]).toEqual({
      rule: "unstable",
      second: 10,
      part: "view",
      text: "the page did not give the same answer when visited again (plain look)",
      detail:
        'only the first time: red: grey bars after 10 seconds. only the second time: red: it says "Checking…"',
    });
  });
  test("a line of totals is held against the rows under it: 7 commanders above 3 listed is wrong", () => {
    const topo = (n: number) => [
      "This fleet",
      `2 spacedocks · 0 ships · 0 captains · ${n} commanders · 0 fighters`,
      "sample-shop",
      "Commander cmd-p1.ss1.sh1.t3",
      "Commander cmd-p1.ss2.sh1.t1",
      "Commander cmd-p1.ss2.sh1.t2",
      "sample-pc",
      "1 spacedocks · 0 ships · 0 captains · 1 commanders · 0 fighters",
      "Commander P1.SS1.SH1.T1",
    ];
    expect(totalsAgainstRows(topo(3))).toEqual([]);
    // an agent under its Task's id, twice; and one Task as working and as waiting on you
    const tasks = [
      "P1.SS1.SH1.T1",
      "P1.SS1.SH1.T1",
      "Mac",
      "waiting",
      "P1.SS2.SH1.T1",
      "Deploy to staging · cmd-p1.ss2.sh1.t1",
      "Mac",
      "waiting on you",
      "P1.SS1.SH1.T1",
      "P1.SS1.SH1.T1",
      "sample",
      "working",
      "P1.SS2.SH1.T1",
      "Deploy to staging",
      "working",
    ];
    expect(namesTwice(tasks)).toEqual([
      '"P1.SS1.SH1.T1" 2 times: one name for 2 agents',
    ]);
    expect(twoStates(tasks)).toEqual([
      'P1.SS2.SH1.T1 as "working" and as "waiting on you"',
    ]);
    expect(
      twoStates(
        tasks.map((w) =>
          w === "waiting on you" ? `${w}: the printer waits for your go` : w,
        ),
      ),
    ).toEqual(['P1.SS2.SH1.T1 as "working" and as "waiting on you"']);
    // the same row twice is one name for two agents
    expect(namesTwice(topo(3))).toEqual([]);
    expect(namesTwice([...topo(3), "Commander P1.SS1.SH1.T1"])).toEqual([
      '"Commander P1.SS1.SH1.T1" 2 times: one name for 2 agents',
    ]);
    expect(totalsAgainstRows(topo(7))).toEqual([
      '"7 commanders" above 3 rows that begin with "Commander"',
    ]);
  });
});

import {
  runWindowCheckEntry,
  WINDOW_CHECK_SOURCE_ONLY,
} from "../src/window-check-entry.ts";

const chrome = (): Part[] => [
  { part: "lcars-top", words: ["FLEETCOMMAND"], drawing: false },
  { part: "header", words: ["Bugs", "First Mate"], drawing: false },
  { part: "sidebar", words: ["SPACEDOCKS", "sample-shop"], drawing: false },
  { part: "chat", words: ["Chat", "Team chat"], drawing: false },
  {
    part: "status",
    words: [
      "sample-shop",
      "3 working · 1 waiting for orders · 0 finished · 0 asleep",
      "CPU 12%",
      "2/2 online",
    ],
    drawing: false,
  },
  {
    part: "lcars-bottom",
    words: ["03 WORKING", "01 NEED YOU", "02 MACHINES"],
    drawing: false,
  },
];
const cap = (second: number, page: string[], more: Partial<Capture> = {}) =>
  ({
    second,
    picture: `bugs-${second}s.png`,
    parts: [...chrome(), { part: "view bugs", words: page, drawing: false }],
    cut: [],
    ...more,
  }) as Capture;
const spec: PageSpec = {
  id: "bugs",
  title: "Bugs",
  go: "fleet-view.bugs",
  none: [{ text: /No bugs reported yet/, truth: "bugs" }],
  expect: [{ what: "bugs reported", find: /^(\d+) reported$/, truth: "bugs" }],
};
const truth = {
  bugs: 2,
  agents: 4,
  working: 3,
  needYou: 1,
  machines: 2,
  idle: 1,
  agentsDone: 0,
  stoodDown: 0,
};
const good = ["Bugs", "2 reported", "The cart total is wrong"];
// What is wrong (red). What is only not proven is tested in its own block below.
const judgeRed = (...a: Parameters<typeof judgePage>) =>
  judgePage(...a).filter((f) => f.level !== "unproven");
const rules = (page: Capture[], s = spec, t: Record<string, number> = truth) =>
  judgeRed(s, page, t).map((f) => f.rule);

describe("window check: what fails a page", () => {
  test("a page that drew what the fleet has passes", () => {
    expect(
      judgeRed(spec, [cap(1, good), cap(3, good), cap(10, good)], truth),
    ).toEqual([]);
  });

  test("a part whose draw was cut off, by the count or by a draw that never ended", () => {
    expect(
      rules([cap(1, good), cap(3, good, { cut: ["chat"] }), cap(10, good)]),
    ).toEqual(["interrupted"]);
    const c = cap(10, good);
    (c.parts[3] as Part).drawing = true;
    const f = judgeRed(spec, [cap(1, good), cap(3, good), c], truth);
    expect(f.map((x) => [x.rule, x.part])).toEqual([["interrupted", "chat"]]);
  });

  test("a part that says it could not read something, or shows a command that failed", () => {
    const said = [
      ...good,
      "Spend could not be read",
      "sample-pc: fleetctl spend panel --json exited 1",
    ];
    const f = judgeRed(
      spec,
      [cap(1, good), cap(3, said), cap(10, said)],
      truth,
    );
    expect(f.map((x) => [x.rule, x.second, x.text])).toEqual([
      [
        "failed",
        10,
        'the page (bugs) says "Spend could not be read", "sample-pc: fleetctl spend panel --json exited 1"',
      ],
    ]);
    // said for a moment while the page loads, and gone at the limit: not a fault
    expect(rules([cap(1, said), cap(3, good), cap(10, good)])).toEqual([]);
  });

  test('"Updating…" anywhere in the window', () => {
    const c = cap(3, good);
    (c.parts[1] as Part).words = ["Updating…"];
    expect(rules([cap(1, good), c, cap(10, good)])).toEqual(["updating"]);
  });

  test("a page or a status bar that says the live store does not answer is red", () => {
    for (const said of [
      "The live store is not answering. This machine is current, from its own records; the other machines are as of earlier",
      "as of 15:54 · the live store is not answering; these are the last values",
      "The live store cannot be reached, and this window holds no earlier values to show.",
      "Live store not answering, last values as of 15:54",
    ]) {
      const page = cap(3, [said, ...good]);
      expect(rules([cap(1, good), page, cap(10, good)])).toContain(
        "live store",
      );
    }
    const bar = cap(10, good);
    (bar.parts.find((p) => p.part === "status") as Part).words.push(
      "Live store not answering",
    );
    expect(rules([cap(1, good), cap(3, good), bar])).toContain("live store");
  });

  test("a page with nothing but a loading line after 3 seconds, or any loading line after 10", () => {
    expect(
      rules([
        cap(1, ["Reading this page…"]),
        cap(3, ["Reading this page…"]),
        cap(10, good),
      ]),
    ).toEqual(["loading"]);
    expect(
      rules([cap(1, good), cap(3, good), cap(10, [...good, "Loading bugs…"])]),
    ).toEqual(["loading"]);
    // grey bars and no words after 3 seconds, or little but a title beside the loading line
    const grey = judgeRed(spec, [cap(1, []), cap(3, []), cap(10, good)], truth);
    expect(grey.map((x) => [x.rule, x.second, x.text])).toEqual([
      ["loading", 3, "the page shows no words after 3 seconds (grey bars)"],
    ]);
    expect(
      rules([cap(3, ["Tasks and agents", "Reading fleetctl…"]), cap(10, good)]),
    ).toEqual(["loading"]);
    // slow at 3 seconds and still not whole at 10: both are said, and a lone "…" is named by its label
    const slow = judgeRed(
      spec,
      [
        cap(3, []),
        cap(10, [
          ...good,
          "Dollars wasted",
          "…",
          "reading the failure log",
          "Checking…",
        ]),
      ],
      truth,
    );
    expect(slow.map((x) => [x.second, x.text])).toEqual([
      [3, "the page shows no words after 3 seconds (grey bars)"],
      [
        10,
        'the page (bugs) still says "Dollars wasted …", "Checking…" after 10 seconds',
      ],
    ]);
    // a loading line in the status bar at the limit counts too, and names the part
    const c = cap(10, good);
    (c.parts[4] as Part).words = ["agents: reading…"];
    expect(
      judgeRed(spec, [cap(1, good), cap(3, good), c], truth).map((x) => [
        x.rule,
        x.part,
      ]),
    ).toEqual([["loading", "status"]]);
    // a loading line at 1 second is no fault, and a text cut short with "…" is no loading line
    expect(
      rules([
        cap(1, ["Reading this page…"]),
        cap(3, good),
        cap(10, [...good, "Add a cart summary to the pay…"]),
      ]),
    ).toEqual([]);
  });

  test('"none" when the throwaway fleet has some', () => {
    const none = ["Bugs", "0 reported", "No bugs reported yet"];
    expect(rules([cap(1, none), cap(3, none), cap(10, none)])).toEqual([
      "none",
      "count",
    ]);
    // with no bugs in the fleet the same words are right
    expect(
      rules([cap(1, none), cap(3, none), cap(10, none)], spec, {
        ...truth,
        bugs: 0,
      }),
    ).toEqual([]);
  });

  test("a count that differs from fleetctl, or is not shown at all", () => {
    const five = ["Bugs", "5 reported"];
    const f = judgeRed(
      spec,
      [cap(1, five), cap(3, five), cap(10, five)],
      truth,
    );
    expect(f.map((x) => x.rule)).toEqual(["count"]);
    expect(f[0]?.text).toContain("5");
    expect(f[0]?.text).toContain("2");
    const gone = ["Bugs", "The cart total is wrong"];
    expect(rules([cap(1, gone), cap(3, gone), cap(10, gone)])).toEqual([
      "count",
    ]);
  });

  test("a tile's number is the word under its label; with no value from fleetctl the page must agree with the frame", () => {
    const dash: PageSpec = {
      id: "dashboard",
      title: "Dashboard",
      go: "fleet-view.dashboard",
      expect: [
        {
          what: "the Agents working tile",
          under: "Agents working",
          find: /^(\d+)$/,
          truth: "working",
        },
        {
          what: "the Needs you tile",
          under: "Needs you",
          find: /^(\d+)$/,
          truth: "needYou",
        },
      ],
    };
    const page = [
      "Needs you",
      "4",
      "Agents working",
      "2",
      "2 working · 1 waiting for orders · 0 finished · 0 asleep",
    ];
    const f = judgeRed(dash, [cap(10, page)], {
      working: 3,
      agents: 4,
      machines: 2,
    });
    expect(f.map((x) => x.text)).toEqual([
      "the Agents working tile: the window says 2, and fleetctl says 3",
      "the Needs you tile: the page says 4, and the bottom line says 1",
    ]);
  });

  test("the same count in two places of the window must agree with fleetctl", () => {
    const c = cap(10, good);
    (c.parts[5] as Part).words = ["07 WORKING", "01 NEED YOU", "02 MACHINES"];
    const f = judgeRed(spec, [cap(1, good), cap(3, good), c], truth);
    expect(f.map((x) => [x.rule, x.part])).toEqual([["count", "lcars-bottom"]]);
  });

  test("two places that disagree fail also when fleetctl's value is not known, and a count that is gone is said", () => {
    const c = cap(10, good);
    (c.parts[5] as Part).words = ["03 WORKING", "01 NEED YOU", "01 MACHINES"];
    const f = judgeRed(spec, [c], { bugs: 2 });
    expect(f.map((x) => [x.rule, x.part])).toEqual([["count", "status"]]);
    expect(f[0]?.text).toBe(
      "machines: the bottom line says 1, the status bar says 2",
    );
    const d = cap(10, good);
    (d.parts[5] as Part).words = ["01 NEED YOU", "02 MACHINES"];
    expect(judgeRed(spec, [d], truth).map((x) => x.text)).toEqual([
      "working agents: not shown in the bottom line",
    ]);
  });

  test("a fault of the frame is one row of its own, with the pages it was seen on; a page's row holds its own faults", () => {
    const frameBad = (page: string[]) => {
      const c = cap(10, page);
      (c.parts[4] as Part).words = [
        "3 working · 1 waiting for orders · 0 finished · 0 asleep",
        "CPU –",
        "2/2 online",
      ];
      return c;
    };
    const none = ["Bugs", "0 reported", "No bugs reported yet"];
    const map: PageSpec = { id: "map", title: "Map", go: "fleet-view.map" };
    const { rows } = judgeRun(
      [
        { spec, captures: [frameBad(none)] },
        { spec: map, captures: [frameBad(["3 agents"])] },
        {
          spec: { ...map, id: "topology", title: "Topology" },
          captures: [cap(10, ["x"])],
        },
      ],
      truth,
    );
    expect(
      rows.map((r) => [
        r.spec.id,
        r.findings.filter((f) => f.level !== "unproven").map((f) => f.rule),
      ]),
    ).toEqual([
      ["frame", ["no value"]],
      ["bugs", ["none", "count"]],
      ["map", []],
      ["topology", []],
    ]);
    // Which of the bar's readings is late, and on which page, is chance: one finding, the same words.
    expect(rows[0]?.findings[0]?.text).toBe(
      "the status bar shows a dash for a value",
    );
    expect(rows[0]?.findings[0]?.detail).toBe('"CPU –"');
    expect(rows[0]?.findings[0]?.on).toBe("on 2 of 3 pages: Bugs, Map");
    expect(rows.map((r) => r.frame)).toEqual([undefined, 1, 1, 0]);
  });

  test("a part of the window that is missing or shows a value as a dash", () => {
    const c = cap(10, good);
    c.parts = c.parts.filter((p) => p.part !== "chat");
    (c.parts[3] as Part).words = [
      "sample-shop",
      "3 working · 1 waiting for orders · 0 finished · 0 asleep",
      "CPU –",
      "2/2 online",
    ];
    const f = judgeRed(spec, [cap(1, good), cap(3, good), c], truth);
    expect(f.map((x) => [x.rule, x.part])).toEqual([
      ["missing", "chat"],
      ["no value", "status"],
    ]);
  });

  test("every value shown as a dash is named, also a dash standing alone under its label; what the throwaway fleet cannot have is not judged", () => {
    const c = cap(10, [...good, "Since 19 Dec 2026", "—", "Network", "–"]);
    (c.parts[4] as Part).words = [
      "sample-shop",
      "3 working · 1 waiting for orders · 0 finished · 0 asleep",
      "2/2 online",
      "Claude –",
      "Codex –",
    ];
    const f = judgeRed(spec, [c], truth);
    expect(f.map((x) => [x.rule, x.part, x.text])).toEqual([
      [
        "no value",
        "view bugs",
        'the page (bugs) shows a dash for a value after 10 seconds: "Since 19 Dec 2026", "Network"',
      ],
    ]);
    expect(NOT_JUDGED.map((n) => n.why).join(" ")).toContain("login");
  });

  test("a chat the page's layout hides is not missing, unless the page is one that shows it", () => {
    const c = cap(10, good);
    c.parts = c.parts.filter((p) => p.part !== "chat");
    c.hidden = ["chat"];
    expect(judgeRed(spec, [c], truth)).toEqual([]);
    const f = judgeRed({ ...spec, chat: true }, [c], truth);
    expect(f.map((x) => [x.rule, x.part, x.text])).toEqual([
      ["missing", "chat", "the chat is hidden on a page that shows it"],
    ]);
  });
});

describe("window check: green only when everything was proven", () => {
  const at = new Date(2026, 11, 25, 11, 50, 30).getTime();
  const known = { texts: ["The cart total is wrong"], began: at - 300_000 };
  const full: PageSpec = {
    id: "bugs",
    title: "Bugs",
    go: "fleet-view.bugs",
    view: "bugs",
    head: "Bugs",
    must: ["The cart total is wrong"],
    readings: [
      { what: "bugs reported", find: /^(\d+) reported$/, truth: ["bugs"] },
    ],
  };
  const all = { ...truth, online: 2, workingShop: 2 };
  const line = (text: string, x: number, y: number) => ({
    text,
    x,
    y,
    w: 9 * text.length,
    h: 14,
    sure: 1,
  });
  const shot = (page: string[], head = "Bugs") => ({
    width: 1900,
    height: 986,
    lines: [
      line(head, 283, 82),
      ...page.map((w, i) => line(w, 300, 150 + 30 * i)),
    ],
  });
  const good = [
    "Bugs",
    "2 reported",
    "The cart total is wrong",
    "All projects",
    "Report a bug",
  ];
  const proven = (page = good, more: Partial<Capture> = {}) => {
    const c = cap(10, page, { clock: at, read: shot(page), ...more });
    (c.parts[4] as Part).words = [
      "sample-shop",
      "2 working",
      "3 working · 1 waiting for orders · 0 finished · 0 asleep",
      "Live",
      "as of 11:50",
      "CPU 12%",
      "2/2 online",
    ];
    // The picture shows what every part drew, the page's texts first.
    if (!("read" in more))
      c.read = shot([
        ...page.slice(1),
        ...c.parts
          .filter((p) => !p.part.startsWith("view"))
          .flatMap((p) => p.words),
      ]);
    return c;
  };
  const row = (c: Capture, s = full) =>
    judgeRun([{ spec: s, captures: [c] }], all, known).rows;
  const verdicts = (c: Capture, s = full) => row(c, s).map(rowVerdict);

  test("a page with every number, text, time and its picture proven is green, and says what was proven", () => {
    const rows = row(proven());
    expect(rows.map((r) => r.findings)).toEqual([[], []]);
    expect(rows.map(rowVerdict)).toEqual(["green", "green"]);
    expect(rows[1]?.proven).toEqual([
      "the page is bugs",
      'the header says "Bugs"',
      "3 numbers equal the made-up fleet's",
      "the page shows 1 text of the made-up fleet",
      'the picture\'s header says "Bugs"',
      "no text of the page is cut off in the picture",
      "the picture shows 5 of the page's 5 texts",
      "no text lies over another",
    ]);
  });

  test("a number with no expected value, a page with no rules, and a picture nobody read are NOT PROVEN, never green", () => {
    const more = proven([...good, "7 runs"]);
    expect(verdicts(more)).toEqual(["green", "not proven"]);
    expect(row(more)[1]?.findings.map((f) => [f.level, f.text])).toEqual([
      [
        "unproven",
        'a number in the page (bugs) with no expected value: "# runs"',
      ],
    ]);
    expect(row(more)[1]?.findings[0]?.detail).toBe('"7 runs"');
    // One finding for each: a second number beside a listed one is a finding of its own.
    expect(
      row(proven([...good, "7 runs", "4 kits"]))[1]?.findings.map(
        (f) => f.text,
      ),
    ).toEqual([
      'a number in the page (bugs) with no expected value: "# kits"',
      'a number in the page (bugs) with no expected value: "# runs"',
    ]);
    const bare: PageSpec = { id: "bugs", title: "Bugs", go: "fleet-view.bugs" };
    expect(verdicts(proven(["Bugs"]), bare)).toEqual(["green", "not proven"]);
    const { read: _read, ...unread } = proven();
    expect(verdicts(unread as Capture)).toEqual(["green", "not proven"]);
  });

  test("a side list that stopped before its full width is one fault of the frame, with no width in its words", async () => {
    const f = row(proven(good, { narrow: 155 }))[0]?.findings.find((x) =>
      x.text.startsWith("the side list's slide stopped"),
    );
    expect(f?.text).not.toMatch(/\d/);
    expect(f?.detail).toContain("155");
    expect(
      [48, 49, 50, 155, 266, 267, 268, undefined].map(stoppedShort),
    ).toEqual([false, false, true, true, true, false, false, false]);
    // The widths are FleetView's own.
    const bar = readFileSync("mods/fleet-view/toolbar.js", "utf8");
    expect(bar).toContain(
      `LEFT = { id: "mp-sidebar-col", open: ${SIDE_LIST.open}, rail: ${SIDE_LIST.folded},`,
    );
  });

  test("a value that came after ten seconds is a fault, and part of the page's slowness where that is said", () => {
    const late = { lateValue: '"Wasted …"', at: 11.3 };
    const only = row(proven(good, late))[1]?.findings;
    expect(only?.map((f) => f.text)).toContain(
      'the page (bugs) still says "Wasted …" after 10 seconds',
    );
    const slow = row(proven(good, { ...late, late: true }))[1]?.findings;
    expect(slow?.map((f) => f.text)).not.toContain(
      'the page (bugs) still says "Wasted …" after 10 seconds',
    );
    expect(
      slow?.find((f) => f.text.startsWith("the page shows no words"))?.detail,
    ).toContain('"Wasted …" came only at second 11.3');
    const view = (words: string[]) => [
      { part: "view bugs", words, drawing: false },
    ];
    expect(waitingValues(view(["Wasted", "…", "Spent", "$1"]))).toBe(
      '"Wasted …"',
    );
    expect(waitingValues(view(["Wasted", "$1", "a cut t…"]))).toBeUndefined();
  });

  test("what goes by the clock is one finding for all looks; a look's own faults stay in its row", () => {
    const f = (part: string, on: string) => ({
      rule: "picture" as const,
      second: 10,
      part,
      text: `${part} fault`,
      on,
    });
    const of = (id: string, findings: PageResult["findings"]): PageResult => ({
      spec: { id, title: id, go: "" },
      captures: [],
      findings,
      proven: [],
    });
    const rows = [
      of("frame", [f("slides", "Plan")]),
      of("bugs", []),
      of("frame@plain", [f("slides", "Board"), f("status", "Board")]),
      of("frame@dark", [f("draws", "Map")]),
    ];
    gatherLooks(rows);
    expect(
      rows.map((r) => r.findings.map((x) => `${x.part}: ${x.on}`)),
    ).toEqual([
      ["slides: Plan; Board", "draws: Map"],
      [],
      ["status: Board"],
      [],
    ]);
  });

  test("a page late in one look only is one finding of the page, and no change of its answer", () => {
    const late = {
      rule: "loading" as const,
      second: 3,
      part: "view bugs",
      text: "the page shows no words after 3 seconds (grey bars)",
      detail: "second 11.4",
    };
    const other = { ...late, rule: "count" as const, text: "a count is wrong" };
    const of = (id: string, findings: PageResult["findings"]): PageResult => ({
      spec: {
        id,
        title: id,
        go: "",
        ...(id.includes("@")
          ? { look: { id: "plain", name: "plain look" } }
          : {}),
      },
      captures: [proven(good)],
      findings,
      proven: [],
    });
    const first = [of("bugs", [])];
    const again = [of("bugs@plain", [late])];
    sameTwice(first, again);
    expect(first[0]?.findings).toEqual([]);
    const rows = [...first, ...again];
    gatherLooks(rows);
    expect(rows.map((r) => r.findings.map((f) => [f.text, f.detail]))).toEqual([
      [[late.text, "plain look: second 11.4"]],
      [],
    ]);
    // Any other difference between two visits is still a finding.
    const wrong = [of("bugs", [])];
    sameTwice(wrong, [of("bugs@plain", [other])]);
    expect(wrong[0]?.findings.map((f) => f.rule)).toEqual(["unstable"]);
  });

  test("a draw that was stopped and drawn again is one fault of the frame; a page that stays broken keeps its own", () => {
    const texts = (c: Capture) =>
      row(c).map((r) => [
        r.spec.id,
        r.findings.filter((f) => f.level !== "unproven").map((f) => f.text),
      ]);
    expect(texts(proven(good, { cut: ["view bugs"] }))).toEqual([
      [
        "frame",
        [
          "Herdr stopped a draw at its limit of about 50 ms, and it was drawn again",
        ],
      ],
      ["bugs", []],
    ]);
    const bar = proven(good, { cut: ["view bugs"] });
    bar.read = {
      ...(bar.read as NonNullable<Capture["read"]>),
      texts: [
        ...(bar.read?.lines.map((l) => l.text) ?? []),
        "this input state has been released and can no longer be rendered",
      ],
    };
    expect(texts(bar)).toEqual([
      ["frame", []],
      [
        "bugs",
        [
          "a draw of the page (bugs) was cut off: it uses a field that was released, and a red bar says so",
        ],
      ],
    ]);
  });

  test("a page still grey at 10 seconds is waited for and judged as it then is; that it was late is one red finding", () => {
    const r = row(proven(good, { late: true, at: 14.2 }))[1];
    expect(r?.findings.map((f) => [f.text, f.detail])).toEqual([
      [
        "the page shows no words after 3 seconds (grey bars)",
        "it was still grey after 10 seconds; the last picture is of second 14.2",
      ],
    ]);
  });

  test("the made-up machines have the same figures whatever this computer does", async () => {
    const real = { cores: cpus().length, memory: totalmem() };
    const back = standIn({ FLEET_WINDOW_CHECK_HOST: "sample-mac" });
    try {
      const s = await collectStats({
        sampleMs: 50,
        freeMemory: async () => vmStatFree(VM_STAT) ?? 0,
      });
      expect(Math.round(s.cpu.usagePercent / 5)).toBe(5);
      expect([s.memory.usedPercent, s.disk?.usedPercent]).toEqual([40, 50]);
      expect(s.cpu.cores).toBe(real.cores);
    } finally {
      back();
    }
    expect(totalmem()).toBe(real.memory);
  });

  test("the reviewer's breaks are red: wrong page, never loads, raw error, wrong count, cut-off text, old value as live, wrong header, overlap", () => {
    const red = (c: Capture, s = full) =>
      row(c, s)
        .flatMap((r) => r.findings)
        .filter((f) => f.level !== "unproven")
        .map((f) => f.rule);
    // the window stayed on another page
    const other = proven();
    (other.parts[6] as Part).part = "view spend";
    expect(red(other)).toEqual(["wrong page"]);
    // What is wrong on that other page is its own row's, and which page it is does not change the finding's words.
    const bad = (view: string) => {
      const c = proven([...good, "TypeError: undefined is not an object"]);
      (c.parts[6] as Part).part = view;
      return row(c)
        .flatMap((r) => r.findings)
        .filter((f) => f.level !== "unproven")
        .map((f) => f.text);
    };
    expect(bad("view spend")).toEqual([
      "the page asked for is bugs, and the window shows another",
    ]);
    expect(bad("view map")).toEqual(bad("view spend"));
    // grey bars for ever: no words, or the skeleton's mark, or a loading line
    expect(red(proven([]))).toContain("missing");
    const bars = proven();
    (bars.parts[6] as Part).marks = ["skeleton"];
    expect(red(bars)).toEqual(["loading"]);
    expect(red(proven([...good, "Reading the bugs…"]))).toContain("loading");
    // a raw error on the page
    expect(
      red(proven([...good, "TypeError: undefined is not an object"])),
    ).toContain("raw error");
    // a wrong count
    expect(red(proven(["Bugs", "3 reported", ...good.slice(2)]))).toEqual([
      "count",
    ]);
    // text cut short, in the words and in the picture
    expect(red(proven([...good, "The cart total is wr…"]))).toContain(
      "cut off",
    );
    const cut = proven();
    cut.read = shot([
      "Bugs",
      "2 reported",
      "The cart total is wr...",
      ...good.slice(3),
    ]);
    expect(red(cut)).toEqual(["picture"]);
    // an old value shown as live
    const old = proven();
    (old.parts[4] as Part).words = [
      "sample-shop",
      "2 working",
      "3 working · 1 waiting for orders · 0 finished · 0 asleep",
      "Live",
      "as of 11:44",
      "2/2 online",
    ];
    expect(red(old)).toEqual(["old value"]);
    // a wrong header: in the words, and in the picture
    const head = proven();
    (head.parts[1] as Part).words = ["Spend", "First Mate"];
    head.read = shot(good, "Spend");
    expect(red(head)).toEqual(["wrong page", "picture"]);
    // two texts over each other in the picture
    const over = proven();
    over.read = {
      ...shot(good),
      lines: [...shot(good).lines, line("READY ZONE", 310, 182)],
    };
    expect(red(over)).toEqual(["picture"]);
    // content of the made-up fleet that is gone
    expect(red(proven(["Bugs", "2 reported", ...good.slice(3)]))).toEqual([
      "content",
    ]);
  });

  test("a fault of the frame turns the frame's row red, not the page: a page that is right can be green", () => {
    const c = proven();
    (c.parts[5] as Part).words = ["03 WORKING", "02 NEED YOU", "02 MACHINES"];
    const rows = row(c);
    expect(rows.map(rowVerdict)).toEqual(["red", "green"]);
    expect(rows[1]?.findings).toEqual([]);
    expect(rows[1]?.frame).toBe(1);
  });
});

describe("window check: a secret store of its own", () => {
  test("the check's preload gives the product's secret store a file of the run's own; the way back restores it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fc-wc-secrets-"));
    const was = { ...osSecretBackend };
    try {
      const file = join(dir, "values.json");
      const back = standIn({ FLEET_WINDOW_CHECK_SECRETS: file });
      try {
        const key = { service: "fleetcommand", name: "made-up" };
        await osSecretBackend.set(key, "not-a-real-value");
        expect(await osSecretBackend.get(key)).toBe("not-a-real-value");
        expect(readFileSync(file, "utf8").length).toBeGreaterThan(2);
      } finally {
        back();
      }
      expect({ ...osSecretBackend }).toEqual(was);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("nothing of the check's stand-ins is in the product: no file under src/ or mods/ names its variables", () => {
    const root = join(import.meta.dir, "..");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== "node_modules" && e.name !== ".gen") walk(p);
        } else if (
          /\.(ts|js)$/.test(e.name) &&
          /FLEET_WINDOW_CHECK_(SECRETS|HOST)/.test(readFileSync(p, "utf8"))
        )
          hits.push(p.slice(root.length + 1));
      }
    };
    walk(join(root, "src"));
    walk(join(root, "mods"));
    // The one exception (task P30.SS2.SH1.T17): the store closes itself to a check's programs, whatever they loaded.
    expect(hits).toEqual([join("src", "secret-store.ts")]);
    expect(
      readFileSync(join(root, "src", "secret-store.ts"), "utf8"),
    ).not.toContain("FLEET_WINDOW_CHECK_HOST");
  });
});

describe("window check: the command", () => {
  test("the driver is loaded from the dev folder of a source checkout; without one the command says so", async () => {
    const lines: string[] = [];
    const io = {
      out: (l: string) => lines.push(l),
      err: (l: string) => lines.push(l),
    };
    const dir = mkdtempSync(join(tmpdir(), "fc-wc-entry-"));
    try {
      // a compiled fleetctl has no dev folder beside it
      expect(
        await runWindowCheckEntry([], io, join(dir, "window-check.ts")),
      ).toBe(1);
      expect(lines).toEqual([WINDOW_CHECK_SOURCE_ONLY]);
      expect(WINDOW_CHECK_SOURCE_ONLY).toContain("bun src/cli.ts window check");
      // the real driver is there in this checkout, and answers wrong usage without opening anything
      lines.length = 0;
      const kept: unknown[] = [];
      const record: Parameters<typeof runWindowCheckEntry>[3] = async (
        input,
        run,
      ) => {
        kept.push(input);
        return { code: await run(), lines: ["kept"] };
      };
      const go = (args: string[]) =>
        runWindowCheckEntry(args, io, undefined, record);
      expect(await go(["--no-such-option", "--out", dir])).toBe(2);
      expect(lines.join("\n")).toContain("Usage: bun src/cli.ts window check");
      // the first program's run is kept for the landing gate, with the folder its report goes into
      expect(kept).toEqual([
        {
          checkout: join(import.meta.dir, ".."),
          argv: ["--no-such-option", "--out", dir],
          out: dir,
        },
      ]);
      expect(lines.at(-1)).toBe("kept");
      // not one that only asks for the usage, and not the programs the check itself starts
      expect(await go(["--help"])).toBe(0);
      process.env.FLEET_WINDOW_CHECK_TREE = dir;
      try {
        expect(await go(["--no-such-option"])).toBe(2);
      } finally {
        delete process.env.FLEET_WINDOW_CHECK_TREE;
      }
      expect(kept.length).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("window check: the end of a run", () => {
  test("a process that is gone is forgotten, so its number is never ended when another program has it", async () => {
    const { forgetWhenGone } = await import("../dev/window-check.ts");
    const dir = mkdtempSync(join(tmpdir(), "fc-wc-pid-"));
    try {
      const file = join(dir, "window.pid");
      const kid = spawn(process.execPath, [
        "-e",
        "setInterval(() => {}, 1000)",
      ]);
      writeFileSync(file, String(kid.pid));
      // still there: kept, so that the first program ends it
      expect(await forgetWhenGone(file, 50)).toBe(false);
      expect(readdirSync(dir)).toEqual(["window.pid"]);
      kid.kill();
      expect(await forgetWhenGone(file)).toBe(true);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("window check: the figure after a project in the side list", () => {
  test("in the list of projects it is the agents that wait on the owner, in the list of agents its working ones", () => {
    const t = { ...truth, agentsShop: 3, blockedShop: 1, workingShop: 2 };
    const wrong = (words: string[]) => {
      const c = cap(10, good);
      c.parts = [{ part: "sidebar x", words, drawing: false }];
      return judgePage(spec, [c], t)
        .filter((f) => f.part.startsWith("sidebar") && f.rule === "count")
        .map((f) => f.text);
    };
    expect(wrong(["SPACEDOCKS", "sample-shop", "1"])).toEqual([]);
    expect(wrong(["SPACEDOCKS", "sample-shop", "3"]).length).toBe(1);
    expect(wrong(["AGENTS", "sample-shop", "2"])).toEqual([]);
    expect(wrong(["AGENTS", "sample-shop", "3"]).length).toBe(1);
  });
});

describe("window check: the made-up fleet on a PC", () => {
  test("both machines are asked for, and this one is called a PC", () => {
    const o = { shop: "sample-shop", here: "sample-mac" };
    const mac = pagesFor(o);
    const pc = pagesFor({ ...o, kind: "PC" });
    const asked = (p: PageSpec) => JSON.stringify([p.must, p.lines]);
    const of = (list: PageSpec[], id: string) =>
      list.find((p) => p.id === id) as PageSpec;
    expect(of(pc, "machines").must).toEqual(["sample-mac", "sample-pc"]);
    expect(asked(of(pc, "map"))).toContain("sample-docs · PC");
    expect(asked(of(mac, "map"))).toContain("sample-docs · Mac");
  });
});

describe("window check: this computer's name is in no picture", () => {
  test("with FLEET_WINDOW_CHECK_HOST fleetctl calls this computer by the stand-in name; without it nothing changes", () => {
    const real = hostname();
    const undo = standIn({});
    expect(hostname()).toBe(real);
    undo();
    const back = standIn({ FLEET_WINDOW_CHECK_HOST: "sample-mac" });
    try {
      // code all over fleetctl imports `hostname` by name from node:os: that import must give the stand-in
      expect(hostname()).toBe("sample-mac");
    } finally {
      back();
    }
    expect(hostname()).toBe(real);
  });

  // Asks for the name in every way a program can, then starts another program that asks again.
  const ASK = `
import { hostname } from "node:os";
import os from "node:os";
import * as all from "os";
import { spawnSync } from "node:child_process";
const names = [hostname(), os.hostname(), all.hostname(), require("os").hostname()];
const next = process.env.ASK_AGAIN
  ? JSON.parse(spawnSync(process.execPath, ["-e", process.env.ASK_AGAIN], { env: { ...process.env, ASK_AGAIN: "" }, encoding: "utf8" }).stdout)
  : [];
console.log(JSON.stringify([...names, ...next]));
`;
  const ask = (env: Record<string, string>) => {
    const r = spawnSync(process.execPath, ["-e", ASK], {
      env: { ...process.env, ASK_AGAIN: ASK, ...env },
      encoding: "utf8",
    });
    return r.status === 0 ? JSON.parse(r.stdout) : r.stderr;
  };

  test("a program the check starts, and one that program starts, get the stand-in name however they ask", () => {
    expect(
      ask({
        BUN_OPTIONS: preloadOption(),
        FLEET_WINDOW_CHECK_HOST: "sample-mac",
      }),
    ).toEqual(Array(8).fill("sample-mac"));
    // with the preload and no name given nothing changes
    expect(
      ask({ BUN_OPTIONS: preloadOption(), FLEET_WINDOW_CHECK_HOST: "" }),
    ).toEqual(Array(8).fill(hostname()));
  });

  test("the preload is found in a folder whose name has a space", () => {
    const dir = mkdtempSync(join(tmpdir(), "fc wc preload-"));
    try {
      const file = join(dir, "pre.ts");
      writeFileSync(file, 'process.env.PRE = "loaded";\n');
      const r = spawnSync(
        process.execPath,
        ["-e", "console.log(process.env.PRE)"],
        {
          env: { ...process.env, BUN_OPTIONS: preloadOption(file) },
          encoding: "utf8",
        },
      );
      expect(`${r.stdout}${r.stderr}`.trim()).toBe("loaded");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a run whose stand-in name did not take hold is refused before anything is opened", () => {
    expect(nameNotHidden({ FLEET_WINDOW_CHECK_HOST: "sample-mac" })).toContain(
      "nothing was opened",
    );
    expect(nameNotHidden({})).toContain("nothing was opened");
    const back = standIn({ FLEET_WINDOW_CHECK_HOST: "sample-mac" });
    try {
      expect(nameNotHidden({ FLEET_WINDOW_CHECK_HOST: "sample-mac" })).toBe(
        null,
      );
    } finally {
      back();
    }
  });

  test("a capture whose words held this computer's name has no picture, and the page is red", () => {
    const c = cap(10, good, {
      picture: "",
      withheld: "this computer's name was on the page",
    });
    const f = judgeRed(spec, [c], truth);
    expect(f.map((x) => [x.rule, x.text])).toEqual([
      [
        "private",
        "the picture after 10 seconds is withheld: this computer's name was on the page",
      ],
    ]);
    const html = renderReport({
      at: "2026-12-25T10:00:00.000Z",
      machine: "sample-mac",
      commit: "abc1234",
      truth,
      pages: [{ spec, captures: [c], findings: f }],
    });
    expect(html).toContain("Picture withheld");
    expect(html).not.toContain('src=""');
  });
});

describe("window check: the report", () => {
  test("one row for each page, green or red, with its pictures and every part's words", () => {
    const bad = ["Bugs", "0 reported", "No bugs reported yet"];
    const caps = [cap(1, bad), cap(3, bad), cap(10, bad)];
    const html = renderReport({
      at: "2026-12-25T10:00:00.000Z",
      machine: "sample-mac",
      commit: "abc1234",
      truth,
      pages: [
        { spec, captures: caps, findings: judgeRed(spec, caps, truth) },
        {
          spec: { id: "map", title: "Map", go: "fleet-view.go:map" },
          captures: [cap(10, ["3 agents <here>"])],
          findings: [],
        },
      ],
    });
    expect(html).toContain('id="page-bugs"');
    expect(html).toContain('class="row red"');
    expect(html).toContain('class="row green"');
    expect(html).toContain('src="bugs-10s.png"');
    expect(html).toContain("No bugs reported yet");
    expect(html).toContain("status bar");
    expect(html).toContain(
      "2 rows: 1 red, 0 not proven, 1 green; buttons not pressed on any row",
    );
    // every row says that nothing was pressed on it (the third review): once for each of the two rows
    expect(html.split("Buttons not pressed: the check opened").length - 1).toBe(
      2,
    );
    // words from the window are text, never markup
    expect(html).toContain("3 agents &lt;here&gt;");
    expect(html).not.toContain("<here>");
  });
});

describe("the machine a run was made on", () => {
  const parts = {
    system: "Windows 11 Pro",
    arch: "x64",
    cpu: "CPU ",
    cores: 16,
    bytes: 32 * 1024 ** 3,
  };
  test("names the fleet's own name for the computer when given one", () => {
    expect(machineRunOn({ ...parts, fleetName: "rog" })).toBe(
      "rog: Windows 11 Pro, x64, CPU, 16 cores, 32 GB",
    );
  });
  test("is the kind and parts alone when no fleet name is given", () => {
    expect(machineRunOn(parts)).toBe(
      "Windows 11 Pro, x64, CPU, 16 cores, 32 GB",
    );
  });
});

describe("the Python the text reader tries", () => {
  test("on Windows its own folder comes before python and py -3", () => {
    expect(pythonsToTry("win32", "C:/Users/x/AppData/Local")).toEqual([
      [join("C:/Users/x/AppData/Local", "FleetCommandReader", "python.exe")],
      ["python"],
      ["py", "-3"],
    ]);
  });
  test("inside the check, where LOCALAPPDATA is the throwaway's, the real one beside APPDATA is tried too", () => {
    const got = pythonsToTry("win32", "/tmp/state", "/u/AppData/Roaming");
    expect(got).toHaveLength(4);
    expect(got[0]).toEqual([
      join("/tmp/state", "FleetCommandReader", "python.exe"),
    ]);
    expect(got[1]).toEqual([
      join("/u/AppData", "Local", "FleetCommandReader", "python.exe"),
    ]);
  });
  test("without the app-data folder, or off Windows, nothing new is tried", () => {
    expect(pythonsToTry("win32", undefined)).toEqual([
      ["python"],
      ["py", "-3"],
    ]);
    expect(pythonsToTry("linux", "/x")).toEqual([["python3"]]);
  });
});

describe("the sample session logs", () => {
  test("have an entry for today and each of the six days before, at any hour", () => {
    for (const [h, m] of [
      [0, 0],
      [0, 14],
      [1, 5],
      [12, 0],
      [23, 59],
    ] as const) {
      const now = new Date(2026, 11, 29, h, m);
      const at = sampleLogTimes(now);
      expect(at.map((d) => d.getDate())).toEqual([23, 24, 25, 26, 27, 28, 29]);
      expect(at.at(-1)?.getTime()).toBeLessThanOrEqual(now.getTime());
    }
  });
});

describe("a picture that got no answer", () => {
  test("is read once more, and an answered one is not", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wc-read-"));
    try {
      // Notes each of its runs; says nothing the first time it is given "slow".
      const stub = join(dir, "reader.js");
      writeFileSync(
        stub,
        `const fs = require("node:fs");
const file = process.argv.at(-1), mark = require("node:path").join(__dirname, file + ".runs");
fs.appendFileSync(mark, "x");
if (file !== "slow" || fs.readFileSync(mark, "utf8").length > 1)
  console.log(JSON.stringify({ file, width: 1, height: 1, lines: [] }));
`,
      );
      const read = await readerOf([process.execPath, stub], 2).read([
        "quick",
        "slow",
      ]);
      expect([...read.keys()].sort()).toEqual(["quick", "slow"]);
      expect(readFileSync(join(dir, "slow.runs"), "utf8")).toBe("xx");
      expect(readFileSync(join(dir, "quick.runs"), "utf8")).toBe("x");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the rules of a platform", () => {
  test("Settings' editor and sandbox choices are expected where the app draws them, not on Windows", () => {
    const names = (p: NodeJS.Platform) =>
      rulesOn(ALL_RULES, p).map((r) => r.name);
    for (const n of [
      "mp-set-ed-*-again",
      "mp-set-ed-*-vim",
      "mp-set-ed-*-auto",
      "mp-set-sandbox-on",
    ]) {
      expect(ALL_RULES.some((r) => r.name === n)).toBe(true);
      expect(names("win32")).not.toContain(n);
      expect(names("darwin")).toContain(n);
    }
    expect(names("win32")).toContain("mp-set-ed-*");
    // "Off" is drawn everywhere: it is pressed without "On" where that is not there.
    expect(names("win32")).toContain("mp-set-sandbox-off");
  });
});

describe("the week and month on the Spend tile", () => {
  const days: UsageDay[] = [
    { day: "2026-12-27", costUsd: 5, agents: { a: { costUsd: 5 } } },
    {
      day: "2026-12-28",
      costUsd: 3,
      agents: { a: { costUsd: 1 }, b: { costUsd: 2 } },
    },
    {
      day: "2026-12-29",
      costUsd: 4,
      agents: { a: { costUsd: 1 }, b: { costUsd: 3 } },
    },
  ];
  const base = { days, today: "2026-12-29", from: "2026-12-27" };
  test("the routed cost plus the logs of the earlier days, and of today without the routed agents", () => {
    // 2.00 routed (agent a) + 5 + 3 earlier + b's 3 of today
    expect(
      spendTile({
        ...base,
        routedRequests: 1,
        routedCost: 2,
        routedAgents: ["a"],
      }),
    ).toBe("13.00");
  });
  test("with no routed request it is the logs alone", () => {
    expect(
      spendTile({
        ...base,
        routedRequests: 0,
        routedCost: 0,
        routedAgents: [],
      }),
    ).toBe("12.00");
  });
  test("the evening edge: the day is the LOCAL one however far on the gateway's UTC day is, so a clock after 18:00 changes nothing", () => {
    // 29 Dec 19:30 local is already the 30th in UTC: the logs are by the local day, and so is "today" here.
    const local = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    for (const at of [
      new Date(2026, 11, 29, 9, 0),
      new Date(2026, 11, 29, 19, 30),
    ]) {
      expect(local(at)).toBe("2026-12-29");
      // the logs alone (the line under the tile): the routed agent's 29th is out, the six earlier days stay: 6 x 2.24
      const all: UsageDay[] = [
        ...[23, 24, 25, 26, 27, 28].map((d) => ({
          day: `2026-12-${d}`,
          costUsd: 2.24,
          agents: { claude: { costUsd: 2.24 } },
        })),
        {
          day: "2026-12-29",
          costUsd: 2.24,
          agents: { claude: { costUsd: 2.24 } },
        },
      ];
      const args = {
        days: all,
        routedAgents: ["claude"],
        today: local(at),
        from: "2026-12-23",
      };
      expect(spendTile({ ...args, routedRequests: 6, routedCost: 0 })).toBe(
        "13.44",
      );
      expect(spendTile({ ...args, routedRequests: 6, routedCost: 2 })).toBe(
        "15.44",
      );
    }
  });
  test("days before the start of the week or month are not counted", () => {
    expect(
      spendTile({
        ...base,
        from: "2026-12-29",
        routedRequests: 1,
        routedCost: 2,
        routedAgents: ["a"],
      }),
    ).toBe("5.00");
  });
});

describe("a page that says it has not read yet", () => {
  test("is waited for: its mark in the page, not in the frame around it", () => {
    const part = (name: string, ...words: string[]) => [{ part: name, words }];
    expect(
      stillReading(part("view project/activity", "a · Mac", "–"), "–"),
    ).toBe(true);
    expect(stillReading(part("view project/activity", "0"), "–")).toBe(false);
    expect(stillReading(part("status", "–"), "–")).toBe(false);
    const page = pagesFor({ shop: "sample-shop", here: "sample-mac" }).find(
      (p) => p.id === "project-activity",
    );
    expect(page?.waits).toBe("–");
  });
});

describe("the window's reads", () => {
  test("the check's window has its app's home where a real install has it, under its home folder", () => {
    expect(appHomeIn(join("t", "home"))).toBe(
      join("t", "home", ".config", "herdr-app"),
    );
  });

  test("a read the app refused is found in the window's error files and said once each", () => {
    const refused =
      "Error: /x/mods/fleet-view/.gen/activity-resp.txt is outside every granted read root";
    expect(
      refusedReads([
        `2026-12-29T22:00:00Z\n${refused}\n    at poll (activity.js:514)`,
        refused,
        "2026-12-29T22:00:00Z\nTypeError: x is not a function",
      ]),
    ).toEqual([`a read was refused in the window: ${refused}`]);
    expect(refusedReads([])).toEqual([]);
  });
});

describe("the Artifacts page", () => {
  test("is asked for its Plan tab once it is drawn, and waited for until the plan's words are there", () => {
    const page = pagesFor({ shop: "sample-shop", here: "sample-mac" }).find(
      (p) => p.id === "artifacts",
    );
    expect(page?.go).toBe("fleet-view.artifacts");
    expect(page?.first).toBeUndefined();
    expect(page?.drawn?.run).toBe("fleet-view.artifacts-plan");
    const view = (...words: string[]) => [{ part: "view artifacts", words }];
    const start = page?.drawn?.shows ?? "";
    expect(showing(view("Plan", "Ad hoc", "Not reached · 0/2"), start)).toBe(
      false,
    );
    expect(showing(view(`${start} sample-docs, as given.`), start)).toBe(true);
    expect(showing([{ part: "chat", words: [start] }], start)).toBe(false);
  });
});

describe("the machine's Editor page", () => {
  // Its editor runs in a pane that stayed over the pages opened after it (Spend, Settings), so it has no row.
  test("is said not to be a page the check opens, with why, and has no row", () => {
    const page = pagesFor({ shop: "sample-shop", here: "sample-mac" }).find(
      (p) => p.id === "machine-editor",
    );
    expect(page).toBeUndefined();
    expect(NOT_PAGES["vm:editor"]).toMatch(/pane/);
  });
});

describe("the command list's drill hint", () => {
  test('the rule for "Actions" takes only a line that says "actions"', () => {
    const rule = ALL_RULES.find((r) => r.name === "hvpl-drill-*");
    expect(rule?.label).toBe("actions");
  });
});

describe("a step with a time limit", () => {
  test("a reader that never answers is ended, and the run goes on with the late answer", async () => {
    const never = new Promise<Map<string, string>>(() => {});
    const t0 = Date.now();
    const r = await within(50, never, new Map<string, string>());
    expect(r.timedOut).toBe(true);
    expect(r.value.size).toBe(0);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  test("an answer in time is passed on as it is", async () => {
    const r = await within(1000, Promise.resolve(7), 0);
    expect(r).toEqual({ value: 7, timedOut: false });
  });
});

describe("a terminal over the page", () => {
  test("is named when a part of the window is one, and is nothing when none is", () => {
    expect(terminalOver([{ part: "view" }, { part: "termpeek" }])).toContain(
      "terminal (termpeek) stands over the page",
    );
    expect(terminalOver([{ part: "termshell" }])).toContain("termshell");
    expect(terminalOver([{ part: "view" }, { part: "chat" }])).toBeUndefined();
  });
});

describe("how many text readers run at once", () => {
  test("follow the free memory, shared by the halves of a split run, never under 1", () => {
    expect(readersFor(16, 30, 1)).toBe(4);
    // The quarter of the cores is shared by the halves too (task P31.SS1.SH1.T11).
    expect(readersFor(16, 30, 2)).toBe(2);
    expect(readersFor(16, 16, 2)).toBe(1);
    expect(readersFor(16, 8, 2)).toBe(1);
    expect(readersFor(16, 2, 1)).toBe(1);
    expect(readersFor(4, 100, 1)).toBe(1);
  });
});
