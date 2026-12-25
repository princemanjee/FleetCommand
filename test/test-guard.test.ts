// Task P30.SS1.SH1.T72: a test never writes a real plan, ledger or fleet home, also when it is run from a folder
// where Bun finds no bunfig.toml and so loads no preload. A stand-in "real" FleetCommand checkout lies outside the
// temporary folder (in node_modules/.cache, ignored by git), and small test files run against it in a Bun of their own.
import { afterAll, describe, expect, test } from "bun:test";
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
import {
  bunTestOf,
  freeForTests,
  markedTest,
  runningTest,
  TEST_RUN_ENV,
  testAbove,
} from "../src/test-guard.ts";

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
      [99, 1],
    ]);
    expect(markedTest("10|a.test.ts", 30, () => tree)).toBe("a.test.ts");
    expect(markedTest("10|a.test.ts", 99, () => tree)).toBeNull();
    expect(markedTest("10|a.test.ts", 99, () => undefined)).toBe("a.test.ts");
    expect(markedTest(undefined, 30, () => tree)).toBeNull();
  });

  // The review of this Task: NODE_ENV=test in a shell or a project's .env stopped every fleetctl there.
  // It starts from this test, so only the marker is tried on a real program; NODE_ENV alone is the next test's.
  test("a program with a marker left over from another run writes", () => {
    const { repo, home } = standIn("no-test");
    const folder = join(temp, "with-env");
    mkdirSync(folder);
    const script = join(folder, "write.ts");
    writeFileSync(
      script,
      `const { appendEvent } = await import(${JSON.stringify(join(checkout, "src", "ledger.ts").replaceAll("\\", "/"))});
await appendEvent(process.argv.at(-1), { kind: "note", data: {} });
`,
    );
    const env: Record<string, string | undefined> = {
      ...process.env,
      FLEET_HOME: home,
      // A run that is not this program's parent.
      [TEST_RUN_ENV]: "999999999|gone.test.ts",
    };
    delete env.NODE_ENV;
    const r = spawnSync(process.execPath, [script, repo], {
      cwd: folder,
      env,
      encoding: "utf8",
      windowsHide: true,
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(existsSync(join(repo, ".fleet", "ledger", "events.jsonl"))).toBe(
      true,
    );
  });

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
