// Task P31.SS1.SH1.T11: the whole check of 6755e9dc on the ROG (30 Dec 2026, two windows) read none of its 122 pictures
// and almost none of its 52 further parts. The ROG's pictures are 2850 by 1650 (the screen at 150 %): one alone took 56
// to 71 s to read, four at once 100 to 136 s each, and with the computer busy 170 s and more, so the 180 s a picture had
// killed most of them and the 900 s a reading had threw away what was read. One reader there takes about 2 GB, not 3.3,
// so the free memory allowed more readers than were run. And the full-width chat was checked while it stood on the
// First Mate's conversation, which a press before had chosen and which the page rightly showed.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PICTURE_LIMIT_MS,
  readerOf,
  readersFor,
  readLimitMs,
  readParts,
} from "../dev/window-check-read.ts";
import type { Part } from "../src/window-check.ts";
import { chatBacks } from "../src/window-check-buttons.ts";
import type { Read } from "../src/window-check-proof.ts";
import type { PagePart } from "../src/window-check-whole.ts";

/** A reader that answers "quick…" at once and never answers "slow…". */
const stubDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "wc-t11-"));
  const stub = join(dir, "reader.js");
  writeFileSync(
    stub,
    `const file = process.argv.at(-1);
if (file.includes("slow")) setInterval(() => {}, 1000);
else console.log(JSON.stringify({ file, width: 1, height: 1, lines: [] }));
`,
  );
  return { dir, argv: [process.execPath, stub] };
};

describe("how many text readers run at once on Windows", () => {
  test("a reader of about 2 GB: the ROG with 14 GB free runs two in each of two windows", () => {
    expect(readersFor(16, 14, 2, 2)).toBe(2);
    expect(readersFor(16, 30, 1, 2)).toBe(4);
    expect(readersFor(16, 14, 2)).toBe(1);
  });
  test("the quarter of the cores is shared by the windows too: eight at once on the ROG ran it out of memory", () => {
    // The whole check of 30 Dec 2026, 15:09: four readers in each of two windows, with other checks beside them.
    expect(readersFor(16, 30, 2, 2)).toBe(2);
    expect(readersFor(16, 30, 2)).toBe(2);
    expect(readersFor(16, 100, 4, 2)).toBe(1);
  });
});

describe("the time a reading has", () => {
  test("a picture on the Python reader is not ended at 180 s: the ROG took 231 s with eight at once", () => {
    expect(PICTURE_LIMIT_MS.python).toBeGreaterThanOrEqual(600_000);
    expect(PICTURE_LIMIT_MS.mac).toBe(180_000);
  });
  test("grows with the pictures each reader has, and is never under 900 s", () => {
    expect(readLimitMs(5, 6)).toBe(900_000);
    // 60 pictures, two readers: 30 each, at up to 180 s each, and the second try of a picture with no answer.
    expect(readLimitMs(60, 2)).toBeGreaterThanOrEqual(30 * 180_000);
    expect(readLimitMs(60, 4)).toBeLessThan(readLimitMs(60, 2));
    expect(readLimitMs(0, 1)).toBe(900_000);
  });
});

describe("a reading that is stopped", () => {
  test("keeps what it read, ends the reader at work, and tries nothing again", async () => {
    const { dir, argv } = stubDir();
    try {
      const stop = new AbortController();
      const done: string[] = [];
      setTimeout(() => stop.abort(), 1500);
      const t0 = Date.now();
      const read = await readerOf(argv, 1, { pictureMs: 60_000 }).read(
        ["quick1", "slow", "quick2"],
        1,
        (f, _ms, ok) => done.push(`${f} ${ok}`),
        stop.signal,
      );
      expect([...read.keys()]).toEqual(["quick1"]);
      expect(done).toEqual(["quick1 true", "slow false"]);
      expect(Date.now() - t0).toBeLessThan(10_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("a picture past its own limit is ended", async () => {
    const { dir, argv } = stubDir();
    try {
      const t0 = Date.now();
      const read = await readerOf(argv, 2, { pictureMs: 300 }).read([
        "quick",
        "slow",
      ]);
      expect([...read.keys()]).toEqual(["quick"]);
      expect(Date.now() - t0).toBeLessThan(10_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("the further parts read before the stop keep their reading; the rest are named", async () => {
    const { dir, argv } = stubDir();
    try {
      const stop = new AbortController();
      setTimeout(() => stop.abort(), 1500);
      const part = (picture: string): PagePart => ({ picture, words: [] });
      const [a, b] = [part("quick-a"), part("slow-b")];
      const failed = await readParts(
        readerOf(argv, 1, { pictureMs: 60_000 }),
        (p) => p,
        [
          { part: a, doubtful: (_r: Read) => false },
          { part: b, doubtful: (_r: Read) => false },
        ],
        undefined,
        stop.signal,
      );
      expect(failed).toEqual(["slow-b"]);
      expect(a.read).toBeDefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the chat put back before the full-width chat is checked", () => {
  const part = (
    name: string,
    controls: { name: string; label?: string }[],
  ): Part => ({
    part: name,
    words: [],
    drawing: false,
    controls: controls.map((c) => ({ kind: "button", ...c })),
  });
  test("the First Mate's conversation and an agent's filter are left by their ×", () => {
    expect(
      chatBacks([
        part("view project/overview", [{ name: "mp-chat-fm" }]),
        part("chat", [
          { name: "mp-chat-full" },
          { name: "mp-chat-fm", label: "→ First Mate" },
          { name: "mp-chat-filter", label: "cmd-docs-1" },
        ]),
      ]),
    ).toEqual([
      { part: "chat", name: "mp-chat-fm" },
      { part: "chat", name: "mp-chat-filter" },
    ]);
  });
  test("the team's chat as it is needs nothing", () => {
    expect(chatBacks([part("chat", [{ name: "mp-chat-full" }])])).toEqual([]);
    expect(chatBacks([])).toEqual([]);
  });
});
