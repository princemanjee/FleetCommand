// Temporary: carries the errors of project-marks.test.ts in a test name. Removed after one run.
import { test } from "bun:test";
import { spawnSync } from "node:child_process";

const r = spawnSync(
  process.execPath,
  ["test", "--timeout", "120000", "./test/project-marks.test.ts"],
  { encoding: "utf8" },
);
const said = `${r.stdout}\n${r.stderr}`
  .split(/\r?\n/)
  .filter((l) => /^(error|Expected|Received|\s+at )|Error/.test(l))
  .join(" | ")
  .slice(0, 1800);

if (r.status !== 0)
  test(`diag ${said}`, () => {
    throw new Error("diag");
  });
else test("diag passed", () => {});
