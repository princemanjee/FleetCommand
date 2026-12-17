// Plan task 71: the hp compatibility command. The same command on macOS and Windows:
// bun test test/hp.test.ts
import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  installHp,
  invokedAsHp,
  mapHpArgs,
  runHpCommand,
  shimFiles,
} from "../src/hp.ts";
import { joinPath, type Platform, programInvocation } from "../src/paths.ts";
import { selfCommand } from "../src/self-command.ts";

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

test("B7: hp install --dir ../<existing folder> succeeds without EEXIST", () => {
  const fcb = mkdtempSync(join(tmpdir(), "hp-b7-"));
  const hpd7 = join(fcb, "hpd7");
  const r1 = join(fcb, "r1");
  mkdirSync(hpd7);
  mkdirSync(r1);
  const prevCwd = process.cwd();
  try {
    // Simulate Bun on Windows throwing EEXIST when mkdirSync is called on an
    // existing directory or a ..-relative directory path.
    const winMkdir = (p: string) => {
      if (p.startsWith("..") || existsSync(p)) {
        const err = Object.assign(
          new Error(`EEXIST: file already exists, mkdir '${p}'`),
          { code: "EEXIST", errno: -4075, path: p, syscall: "mkdir" },
        );
        throw err;
      }
      mkdirSync(p, { recursive: true });
    };
    process.chdir(r1);
    const unitOut: string[] = [];
    installHp("../hpd7", "", platform, (l) => unitOut.push(l), winMkdir);
    expect(unitOut[0]).toBe(
      `wrote ${joinPath({ platform }, "../hpd7", "hp.cmd")}`,
    );
    expect(existsSync(join(hpd7, "hp.cmd"))).toBe(true);
    expect(existsSync(join(hpd7, "hp"))).toBe(true);

    // Also verify a not-yet-existing ../hpd3 passes a resolved path to mkdirSync.
    const out3: string[] = [];
    installHp("../hpd3", "", platform, (l) => out3.push(l), winMkdir);
    expect(out3[0]).toBe(
      `wrote ${joinPath({ platform }, "../hpd3", "hp.cmd")}`,
    );
    expect(existsSync(join(fcb, "hpd3", "hp.cmd"))).toBe(true);
  } finally {
    process.chdir(prevCwd);
  }

  try {
    // Also run the CLI subprocess from r1 with --dir ../hpd7 when ../hpd7 already exists.
    const [prog, ...base] = selfCommand();
    const res = spawnSync(
      prog as string,
      [...base, "hp", "install", "--dir", "../hpd7"],
      {
        cwd: r1,
        encoding: "utf8",
        timeout: 60_000,
      },
    );
    expect(res.status).toBe(0);
    expect(res.stdout).toContain(
      `wrote ${joinPath({ platform }, "../hpd7", "hp.cmd")}`,
    );
  } finally {
    rmSync(fcb, { recursive: true, force: true });
  }
});

test("B8: shims installed beside release binary fleetctl-windows-x64.exe find and run it", () => {
  const root = mkdtempSync(join(tmpdir(), "hp-b8-"));
  const home = mkdtempSync(join(tmpdir(), "hp-b8-home-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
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
        timeout: 60_000,
      });
    expect(run("commission").status).toBe(0);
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
          {
            id: "E1",
            level: "epic",
            parent: null,
            title: "T",
            status: "backlog",
            desc: "",
          },
          {
            id: "E1.F1",
            level: "feature",
            parent: "E1",
            title: "T",
            status: "backlog",
            desc: "",
          },
          {
            id: "E1.F1.S1",
            level: "sprint",
            parent: "E1.F1",
            title: "T",
            status: "backlog",
            desc: "",
          },
        ],
      }),
    );
    expect(run("plan", "import", planFile).status).toBe(0);
    expect(
      run("task", "add", "--parent", "E1.F1.S1", "--title", "One").status,
    ).toBe(0);

    // Place a stand-in release binary at bin/fleetctl-windows-x64.exe (with no fleetctl.exe or fleetctl).
    const releaseBin = join(bin, "fleetctl-windows-x64.exe");
    try {
      linkSync(process.execPath, releaseBin);
    } catch {
      copyFileSync(process.execPath, releaseBin);
    }
    const cliPath = join(dirname(import.meta.dir), "src", "cli.ts");
    writeFileSync(
      join(root, "hp.ts"),
      `import { dirname } from "node:path";\n` +
        `import { main } from ${JSON.stringify(cliPath)};\n` +
        `import { runHpCommand } from ${JSON.stringify(join(dirname(import.meta.dir), "src", "hp.ts"))};\n` +
        `const args = process.argv.slice(2);\n` +
        `const code = await runHpCommand(args, {\n` +
        `  run: (a) => main(a),\n` +
        `  out: console.log,\n` +
        `  err: console.error,\n` +
        `  binDir: dirname(process.execPath),\n` +
        `});\n` +
        `process.exit(code);\n`,
    );

    // 1. ./bin/fleetctl-windows-x64.exe hp install (default --dir is bin/)
    const installRes = spawnSync(releaseBin, ["hp", "install"], {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(installRes.status).toBe(0);
    const cmdText = readFileSync(join(bin, "hp.cmd"), "utf8");
    const shText = readFileSync(join(bin, "hp"), "utf8");
    expect(cmdText).toContain("fleetctl-windows-x64.exe");
    expect(shText).toContain("fleetctl-windows-x64.exe");
    expect(shText).toContain("fleetctl-macos-arm64");
    expect(shText).toContain("fleetctl-macos-x64");
    expect(shText).toContain("fleetctl-windows-arm64.exe");
    expect(cmdText).toContain("fleetctl-windows-arm64.exe");

    // 2. Run the shim with no fleetctl on PATH and only fleetctl-windows-x64.exe in bin/.
    const shimPath =
      platform === "win32" ? join(bin, "hp.cmd") : join(bin, "hp");
    // No fleetctl on PATH, but git must stay findable: the CLI asks it for the repository root,
    // and on Windows git is not under System32.
    const shimPathEnv =
      platform === "win32"
        ? [
            process.env.SystemRoot ? `${process.env.SystemRoot}\\System32` : "",
            ...(process.env.PATH ?? process.env.Path ?? "")
              .split(";")
              .filter((d) => d !== "" && existsSync(join(d, "git.exe"))),
          ]
            .filter((d) => d !== "")
            .join(";")
        : "/usr/bin:/bin";
    // Windows names are case-insensitive: drop every spelling of PATH so the child gets exactly one
    // (a copied "Path" plus an added "PATH" is an ambiguous environment block).
    const shimEnv: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(env))
      if (k.toUpperCase() !== "PATH") shimEnv[k] = v;
    shimEnv[platform === "win32" ? "Path" : "PATH"] = shimPathEnv;
    // Name cmd.exe by its full path so starting the shim does not depend on the PATH above.
    const comSpec =
      platform === "win32"
        ? (process.env.ComSpec ??
          `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\cmd.exe`)
        : undefined;
    const inv = programInvocation(
      shimPath,
      ["task", "list", "--json"],
      platform,
      comSpec,
    );
    const shimRes = spawnSync(inv.command, inv.args, {
      cwd: root,
      env: shimEnv as NodeJS.ProcessEnv,
      encoding: "utf8",
      timeout: 60_000,
      windowsVerbatimArguments: inv.windowsVerbatimArguments,
    });
    expect(shimRes.status).toBe(0);
    expect(JSON.parse(shimRes.stdout)).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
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
        timeout: 60_000,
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
        timeout: 60_000,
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

test("shims record the installing program's full path, quoted for cmd and sh", () => {
  const win = String.raw`W:\my tools & more\fc 100%.exe`;
  const quoted = String.raw`"W:\my tools & more\fc 100%%.exe"`;
  const cmd = shimFiles(win).find((s) => s.name === "hp.cmd")?.text ?? "";
  expect(cmd).toContain(`if exist ${quoted} goto :rec`);
  expect(cmd).toContain(`:rec\r\n${quoted} hp %*`);
  const sh = shimFiles("/opt/it's here/fleetctl").find((s) => s.name === "hp");
  expect(sh?.text).toContain(
    String.raw`exec '/opt/it'\''s here/fleetctl' hp "$@"`,
  );
  // Without a recorded path (run from source) the shims only look beside themselves.
  expect(shimFiles()[0]?.text).not.toContain(":rec");
});

test("hp install names a path that is a file, instead of crashing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hp-file-"));
  try {
    const file = join(dir, "afile");
    writeFileSync(file, "x");
    const errs: string[] = [];
    const code = await runHpCommand(["install", "--dir", file], {
      run: () => 0,
      out: () => {},
      err: (l) => errs.push(l),
    });
    expect(code).toBe(1);
    expect(errs.join("\n")).toContain("exists and is not a folder");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
