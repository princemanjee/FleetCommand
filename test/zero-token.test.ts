import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findShipClass } from "../src/adapters.ts";
import { runZeroTokenCommand } from "../dev/zero-token.ts";
import { countTurns, measureZeroToken } from "../dev/zero-token.ts";

function setup() {
  const home = mkdtempSync(join(tmpdir(), "fc-zt-"));
  const cwd = join(home, "work", "First Mate");
  const location = findShipClass("claude-code").transcripts?.({ home, cwd });
  if (location === undefined) throw new Error("no locator");
  const file = join(location.dir, "session.jsonl");
  mkdirSync(dirname(file), { recursive: true });
  const turn = (id: string) =>
    appendFileSync(
      file,
      `${JSON.stringify({ type: "assistant", message: { id } })}\n`,
    );
  return { home, cwd, location, file, turn };
}

describe("zero-token", () => {
  test("counts a message once, not once for each content block", () => {
    const s = setup();
    try {
      s.turn("m1");
      s.turn("m1");
      s.turn("m2");
      appendFileSync(
        s.file,
        `${JSON.stringify({ type: "user" })}\n{"type":"ass`,
      );
      expect(countTurns(s.location)).toBe(2);
    } finally {
      rmSync(s.home, { recursive: true, force: true });
    }
  });

  test("a quiet window passes with 0 new turns, a new turn fails", async () => {
    const s = setup();
    try {
      s.turn("m1");
      const quiet = await measureZeroToken({
        location: s.location,
        windowSeconds: 600,
        wait: async (ms) => expect(ms).toBe(600000),
      });
      expect(quiet).toMatchObject({ turns: 0, pass: true, before: 1 });
      const busy = await measureZeroToken({
        location: s.location,
        windowSeconds: 600,
        wait: async () => s.turn("m2"),
      });
      expect(busy).toMatchObject({ turns: 1, pass: false });
    } finally {
      rmSync(s.home, { recursive: true, force: true });
    }
  });

  test("a missing transcript folder counts 0", () => {
    const s = setup();
    rmSync(s.home, { recursive: true, force: true });
    expect(countTurns(s.location)).toBe(0);
  });

  test("the command prints PASS for a quiet window", async () => {
    const s = setup();
    try {
      s.turn("m1");
      const out: string[] = [];
      const code = await runZeroTokenCommand(
        ["--window", "0", "--cwd", s.cwd, "--home", s.home],
        { out: (l) => out.push(l), err: (l) => out.push(l) },
      );
      expect(code).toBe(0);
      expect(out[0]).toStartWith("PASS zero-token: 0 new First Mate turns");
    } finally {
      rmSync(s.home, { recursive: true, force: true });
    }
  });
});

describe("zero-token without a transcript", () => {
  test("fails when the transcript folder is missing instead of passing on zero turns", async () => {
    const home = mkdtempSync(join(tmpdir(), "fc-zt-none-"));
    try {
      mkdirSync(join(home, ".claude", "projects"), { recursive: true });
      const out: string[] = [];
      const code = await runZeroTokenCommand(
        ["--window", "0", "--home", home, "--cwd", home],
        { out: (l) => out.push(l), err: (l) => out.push(l) },
      );
      expect(code).toBe(1);
      expect(out.join("\n")).toMatch(
        /^FAIL zero-token: no First Mate transcript found at /,
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
