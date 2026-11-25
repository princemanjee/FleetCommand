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

test("--help lists the slice's commands first, one line each, and fits on one screen", () => {
  const lines: string[] = [];
  expect(main(["--help"], (l) => lines.push(l))).toBe(0);

  // Fits on one screen (<= 25 lines)
  expect(lines.length).toBeLessThanOrEqual(25);

  const frozenIndex = lines.findIndex((l) => l.startsWith("Frozen:"));
  expect(frozenIndex).toBeGreaterThan(0);

  // Slice commands are listed before the frozen heading
  const sliceSection = lines.slice(0, frozenIndex).join("\n");
  expect(sliceSection).toContain("commission");
  expect(sliceSection).toContain("task add");
  expect(sliceSection).toContain("dispatch");
  expect(sliceSection).toContain("teardown");
  expect(sliceSection).toContain("agent ls");
  expect(sliceSection).toContain("inbox send");
  expect(sliceSection).toContain("ship merge");
  expect(sliceSection).toContain("recover");

  // Plain words explanation for registering, adding a task, starting an agent, cleanup
  expect(sliceSection).toMatch(/commission.*Register a repository/);
  expect(sliceSection).toMatch(/task add.*Add a task/);
  expect(sliceSection).toMatch(/dispatch.*Start an agent/);
  expect(sliceSection).toMatch(/teardown.*Clean up/);
});

test("every other command is named under the frozen heading", () => {
  const lines: string[] = [];
  main(["--help"], (l) => lines.push(l));

  const frozenIndex = lines.findIndex((l) => l.startsWith("Frozen:"));
  expect(frozenIndex).toBeGreaterThan(0);
  const frozenSection = lines.slice(frozenIndex).join("\n");

  for (const cmd of [
    "spend",
    "charter",
    "doctor",
    "secret",
    "berth",
    "captain",
    "fighter",
    "hold",
    "plan",
    "route",
  ]) {
    expect(frozenSection).toContain(cmd);
  }
});

test("a frozen command still runs when called", async () => {
  const err: string[] = [];
  const code = await main(
    ["spend"],
    () => {},
    (l) => err.push(l),
  );
  expect(code).toBe(1);
  // It ran the spend command rather than printing top-level help
  expect(err.join("\n")).toContain("fleetctl spend:");
  expect(err.join("\n")).not.toContain("Commands:");
});
