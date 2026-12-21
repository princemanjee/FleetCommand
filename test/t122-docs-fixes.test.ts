import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

test("bun run check runs the docs plain-word check first", () => {
  const scripts = JSON.parse(read("package.json")).scripts;
  expect(scripts["check:plain-words"]).toBe(
    "bun test test/agent-contract.test.ts",
  );
  expect(scripts.check.startsWith("bun run check:plain-words && ")).toBe(true);
});

test("the commit hook runs the plain-word check before lint", () => {
  const hook = read(".githooks/pre-commit");
  expect(hook.indexOf("bun run check:plain-words")).toBeGreaterThan(-1);
  expect(hook.indexOf("bun run check:plain-words")).toBeLessThan(
    hook.indexOf("bun run lint"),
  );
});

test("docs/decisions.md states the number of decisions it holds", () => {
  const text = read("docs/decisions.md");
  const held = (text.match(/^## D\d+\. /gm) ?? []).length;
  expect(text).toContain(
    `${({ 30: "thirty", 31: "thirty-one" } as Record<number, string>)[held] ?? "?"} decisions (D1 to D${held})`,
  );
});

test("the changelog does not call 0.1.0 published", () => {
  const text = read("CHANGELOG.md");
  const section = text.slice(text.indexOf("\n## 0.1.0"));
  expect(section).toContain("never published");
  expect(section).not.toContain("The first published release");
});
