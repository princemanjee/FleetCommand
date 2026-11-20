// Plan task 71: the hp compatibility command. The same command on macOS and Windows:
// bun test test/hp.test.ts
import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selfCommand } from "../src/dev-gate.ts";
import {
  installHp,
  invokedAsHp,
  mapHpArgs,
  runHpCommand,
  shimFiles,
} from "../src/hp.ts";
import type { Platform } from "../src/paths.ts";

const platform = process.platform as Platform;

test("mapHpArgs passes shared commands through and renames the differing ones", () => {
  expect(mapHpArgs(["task", "list", "--json"])).toEqual([
    "task",
    "list",
    "--json",
  ]);
  expect(mapHpArgs(["secret", "rm", "k"])).toEqual(["secret", "remove", "k"]);
  expect(mapHpArgs(["task", "todo", "T1"])).toEqual([
    "task",
    "set",
    "T1",
    "--status",
    "todo",
  ]);
  expect(mapHpArgs(["worktree", "prune", "T1"])).toEqual([
    "berth",
    "return",
    "T1",
    "--discard",
  ]);
  expect(mapHpArgs(["say", "T1", "hello"])).toEqual([
    "inbox",
    "send",
    "T1",
    "hello",
  ]);
  expect(mapHpArgs([])).toEqual([]);
});

test("invokedAsHp recognises the program name on both systems", () => {
  for (const n of ["hp", "hp.exe", "/usr/local/bin/hp", "C:\\bin\\hp.exe"])
    expect(invokedAsHp(n)).toBe(true);
  for (const n of ["fleetctl", "bun", "php", undefined])
    expect(invokedAsHp(n)).toBe(false);
});

test("hp with no arguments prints usage; hp forwards to the runner", async () => {
  const err: string[] = [];
  const seen: string[][] = [];
  const deps = {
    run: (a: string[]) => {
      seen.push(a);
      return 7;
    },
    out: () => {},
    err: (l: string) => err.push(l),
  };
  expect(await runHpCommand([], deps)).toBe(1);
  expect(err[0]).toMatch(/Usage: fleetctl hp/);
  expect(await runHpCommand(["task", "list"], deps)).toBe(7);
  expect(seen).toEqual([["task", "list"]]);
});

test("install writes both shims beside fleetctl and reports PATH", () => {
  const dir = mkdtempSync(join(tmpdir(), "hp-"));
  try {
    const out: string[] = [];
    installHp(dir, dir, platform, (l) => out.push(l));
    for (const s of shimFiles())
      expect(existsSync(join(dir, s.name))).toBe(true);
    expect(out.at(-1)).toContain("is on PATH");
    const off: string[] = [];
    installHp(dir, "", platform, (l) => off.push(l));
    expect(off.at(-1)).toContain("is not on PATH");
    expect(readFileSync(join(dir, "hp.cmd"), "utf8")).toContain(
      'fleetctl.exe" hp %*',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hp task list --json and fleetctl task list --json print the same output", () => {
  const root = mkdtempSync(join(tmpdir(), "hp-repo-"));
  const home = mkdtempSync(join(tmpdir(), "hp-home-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
    const [prog, ...base] = selfCommand();
    const env = {
      ...process.env,
      FLEET_HOME: home,
      HOME: home,
      USERPROFILE: home,
    };
    const run = (...a: string[]) =>
      spawnSync(prog as string, [...base, ...a], {
        cwd: root,
        env,
        encoding: "utf8",
      });
    expect(run("commission").status).toBe(0);
    const item = (id: string, level: string, parent: string | null) => ({
      id,
      level,
      parent,
      title: "T",
      status: "backlog",
      desc: "",
    });
    const planFile = join(home, "plan.json");
    writeFileSync(
      planFile,
      JSON.stringify({
        title: "P",
        project: "p",
        labels: {
          epic: "Planet",
          feature: "Space Station",
          sprint: "Ship",
          task: "Task",
          item: "Target",
        },
        items: [
          item("E1", "epic", null),
          item("E1.F1", "feature", "E1"),
          item("E1.F1.S1", "sprint", "E1.F1"),
        ],
      }),
    );
    expect(run("plan", "import", planFile).status).toBe(0);
    expect(
      run("task", "add", "--parent", "E1.F1.S1", "--title", "One").status,
    ).toBe(0);
    const direct = run("task", "list", "--json");
    const viaHp = run("hp", "task", "list", "--json");
    expect(direct.status).toBe(0);
    expect(viaHp.status).toBe(direct.status);
    expect(viaHp.stdout).toBe(direct.stdout);
    expect(JSON.parse(direct.stdout)).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("hp project rm refuses when no spacedock is named and never reaches decommission", async () => {
  const calls: string[][] = [];
  const errs: string[] = [];
  const deps = {
    run: (a: string[]) => {
      calls.push(a);
      return 0;
    },
    out: () => {},
    err: (l: string) => errs.push(l),
  };
  expect(await runHpCommand(["project", "rm"], deps)).toBe(1);
  expect(await runHpCommand(["project", "rm", "--confirm", "x"], deps)).toBe(1);
  expect(await runHpCommand(["project", "rm", "--force"], deps)).toBe(1);
  expect(calls).toEqual([]);
  expect(errs[0]).toContain("name the spacedock");
  // A named spacedock goes through, with hp's --p/--confirm spelling mapped.
  expect(
    await runHpCommand(
      ["project", "rm", "--p", "demo", "--confirm", "demo"],
      deps,
    ),
  ).toBe(0);
  expect(await runHpCommand(["project", "rm", "some-path"], deps)).toBe(0);
  expect(calls).toEqual([
    ["decommission", "demo"],
    ["decommission", "some-path"],
  ]);
});

test("fleetctl hp project rm with no name leaves the current folder commissioned", () => {
  const root = mkdtempSync(join(tmpdir(), "fc-hp-rm-"));
  const home = mkdtempSync(join(tmpdir(), "fc-hp-home-"));
  try {
    const env = {
      ...process.env,
      FLEET_HOME: home,
      HOME: home,
      USERPROFILE: home,
    };
    const git = (...a: string[]) =>
      execFileSync("git", a, { cwd: root, env, stdio: "ignore" });
    git("init", "-q");
    const [prog, ...base] = selfCommand();
    const run = (...a: string[]) =>
      spawnSync(prog as string, [...base, ...a], {
        cwd: root,
        env,
        encoding: "utf8",
      });
    expect(run("commission").status).toBe(0);
    const r = run("hp", "project", "rm");
    expect(r.status).toBe(1);
    expect(existsSync(join(root, ".fleet"))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
