// P32.SS1.SH2.T9: `fleetctl waste add` writes a failure log entry and works out its cost and both totals.
// Every case runs on a made-up log in a temporary folder, never the real one.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { joinPath, type Platform } from "../src/paths.ts";
import { tryLock } from "../src/publish-lock.ts";
import { isReadOnlyCall } from "../src/screen-check-host.ts";
import { parseWaste, runWasteCommand } from "../src/waste.ts";
import { wasteLockPath } from "../src/waste-add.ts";

const MARK = "<!-- APPEND NEW ENTRIES ABOVE THIS LINE (end of Part 1) -->";
const LOG = [
  "# Failure log",
  "",
  "**Estimated dollars wasted: $1,061.27** (30 Dec: +$12.50 a question asked twice)",
  "",
  "**History, doubled total: $209,287.73** (kept unchanged).",
  "",
  "# Part 1. Central log",
  "",
  "### 2026-12-30, FleetCommand: a landing came late",
  "",
  "- What happened: it came late.",
  "- Est. cost: $100.00, 40 minutes at $150 an hour (19:20 to 20:00).",
  "",
  "**Running total:** $961.27 + $100.00 = $1,061.27 (30 Dec, 20:01).",
  "",
  "### 2026-12-30, FleetCommand: the last merge of the night",
  "",
  "- Est. cost: $70.00, late (23:50 to about 00:18), at $150 an hour.",
  "",
  MARK,
  "",
  "# Part 2. Another project",
  "",
].join("\n");

const p = { platform: process.platform as Platform };
const dir = mkdtempSync(joinPath(p, tmpdir(), "waste-add-"));
const file = joinPath(p, dir, "FAILURE-LOG.md");
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => writeFileSync(file, LOG));

const now = () => new Date(2026, 11, 31, 14, 5);

async function add(
  minutes: string,
  more: {
    date?: string;
    project?: string;
    what?: string;
    cause?: string | null;
    change?: string;
  } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runWasteCommand(
    [
      "add",
      "--date",
      more.date ?? "2026-12-31",
      "--project",
      more.project ?? "FleetCommand",
      "--minutes",
      minutes,
      "--what",
      more.what ?? "The window stayed shut. He had to ask.",
      ...(more.cause === null
        ? []
        : ["--cause", more.cause ?? "nobody looked."]),
      ...(more.change === undefined ? [] : ["--change", more.change]),
      "--file",
      file,
    ],
    { out: (l) => out.push(l), err: (l) => err.push(l), now },
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const read = () => readFileSync(file, "utf8");

describe("fleetctl waste add (P32.SS1.SH2.T9)", () => {
  it("adds 10 minutes at $150 an hour and raises both totals by $25.00", async () => {
    const r = await add("13:10-13:20");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const text = read();
    expect(text).toContain(
      "**Estimated dollars wasted: $1,086.27** (31 Dec: +$25.00 The window stayed shut; 30 Dec: +$12.50 a question asked twice)",
    );
    expect(text).toContain(
      `**Running total:** $1,061.27 + $25.00 = $1,086.27 (31 Dec, 14:05).\n\n${MARK}`,
    );
    expect(text).toContain("- Est. cost: $25.00, 10 minutes at $150 an hour.");
    expect(text).toContain("**History, doubled total: $209,287.73**");
    const report = parseWaste(text);
    expect(report.logTotal).toBe(1086.27);
    const entry = report.entries.at(-1);
    expect(entry).toMatchObject({
      date: "2026-12-31",
      project: "FleetCommand",
      title: "The window stayed shut",
      amount: 25,
      what_happened: "The window stayed shut. He had to ask.",
    });
    // Nothing that stood before is changed, apart from the total's line.
    const [head, tail] = LOG.split(MARK) as [string, string];
    expect(text.endsWith(MARK + tail)).toBe(true);
    expect(text).toContain(head.slice(head.indexOf("**History")));
  });

  it("refuses the same minutes again and leaves the file as it was", async () => {
    await add("13:10-13:20");
    const before = read();
    const r = await add("13:10-13:20");
    expect(r.code).toBe(1);
    expect(r.err).toContain("already counted");
    expect(r.err).toContain("The window stayed shut");
    expect(read()).toBe(before);
  });

  it("refuses a part overlap, for any project, and takes minutes that only touch", async () => {
    await add("13:10-13:20");
    expect((await add("13:19-13:30", { project: "DeskCam" })).code).toBe(1);
    expect((await add("13:20 to 13:30")).code).toBe(0);
    expect(read()).toContain("$1,086.27 + $25.00 = $1,111.27");
  });

  it("counts the spans older entries give on their Est. cost line, past midnight too", async () => {
    expect((await add("19:50-19:55", { date: "2026-12-30" })).code).toBe(1);
    expect((await add("00:10-00:20", { date: "2026-12-31" })).code).toBe(1);
    expect((await add("19:50-19:55", { date: "2026-12-29" })).code).toBe(0);
  });

  it("writes the real cause, which it needs, and what changes when given", async () => {
    expect((await add("13:10-13:20", { cause: null })).code).toBe(1);
    expect((await add("13:10-13:20", { cause: " " })).code).toBe(1);
    expect(read()).toBe(LOG);
    await add("13:10-13:20");
    expect(read()).toContain(
      "had to ask.\n- Real cause: nobody looked.\n- Minutes counted:",
    );
    expect(read()).not.toContain("What changes");
    await add("13:20-13:30", { change: "someone looks." });
    expect(read()).toContain(
      "- Real cause: nobody looked.\n- What changes: someone looks.\n",
    );
    expect(parseWaste(read()).entries.at(-1)?.cause).toBe("nobody looked.");
  });

  it("counts the span an older entry gives in its heading", async () => {
    writeFileSync(
      file,
      LOG.replace(
        MARK,
        `### 2026-12-31, FleetCommand: it stood still from 06:41 to 11:53\n\n- Est. cost: $780.00, 5 hours 12 minutes at $150 an hour.\n\n${MARK}`,
      ),
    );
    const before = read();
    const r = await add("07:00-07:30");
    expect(r.code).toBe(1);
    expect(r.err).toContain("already counted");
    expect(read()).toBe(before);
  });

  it("two adds at the same time both stand, with the right total (P32.SS1.SH2.T13)", async () => {
    // The test holds the log's lock, so both adds have started before either may read the log.
    const release = tryLock(wasteLockPath(file));
    expect(release).toBeDefined();
    const runs = ["13:10-13:20", "13:30-13:40"].map((minutes, i) =>
      Bun.spawn(
        [
          process.execPath,
          joinPath(p, import.meta.dir, "..", "src", "cli.ts"),
          ...["waste", "add", "--date", "2026-12-31", "--project", "P"],
          ...["--minutes", minutes, "--what", `Failure ${i}.`],
          ...["--cause", "c", "--file", file],
        ],
        { stdout: "pipe", stderr: "pipe", env: { ...process.env } },
      ),
    );
    await Bun.sleep(3000);
    const whileHeld = read();
    release?.();
    expect(await Promise.all(runs.map((r) => r.exited))).toEqual([0, 0]);
    expect(whileHeld).toBe(LOG);
    const report = parseWaste(read());
    expect(report.logTotal).toBe(1111.27);
    expect(report.entries.map((e) => e.title)).toContain("Failure 0");
    expect(report.entries.map((e) => e.title)).toContain("Failure 1");
    expect(read()).toContain("$1,086.27 + $25.00 = $1,111.27");
  }, 60_000);

  it("names an older entry of that day with no clock span, and still writes", async () => {
    const old = [
      "### 2026-12-31, DeskCam: it was built twice",
      "",
      "- Est. cost: $50.00, 20 minutes at $150 an hour.",
    ].join("\n");
    writeFileSync(file, LOG.replace(MARK, `${old}\n\n${MARK}`));
    const r = await add("13:10-13:20");
    expect(r.code).toBe(0);
    expect(r.err).toContain('warning: "DeskCam: it was built twice"');
    expect(r.err).toContain("no clock span");
    expect(r.out).toContain("added $25.00");
    expect(read()).toContain("The window stayed shut");
    // Another day's is not named, nor an entry that does give its span.
    const other = await add("15:00-15:10", { date: "2026-12-29" });
    expect(other.code).toBe(0);
    expect(other.err).toBe("");
  });

  it("is a write, so no screen check runs it and no remote call repeats it", () => {
    expect(isReadOnlyCall(["waste", "add"])).toBe(false);
    expect(isReadOnlyCall(["--fleet", "pc", "waste", "add"])).toBe(false);
    expect(isReadOnlyCall(["waste", "--json"])).toBe(true);
  });

  it("keeps CRLF line endings", async () => {
    writeFileSync(file, LOG.replaceAll("\n", "\r\n"));
    expect((await add("13:10-13:20")).code).toBe(0);
    expect(read().replaceAll("\r\n", "")).not.toContain("\n");
  });

  it("writes nothing when the input or the log is not right", async () => {
    for (const minutes of ["10", "13:10-13:10", "25:00-25:10", "13:10"]) {
      expect((await add(minutes)).code).toBe(1);
    }
    expect((await add("13:10-13:20", { date: "31 Dec" })).code).toBe(1);
    expect((await add("13:10-13:20", { date: "2026-02-30" })).code).toBe(1);
    expect((await add("13:10-13:20", { what: " " })).code).toBe(1);
    expect(read()).toBe(LOG);
    for (const broken of [
      LOG.replace(MARK, ""),
      LOG.replace("Estimated dollars wasted", "Total"),
    ]) {
      writeFileSync(file, broken);
      expect((await add("13:10-13:20")).code).toBe(1);
      expect(read()).toBe(broken);
    }
  });
});
