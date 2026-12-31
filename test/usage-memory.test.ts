// Task P30.SS1.SH1.T105: the usage report read every session log whole and took 4.5 GB. Its peak memory must not grow with
// the number of logs or their size, and a log read in parts gives the figures of its lines, wherever a part is cut.
// Run: bun test test/usage-memory.test.ts
import { afterAll, expect, test } from "bun:test";
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readClaudeLogFile,
  readCodexLogFile,
  readSessionUsage,
} from "../src/session-logs.ts";

const MB = 1024 * 1024;
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-usage-memory-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const TS = "2026-12-24T12:00:00.000Z";
const reply = (id: string, content = "") =>
  `${JSON.stringify({
    type: "assistant",
    cwd: "/w/a",
    timestamp: TS,
    message: {
      id,
      model: "claude-opus-5-6",
      content,
      usage: { input_tokens: 1, output_tokens: 2 },
    },
  })}\n`;

/** A home with `logs` Claude Code logs of `mb` MB each: a tool's long answers, and a reply after each. */
function makeHome(name: string, logs: number, mb: number): string {
  const home = join(base, name);
  const dir = join(home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  // Not only ASCII, as in real logs: such text takes two bytes a character once decoded.
  const answer = `${JSON.stringify({ type: "user", text: "A tool’s answer. ".repeat(14_000) })}\n`;
  const each = Math.ceil((mb * MB) / Buffer.byteLength(answer));
  for (let i = 0; i < logs; i++) {
    const fd = openSync(join(dir, `s-${i}.jsonl`), "w");
    for (let k = 0; k < each; k++)
      writeSync(fd, answer + reply(`m-${i}-${k}`, "word ".repeat(2_000)));
    closeSync(fd);
  }
  return home;
}

/** Peak memory of a process of its own that reads the logs of `home`. Only compared, so its unit does not matter. */
function peak(home: string): number {
  const script = `
    const { readSessionUsage } = await import(${JSON.stringify(join(import.meta.dir, "../src/session-logs.ts"))});
    const r = readSessionUsage({ home: ${JSON.stringify(home)}, cacheFile: ${JSON.stringify(join(home, "cache.json"))} });
    if (r.filesRead !== r.files || r.rows.length !== 1) process.exit(1);`;
  const r = Bun.spawnSync([process.execPath, "-e", script], {
    stderr: "inherit",
  });
  expect(r.exitCode).toBe(0);
  return r.resourceUsage.maxRSS;
}

test("peak memory does not grow with the number of logs or their size", () => {
  // Start past the runtime's warm-up floor: a single 4 MB log finishes before GC settles on macOS.
  const small = peak(makeHome("small", 1, 48));
  const many = peak(makeHome("many", 48, 4));
  const big = peak(makeHome("big", 1, 192));
  expect({ many: many / small < 1.6, big: big / small < 1.6 }).toEqual({
    many: true,
    big: true,
  });
}, 60_000);

test("a line cut by the end of a part, and one longer than a part, count once", () => {
  const home = join(base, "cut");
  const dir = join(home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "s.jsonl");
  // Lines of many lengths over 5 MB, so the parts end inside lines and inside characters; one line of 2.5 MB.
  let text = `${JSON.stringify({ type: "user", cwd: "/w/first" })}\n\nnot json\n`;
  let n = 0;
  while (text.length < MB) text += reply(`c-${n++}`, "é’".repeat(1 + n * 7));
  text += reply(`c-${n++}`, "x".repeat(2.5 * MB));
  text += reply(`c-${n++}`);
  writeFileSync(file, text);
  const cacheFile = join(home, "cache.json");
  const r = readSessionUsage({ home, cacheFile });
  expect(r.rows).toHaveLength(1);
  expect(r.rows[0]).toMatchObject({
    messages: n,
    input: n,
    output: 2 * n,
    cwd: "/w/first",
  });
  expect(readClaudeLogFile(file)).toEqual(r.rows);

  // A half-written line waits, and is counted once when the rest of it is there.
  const line = reply("late", "é");
  const half = Buffer.from(line).subarray(0, 150);
  appendFileSync(file, half);
  expect(readSessionUsage({ home, cacheFile }).rows[0]?.messages).toBe(n);
  appendFileSync(file, Buffer.from(line).subarray(150));
  expect(readSessionUsage({ home, cacheFile }).rows[0]?.messages).toBe(n + 1);
  expect(readSessionUsage({ home, cacheFile }).filesRead).toBe(0);
});

test("a Codex log read in parts keeps its folder, its model and its running total", () => {
  const home = join(base, "codex");
  const dir = join(home, ".codex", "sessions");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "r.jsonl");
  const rec = (type: string, payload: unknown) =>
    `${JSON.stringify({ timestamp: TS, type, payload })}\n`;
  const total = (input: number, output: number) =>
    rec("event_msg", {
      type: "token_count",
      info: {
        total_token_usage: { input_tokens: input, output_tokens: output },
      },
    });
  const noise = rec("response_item", { text: "y".repeat(1.5 * MB) });
  writeFileSync(
    file,
    rec("session_meta", { cwd: "/w/c" }) +
      rec("turn_context", { model: "gpt-5-codex" }) +
      total(10, 1) +
      noise +
      total(30, 4),
  );
  const r = readSessionUsage({ home, cacheFile: join(home, "cache.json") });
  expect(r.rows).toHaveLength(1);
  expect(r.rows[0]).toMatchObject({
    agent: "codex",
    cwd: "/w/c",
    model: "gpt-5-codex",
    input: 30,
    output: 4,
    messages: 2,
  });
  expect(readCodexLogFile(file)).toEqual(r.rows);
  expect(readCodexLogFile(join(dir, "none.jsonl"))).toEqual([]);
});
