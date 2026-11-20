// Plan task 145 (V12r): usage can be limited to the sessions that ran in one folder, and counts them.
// The same command in PowerShell and zsh: bun test test/usage-under.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isUnder, buildUsage } from "../src/usage.ts";

let dir: string;
const ts = new Date().toISOString();
const line = (cwd: string, id: string, out: number) =>
  `${JSON.stringify({
    type: "assistant",
    cwd,
    timestamp: ts,
    message: {
      id,
      model: "claude-sonnet-5-5",
      usage: {
        input_tokens: 10,
        output_tokens: out,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  })}\n`;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "fc-usage-under-")));
  const logs = join(dir, "claude");
  mkdirSync(logs, { recursive: true });
  const berth = join(dir, "repo", ".fleet", "spacedock", "T1");
  writeFileSync(
    join(logs, "a.jsonl"),
    line(berth, "m1", 100) + line(berth, "m2", 200),
  );
  writeFileSync(join(logs, "b.jsonl"), line(join(dir, "repo"), "m3", 5));
  writeFileSync(
    join(logs, "c.jsonl"),
    line(join(dir, "elsewhere"), "m4", 7000),
  );
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("usage --under", () => {
  const opts = () => ({
    home: dir,
    claudeDir: join(dir, "claude"),
    codexDir: join(dir, "none"),
    cacheFile: join(dir, "cache.json"),
  });

  test("counts only the sessions in the folder, not the machine's", () => {
    const r = buildUsage({ ...opts(), under: join(dir, "repo") });
    expect(r.total.output).toBe(305);
    expect(r.total.sessions).toBe(2);
    expect(buildUsage(opts()).total.output).toBe(7305);
  });

  test("breaks the folder down by the folder each session ran in", () => {
    const r = buildUsage({ ...opts(), under: join(dir, "repo") });
    const berth = join(dir, "repo", ".fleet", "spacedock", "T1");
    expect(r.folders?.map((f) => [f.cwd, f.output, f.sessions])).toEqual(
      expect.arrayContaining([
        [berth, 300, 1],
        [join(dir, "repo"), 5, 1],
      ]),
    );
    expect(r.folders).toHaveLength(2);
  });

  test("a folder name is matched whole, with / or \\ and case only on Windows", () => {
    expect(isUnder("C:\\Work\\Repo\\T1", "c:/work/repo", "win32")).toBe(true);
    expect(isUnder("/work/repo-two", "/work/repo", "darwin")).toBe(false);
    expect(isUnder("/Work/Repo/T1", "/work/repo", "darwin")).toBe(false);
    expect(isUnder("", "/work/repo", "darwin")).toBe(false);
  });
});
