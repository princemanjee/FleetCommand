// Task P30.SS1.SH1.T44: the watcher read each project's whole ledger, and the snapshot beside it, many times a second.
// A process now parses a ledger's bytes once and after that only what was appended.
import { afterAll, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendEvent,
  LEDGER_SNAPSHOT_FILE,
  ledgerBytesParsed,
  ledgerPath,
  makeRecord,
  readLedger,
} from "../src/ledger.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-t44-ledger-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let n = 0;
function ledger(lines: number): { root: string; file: string } {
  const root = join(base, `repo${n++}`);
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  const file = ledgerPath(root);
  writeFileSync(
    file,
    Array.from({ length: lines }, (_, i) => line("k", i)).join(""),
  );
  return { root, file };
}
const line = (kind: string, x: number) =>
  `${JSON.stringify(makeRecord({ kind, data: { x } }))}\n`;
/** The bytes `fn` had parsed. */
function parsed(fn: () => void): number {
  const before = ledgerBytesParsed();
  fn();
  return ledgerBytesParsed() - before;
}
const xs = (file: string) => readLedger(file).records.map((r) => r.data?.x);

describe("a ledger is parsed once", () => {
  test("a second read parses nothing, a read after an append only the new line", () => {
    const { file } = ledger(500);
    expect(parsed(() => readLedger(file))).toBe(statSync(file).size);
    expect(parsed(() => readLedger(file))).toBe(0);
    const more = line("k", 500);
    appendFileSync(file, more);
    expect(parsed(() => readLedger(file))).toBe(more.length);
    expect(xs(file)).toEqual(Array.from({ length: 501 }, (_, i) => i));
  });

  test("what a caller does to the list it got reaches no other caller", () => {
    const { file } = ledger(3);
    readLedger(file).records.length = 0;
    readLedger(file).records.push(makeRecord({ kind: "mine" }));
    expect(xs(file)).toEqual([0, 1, 2]);
  });

  test("a line still being written is reported now and read whole once it is", () => {
    const { file } = ledger(2);
    const whole = line("k", 2);
    appendFileSync(file, whole.slice(0, 20));
    for (let i = 0; i < 2; i++) {
      const r = readLedger(file);
      expect(r.records.length).toBe(2);
      expect(r.invalid).toEqual([{ line: 3, reason: "not valid JSON" }]);
    }
    appendFileSync(file, whole.slice(20));
    expect(xs(file)).toEqual([0, 1, 2]);
    expect(readLedger(file).invalid).toEqual([]);
  });

  test("line numbers of invalid lines stay right across appends", () => {
    const { file } = ledger(2);
    readLedger(file);
    appendFileSync(file, `not json\n${line("k", 3)}also not\n`);
    expect(readLedger(file).invalid.map((i) => i.line)).toEqual([3, 5]);
  });
});

describe("a ledger that is not the one read before is read anew", () => {
  test("cut shorter", () => {
    const { file } = ledger(4);
    readLedger(file);
    truncateSync(file, line("k", 0).length * 2);
    expect(xs(file)).toEqual([0, 1]);
  });

  test("cut and grown past its old length between two reads", () => {
    const { file } = ledger(3);
    readLedger(file);
    writeFileSync(
      file,
      [7, 8, 9, 10, 11].map((x) => line("other", x)).join(""),
    );
    expect(xs(file)).toEqual([7, 8, 9, 10, 11]);
  });

  test("rewritten at the same length, with the old times put back", () => {
    const { file } = ledger(3);
    readLedger(file);
    const was = statSync(file);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace('{"x":1}', '{"x":5}'),
    );
    utimesSync(file, was.atime, was.mtime);
    expect(xs(file)).toEqual([0, 5, 2]);
  });

  test("another file put in its place", () => {
    const { file } = ledger(3);
    readLedger(file);
    writeFileSync(`${file}.new`, `${line("k", 0)}${line("k", 6)}`.repeat(3));
    renameSync(`${file}.new`, file);
    expect(xs(file)).toEqual([0, 6, 0, 6, 0, 6]);
  });

  test("gone, then back", () => {
    const { file } = ledger(3);
    readLedger(file);
    rmSync(file);
    expect(readLedger(file).records).toEqual([]);
    writeFileSync(file, line("k", 9));
    expect(xs(file)).toEqual([9]);
  });
});

test("an append does not parse the snapshot to see that none is due", async () => {
  const { root, file } = ledger(400);
  const o = { snapshotBytes: 10_000, mirrorDir: null };
  await appendEvent(root, { kind: "k", data: { x: 400 } }, o);
  const snap = join(root, ".fleet", "ledger", LEDGER_SNAPSHOT_FILE);
  const at = statSync(snap).mtimeMs;
  readLedger(file);
  const before = ledgerBytesParsed();
  for (let i = 401; i < 411; i++)
    await appendEvent(root, { kind: "k", data: { x: i } }, o);
  expect(ledgerBytesParsed() - before).toBe(0);
  expect(statSync(snap).mtimeMs).toBe(at);
  // One that is due is still written.
  for (let i = 411; i < 520; i++)
    await appendEvent(root, { kind: "k", data: { x: i } }, o);
  expect(statSync(snap).mtimeMs).toBeGreaterThan(at);
  expect(xs(file)).toEqual(Array.from({ length: 520 }, (_, i) => i));
});
