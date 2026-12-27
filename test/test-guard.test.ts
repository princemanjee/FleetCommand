// Task P30.SS1.SH1.T72: a test never writes a real plan, ledger or fleet home, also when it is run from a folder
// where Bun finds no bunfig.toml and so loads no preload. A stand-in "real" FleetCommand checkout lies outside the
// temporary folder (in node_modules/.cache, ignored by git), and small test files run against it in a Bun of their own.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { commandLinesProc } from "../src/process-tree.ts";
import {
  bunTestOf,
  freeForTests,
  markedTest,
  runningTest,
  TEST_RUN_ENV,
  testAbove,
} from "../src/test-guard.ts";
import { classifyRealHomeChanges, snapshotFiles } from "./preload.ts";

const checkout = resolve(import.meta.dir, "..");
const cache = join(checkout, "node_modules", ".cache");
mkdirSync(cache, { recursive: true });
const outside = mkdtempSync(join(cache, "fc-t72-"));
const temp = realpathSync(mkdtempSync(join(tmpdir(), "fc-t72-")));
afterAll(() => {
  rmSync(outside, { recursive: true, force: true });
  rmSync(temp, { recursive: true, force: true });
});

/** A stand-in real checkout, commissioned, whose fleet home is the one FLEET_HOME names. */
function standIn(name: string): { repo: string; home: string } {
  const repo = join(outside, name, "FleetCommand");
  const home = join(repo, ".fleet", "home");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(home, { recursive: true });
  return { repo, home };
}

/** Every file under `dir`. */
const filesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));

/** `bun test <file>` in `cwd` as an agent's shell runs it: its FLEET_HOME names the (stand-in) real home. */
function bunTest(file: string, cwd: string, home: string, args: string[] = []) {
  const env: Record<string, string | undefined> = {
    ...process.env,
    FLEET_HOME: home,
  };
  delete env.NODE_ENV;
  delete env[TEST_RUN_ENV];
  const r = spawnSync(process.execPath, ["test", file, ...args], {
    cwd,
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 100_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("a run with no preload", () => {
  test("agent-template-new.test.ts leaves the real plan alone, fails and is named", () => {
    const { repo, home } = standIn("template");
    const r = bunTest(
      join(checkout, "test", "agent-template-new.test.ts"),
      temp,
      home,
      ["-t", "needs a FleetCommand repo when there is none"],
    );
    expect(filesIn(repo)).toEqual([]);
    expect(r.out).toMatch(/REFUSED: the test \S*agent-template-new\.test\.ts/);
    expect(r.code).toBe(1);
  }, 120_000);

  const src = (file: string) =>
    JSON.stringify(join(checkout, "src", file).replaceAll("\\", "/"));
  const append = `const { appendEvent } = await import(${src("ledger.ts")}); await appendEvent(process.argv.at(-1), { kind: "note", data: {} });`;
  const cases: [string, string][] = [
    [
      "the plan",
      `const { addItem } = await import(${src("plan-store.ts")});
       const { emptyPlan } = await import(${src("plan-command.ts")});
       await addItem(REPO, { level: "task", title: "x" }, { adhoc: true, newPlan: emptyPlan("x") });`,
    ],
    [
      "the ledger",
      `const { appendEvent } = await import(${src("ledger.ts")});
       await appendEvent(REPO, { kind: "note", data: {} });`,
    ],
    [
      "the mailbox index",
      `const { openIndex } = await import(${src("mailbox.ts")});
       openIndex(REPO).close();`,
    ],
    [
      "the settings",
      `const { writeFleetSettings, defaultFleetSettings } = await import(${src("fleet-home.ts")});
       writeFleetSettings(process.env.FLEET_HOME, defaultFleetSettings());`,
    ],
    [
      "the registry",
      `const { writeSpacedockRegistry } = await import(${src("fleet-home.ts")});
       writeSpacedockRegistry(process.env.FLEET_HOME, []);`,
    ],
    [
      "another fleet home file",
      `const { writeJson } = await import(${src("livestore-feed.ts")});
       writeJson(process.env.FLEET_HOME + "/live-store/x.json", {});`,
    ],
    [
      "the copy of a throwaway project's ledger",
      `const { appendEvent } = await import(${src("ledger.ts")});
       mkdirSync(TEMP + "/repo/.fleet", { recursive: true });
       await appendEvent(TEMP + "/repo", { kind: "note", data: {} });`,
    ],
    [
      "the plan, from a program the test starts",
      `const r = spawnSync(process.execPath, [${src("cli.ts")}, "task", "add", "--root", REPO, "--adhoc", "--title", "x", "--desc", "x"], { encoding: "utf8", windowsHide: true });
       console.log(r.stdout + r.stderr);
       if (r.status !== 0) throw new Error("refused");`,
    ],
    [
      "the ledger, from a program Bun.spawn starts with no env",
      `const r = Bun.spawnSync([process.execPath, "-e", ${JSON.stringify(append)}, REPO]);
       console.log(r.stdout.toString() + r.stderr.toString());
       if (r.exitCode !== 0) throw new Error("refused");`,
    ],
    // Task P30.SS1.SH1.T80: no NODE_ENV and no marker, so only the parents can tell.
    [
      "the ledger, from a program given an environment of the test's own making",
      `const r = spawnSync(process.execPath, ["-e", ${JSON.stringify(append)}, REPO], { env: { SystemRoot: process.env.SystemRoot, FLEET_HOME: process.env.FLEET_HOME }, encoding: "utf8", windowsHide: true });
       console.log(r.stdout + r.stderr);
       if (r.status !== 0) throw new Error("refused");`,
    ],
    [
      "a file, from a program given an empty environment",
      `const code = ${JSON.stringify(`const { refuseRealWrite } = await import(${src("test-guard.ts")}); const f = process.argv.at(-1); refuseRealWrite(f, "a file"); require("node:fs").writeFileSync(f, "x");`)};
       const r = spawnSync(process.execPath, ["-e", code, REPO + "/x.json"], { env: {}, encoding: "utf8", windowsHide: true });
       console.log(r.stdout + r.stderr);
       if (r.status !== 0) throw new Error("refused");`,
    ],
  ];
  for (const [i, [what, body]] of cases.entries())
    test(`${what}: refused, nothing written, the test named`, () => {
      const { repo, home } = standIn(`case-${i}`);
      const file = join(temp, `writes-${i}.test.ts`);
      writeFileSync(
        file,
        `import { test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
const REPO = ${JSON.stringify(repo)};
const TEMP = ${JSON.stringify(temp)};
void [spawnSync, mkdirSync, writeFileSync, REPO, TEMP];
test("writes", async () => {
${body}
}, 60000);
`,
      );
      const r = bunTest(file, temp, home);
      expect(filesIn(repo)).toEqual([]);
      expect(r.out).toMatch(
        new RegExp(`REFUSED: the test \\S*writes-${i}\\.test\\.ts tried`),
      );
      expect(r.code).toBe(1);
    }, 120_000);
});

describe("the rule", () => {
  test("this test is named, and a program it starts is, by the marker and its parents", () => {
    expect(runningTest()).toContain("test-guard.test.ts");
    const tree = new Map([
      [30, 20],
      [20, 10],
      [10, 1],
      [99, 1],
    ]);
    expect(markedTest("10|a.test.ts", 30, () => tree)).toBe("a.test.ts");
    expect(markedTest("10|a.test.ts", 99, () => tree)).toBeNull();
    expect(markedTest("10|a.test.ts", 99, () => undefined)).toBe("a.test.ts");
    expect(markedTest(undefined, 30, () => tree)).toBeNull();
  });

  // Windows keeps the number of a parent that has ended, so the chain still leads to the run.
  test("a run that has ended names no test, also where the system still tells its number as a parent", () => {
    const left = new Map([
      [30, 20],
      [20, 10],
    ]);
    expect(markedTest("10|a.test.ts", 30, () => left)).toBeNull();
  });

  // The review of T72: NODE_ENV=test in a shell or a project's .env stopped every fleetctl there. This stand-in
  // shell has that, and the marker of the run that left it behind.
  test("fleetctl in a shell that an ended test run left behind writes", async () => {
    const { repo, home } = standIn("left-shell");
    const at = (name: string) => join(temp, name);
    const text = (path: string) => JSON.stringify(path.replaceAll("\\", "/"));
    // It waits until the run is over, then runs its command.
    writeFileSync(
      at("shell.ts"),
      `import { spawnSync } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
const until = Date.now() + 60000;
while (!existsSync(${text(at("go"))}) && Date.now() < until) await Bun.sleep(50);
const r = spawnSync(process.execPath, [${text(join(checkout, "src", "cli.ts"))}, "task", "add", "--root", ${text(repo)}, "--adhoc", "--title", "x", "--desc", "x"], { encoding: "utf8", windowsHide: true });
writeFileSync(${text(at("said.tmp"))}, JSON.stringify({ code: r.status, out: r.stdout + r.stderr, env: process.env.NODE_ENV, marker: process.env.${TEST_RUN_ENV} }));
renameSync(${text(at("said.tmp"))}, ${text(at("said.json"))});
`,
    );
    const file = at("leaves.test.ts");
    writeFileSync(
      file,
      `import { test } from "bun:test";
import { spawn } from "node:child_process";
import ${text(join(checkout, "src", "test-guard.ts"))};
test("leaves a shell", () => {
  spawn(process.execPath, [${text(at("shell.ts"))}], { detached: true, stdio: "ignore", windowsHide: true }).unref();
});
`,
    );
    expect(bunTest(file, temp, home).code).toBe(0);
    writeFileSync(at("go"), "");
    const until = Date.now() + 60_000;
    while (!existsSync(at("said.json")) && Date.now() < until)
      await Bun.sleep(50);
    const said = JSON.parse(readFileSync(at("said.json"), "utf8"));
    expect(said.out).not.toContain("REFUSED");
    expect(said).toMatchObject({ code: 0, env: "test" });
    expect(said.marker).toContain("leaves.test.ts");
    expect(filesIn(repo)).toContain(
      join(repo, ".fleet", "ledger", "plan.json"),
    );
  }, 180_000);

  test("NODE_ENV=test with no bun test among the parents is no test; the nearest run is named", () => {
    const tree = () =>
      new Map([
        [40, 30],
        [30, 20],
        [20, 10],
        [10, 0],
      ]);
    const lines = (l: Record<number, string>) => () =>
      new Map(Object.entries(l).map(([k, v]) => [Number(k), v]));
    expect(
      testAbove(40, tree, lines({ 30: "bash", 20: "bun run dev", 10: "init" })),
    ).toBeNull();
    expect(
      testAbove(
        40,
        tree,
        lines({
          10: "bun test ./outer.test.ts",
          20: "bun test ./inner.test.ts",
          30: "node x.js",
        }),
      ),
    ).toBe("./inner.test.ts");
    expect(testAbove(40, () => undefined)).toBeNull();
  });

  test("a command line that is a bun test run, and those that are not", () => {
    expect(bunTestOf('"C:\\x y\\bun.exe" test ./a.test.ts -t "z"')).toBe(
      "./a.test.ts",
    );
    expect(bunTestOf("/opt/bin/bun --smol test")).toBe("(bun test )");
    expect(bunTestOf("bun run test")).toBeNull();
    expect(bunTestOf("bun src/cli.ts task add test a.test.ts")).toBeNull();
    expect(bunTestOf("bash -c bun test a.test.ts")).toBeNull();
  });

  test("Linux tells the command lines in /proc, with no ps", () => {
    const proc = join(temp, "proc");
    mkdirSync(join(proc, "7"), { recursive: true });
    writeFileSync(join(proc, "7", "cmdline"), "/bin/bun\0test\0./a.test.ts\0");
    expect([...commandLinesProc([7, 8], proc)]).toEqual([
      [7, "/bin/bun test ./a.test.ts"],
    ]);
  });

  test("reading the real fleet home is not refused", () => {
    const { home } = standIn("reads");
    writeFileSync(join(home, "spacedocks.json"), "[]");
    const file = join(temp, "reads.test.ts");
    writeFileSync(
      file,
      `import { expect, test } from "bun:test";
const { getFleetHome, readSpacedockRegistry } = await import(${JSON.stringify(join(checkout, "src", "fleet-home.ts").replaceAll("\\", "/"))});
test("reads", () => expect(readSpacedockRegistry(getFleetHome())).toEqual([]));
`,
    );
    const r = bunTest(file, temp, home);
    expect(r.out).not.toContain("REFUSED");
    expect(r.code).toBe(0);
  });

  test("the temporary folder is free; a link out of it and the checkout are not, wherever the checkout is", () => {
    expect(freeForTests(join(temp, "new", "plan.json"))).toBe(true);
    symlinkSync(outside, join(temp, "link"), "junction");
    expect(freeForTests(join(temp, "link", "plan.json"))).toBe(false);
    // The checkout inside the temporary folder: only its scratch folder is free.
    const roots = [resolve(checkout, "..")];
    expect(freeForTests(join(checkout, ".fleet", "x.json"), roots)).toBe(false);
    expect(
      freeForTests(join(checkout, ".fleet", "test-scratch", "x", "p"), roots),
    ).toBe(true);
    expect(freeForTests(join(checkout, "..", "other", "p"), roots)).toBe(true);
  });

  test("bun test inside test/ loads the preload too", () => {
    const top = readFileSync(join(checkout, "bunfig.toml"), "utf8");
    const inner = join(checkout, "test", "bunfig.toml");
    expect(top).toContain("./test/preload.ts");
    expect(existsSync(inner)).toBe(true);
    expect(readFileSync(inner, "utf8")).toContain('"./preload.ts"');
  });
});

describe("what a test gives the programs it starts", () => {
  // Bun's own spawn gives the environment the process began with; src/test-guard.ts changes that in a test.
  test("Bun.spawn and Bun.spawnSync with no env give the environment as it is now", async () => {
    const name = "FC_T80_SET_LATER";
    const say = [process.execPath, "-e", `console.log(process.env.${name})`];
    process.env[name] = "now";
    try {
      expect(Bun.spawnSync(say).stdout.toString().trim()).toBe("now");
      expect(Bun.spawnSync({ cmd: say }).stdout.toString().trim()).toBe("now");
      const p = Bun.spawn(say, { stdout: "pipe" });
      expect((await new Response(p.stdout).text()).trim()).toBe("now");
      const own = Bun.spawnSync(say, { env: { [name]: "own" } });
      expect(own.stdout.toString().trim()).toBe("own");
    } finally {
      delete process.env[name];
    }
  });

  describe("the marker", () => {
    beforeAll(() => {
      delete process.env[TEST_RUN_ENV];
    });
    test("the preload names the running file again before each test", () => {
      expect(process.env[TEST_RUN_ENV]).toMatch(
        new RegExp(`^${process.pid}\\|.*test-guard\\.test\\.ts$`),
      );
    });
  });
});

// Finder wrote a .DS_Store in the real fleet home during a run, and the run failed.
test("a file the system itself puts in the real fleet home is no write by a test; any other new file is", () => {
  const { home } = standIn("finder");
  writeFileSync(join(home, "Thumbs.db"), "a");
  const before = snapshotFiles(home);
  writeFileSync(join(home, ".DS_Store"), "x");
  writeFileSync(join(home, "desktop.ini"), "x");
  writeFileSync(join(home, "Thumbs.db"), "b");
  expect(classifyRealHomeChanges(home, before, [])).toEqual({
    fail: [],
    warn: [],
  });
  writeFileSync(join(home, "x.DS_Store"), "x");
  expect(classifyRealHomeChanges(home, before, []).fail).toEqual([
    join(home, "x.DS_Store"),
  ]);
});
