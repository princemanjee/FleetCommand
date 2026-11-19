import { expect, test } from "bun:test";
import { main } from "../src/cli.ts";
import { getVersion } from "../src/version.ts";

test("--version prints the package.json version and exits 0", () => {
  const lines: string[] = [];
  const code = main(["--version"], (l) => lines.push(l));
  expect(code).toBe(0);
  expect(lines).toEqual([getVersion()]);
  expect(getVersion()).toMatch(/^\d+\.\d+\.\d+/);
});

test("an unknown argument exits 1", () => {
  expect(main(["--nope"], () => {})).toBe(1);
});
