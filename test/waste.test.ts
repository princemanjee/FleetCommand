// P8.SS1.SH1.T68: `fleetctl waste` sums the failure log's Est. cost lines and keeps the header's total (the tile shows it), lists every
// failure, and `waste show <id>` prints one; the Dashboard tile and its two dialogs read it.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  DEFAULT_FAILURE_LOG_PC,
  failureLogPath,
  NO_FAILURE_LOG,
  newestFirst,
  parseWaste,
  runWasteCommand,
  splitHeading,
} from "../src/waste.ts";
import { resetSharedStore, setHomes } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };

const SAMPLE = [
  "# Failure log, all projects (MASTER)",
  "",
  "Estimated dollars wasted: $9999.00",
  "",
  "## Running total (as of 2026-11-28) — 3 entries",
  "",
  "# Part 1. Central log (from somewhere, verbatim)",
  "",
  "## 2026-10-02, PRManjeeBioProject, wrote a word again",
  "",
  "**What happened.** I wrote it after he corrected it.",
  "**Cost.** Two rounds.",
  "**Est. cost:** $12.50",
  "",
  "## princerehman.com, a question executed as authorization",
  "**What happened.** Undated, no cost line.",
  "",
  "### 2026-11-28 04:05 — FleetCommand First Mate: kept sending wakes",
  "- What happened: I passed on wakes",
  "  while the page was broken.",
  "- Real cause: the wake text assumes the page works.",
  "- Cost: more frustration.",
  "- Est. cost: $1,200.25 (2 h of his time at $600/h)",
  "",
  "```",
  "- Est. cost: $5000 (inside a code block, not counted)",
  "```",
  "",
  "### 2026-11-28 02:00 — FleetCommand T52: an older one the same day",
  "- Est. cost: ~$3 (tokens)",
  "",
  "## The pattern",
  "- Est. cost: $0.25 (counted in the total, not an entry)",
  "",
  "# Part 3. Coco (verbatim)",
  "",
  "#### 2026-09-16, the reader",
  "",
  "##### Rotation was the wrong idea",
  "It was.",
  "",
].join("\n");

describe("parseWaste (P8.SS1.SH1.T68)", () => {
  const r = parseWaste(SAMPLE);

  it("sums every Est. cost line, not the header, and skips code blocks", () => {
    expect(r.total).toBe(12.5 + 1200.25 + 3 + 0.25);
  });

  // Task P30.SS1.SH1.T13: the Dashboard's Dollars wasted is the log's own running total line, never the sum of entries
  // (the sum read $223,911.23 beside the log's $18,628.22).
  it("keeps the log's own 'Estimated dollars wasted' total, bold or plain, and none when the log has no such line", () => {
    expect(r.logTotal).toBe(9999);
    expect(
      parseWaste(
        "# Log\n\n**Estimated dollars wasted: $18,631.22** (23 Dec: +$3 a thing)\n",
      ).logTotal,
    ).toBe(18631.22);
    expect(
      parseWaste("# Log\n\n## 2026-10-02, X, a thing\n- Est. cost: $2\n")
        .logTotal,
    ).toBeNull();
  });

  it("lists every failure and leaves out the log's own notes", () => {
    expect(r.entries.map((e) => e.title)).toEqual([
      "wrote a word again",
      "a question executed as authorization",
      "kept sending wakes",
      "an older one the same day",
      "Rotation was the wrong idea",
    ]);
    expect(r.count).toBe(5);
    expect(r.costed).toBe(3);
  });

  it("reads date, project, part, amount, basis and the labelled fields", () => {
    const e = r.entries[2];
    expect(e?.date).toBe("2026-11-28 04:05");
    expect(e?.project).toBe("FleetCommand First Mate");
    expect(e?.part).toBe("Part 1. Central log");
    expect(e?.amount).toBe(1200.25);
    expect(e?.basis).toBe("2 h of his time at $600/h");
    expect(e?.what_happened).toBe(
      "I passed on wakes while the page was broken.",
    );
    expect(e?.cause).toBe("the wake text assumes the page works.");
    expect(e?.cost).toBe("more frustration.");
    const bio = r.entries[0];
    expect(bio?.project).toBe("PRManjeeBioProject");
    expect(bio?.amount).toBe(12.5);
    expect(bio?.basis).toBeNull();
    expect(bio?.what_happened).toBe("I wrote it after he corrected it.");
    expect(bio?.cost).toBe("Two rounds.");
  });

  it("a heading under a dated one takes its date; another part names the project", () => {
    const coco = r.entries[4];
    expect(coco?.date).toBe("2026-09-16");
    expect(coco?.project).toBe("Coco");
    expect(coco?.part).toBe("Part 3. Coco");
    expect(r.entries[1]?.date).toBeNull();
    expect(r.entries[1]?.project).toBe("princerehman.com");
  });

  it("the newest is by date and time, and the list runs newest first", () => {
    expect(r.newest).toEqual({
      id: r.entries[2]?.id as string,
      date: "2026-11-28 04:05",
      title: "kept sending wakes",
      amount: 1200.25,
    });
    expect(newestFirst(r.entries).map((e) => e.date)).toEqual([
      "2026-11-28 04:05",
      "2026-11-28 02:00",
      "2026-10-02",
      "2026-09-16",
      null,
    ]);
  });

  it("ids are stable for the same heading, and unique", () => {
    const again = parseWaste(
      `${SAMPLE}\n## 2026-12-01, X, new one\n- Est. cost: $1\n`,
    );
    expect(again.entries[0]?.id).toBe(r.entries[0]?.id as string);
    expect(new Set(again.entries.map((e) => e.id)).size).toBe(
      again.entries.length,
    );
  });

  it("splits headings on the first separator outside brackets", () => {
    expect(
      splitHeading("2026-10-09 — ui (shadcn fork, x) — dev server lie"),
    ).toEqual({
      project: "ui (shadcn fork, x)",
      title: "dev server lie",
    });
  });
});

describe("fleetctl waste (P8.SS1.SH1.T68)", () => {
  let base: string;
  let home: string;
  let log: string;
  beforeAll(() => {
    base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-waste-")));
    home = joinPath(p, base, "home");
    mkdirSync(home, { recursive: true });
    log = joinPath(p, base, "FAILURE-LOG.md");
    writeFileSync(log, SAMPLE);
    writeFileSync(
      joinPath(p, home, "settings.json"),
      JSON.stringify({ schema_version: 1, fleet_name: "t", failure_log: log }),
    );
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const run = async (
    args: string[],
    platform: Platform = p.platform,
    fleetHome = home,
  ) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runWasteCommand(args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      fleetHome,
      platform,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  it("--json gives total, count, newest, entries and the file", async () => {
    const r = await run(["--json"]);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect(j.total).toBe(1215.999 + 0.001);
    expect(j.count).toBe(5);
    expect(j.newest.date).toBe("2026-11-28 04:05");
    expect(j.file).toBe(log);
    expect(j.entries[0].title).toBe("kept sending wakes");
    for (const k of [
      "id",
      "date",
      "project",
      "title",
      "part",
      "amount",
      "basis",
      "body",
    ])
      expect(Object.keys(j.entries[0])).toContain(k);
  });

  it("a new entry changes the total on the next read", async () => {
    // A new entry goes at the end of Part 1, as the log says.
    const added = SAMPLE.replace(
      "## The pattern",
      "### 2026-12-01 09:00 — X: new one\n- Est. cost: $4 (one hour)\n\n## The pattern",
    );
    try {
      writeFileSync(log, added);
      const j = JSON.parse((await run(["--json"])).out);
      expect(j.total).toBe(1220);
      expect(j.count).toBe(6);
      expect(j.newest).toMatchObject({ title: "new one", amount: 4 });
      expect(j.entries[0].project).toBe("X");
    } finally {
      writeFileSync(log, SAMPLE);
    }
  });

  it("show <id> prints one failure; an unknown id fails", async () => {
    const id = parseWaste(SAMPLE).entries[2]?.id as string;
    const r = await run(["show", id, "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).basis).toBe("2 h of his time at $600/h");
    const text = await run(["show", id]);
    expect(text.out).toContain(
      "est. cost: $1,200.25 (2 h of his time at $600/h)",
    );
    const bad = await run(["show", "nope"]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("no failure nope");
  });

  it("the plain line names the total, the tally and the newest", async () => {
    const r = await run([]);
    expect(r.out).toContain(
      "$9,999.00 wasted (the log's own total) · sum of the entries $1,216.00 · 5 failures · 3 with an Est. cost",
    );
    expect(r.out).toContain(
      "newest: 2026-11-28 04:05 $1,200.25 kept sending wakes",
    );
  });

  it("unset: the PC default on Windows, none on the Mac", async () => {
    const bare = joinPath(p, base, "bare");
    mkdirSync(bare, { recursive: true });
    expect(failureLogPath({ fleetHome: bare, platform: "win32" })).toBe(
      DEFAULT_FAILURE_LOG_PC,
    );
    expect(failureLogPath({ fleetHome: bare, platform: "darwin" })).toBeNull();
    const mac = await run(["--json"], "darwin", bare);
    expect(mac.code).toBe(0);
    expect(JSON.parse(mac.out)).toMatchObject({
      file: null,
      count: 0,
      total: 0,
      note: NO_FAILURE_LOG,
    });
    expect((await run([], "darwin", bare)).out).toBe(NO_FAILURE_LOG);
  });

  it("a missing file is an error that names it", async () => {
    const r = await run(["--json", "--file", joinPath(p, base, "gone.md")]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("failure log not found");
  });
});

describe("Dashboard Dollars wasted tile and dialogs (P8.SS1.SH1.T68)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  let w: any;
  beforeAll(async () => {
    resetSharedStore();
    // The tile names the machine that holds the log, this one too (task P10.SS1.SH1.T93). With no fleet name known,
    // this machine is named by its system, so the test is the PC on every host (task P10.SS1.SH1.T106: it said
    // "log on Mac" on the Mac).
    setHomes({ home: "C:\\Users\\p" });
    const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
    w = await import(pathToFileURL(joinPath(p, dir, "waste.js")).href);
  });
  afterAll(() => setHomes({ home: null }));
  const rep = { ...parseWaste(SAMPLE), file: "x.md" };

  it("the tile shows the log's running total (not the sum), the tally and the newest", () => {
    expect(w.wasteTile({ rep, err: null })).toEqual({
      value: "$9,999.00",
      sub: "5 failures · newest 2026-11-28 04:05 $1,200.25 · log on PC",
      tone: "bad",
    });
    expect(
      w.wasteTile({ rep: { file: null, note: NO_FAILURE_LOG }, err: null }).sub,
    ).toBe(NO_FAILURE_LOG);
    expect(w.wasteTile({ rep: null, err: null }).value).toBe("…");
    expect(w.wasteTile({ rep: null, err: "boom" }).sub).toBe("boom");
  });

  it("reads again on a file change, else at a 5 min backstop; 30 s when the file cannot be stat'ed; failures back off", () => {
    expect(w.nextWasteRead(0, { ok: true, fails: 0, watched: true })).toBe(
      300000,
    );
    expect(w.nextWasteRead(0, { ok: true, fails: 0, watched: false })).toBe(
      30000,
    );
    expect(
      [1, 2, 3, 4, 5, 9].map((fails) =>
        w.nextWasteRead(0, { ok: false, fails }),
      ),
    ).toEqual([5000, 30000, 60000, 120000, 240000, 300000]);
  });

  it("money reads with cents and thousands commas, without toLocaleString", () => {
    expect(w.wasteUsd(3908.5)).toBe("$3,908.50");
    expect(w.wasteUsd(4.5)).toBe("$4.50");
    expect(w.wasteUsd(1234567)).toBe("$1,234,567.00");
    expect(w.wasteUsd(0)).toBe("$0.00");
  });

  it("the list search keeps failures holding every word", () => {
    expect(
      w
        .filterFailures(rep.entries, "coco rotation")
        .map((e: { title: string }) => e.title),
    ).toEqual(["Rotation was the wrong idea"]);
    expect(w.filterFailures(rep.entries, "").length).toBe(5);
    expect(w.filterFailures(rep.entries, "zzz")).toEqual([]);
  });

  it("the detail dialog shows date, project, Est. cost with basis, what happened, cause, cost and part", () => {
    const f = w.failureFields(rep.entries[2]);
    expect(f.map((x: string[]) => x[0])).toEqual([
      "Date",
      "Project",
      "Est. cost",
      "What happened",
      "Cause",
      "Cost",
      "Log part",
    ]);
    expect(f[2][1]).toBe("$1,200.25 (2 h of his time at $600/h)");
    expect(f[6][1]).toMatch(/^Part 1\. Central log · line \d+$/);
  });

  it("the dashboard puts the tile in and a click opens the list", async () => {
    const { readFileSync } = await import("node:fs");
    const dash = readFileSync(
      joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "dashboard.js"),
      "utf8",
    );
    expect(dash).toContain('label: "Dollars wasted"');
    expect(dash).toContain("onClick: () => openWasteList()");
    const main = readFileSync(
      joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "views.js"),
      "utf8",
    );
    expect(main).toContain("waste: WasteDialog");
  });
});

describe("day-first headings and the log's own total (P30.SS2.SH3.T4)", () => {
  const LOG = [
    "# Part 1. Central log",
    "",
    "### 26 December 2026: Old project, an older failure",
    "- Est. cost: $5.00 (x)",
    "",
    "### 28 Dec 2026 (18:20): Harbor shop, a run was lost",
    "- Est. cost: $20.00 (y)",
    "",
  ];

  it("reads a day-first heading, short or full month, with an optional time", () => {
    const r = parseWaste(LOG.join("\n"));
    expect(r.newest?.date).toBe("2026-12-28 18:20");
    expect(r.newest?.title).toBe("a run was lost");
    const e = r.entries.find((x) => x.title === "a run was lost");
    expect(e?.project).toBe("Harbor shop");
    const old = r.entries.find((x) => x.title === "an older failure");
    expect(old?.date).toBe("2026-12-26");
    expect(old?.project).toBe("Old project");
    expect(splitHeading("28 Dec 2026: P, t")).toEqual({
      project: "P",
      title: "t",
    });
  });

  // Task P30.SS2.SH2.T4: a time in brackets or after a comma was not read, so an older failure of that day was the newest.
  it("reads a time in brackets or after a comma, alone or from-to, and leaves it out of the project", () => {
    for (const [heading, date] of [
      ["2026-12-29 (03:31 to 03:49), Harbor shop, late", "2026-12-29 03:31"],
      ["2026-12-29 (3:31), Harbor shop, late", "2026-12-29 03:31"],
      ["2026-12-29, 03:31, Harbor shop, late", "2026-12-29 03:31"],
      ["2026-12-29 03:31-03:49, Harbor shop, late", "2026-12-29 03:31"],
      ["29 Dec 2026, 03:31 to 03:49, Harbor shop, late", "2026-12-29 03:31"],
      ["29 Dec 2026 (03:31 to 03:49), Harbor shop, late", "2026-12-29 03:31"],
      ["29 Dec 2026 03:31: Harbor shop, late", "2026-12-29 03:31"],
      ["2026-12-29 (third time), Harbor shop, late", "2026-12-29"],
    ] as const) {
      const r = parseWaste(
        `# Part 1. Log\n\n## ${heading}\n- Est. cost: $4\n\n## 2026-12-29 02:33, Old, early\n- Est. cost: $2\n`,
      );
      const e = r.entries[0];
      expect([heading, e?.date]).toEqual([heading, date]);
      if (date.length > 10) {
        expect([heading, r.newest?.title]).toEqual([heading, "late"]);
        expect([heading, e?.project]).toEqual([heading, "Harbor shop"]);
      }
    }
    expect(splitHeading("Harbor shop (2026-12-29 03:31), late")).toEqual({
      project: "Harbor shop ()",
      title: "late",
    });
  });

  it("the plain line prints the log's total first and names the sum of the entries", async () => {
    const base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-waste2-")));
    try {
      const home = joinPath(p, base, "home");
      mkdirSync(home, { recursive: true });
      const file = joinPath(p, base, "L.md");
      const run = async () => {
        const out: string[] = [];
        await runWasteCommand(["--file", file], {
          out: (l) => out.push(l),
          err: () => {},
          fleetHome: home,
          platform: p.platform,
        });
        return out.join("\n");
      };
      writeFileSync(
        file,
        ["Estimated dollars wasted: $12.50", "", ...LOG].join("\n"),
      );
      const withLine = await run();
      expect(withLine).toContain("$12.50 wasted");
      expect(withLine).toContain("sum of the entries $25.00");
      expect(withLine).toContain("newest: 2026-12-28 18:20");
      writeFileSync(file, LOG.join("\n"));
      const without = await run();
      expect(without).toContain("$25.00 wasted");
      expect(without).not.toContain("sum of the entries");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
