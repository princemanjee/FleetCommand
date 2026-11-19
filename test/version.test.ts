import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { getVersion } from "../src/version.ts";

test("getVersion matches package.json", () => {
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  expect(getVersion()).toBe(pkg.version);
});
