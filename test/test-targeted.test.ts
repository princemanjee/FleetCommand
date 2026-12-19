import { expect, test } from "bun:test";
import {
  isDoc,
  PLAIN_WORDS_TEST,
  targetedTests,
} from "../scripts/test-targeted.ts";

test("any Markdown path is a document, on either slash", () => {
  expect(isDoc("docs/development.md")).toBe(true);
  expect(isDoc("docs\\agents\\domain.md")).toBe(true);
  expect(isDoc("AGENTS.md")).toBe(true);
  expect(isDoc("src/cli.ts")).toBe(false);
});

test("a changed document adds the plain-words test", () => {
  expect(targetedTests(["test/a.test.ts"], ["docs/development.md"])).toEqual([
    "test/a.test.ts",
    PLAIN_WORDS_TEST,
  ]);
});

test("no changed document leaves the list alone", () => {
  expect(targetedTests(["test/a.test.ts"], ["src/cli.ts"])).toEqual([
    "test/a.test.ts",
  ]);
  expect(targetedTests([], [])).toEqual([]);
});

test("the plain-words test is not added twice", () => {
  expect(targetedTests([PLAIN_WORDS_TEST], ["GLOSSARY.md"])).toEqual([
    PLAIN_WORDS_TEST,
  ]);
});

test("the plain-words test is the file `check:plain-words` runs", async () => {
  const pkg = await Bun.file("package.json").json();
  expect(pkg.scripts["check:plain-words"]).toBe(`bun test ${PLAIN_WORDS_TEST}`);
  expect(pkg.scripts["test:targeted"]).toBe("bun scripts/test-targeted.ts");
});
