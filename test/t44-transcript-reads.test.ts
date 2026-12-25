// Task P30.SS1.SH1.T44: the watcher's token pass read every transcript whole, every minute (1 GB on the Mac). It now reads
// a transcript a megabyte at a time, and only when it changed since the last pass.
import { afterAll, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { writeTokenRecords } from "../src/token-ledger.ts";
import {
  countedLines,
  readClaude,
  readCodex,
  transcriptBytesRead,
  transcriptLines,
} from "../src/token-readings.ts";

const home = realpathSync(mkdtempSync(join(tmpdir(), "fc-t44-tokens-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const repo = join(home, "repo");
const proj = join(home, ".claude", "projects", "p");
mkdirSync(join(repo, ".fleet"), { recursive: true });
mkdirSync(proj, { recursive: true });
const ledger = { mirrorDir: null, home };

const reply = (id: string, output: number, text = "") =>
  `${JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-25T07:00:00.000Z",
    message: {
      id,
      model: "claude-opus-5-6",
      content: text,
      usage: { input_tokens: 1, output_tokens: output },
    },
  })}\n`;

test("a transcript read in pieces has the lines of the whole text", () => {
  const file = join(home, "big.jsonl");
  // Lines longer than a piece, characters of several bytes across its edge, and a last line with no newline.
  const text = `${reply("a", 1, "é✓🚀".repeat(200_000))}\n${reply("b", 2, "x".repeat(1024 * 1024 * 2.5))}${reply("c", 3).trimEnd()}`;
  writeFileSync(file, text);
  expect([...transcriptLines(file)]).toEqual(text.split("\n"));
  expect(readClaude(transcriptLines(file))).toEqual(readClaude(text));
  expect(readClaude(text).map((t) => t.total.output)).toEqual([1, 3, 6]);
  writeFileSync(file, "");
  expect([...transcriptLines(file)]).toEqual([]);
});

test("the lines a reader does not count are left out, and the count is the same", () => {
  const file = join(home, "counted.jsonl");
  const other = `${JSON.stringify({ type: "user", message: { content: "a tool's answer" } })}\n`;
  const claude = other + reply("a", 1) + other + reply("b", 2) + other;
  writeFileSync(file, claude);
  expect([...countedLines("claude-code", file)]).toHaveLength(2);
  expect(readClaude(countedLines("claude-code", file))).toEqual(
    readClaude(claude),
  );
  const codex = [
    { type: "turn_context", payload: { model: "gpt" } },
    { type: "response_item", payload: { type: "message" } },
    {
      type: "event_msg",
      payload: {
        type: "token_count",
        info: { total_token_usage: { input_tokens: 5, output_tokens: 2 } },
      },
    },
  ]
    .map((r) => `${JSON.stringify(r)}\n`)
    .join("");
  writeFileSync(file, codex);
  expect([...countedLines("codex", file)]).toHaveLength(2);
  expect(readCodex(countedLines("codex", file))).toEqual(readCodex(codex));
  expect(readCodex(codex)[0]?.model).toBe("gpt");
});

test("the watcher reads a transcript again only when it changed", async () => {
  const pass = async () => {
    const before = transcriptBytesRead();
    const r = await writeTokenRecords(repo, { home, mode: "watch", ledger });
    return { written: r.written, read: transcriptBytesRead() - before };
  };
  const one = join(proj, "s-1.jsonl");
  const two = join(proj, "s-2.jsonl");
  writeFileSync(one, reply("m1", 5));
  writeFileSync(two, reply("n1", 5) + reply("n2", 5));
  for (const [task, session] of [
    ["T-1", "s-1"],
    ["T-2", "s-2"],
  ])
    await appendEvent(
      repo,
      {
        kind: "ship.session",
        data: { task, class: "claude-code", session, berth: "" },
      },
      ledger,
    );
  expect(await pass()).toEqual({
    written: 3,
    read: statSync(one).size + statSync(two).size,
  });
  expect(await pass()).toEqual({ written: 0, read: 0 });
  appendFileSync(one, reply("m2", 7));
  expect(await pass()).toEqual({ written: 1, read: statSync(one).size });
  expect(await pass()).toEqual({ written: 0, read: 0 });
  const turns = readLedger(ledgerPath(repo, ledger))
    .records.filter((r) => r.kind === "usage.tokens")
    .map((r) => [r.data?.task, r.data?.turn, r.data?.output]);
  expect(turns).toEqual([
    ["T-1", 1, 5],
    ["T-2", 1, 5],
    ["T-2", 2, 5],
    ["T-1", 2, 7],
  ]);
});

test("records the ledger lost are written again though the transcript did not change", async () => {
  const file = ledgerPath(repo, ledger);
  const kept = readLedger(file).records.filter((r) => r.data?.task !== "T-2");
  const session = readLedger(file).records.filter(
    (r) => r.kind === "ship.session" && r.data?.task === "T-2",
  );
  writeFileSync(
    file,
    [...session, ...kept].map((r) => `${JSON.stringify(r)}\n`).join(""),
  );
  const o = { home, mode: "watch" as const, ledger };
  expect((await writeTokenRecords(repo, o)).written).toBe(2);
});
