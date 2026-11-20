import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import {
  appendEvent,
  defaultMirrorDir,
  LedgerError,
  ledgerPath,
  makeRecord,
  parseLedgerLine,
  readLedger,
} from "../src/ledger.ts";
import { getFleetHome } from "../src/fleet-home.ts";
import { joinPath, type Platform } from "../src/paths.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-ledger-")));
process.env.FLEET_HOME = join(base, "fleet-home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

let n = 0;
function sample(): { root: string; mirrorDir: string } {
  const root = join(base, `repo${n}`);
  const mirrorDir = join(base, `mirror${n}`);
  n++;
  mkdirSync(join(root, ".fleet"), { recursive: true });
  return { root, mirrorDir };
}

describe("record format", () => {
  test("makeRecord is schema-versioned and validates its input", () => {
    const r = makeRecord({ kind: "ship.report", actor: "a", data: { x: 1 } });
    expect(r.v).toBe(1);
    expect(parseLedgerLine(JSON.stringify(r))).toEqual({
      ok: true,
      record: r,
    });
    expect(() => makeRecord({ kind: " " })).toThrow(LedgerError);
    expect(() => makeRecord({ kind: "k", data: [] as never })).toThrow(
      LedgerError,
    );
  });

  test("parseLedgerLine rejects bad lines with a reason", () => {
    const good = makeRecord({ kind: "k" });
    const cases: [string, string][] = [
      ["{nope", "not valid JSON"],
      ["[1]", "not a JSON object"],
      [JSON.stringify({ ...good, v: 2 }), "unsupported schema version 2"],
      [JSON.stringify({ ...good, id: "" }), "missing id"],
      [JSON.stringify({ ...good, ts: "never" }), "missing or invalid ts"],
      [JSON.stringify({ ...good, kind: "" }), "missing kind"],
      [JSON.stringify({ ...good, data: 3 }), "data is not an object"],
    ];
    for (const [line, reason] of cases)
      expect(parseLedgerLine(line)).toEqual({ ok: false, reason });
  });
});

describe("append and mirror", () => {
  test("writes LF-framed lines to .fleet/ledger/events.jsonl and an identical mirror", async () => {
    const { root, mirrorDir } = sample();
    for (let i = 0; i < 5; i++) {
      const r = await appendEvent(
        root,
        { kind: "t", data: { i } },
        { mirrorDir },
      );
      expect(r.mirrored).toBe(true);
    }
    const file = ledgerPath(root);
    expect(file).toBe(join(root, ".fleet", "ledger", "events.jsonl"));
    const bytes = readFileSync(file);
    expect(bytes.includes(0x0d)).toBe(false);
    expect(readFileSync(join(mirrorDir, "events.jsonl")).equals(bytes)).toBe(
      true,
    );
    const read = readLedger(file);
    expect(read.invalid).toEqual([]);
    expect(read.records.map((r) => r.data?.i)).toEqual([0, 1, 2, 3, 4]);
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  test("mirrorDir null skips the mirror; the default is the fleet home", async () => {
    const { root } = sample();
    const r = await appendEvent(root, { kind: "t" }, { mirrorDir: null });
    expect(r.mirrored).toBe(false);
    expect(r.mirrorError).toBeUndefined();
    const a = defaultMirrorDir("/work/alpha", {
      platform: "darwin",
      home: "/h",
    });
    const b = defaultMirrorDir("/work/beta", {
      platform: "darwin",
      home: "/h",
    });
    // FLEET_HOME points at the temporary fleet home, so the mirror lands in its mirror folder.
    // The expectation is built with the same helpers the code uses: the fleet home resolved by
    // `getFleetHome` (which normalises FLEET_HOME with the running platform) joined with the
    // running platform's separator, so it holds on Windows as well as macOS.
    const fleetHome = getFleetHome({ platform: "darwin", home: "/h" });
    expect(
      a.startsWith(
        joinPath(
          { platform: process.platform as Platform },
          fleetHome,
          "mirror",
        ),
      ),
    ).toBe(true);
    expect(a).not.toBe(b);
    expect(a).toBe(
      defaultMirrorDir("/work/alpha", { platform: "darwin", home: "/h" }),
    );
  });

  test("a failing mirror never loses the ledger record, and the next append repairs it", async () => {
    const { root, mirrorDir } = sample();
    mkdirSync(mirrorDir, { recursive: true });
    mkdirSync(join(mirrorDir, "events.jsonl")); // a folder where the mirror file belongs
    const bad = await appendEvent(root, { kind: "one" }, { mirrorDir });
    expect(bad.mirrored).toBe(false);
    expect(bad.mirrorError).toBeString();
    expect(readLedger(ledgerPath(root)).records).toHaveLength(1);
    rmSync(join(mirrorDir, "events.jsonl"), { recursive: true });
    const ok = await appendEvent(root, { kind: "two" }, { mirrorDir });
    expect(ok.mirrored).toBe(true);
    expect(
      readFileSync(join(mirrorDir, "events.jsonl")).equals(
        readFileSync(ledgerPath(root)),
      ),
    ).toBe(true);
  });

  test("a mirror longer than the ledger is reported, not overwritten", async () => {
    const { root, mirrorDir } = sample();
    mkdirSync(mirrorDir, { recursive: true });
    writeFileSync(join(mirrorDir, "events.jsonl"), "x".repeat(10_000));
    const r = await appendEvent(root, { kind: "k" }, { mirrorDir });
    expect(r.mirrored).toBe(false);
    expect(r.mirrorError).toContain("longer than the ledger");
    expect(readFileSync(join(mirrorDir, "events.jsonl"), "utf8")).toHaveLength(
      10_000,
    );
  });

  test("a torn last line is kept apart from the next record", async () => {
    const { root, mirrorDir } = sample();
    const file = ledgerPath(root);
    mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
    writeFileSync(file, '{"v":1,"id":"x"');
    await appendEvent(root, { kind: "after" }, { mirrorDir });
    const read = readLedger(file);
    expect(read.records.map((r) => r.kind)).toEqual(["after"]);
    expect(read.invalid).toEqual([{ line: 1, reason: "not valid JSON" }]);
  });

  test("concurrent appends inside one process stay whole", async () => {
    const { root, mirrorDir } = sample();
    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        appendEvent(root, { kind: "t", data: { i } }, { mirrorDir }),
      ),
    );
    expect(readLedger(ledgerPath(root)).records).toHaveLength(40);
  });
});

describe("lock recovery", () => {
  function lockFor(root: string): string {
    const dir = join(root, ".fleet", "ledger");
    mkdirSync(dir, { recursive: true });
    return join(dir, "events.jsonl.lock");
  }

  test("a lock whose owner process is gone is recovered", async () => {
    const { root, mirrorDir } = sample();
    writeFileSync(
      lockFor(root),
      JSON.stringify({ pid: 2_147_483_646, token: "dead", ts: Date.now() }),
    );
    const r = await appendEvent(
      root,
      { kind: "k" },
      { mirrorDir, lockTimeoutMs: 5000 },
    );
    expect(r.mirrored).toBe(true);
    expect(existsSync(lockFor(root))).toBe(false);
  });

  test("a lock older than staleMs is recovered even if its owner looks alive", async () => {
    const { root, mirrorDir } = sample();
    const lock = lockFor(root);
    writeFileSync(
      lock,
      JSON.stringify({ pid: process.pid, token: "old", ts: 0 }),
    );
    const past = new Date(Date.now() - 60_000);
    utimesSync(lock, past, past);
    const r = await appendEvent(
      root,
      { kind: "k" },
      { mirrorDir, staleMs: 1000, lockTimeoutMs: 5000 },
    );
    expect(r.mirrored).toBe(true);
  });

  test("a live fresh lock makes the writer wait, then time out without touching the ledger", async () => {
    const { root, mirrorDir } = sample();
    const lock = lockFor(root);
    writeFileSync(
      lock,
      JSON.stringify({ pid: process.pid, token: "live", ts: Date.now() }),
    );
    await expect(
      appendEvent(root, { kind: "k" }, { mirrorDir, lockTimeoutMs: 150 }),
    ).rejects.toThrow("timed out waiting for the ledger lock");
    expect(existsSync(ledgerPath(root))).toBe(false);
    expect(readFileSync(lock, "utf8")).toContain("live");
  });
});

describe("concurrency across processes", () => {
  test("8 separate processes x 500 records give 4,000 valid lines and an identical mirror", async () => {
    const { root, mirrorDir } = sample();
    const goFile = join(base, "go-8x500");
    const writer = join(import.meta.dir, "ledger-writer.ts");
    const procs = Array.from({ length: 8 }, (_, w) =>
      spawn(
        process.execPath,
        [writer, root, mirrorDir, String(w), "500", goFile],
        { stdio: "inherit" },
      ),
    );
    const exits = procs.map(
      (p) => new Promise<number | null>((res) => p.on("exit", res)),
    );
    await sleep(300);
    writeFileSync(goFile, "go");
    const codes = await Promise.all(exits);
    expect(codes).toEqual(Array(8).fill(0));

    const file = ledgerPath(root);
    const read = readLedger(file);
    expect(read.invalid).toEqual([]);
    expect(read.records).toHaveLength(4000);
    expect(new Set(read.records.map((r) => r.id)).size).toBe(4000);
    for (let w = 0; w < 8; w++) {
      const mine = read.records
        .filter((r) => r.data?.writer === w)
        .map((r) => r.data?.n);
      expect(mine).toEqual(Array.from({ length: 500 }, (_, i) => i));
    }
    expect(
      readFileSync(file).equals(readFileSync(join(mirrorDir, "events.jsonl"))),
    ).toBe(true);
    expect(readdirSync(join(root, ".fleet", "ledger")).sort()).toEqual([
      "events.jsonl",
    ]);
  }, 300_000);
});

describe("an uncommissioned repository", () => {
  test("appendEvent refuses and creates no .fleet/", async () => {
    const root = join(base, "uncommissioned");
    mkdirSync(root, { recursive: true });
    await expect(
      appendEvent(root, { kind: "test.write" }, { mirrorDir: null }),
    ).rejects.toThrow(/not commissioned .*run fleetctl commission first/);
    expect(existsSync(join(root, ".fleet"))).toBe(false);
  });
});
