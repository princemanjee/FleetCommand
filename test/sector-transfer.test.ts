// Plan task P19.SS3.SH1.T3: `fleetctl sector push|pull`. Files in temporary folders stand in for
// the two Sectors; the far end is the real `fleetctl sector recv|send` run as a program, the way
// herdr-core's machine exec runs it on the other machine. No real Sector or fleet home is touched.
// bun test test/sector-transfer.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashFile } from "../src/memory-backup.ts";
import {
  type PullSource,
  type PushTarget,
  pullFile,
  pushFile,
  receivePiece,
  receiveState,
  sendInfo,
  sendPiece,
} from "../src/sector-transfer.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-xfer-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const dir = () => join(base, `d${++n}`);

function sample(path: string, bytes: number): void {
  const b = Buffer.alloc(bytes);
  for (let i = 0; i < b.length; i++) b[i] = (i * 31 + 7) % 251;
  writeFileSync(path, b);
}

/** The far end as functions on a folder (same code the CLI runs). */
const toFile = (dest: string): PushTarget => ({
  state: async (sha, total) => receiveState(dest, sha, total),
  piece: async (h, data) => {
    receivePiece(dest, h, data);
  },
});
const fromFile = (src: string): PullSource => ({
  info: async () => sendInfo(src),
  piece: async (o, l) => sendPiece(src, o, l),
});

describe("sector push", () => {
  test("moves a file in pieces and the hash matches", async () => {
    const d = dir();
    rmSync(d, { recursive: true, force: true });
    const src = join(base, "a.bin");
    sample(src, 1_000_003);
    const dest = join(d, "deep", "a.bin");
    const r = await pushFile(src, toFile(dest), { chunkBytes: 100_000 });
    expect(r.pieces).toBe(11);
    expect(hashFile(dest)).toBe(hashFile(src));
    expect(existsSync(`${dest}.fc-part`)).toBe(false);
  });

  test("a broken transfer resumes from the last good piece", async () => {
    const src = join(base, "b.bin");
    sample(src, 1_000_000);
    const dest = join(dir(), "b.bin");
    let calls = 0;
    const flaky: PushTarget = {
      ...toFile(dest),
      piece: async (h, d) => {
        if (++calls === 6) throw new Error("link broke");
        receivePiece(dest, h, d);
      },
    };
    await expect(
      pushFile(src, flaky, { chunkBytes: 100_000, retries: 1 }),
    ).rejects.toThrow("link broke");
    expect(existsSync(dest)).toBe(false);
    expect(statSync(`${dest}.fc-part`).size).toBe(500_000);
    const r = await pushFile(src, toFile(dest), { chunkBytes: 100_000 });
    expect(r.resumed_from).toBe(500_000);
    expect(r.bytes).toBe(500_000);
    expect(hashFile(dest)).toBe(hashFile(src));
  });

  test("a lost reply for a piece that landed is retried without doubling it", async () => {
    const src = join(base, "c.bin");
    sample(src, 300_000);
    const dest = join(dir(), "c.bin");
    let calls = 0;
    const t: PushTarget = {
      ...toFile(dest),
      piece: async (h, d) => {
        receivePiece(dest, h, d);
        if (++calls === 2) throw new Error("reply lost");
      },
    };
    await pushFile(src, t, { chunkBytes: 100_000 });
    expect(hashFile(dest)).toBe(hashFile(src));
  });

  test("a part of another file is not continued", async () => {
    const dest = join(dir(), "d.bin");
    const s1 = join(base, "d1.bin");
    const s2 = join(base, "d2.bin");
    sample(s1, 400_000);
    writeFileSync(s2, Buffer.alloc(400_000, 9));
    let k = 0;
    await pushFile(
      s1,
      {
        ...toFile(dest),
        piece: async (h, d) => {
          if (++k === 3) throw new Error("x");
          receivePiece(dest, h, d);
        },
      },
      { chunkBytes: 100_000, retries: 1 },
    ).catch(() => undefined);
    const r = await pushFile(s2, toFile(dest), { chunkBytes: 100_000 });
    expect(r.resumed_from).toBe(0);
    expect(hashFile(dest)).toBe(hashFile(s2));
  });

  test("an already-complete file is not sent again; an empty file works", async () => {
    const src = join(base, "e.bin");
    sample(src, 50_000);
    const dest = join(dir(), "e.bin");
    await pushFile(src, toFile(dest));
    expect((await pushFile(src, toFile(dest))).pieces).toBe(0);
    const empty = join(base, "empty.bin");
    writeFileSync(empty, "");
    const ed = join(dir(), "empty.bin");
    await pushFile(empty, toFile(ed));
    expect(statSync(ed).size).toBe(0);
  });

  test("a wrong whole-file hash is refused and nothing is put in place", () => {
    const dest = join(dir(), "f.bin");
    const wrong = "0".repeat(64);
    expect(() =>
      receivePiece(
        dest,
        { offset: 0, total: 3, sha256: wrong },
        Buffer.from("abc"),
      ),
    ).toThrow("checksum mismatch");
    expect(existsSync(dest)).toBe(false);
  });
});

describe("sector pull", () => {
  test("pulls in pieces, resumes after a break, hash matches", async () => {
    const src = join(base, "p.bin");
    sample(src, 900_001);
    const dest = join(dir(), "p.bin");
    let k = 0;
    const flaky: PullSource = {
      ...fromFile(src),
      piece: async (o, l) => {
        if (++k === 5) throw new Error("link broke");
        return sendPiece(src, o, l);
      },
    };
    await expect(
      pullFile(flaky, dest, { chunkBytes: 100_000, retries: 1 }),
    ).rejects.toThrow("link broke");
    expect(statSync(`${dest}.fc-part`).size).toBe(400_000);
    const r = await pullFile(fromFile(src), dest, { chunkBytes: 100_000 });
    expect(r.resumed_from).toBe(400_000);
    expect(hashFile(dest)).toBe(hashFile(src));
  });
});

describe("the far end as a program", () => {
  const run = (args: string[], input?: Buffer) =>
    spawnSync(
      "bun",
      ["run", join(import.meta.dir, "..", "src", "cli.ts"), "sector", ...args],
      {
        input,
        encoding: "buffer",
      },
    );

  test("recv and send speak JSON and base64 through the real fleetctl", () => {
    const src = join(base, "g.bin");
    sample(src, 70_000);
    const sha = hashFile(src);
    const dest = join(dir(), "g.bin");
    const st = run([
      "recv",
      "state",
      "--path",
      dest,
      "--sha256",
      sha,
      "--total",
      "70000",
    ]);
    expect(JSON.parse(st.stdout.toString())).toEqual({ have: 0, done: false });
    const data = readFileSync(src);
    const a = run(
      [
        "recv",
        "piece",
        "--path",
        dest,
        "--offset",
        "0",
        "--total",
        "70000",
        "--sha256",
        sha,
      ],
      data.subarray(0, 40_000),
    );
    expect(JSON.parse(a.stdout.toString()).done).toBe(false);
    const b = run(
      [
        "recv",
        "piece",
        "--path",
        dest,
        "--offset",
        "40000",
        "--total",
        "70000",
        "--sha256",
        sha,
      ],
      data.subarray(40_000),
    );
    expect(JSON.parse(b.stdout.toString()).done).toBe(true);
    expect(hashFile(dest)).toBe(sha);
    const info = JSON.parse(
      run(["send", "info", "--path", src]).stdout.toString(),
    );
    expect(info).toEqual({ size: 70_000, sha256: sha });
    const piece = run([
      "send",
      "piece",
      "--path",
      src,
      "--offset",
      "1000",
      "--length",
      "20",
    ]);
    expect(
      Buffer.from(piece.stdout.toString().trim(), "base64").equals(
        data.subarray(1000, 1020),
      ),
    ).toBe(true);
  });
});
