// Task P32.SS1.SH2.T54: a new test that is skipped does not pass unseen, and neither does a test added to an old file
// that cannot be run test by test. The machines are clones of one origin here; "the PC" is the one whose programs get
// PRETEND_WINDOWS, so a test can run there alone. The same command on macOS and Windows:
//   bun test test/proof-skipped-tests.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { appendEvent } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { readPlan } from "../src/plan-store.ts";
import { runProofCommand } from "../src/proof-cli.ts";
import { ReportError, report } from "../src/report.ts";
import type { ServicesFleet } from "../src/services-fleet.ts";
import { keepWholeRun } from "../src/whole-test-result.ts";
import { runTaskAccept } from "../src/window-proof-cli.ts";

setDefaultTimeout(180_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-skipped-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const quiet = { out: () => {}, err: () => {} };
const DOUBLE = "export const double = (n: number) => n * 2;\n";
const HEAD = `import { expect, test } from "bun:test";
import { double } from "../double.ts";
test("two doubles", () => expect(double(2)).toBe(4));
`;
const NEVER = `test.skip("never runs", () => expect(double(3)).toBe(6));\n`;
const PC_ONLY = `test.skipIf(!process.env.PRETEND_WINDOWS)("pc only", () => expect(double(3)).toBe(6));\n`;

let n = 0;
/** A project with an origin, a build Task held to the rules with its isolated copy, and the PC's own clone. */
async function world(onMain: Record<string, string> = {}) {
  const dir = join(base, `w${n++}`);
  const origin = join(dir, "origin.git");
  const mac = join(dir, "mac", "Shop");
  const pc = join(dir, "pc", "Shop");
  mkdirSync(join(mac, "test"), { recursive: true });
  git(mac, "init", "-q", "-b", "main");
  const files = {
    "package.json":
      '{"name":"shop","scripts":{"test":"bun scripts/test-all.ts"}}\n',
    ".gitignore": "/.fleet/\n",
    ...onMain,
  };
  for (const [f, text] of Object.entries(files))
    writeFileSync(join(mac, f), text);
  git(mac, "add", ".");
  git(mac, "commit", "-q", "-m", "init");
  git(dir, "clone", "-q", "--bare", mac, origin);
  git(mac, "remote", "add", "origin", origin);
  git(mac, "fetch", "-q", "origin");
  git(dir, "clone", "-q", origin, pc);
  commission(mac);
  await runPlanCommand("plan", ["init", "--root", mac], quiet);
  await runPlanCommand(
    "task",
    [
      "add",
      "--root",
      mac,
      "--title",
      "T",
      "--desc",
      "Try it: 1. `git cat-file -e HEAD`",
    ],
    quiet,
  );
  const id = readPlan(mac)?.items.find((i) => i.level === "task")?.id as string;
  const berth = getBerth(mac, id).berth.path;
  await appendEvent(
    mac,
    { kind: "ship.dispatch", data: { task: id, proof_rules: 1 } },
    { mirrorDir: null },
  );
  return { mac, pc, id, berth };
}
type World = Awaited<ReturnType<typeof world>>;

function commit(berth: string, files: Record<string, string>): void {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(berth, f, ".."), { recursive: true });
    writeFileSync(join(berth, f), text);
    git(berth, "add", f);
  }
  git(berth, "commit", "-q", "-m", "work");
}

/** This machine and the PC (a clone here), which may be off. */
function fleetOf(w: World, away?: string) {
  const fleet: ServicesFleet = {
    here: "mac",
    machines: [
      { name: "mac", here: true },
      { name: "pc", here: false, ...(away === undefined ? {} : { away }) },
    ],
    run: async (m, argv, ro) => {
      const r = spawnSync(argv[0] as string, argv.slice(1), {
        input: ro?.input ?? "",
        encoding: "utf8",
        cwd: base,
        env: {
          ...process.env,
          ...(m === "pc" ? { PRETEND_WINDOWS: "1" } : {}),
        },
      });
      return { code: r.status ?? 124, out: r.stdout, err: r.stderr };
    },
    fleetctl: async () => ({
      code: 0,
      out: JSON.stringify([{ name: "Shop", path: w.pc, exists: true }]),
      err: "",
    }),
    close: () => {},
  };
  return async () => fleet;
}

async function prove(w: World, file: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runProofCommand(
    ["run", "--command", `bun test ./${file}`],
    { out: (l) => out.push(l), err: (l) => err.push(l), cwd: w.berth },
  );
  expect(err.join("\n")).toBe("");
  expect(code).toBe(0);
  return out.join("\n");
}

/** `report done`; resolves with its refusal, or "" when it was taken. */
async function done(w: World, away?: string): Promise<string> {
  try {
    await report(
      { state: "done", line: "finished", proof: `.fleet/proof/${w.id}.json` },
      {
        cwd: w.berth,
        mirrorDir: null,
        transcripts: null,
        heredocScan: null,
        pane: null,
        fleetHome: join(base, "home"),
        fleet: fleetOf(w, away),
      },
    );
    return "";
  } catch (e) {
    if (e instanceof ReportError) return e.message;
    throw e;
  }
}

/** A clean whole test of the head, which an accept of this project asks for besides. */
async function wholePass(w: World) {
  const head = git(w.berth, "rev-parse", "HEAD");
  const text = JSON.stringify({
    commit: head,
    at: new Date().toISOString(),
    machine: "mac",
    failures: [],
    unnamed: [],
    main: [],
  });
  const sha256 = createHash("sha256").update(text).digest("hex");
  await keepWholeRun(w.mac, head, { name: "mac.json", text, sha256 }, "mac");
}

/** Accept the Task, with step 1 tried by another agent on the head first. */
async function accept(w: World) {
  await wholePass(w);
  await runProofCommand(
    ["tried", w.id, "--step", "1", "--result", "pass", "--on", "mac", "ok"],
    {
      ...quiet,
      cwd: w.mac,
      env: {},
      callerLabels: async () => ({
        "fleet.role": "commander",
        "fleet.task": "T9",
      }),
    },
  );
  const err: string[] = [];
  const code = await runTaskAccept([w.id, "seen", "working"], {
    out: () => {},
    err: (l) => err.push(l),
    cwd: w.mac,
    env: { CLAUDECODE: "1" },
    land: false,
    callerRole: async () => undefined,
    fleet: fleetOf(w),
  });
  return { code, err: err.join("\n") };
}

const FILE = "test/double.test.ts";

describe("a skipped new test", () => {
  test("one skipped on every machine: report done refuses and names it alone", async () => {
    const w = await world();
    commit(w.berth, { "double.ts": DOUBLE, [FILE]: HEAD + NEVER });
    await prove(w, FILE);
    const said = await done(w);
    expect(said).toContain('"never runs"');
    expect(said).toContain(FILE);
    expect(said).not.toContain("two doubles");
  });

  test("one skipped here and passed on the PC is taken, and accepted", async () => {
    const w = await world();
    commit(w.berth, { "double.ts": DOUBLE, [FILE]: HEAD + PC_ONLY });
    await prove(w, FILE);
    expect(await done(w)).toBe("");
    const r = await accept(w);
    expect(r.err).not.toContain("not accepted");
    expect(r.code).toBe(0);
  });

  test("with the PC off, its test has no pass and is refused by name", async () => {
    const w = await world();
    commit(w.berth, { "double.ts": DOUBLE, [FILE]: HEAD + PC_ONLY });
    await prove(w, FILE);
    expect(await done(w, "it is away")).toContain('"pc only"');
  });

  test("one added after the done report is named by the accept", async () => {
    const w = await world();
    commit(w.berth, { "double.ts": DOUBLE, [FILE]: HEAD });
    await prove(w, FILE);
    expect(await done(w)).toBe("");
    commit(w.berth, { [FILE]: HEAD + NEVER });
    const r = await accept(w);
    expect(r.code).toBe(1);
    expect(r.err).toContain('"never runs"');
  });
});

describe("an old test file that cannot be run test by test", () => {
  const OLD = "def test_old():\n    assert True\n";
  const PY = "test_shop.py";

  test("with a test added to its list is refused by the file's name", async () => {
    const w = await world({ [PY]: OLD });
    commit(w.berth, {
      "double.ts": DOUBLE,
      [FILE]: HEAD,
      [PY]: `${OLD}\ndef test_new():\n    assert True\n`,
    });
    await prove(w, FILE);
    expect(await done(w)).toContain(PY);
  });

  test("changed without a new test in it is not refused", async () => {
    const w = await world({ [PY]: OLD });
    commit(w.berth, {
      "double.ts": DOUBLE,
      [FILE]: HEAD,
      [PY]: "def test_old():\n    # def test_not_one():\n    assert 1\n",
    });
    await prove(w, FILE);
    expect(await done(w)).toBe("");
  });
});
