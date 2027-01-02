// `fleetctl mission` and `--mission` work beside `fleetctl task` and `--task` (task P38.SS2.SH1.T1).
// Every trial runs in a throwaway fleet home and a throwaway repository.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { oldSpelling } from "../src/args.ts";
import { main } from "../src/cli.ts";

let dir: string;
let repo: string;
let home: string | undefined;
let id: string;

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "t46-"));
  home = process.env.FLEETCTL_HOME;
  process.env.FLEETCTL_HOME = join(dir, "home");
  repo = join(dir, "repo");
  expect(spawnSync("git", ["init", "-q", repo]).status).toBe(0);
  expect((await run("commission", repo)).code).toBe(0);
  const added = await run("task", "add", "--title", "One", "--root", repo);
  expect(added.code).toBe(0);
  const listed = await run("task", "list", "--json", "--root", repo);
  id = JSON.parse(listed.out.join("\n"))[0].id;
});

afterAll(() => {
  if (home === undefined) delete process.env.FLEETCTL_HOME;
  else process.env.FLEETCTL_HOME = home;
  rmSync(dir, { recursive: true, force: true });
});

test("mission list and task list print the same", async () => {
  const old = await run("task", "list", "--root", repo);
  expect(old.out.join("\n")).toContain("One");
  expect(await run("mission", "list", "--root", repo)).toEqual(old);
});

test("status --mission and status --task print the same", async () => {
  const old = await run("status", "--task", id, "--root", repo);
  expect(old.code).toBe(0);
  expect(await run("status", "--mission", id, "--root", repo)).toEqual(old);
});

test("mission with no verb prints a usage that says mission", async () => {
  const said = await run("mission");
  expect(said.code).toBe(1);
  const usage = said.err.join("\n");
  expect(usage).toContain("fleetctl mission accept <id>");
  expect(usage).toContain("[--mission <id>]");
  expect(usage).not.toMatch(/fleetctl task\b|--task\b/);
});

test("help shows the new spelling", async () => {
  const help = (await run("--help")).out.join("\n");
  expect(help).toContain("mission list");
  expect(help).toContain("status [--mission <id>]");
  expect(help).not.toMatch(/^ {2}task |--task\b/m);
});

test("lint agents passes on a contract that names either spelling", async () => {
  const file = join(dir, "AGENTS.md");
  writeFileSync(file, "`fleetctl task list` or `fleetctl mission list`\n");
  expect((await run("lint", "agents", file)).code).toBe(0);
  writeFileSync(file, "`fleetctl mission nonsense`\n");
  expect((await run("lint", "agents", file)).err.join("\n")).toContain(
    "fleetctl mission nonsense: no such command",
  );
});

test("a leading --fleet is passed over to find the verb; words after -- are left", () => {
  expect(
    oldSpelling(["--fleet", "pc", "mission", "show", "--mission=x"]),
  ).toEqual(["--fleet", "pc", "task", "show", "--task=x"]);
  expect(oldSpelling(["say", "mission", "--", "--mission"])).toEqual([
    "say",
    "mission",
    "--",
    "--mission",
  ]);
});
