// `fleetctl project scan <name> --estimate` and what a scan used beside it (task P36.SS5.SH1.T1), run through
// main() on throwaway repositories, with a stand-in for the `register-project` agent.
import { afterAll, afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { scanAgents } from "../src/project-scan.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-estimate-")));
process.env.FLEET_HOME = join(base, "fleet-home");
const real = { ...scanAgents };
afterEach(() => Object.assign(scanAgents, real));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const gitEnv: Record<string, string | undefined> = {
  ...process.env,
  GIT_CONFIG_COUNT: "0",
};
delete gitEnv.GIT_CONFIG_KEY_0;
delete gitEnv.GIT_CONFIG_VALUE_0;

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

/** A registered repository: a README, a file that is not text and `n` code files, one commit for each file. */
function repo(name: string, n: number): string {
  const dir = join(base, name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  const add = (file: string, text: string, subject: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
    git(dir, "add", file);
    git(dir, "commit", "-q", "-m", subject);
  };
  add("README.md", "# Demo\nA demo.\n", "say what it is");
  add("logo.bin", "\0\0\0".repeat(20_000), "add a logo");
  for (let i = 0; i < n; i++)
    add(`src/part${i}.ts`, "export const x = 1;\n".repeat(40), `part ${i}`);
  commission(dir);
  return dir;
}

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    ["project", ...args],
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err: err.join("\n") };
}

const LINE =
  /^(Quick \(default\)|Deep): ([\d,]+) files?, ([\d,]+) commits?, about ([\d,]+) tokens \(an estimate\)$/;

function parsed(line: string) {
  const m = LINE.exec(line);
  if (!m) throw new Error(`not an estimate's line: ${line}`);
  const [files, commits, tokens] = m
    .slice(2)
    .map((v) => Number(v.replaceAll(",", ""))) as [number, number, number];
  return { depth: m[1], files, commits, tokens };
}

async function estimate(name: string) {
  const r = await run("scan", name, "--estimate");
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(r.out).toHaveLength(2);
  const [quick, deep] = r.out as [string, string];
  return { quick: parsed(quick), deep: parsed(deep) };
}

const runsText = async () => (await run("runs")).out.join("\n");

test("--estimate prints a Quick and a Deep line with files, commits and tokens, and asks no agent", async () => {
  const dir = repo("demo", 5);
  scanAgents.ask = async () => {
    throw new Error("the agent was asked");
  };
  const { quick, deep } = await estimate("demo");
  expect(quick.depth).toBe("Quick (default)");
  expect(deep.depth).toBe("Deep");
  // Quick reads the one doc; Deep the five code files too, and never the file that is not text.
  expect([quick.files, quick.commits]).toEqual([1, 7]);
  expect([deep.files, deep.commits]).toEqual([6, 7]);
  expect(quick.tokens).toBeGreaterThan(0);
  expect(deep.tokens).toBeGreaterThan(quick.tokens);
  expect(existsSync(join(dir, ".fleet", "scan"))).toBe(false);
  expect(await runsText()).toBe("no project runs");
});

test("a repository ten times larger gives a larger estimate", async () => {
  repo("small", 6);
  repo("large", 60);
  const small = await estimate("small");
  const large = await estimate("large");
  expect(large.deep.files).toBeGreaterThan(small.deep.files);
  expect(large.quick.commits).toBeGreaterThan(small.quick.commits);
  expect(large.quick.tokens).toBeGreaterThan(small.quick.tokens);
  expect(large.deep.tokens).toBeGreaterThan(small.deep.tokens);
});

const proposal = JSON.stringify({
  areas: [
    {
      title: "parts",
      from: ["src/"],
      sure: true,
      features: [
        {
          title: "parts",
          state: "there",
          from: ["src/"],
          sure: true,
          done: [
            {
              title: "There when registered",
              date: "2027-01-01",
              from: ["src/part0.ts"],
              sure: true,
            },
          ],
          left: [],
        },
      ],
    },
  ],
});
const used = { input: 100, cached: 20_000, cacheWrite: 3000, output: 400 };
const grouped = (v: number) => v.toLocaleString("en-US");

test("after a scan, project runs shows the tokens used beside the estimate", async () => {
  const dir = repo("used", 3);
  const { quick, deep } = await estimate("used");
  scanAgents.ask = async () => ({ text: proposal, used });
  expect((await run("scan", "used")).code).toBe(0);
  expect((await run("scan", "used", "--deep")).code).toBe(0);
  const runs = await runsText();
  expect(runs).toContain(
    `used 23,500 tokens, estimate was ${grouped(quick.tokens)} (quick)`,
  );
  expect(runs).toContain(
    `used 23,500 tokens, estimate was ${grouped(deep.tokens)} (deep)`,
  );
  const kept = JSON.parse(
    readFileSync(join(dir, ".fleet", "scan", "scan.json"), "utf8"),
  );
  expect(kept.estimate.tokens).toBe(deep.tokens);
  expect(kept.used).toEqual({ ...used, total: 23_500 });
});

test("a refused proposal still records what its scan used, and a scan that reports no tokens says so", async () => {
  repo("refused", 2);
  scanAgents.ask = async () => ({ text: "not a proposal", used });
  expect((await run("scan", "refused")).code).toBe(1);
  expect(await runsText()).toContain("used 23,500 tokens");
  repo("silent", 2);
  scanAgents.ask = async () => ({ text: proposal });
  expect((await run("scan", "silent")).code).toBe(0);
  expect(await runsText()).toContain("tokens used not known, estimate was");
});
