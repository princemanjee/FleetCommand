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
  isInTempFolder,
  realWriteRefusal,
  runningTest,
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
  delete env.FLEET_TEST_FILE;
  const r = spawnSync(process.execPath, ["test", file, ...args], {
    cwd,
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 100_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

// A checkout that itself lies in the temporary folder has no place outside it for the stand-in.
const placed = !isInTempFolder(realpathSync(checkout));

describe.skipIf(!placed)("a run with no preload", () => {
  test("agent-template-new.test.ts leaves the real plan alone, fails and is named", () => {
    const { repo, home } = standIn("template");
    const r = bunTest(
      join(checkout, "test", "agent-template-new.test.ts"),
      temp,
      home,
      ["-t", "needs a FleetCommand repo when there is none"],
    );
    expect(filesIn(repo)).toEqual([]);
    expect(r.out).toContain("REFUSED");
    expect(r.out).toContain("agent-template-new.test.ts");
    expect(r.code).toBe(1);
  }, 120_000);

  const src = (file: string) =>
    JSON.stringify(join(checkout, "src", file).replaceAll("\\", "/"));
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
      "any other fleet home file",
      `const { getFleetHome } = await import(${src("fleet-home.ts")});
       writeFileSync(getFleetHome() + "/anything.json", "{}");`,
    ],
    [
      "the fleet home, asked for with a home folder of the test's own",
      `const { getFleetHome } = await import(${src("fleet-home.ts")});
       writeFileSync(getFleetHome({ home: TEMP }) + "/anything.json", "{}");`,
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
      expect(r.out).toContain("REFUSED");
      expect(r.out).toContain(`writes-${i}.test.ts`);
      expect(r.code).toBe(1);
    }, 120_000);
});

describe("the rule", () => {
  test("this test is named; a program that is no test is never refused", () => {
    expect(runningTest()).toContain("test-guard.test.ts");
    expect(realWriteRefusal(outside, "the plan", null)).toBeNull();
  });

  test("the temporary folder is free, a link out of it is not", () => {
    const roots = [temp];
    const free = join(temp, "new", "plan.json");
    expect(realWriteRefusal(free, "the plan", "a.test.ts", roots)).toBeNull();
    const scratch = join(checkout, ".fleet", "test-scratch", "x", "plan.json");
    expect(realWriteRefusal(scratch, "the plan", "a.test.ts")).toBeNull();
    symlinkSync(outside, join(temp, "link"), "junction");
    const linked = join(temp, "link", "plan.json");
    expect(realWriteRefusal(linked, "the plan", "a.test.ts", roots)).toContain(
      "a.test.ts",
    );
  });

  test("bun test inside test/ loads the preload too", () => {
    const top = readFileSync(join(checkout, "bunfig.toml"), "utf8");
    const inner = join(checkout, "test", "bunfig.toml");
    expect(top).toContain("./test/preload.ts");
    expect(existsSync(inner)).toBe(true);
    expect(readFileSync(inner, "utf8")).toContain('"./preload.ts"');
  });
});
