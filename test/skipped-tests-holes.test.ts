// Task P32.SS1.SH2.T59: two holes left by P32.SS1.SH2.T54:
//   1. On a branch that changes only tests, a new test that is skipped still passes unseen.
//   2. In an old file that cannot be run test by test, a test swapped for another passes unseen when only the count is
//      compared; compare their names.
// Run:
//   bun test test/skipped-tests-holes.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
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

setDefaultTimeout(180_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-skip-holes-")));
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
const FILE = "test/double.test.ts";

let n = 0;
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
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(mac, f, ".."), { recursive: true });
    writeFileSync(join(mac, f), text);
  }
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

function fleetOf(w: World) {
  const fleet: ServicesFleet = {
    here: "mac",
    machines: [
      { name: "mac", here: true },
      { name: "pc", here: false },
    ],
    run: async (_m, argv, ro) => {
      const r = spawnSync(argv[0] as string, argv.slice(1), {
        input: ro?.input ?? "",
        encoding: "utf8",
        cwd: base,
        env: { ...process.env },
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

async function done(w: World): Promise<string> {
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
        fleet: fleetOf(w),
      },
    );
    return "";
  } catch (e) {
    if (e instanceof ReportError) return e.message;
    throw e;
  }
}

describe("P32.SS1.SH2.T59: skipped test holes", () => {
  test("on a tests-only branch, a new skipped test is refused by name", async () => {
    const w = await world({ "double.ts": DOUBLE });
    commit(w.berth, { [FILE]: HEAD + NEVER });
    await prove(w, FILE);
    const said = await done(w);
    expect(said).toContain('"never runs"');
    expect(said).toContain(FILE);
    expect(said).toContain("skipped");
    expect(said).not.toContain("two doubles");
  });

  test("in an old file that cannot be run test by test, a test swapped for another is refused", async () => {
    const PY = "test_shop.py";
    const OLD = "def test_old():\n    assert True\n";
    const SWAPPED = "def test_new():\n    assert True\n";
    const w = await world({ [PY]: OLD });
    commit(w.berth, {
      "double.ts": DOUBLE,
      [FILE]: HEAD,
      [PY]: SWAPPED,
    });
    await prove(w, FILE);
    const said = await done(w);
    expect(said).toContain(PY);
    expect(said).toContain("cannot be run test by test");
  });
});
