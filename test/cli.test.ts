import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import { normalizePath, type Platform } from "../src/paths.ts";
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

async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("project new says it is not built yet and exits 1", async () => {
  const r = await run([
    "project",
    "new",
    "--name",
    "x",
    "--desc",
    "y",
    "--feature",
    "z",
  ]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("not built yet");
});

test("every other project command, and retro project, is wired in and not built yet", async () => {
  for (const args of [
    ["project", "candidates", "--github", "--json"],
    ["project", "register", "x", "--keep-plan"],
    ["project", "scan", "x", "--estimate"],
    ["project", "proposal", "show", "x"],
    ["project", "intake", "x", "--json"],
    ["project", "deregister", "x", "--check"],
    ["project", "runs", "--json"],
    ["project", "go-on", "1"],
    ["retro", "project", "x"],
  ]) {
    const r = await run(args);
    expect(r).toMatchObject({ code: 1, out: "" });
    expect(r.err).toContain("not built yet");
  }
});

test("project alone prints a usage that lists every project command", async () => {
  const r = await run(["project"]);
  expect(r.code).toBe(1);
  for (const verb of [
    "new",
    "candidates",
    "register",
    "scan",
    "proposal",
    "intake",
    "deregister",
    "runs",
    "go-on",
  ])
    expect(r.err).toContain(`fleetctl project ${verb}`);
});

test("spacedock ls and project ls print what they printed before", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "cli-ls-"));
  const before = process.env.FLEET_HOME;
  process.env.FLEET_HOME = join(scratch, "home");
  try {
    // The listing prints paths in the machine's own form.
    const repo = normalizePath(join(scratch, "alpha"), {
      platform: process.platform as Platform,
    });
    mkdirSync(repo);
    writeSpacedockRegistry(process.env.FLEET_HOME, [
      { name: "alpha", path: repo, status: "paused" },
    ]);
    const row = `${"alpha".padEnd(20)} ${repo}`;

    // `spacedock ls` has never said "(paused)"; `project ls` has.
    expect(await run(["spacedock", "ls"])).toEqual({
      code: 0,
      out: row,
      err: "",
    });
    expect(await run(["project", "ls"])).toEqual({
      code: 0,
      out: `${row} (paused)`,
      err: "",
    });
  } finally {
    if (before === undefined) delete process.env.FLEET_HOME;
    else process.env.FLEET_HOME = before;
    rmSync(scratch, { recursive: true, force: true });
  }
});
