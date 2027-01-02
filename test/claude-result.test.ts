// The one reader of `claude -p --output-format json` (task P29.SS3.SH1.T4): with the user's verbose setting
// on, claude prints a list of events in place of the one result object. The forms here are made by hand.
// The same command on macOS and Windows: bun test test/claude-result.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { askClaudeDraft } from "../src/agent-template-draft.ts";
import { readClaudeResult } from "../src/claude-result.ts";
import { askClaudeHaiku } from "../src/lesson-scan.ts";
import { askClaude } from "../src/retro.ts";

const result = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: '{"a":1}',
  total_cost_usd: 0.02,
  usage: {
    input_tokens: 12,
    cache_read_input_tokens: 3,
    cache_creation_input_tokens: 4,
    output_tokens: 5,
  },
  modelUsage: { "claude-haiku-5-5": {} },
};
const events = [
  { type: "system", subtype: "init", cwd: "SECRET-START" },
  { type: "assistant", message: { content: [{ type: "text", text: "no" }] } },
  { type: "rate_limit_event", rate_limit_info: { status: "allowed" } },
  result,
];
const read = {
  text: '{"a":1}',
  model: "claude-haiku-5-5",
  usage: { input: 12, cached: 3, cacheWrite: 4, output: 5 },
  costUsd: 0.02,
};
const failed = {
  ...result,
  is_error: true,
  result: "API Error: overloaded",
};

/** The message the reader throws. */
function why(out: string, err = "", code: number | null = 0): string {
  try {
    readClaudeResult(out, err, code);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("an answer, where an error was due");
}

describe("readClaudeResult", () => {
  test("reads the one result object", () => {
    expect(readClaudeResult(JSON.stringify(result))).toEqual(read);
  });

  test("reads the last result event of the list", () => {
    const list = [{ ...result, result: "earlier" }, ...events];
    expect(readClaudeResult(JSON.stringify(list))).toEqual(read);
  });

  for (const [form, wrap] of [
    ["object", (r: object) => r],
    ["list", (r: object) => [...events.slice(0, 3), r]],
  ] as const) {
    test(`an error in the ${form} form names the model's own error`, () => {
      const out = JSON.stringify(wrap(failed));
      expect(why(out)).toBe("claude failed: API Error: overloaded");
      expect(why(out, "", 1)).toBe(
        "claude failed (exit 1): API Error: overloaded",
      );
    });

    test(`an error without words in the ${form} form names its kind`, () => {
      const { result: _, ...bare } = result;
      const max = { ...bare, subtype: "error_max_turns", is_error: true };
      expect(why(JSON.stringify(wrap(max)))).toContain("error_max_turns");
      const many = { ...max, errors: ["one thing", "another"] };
      expect(why(JSON.stringify(wrap(many)))).toContain("one thing; another");
    });
  }

  test("output that is neither form is an error that does not repeat it", () => {
    for (const out of [
      "",
      "SECRET-START plain words",
      "null",
      '"SECRET-START"',
      "{}",
      '{"type":"assistant","result":"SECRET-START"}',
      JSON.stringify(events.slice(0, 3)),
    ]) {
      expect(why(out)).toStartWith("claude gave no result");
      expect(why(out)).not.toContain("SECRET-START");
    }
  });

  test("a failed exit with no result says what claude said", () => {
    expect(why("", "not logged in", 1)).toBe(
      "claude failed (exit 1): not logged in",
    );
    expect(why("Invalid API key", "", 1)).toBe(
      "claude failed (exit 1): Invalid API key",
    );
    const list = JSON.stringify(events.slice(0, 3));
    expect(why(list, "", 1)).toBe("claude failed (exit 1): no error text");
  });

  test("a failed exit is an error even when the result says success", () => {
    expect(why(JSON.stringify(result), "boom", 2)).toBe(
      "claude failed (exit 2): boom",
    );
  });

  // `usage` leaves out what subagents used; `modelUsage` counts it (seen with claude 2.1.358).
  test("the whole run's tokens are the sum over every model of modelUsage", () => {
    const r = readClaudeResult(
      JSON.stringify({
        ...result,
        modelUsage: {
          "claude-haiku-5-5": {
            inputTokens: 8,
            outputTokens: 632,
            cacheReadInputTokens: 12901,
            cacheCreationInputTokens: 6741,
          },
          "claude-fable-5-2": { inputTokens: 2, outputTokens: 10 },
        },
      }),
    );
    expect(r.totalTokens).toEqual({
      input: 10,
      cached: 12901,
      cacheWrite: 6741,
      output: 642,
    });
    expect(r.usage).toEqual(read.usage);
  });

  test("with no modelUsage, or one with no counts, the whole run's tokens are not known", () => {
    const { modelUsage: _, ...without } = result;
    for (const r of [without, result])
      expect(readClaudeResult(JSON.stringify(r))).not.toHaveProperty(
        "totalTokens",
      );
  });
});

// A stand-in `claude` first on PATH, so the three callers run as they are. A shell script, so not on Windows.
describe.skipIf(process.platform === "win32")("the three callers", () => {
  const bin = mkdtempSync(join(tmpdir(), "fc-claude-result-"));
  const path = process.env.PATH;
  afterAll(() => {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
  });
  writeFileSync(
    join(bin, "claude"),
    '#!/bin/sh\ncat >/dev/null\ncat "$(dirname "$0")/out"\nexit "$(cat "$(dirname "$0")/code")"\n',
    { mode: 0o755 },
  );

  function prints(out: unknown, code = 0): void {
    process.env.PATH = `${bin}${delimiter}${path}`;
    writeFileSync(join(bin, "out"), JSON.stringify(out));
    writeFileSync(join(bin, "code"), String(code));
  }

  const callers: [string, () => Promise<unknown>][] = [
    ["template draft", async () => (await askClaudeDraft("s", "u")).text],
    ["lesson scan", () => askClaudeHaiku("s", "u")],
    [
      "retro",
      () =>
        askClaude({ model: "haiku", effort: "low", system: "s", user: "u" }),
    ],
  ];
  for (const [name, ask] of callers) {
    test(`${name} reads the list and the object`, async () => {
      for (const out of [events, result]) {
        prints(out);
        expect(await ask()).toBe(result.result);
      }
    });

    test(`${name} gives the model's error, and no unread output as an answer`, async () => {
      prints([...events.slice(0, 3), failed], 1);
      await expect(ask()).rejects.toThrow("API Error: overloaded");
      prints(events.slice(0, 3));
      await expect(ask()).rejects.toThrow("claude gave no result");
    });
  }
});
