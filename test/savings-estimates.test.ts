// scripts/savings-estimates.ts (task P24.SS2.SH1.T7, owner's D15): every figure and calculator ratio is computed
// from recorded data, carries the Estimate label and a basis, and no money is written.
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
import { join, resolve } from "node:path";
import {
  buildSavings,
  type Entry,
  gather,
  LABEL,
  median,
  type Savings,
  type SavingsInput,
  toYaml,
  validateSavings,
} from "../scripts/savings-estimates.ts";
import type { LedgerRecord } from "../src/ledger.ts";

const H = 3_600_000;
const T0 = Date.parse("2026-12-01T00:00:00.000Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();
let n = 0;
const rec = (
  kind: string,
  ms: number,
  data: Record<string, unknown>,
  actor?: string,
): LedgerRecord => ({
  v: 1,
  id: `r${++n}`,
  ts: at(ms),
  kind,
  ...(actor === undefined ? {} : { actor }),
  data,
});

/** A Task dispatched at `start` hours, waiting on a person `wait` hours, done at `end` hours. */
const run = (task: string, start: number, wait: number, end: number) => [
  rec("ship.dispatch", start * H, { task }),
  rec(
    "ship.report",
    (start + 1) * H,
    { state: "needs-decision" },
    `cmd-${task}`,
  ),
  rec(
    "ship.report",
    (start + 1 + wait) * H,
    { state: "working" },
    `cmd-${task}`,
  ),
  rec("ship.report", end * H, { state: "done" }, `cmd-${task}`),
];
const tokens = (task: string | undefined, session: string, out: number) =>
  rec("usage.tokens", 0, {
    ...(task === undefined ? {} : { task }),
    session,
    input: 1,
    cached: 2,
    cacheWrite: 3,
    output: out,
  });

const input = (extra: LedgerRecord[] = []): SavingsInput => ({
  usageDays: [
    { day: "2026-12-01", tokens: 1000 },
    { day: "2026-12-02", tokens: 500 },
  ],
  ledger: [
    ...run("P1.T1", 0, 1, 5),
    ...run("P1.T2", 10, 2, 16),
    rec("ship.dispatch", 20 * H, { task: "P1.T3" }),
    rec("ship.dispatch", 21 * H, { task: "P1.T3" }),
    rec("ship.merge", 6 * H, { task: "P1.T1" }),
    rec("ship.merge", 17 * H, { task: "P1.T2" }),
    rec("ship.merge", 22 * H, { task: "P1.T3" }),
    tokens("P1.T1", "a", 94),
    tokens("P1.T2", "b", 194),
    ...extra,
  ],
});

const all = (s: Savings): Entry[] => [...s.figures, ...s.ratios];
const find = (s: Savings, id: string) => all(s).find((e) => e.id === id);

describe("savings estimates", () => {
  test("computes each value from the data, by hand", () => {
    const s = buildSavings(input());
    expect(find(s, "tokens-recorded")?.value).toBe(1500);
    // T1: dispatch 0, done 5, waited 1 h => 4 unattended; T2: 10..16, waited 2 h => 4.
    expect(find(s, "unattended-agent-hours")?.value).toBe(8);
    expect(find(s, "unattended-hours-per-task")?.value).toBe(4);
    // waiting 3 h of 11 h
    expect(find(s, "share-time-waiting-on-a-person")?.value).toBe(27.3);
    // T3 was dispatched twice: 2 of 3 merged Tasks had no redo
    expect(find(s, "share-merged-without-redo")?.value).toBe(66.7);
    // per-Task tokens: (1+2+3+94) = 100 and (1+2+3+194) = 200
    expect(find(s, "tokens-per-task")?.value).toBe(150);
  });

  test("a figure is not a constant: other data, other value", () => {
    const a = buildSavings(input());
    const b = buildSavings({
      usageDays: [{ day: "2026-12-05", tokens: 7 }],
      ledger: [...run("P9.T1", 0, 0, 10), tokens("P9.T1", "z", 994)],
    });
    expect(find(b, "tokens-recorded")?.value).toBe(7);
    expect(find(b, "unattended-hours-per-task")?.value).toBe(10);
    expect(find(b, "tokens-per-task")?.value).toBe(1000);
    for (const id of ["tokens-recorded", "unattended-hours-per-task"])
      expect(find(a, id)?.value).not.toBe(find(b, id)?.value);
  });

  test("with nothing recorded, nothing is written", () => {
    const s = buildSavings({ usageDays: [], ledger: [] });
    expect(s).toEqual({ figures: [], ratios: [] });
  });

  test("every figure and ratio has the Estimate label and a full basis", () => {
    const s = buildSavings(input());
    expect(all(s).length).toBeGreaterThan(5);
    expect(validateSavings(s)).toEqual([]);
    for (const e of all(s)) {
      expect(e.label).toBe(LABEL);
      expect(e.basis.source).not.toBe("");
      expect(e.basis.period.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(e.basis.period.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(e.basis.sample.n).toBeGreaterThan(0);
      expect(e.basis.method).not.toBe("");
      expect(e.basis_line).toContain(e.basis.source);
      expect(e.basis_line).toContain(`${e.basis.sample.n} `);
    }
  });

  test("the check refuses a figure with no basis, no label or a made-up unit", () => {
    const good = find(buildSavings(input()), "tokens-recorded") as Entry;
    const bad = (e: Partial<Entry>) =>
      validateSavings({ figures: [{ ...good, ...e } as Entry], ratios: [] });
    expect(bad({ label: "Fact" as never })).not.toEqual([]);
    expect(bad({ basis: { ...good.basis, source: "" } })).not.toEqual([]);
    expect(
      bad({ basis: { ...good.basis, sample: { n: 0, unit: "days" } } }),
    ).not.toEqual([]);
    expect(bad({ basis: { ...good.basis, method: "" } })).not.toEqual([]);
    expect(bad({ unit: "dollars" as never })).not.toEqual([]);
  });

  test("the comparison is written only when both sides are recorded", () => {
    const skip = (count: number) =>
      rec("supervisor.sweep_skipped", 0, { count, since_wake: count });
    // skips but no supervisor tokens: no comparison
    expect(
      find(
        buildSavings(input([skip(1), skip(2)])),
        "tokens-not-spent-by-skips",
      ),
    ).toBeUndefined();
    // supervisor tokens (no task) but no skips: no comparison
    expect(
      find(
        buildSavings(input([tokens(undefined, "fm1", 94)])),
        "tokens-not-spent-per-skipped-pass",
      ),
    ).toBeUndefined();
    // both: skipped passes (counted once each) times the median supervisor session
    const s = buildSavings(
      input([
        skip(1),
        skip(1), // the same skip written to a second spacedock's ledger
        skip(2),
        tokens(undefined, "fm1", 94),
        tokens(undefined, "fm2", 294),
      ]),
    );
    expect(find(s, "tokens-not-spent-per-skipped-pass")?.value).toBe(200);
    expect(find(s, "tokens-not-spent-by-skips")?.value).toBe(400);
    expect(find(s, "tokens-not-spent-by-skips")?.basis.sample.n).toBe(2);
  });

  test("no money field and no dollar figure is written", () => {
    const yaml = toYaml(buildSavings(input([tokens(undefined, "fm", 9)])));
    expect(yaml).not.toMatch(/\$|usd|dollar|costUsd|\bcost\b|price/i);
    const units = [...yaml.matchAll(/^ {4}unit: "(.*)"$/gm)].map(
      (m) => m[1] as string,
    );
    expect(units.length).toBeGreaterThan(0);
    for (const u of units) expect(["tokens", "hours", "percent"]).toContain(u);
  });

  test("run twice on the same data, the file is the same", () => {
    expect(toYaml(buildSavings(input()))).toBe(toYaml(buildSavings(input())));
  });

  test("an empty result is a valid file", () => {
    expect(toYaml({ figures: [], ratios: [] })).toContain("figures: []");
  });

  test("median", () => {
    expect(median([])).toBeUndefined();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });

  test("the script writes no figure from a constant: no value is a literal", () => {
    const src = readFileSync(
      join(resolve(import.meta.dir, ".."), "scripts", "savings-estimates.ts"),
      "utf8",
    );
    // every `value:` in the script is an expression over the data, never a bare number
    for (const m of src.matchAll(/^\s*value:\s*(.+?),?$/gm))
      expect(m[1]).not.toMatch(/^-?\d+(\.\d+)?$/);
    // and the code (comments left out) never reads a money field
    const code = src
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    expect(code).not.toMatch(/\bcostUsd\b|\bamount\b|spentUsd/);
  });
});

test("a publish from a berth reads the ledger of the main checkout, as the fleet numbers do", () => {
  const main = mkdtempSync(join(tmpdir(), "savings-main-"));
  const git = (...a: string[]) =>
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], {
      cwd: main,
    });
  try {
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "first");
    git("worktree", "add", "-q", "berth");
    mkdirSync(join(main, ".fleet", "ledger"), { recursive: true });
    writeFileSync(
      join(main, ".fleet", "ledger", "events.jsonl"),
      `${JSON.stringify(rec("ship.dispatch", 0, { task: "T1" }))}\n`,
    );
    expect(gather(join(main, "berth"), main).ledger.map((r) => r.kind)).toEqual(
      ["ship.dispatch"],
    );
  } finally {
    rmSync(main, { recursive: true, force: true });
  }
});
