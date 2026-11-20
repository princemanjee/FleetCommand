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

test("--help, -h and no arguments print the usage line and exit 0", () => {
  const emptyLines: string[] = [];
  expect(main([], (l) => emptyLines.push(l))).toBe(0);
  expect(emptyLines[0]).toStartWith("Usage: fleetctl ");

  for (const flag of ["--help", "-h", "help"]) {
    const lines: string[] = [];
    expect(main([flag], (l) => lines.push(l))).toBe(0);
    expect(lines).toEqual(emptyLines);
  }
});

test("an unknown command prints its usage on stderr, not stdout", () => {
  const out: string[] = [];
  const err: string[] = [];
  expect(
    main(
      ["lock", "a", "b"],
      (l) => out.push(l),
      (l) => err.push(l),
    ),
  ).toBe(1);
  expect(out).toEqual([]);
  expect(err.join("\n")).toContain("Usage: fleetctl");
});
