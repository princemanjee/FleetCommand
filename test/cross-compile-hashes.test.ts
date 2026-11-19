import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashLines, sha256File } from "../spikes/cross-compile/hashes.ts";

test("sha256File hashes file contents", () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-hash-"));
  writeFileSync(join(dir, "a"), "abc");
  expect(sha256File(join(dir, "a"))).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("hashLines lists files sorted by name", () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-hash-"));
  writeFileSync(join(dir, "b"), "x");
  writeFileSync(join(dir, "a"), "y");
  expect(hashLines(dir).map((l) => l.split("  ")[1])).toEqual(["a", "b"]);
});
