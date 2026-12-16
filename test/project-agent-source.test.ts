// Plan task 66: the project, agent and source commands. Each command's output is compared
// with the shape the verb map (docs/verb-map.json) gives it. Everything runs in a temporary
// fleet home and a scratch repository.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { repoRoot, verbMapPaths } from "../src/verb-map.ts";

const p = { platform: process.platform as Platform };
const base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fleetctl-pas-")));
const repo = joinPath(p, base, "demo");
const savedHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = joinPath(p, base, "fleet-home");

beforeAll(() => {
  mkdirSync(repo, { recursive: true });
  const git = (...a: string[]) =>
    spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
  git("init", "-q");
  writeFileSync(joinPath(p, repo, "a.txt"), "a\n");
  git("add", "a.txt");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "-q",
    "-m",
    "init",
  );
  commission(repo);
  registerSpacedock({ spacedock: { name: "demo", path: repo } });
});
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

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
const json = (r: { out: string[] }) => JSON.parse(r.out.join("\n"));

interface Row {
  hp: string;
  fleetctl: string;
  output: string;
  status: string;
}
const rows = (
  JSON.parse(readFileSync(verbMapPaths(repoRoot()).data, "utf8")) as {
    commands: Row[];
  }
).commands;
const row = (hp: string) => rows.find((r) => r.hp === hp) as Row;

/** The verb map's text shape ("text: removed <name>") as a matcher for one output line. */
function shape(r: Row, fill: Record<string, string>): string {
  expect(r.output.startsWith("text: ")).toBe(true);
  return r.output.slice(6).replace(/<(\w+)>/g, (_, k) => fill[k] ?? `<${k}>`);
}

test("the verb map marks these commands implemented", () => {
  for (const hp of [
    "agent join",
    "agent rm",
    "agent set",
    "project set",
    "source add",
    "source set",
  ])
    expect(row(hp).status).toBe("implemented");
});

test("agent join, set, rm print what the verb map says", async () => {
  const j = await run(
    "agent",
    "join",
    "scout-1",
    "--role",
    "reviewer",
    "--class",
    "claude",
    "--risk",
    "low",
  );
  expect(j.out).toEqual(["scout-1"]); // "text: the agent's name"
  expect(row("agent join").output).toBe("text: the agent's name");
  const s = await run(
    "agent",
    "set",
    "scout-1",
    "--lead",
    "on",
    "--autorestart",
    "on",
    "--desc",
    "reads code",
  );
  expect(s.out).toEqual([shape(row("agent set"), {})]);
  const rm = await run("agent", "rm", "scout-1");
  expect(rm.out).toEqual([shape(row("agent rm"), { name: "scout-1" })]);
  expect((await run("agent", "rm", "scout-1")).code).toBe(1);
});

test("agent list, lead and card agree with the roster", async () => {
  await run("agent", "join", "a1");
  await run("agent", "join", "b2", "--role", "builder");
  expect((await run("agent", "join", "a1")).code).toBe(1);
  expect((await run("agent", "set", "a1", "--risk", "wild")).code).toBe(1);
  await run("agent", "set", "a1", "--lead", "on");
  await run("agent", "lead", "b2");
  expect(json(await run("agent", "lead", "--json"))).toEqual({ lead: "b2" });
  await run("agent", "card", "a1", "--skills", "ts, git", "--desc", "plans");
  const list = json(await run("agent", "list", "--json"));
  expect(list.map((a: { name: string }) => a.name)).toEqual(["a1", "b2"]);
  expect(list.filter((a: { lead: boolean }) => a.lead)).toHaveLength(1);
  expect(Object.keys(list[0]).sort()).toEqual([
    "autorestart",
    "class",
    "desc",
    "joined_at",
    "lead",
    "machines",
    "name",
    "risk",
    "role",
    "skills",
    "sudo",
  ]);
  expect(json(await run("agent", "card", "a1", "--json"))).toEqual({
    name: "a1",
    role: null,
    skills: ["ts", "git"],
    desc: "plans",
  });
});

test("project list, show and set", async () => {
  const set = await run(
    "spacedock",
    "set",
    "demo",
    "--desc",
    "the demo",
    "--status",
    "paused",
  );
  expect(set.out).toEqual([shape(row("project set"), {})]);
  expect((await run("spacedock", "set", "demo", "--status", "idle")).code).toBe(
    1,
  );
  const ls = json(await run("project", "ls", "--json"));
  expect(ls[0]).toMatchObject({
    name: "demo",
    path: repo,
    exists: true,
    desc: "the demo",
    status: "paused",
  });
  const show = json(await run("spacedock", "show", "demo", "--json"));
  expect(Object.keys(show).sort()).toEqual([
    "berths",
    "desc",
    "exists",
    "gone",
    "missing",
    "name",
    "path",
    "portable",
    "registered_at",
    "sources",
    "status",
  ]);
  expect(show.berths).toEqual([]);
  expect((await run("spacedock", "show", "nope")).code).toBe(1);
  expect(
    (await run("spacedock", "set", "demo", "--name", "demo2")).out,
  ).toEqual(["ok"]);
  expect(json(await run("spacedock", "show", "demo2", "--json")).name).toBe(
    "demo2",
  );
  await run("spacedock", "set", "demo2", "--name", "demo");
});

test("source add, set, ls, show, rm map to the spacedock and its berths", async () => {
  const add = await run(
    "source",
    "add",
    "lib",
    "--kind",
    "git",
    "--url",
    "https://example.invalid/lib.git",
    "--branch",
    "main",
    "--spacedock",
    "demo",
  );
  expect(add.out).toEqual([shape(row("source add"), {})]);
  expect((await run("source", "add", "lib", "--spacedock", "demo")).code).toBe(
    1,
  );
  expect(
    (
      await run(
        "source",
        "add",
        "far",
        "--vm",
        "nocolon",
        "--spacedock",
        "demo",
      )
    ).code,
  ).toBe(1);
  const set = await run(
    "source",
    "set",
    "lib",
    "--branch",
    "dev",
    "--secret",
    "tok",
    "--spacedock",
    "demo",
  );
  expect(set.out).toEqual([shape(row("source set"), {})]);
  // From inside the repository the spacedock needs no flag.
  const ls = json(await run("source", "ls", "--json", "--spacedock", "demo"));
  expect(Object.keys(ls).sort()).toEqual([
    "berths",
    "repository",
    "sources",
    "spacedock",
  ]);
  expect(ls.repository).toBe(repo);
  expect(ls.sources[0]).toEqual({
    name: "lib",
    spacedock: "demo",
    kind: "git",
    url: "https://example.invalid/lib.git",
    branch: "dev",
    secret: "tok",
    local: null,
    vm: null,
  });
  expect(
    json(await run("source", "show", "lib", "--json", "--spacedock", "demo"))
      .branch,
  ).toBe("dev");
  expect((await run("source", "rm", "lib", "--spacedock", "demo")).out).toEqual(
    ["removed lib"],
  );
  expect(
    json(await run("source", "ls", "--json", "--spacedock", "demo")).sources,
  ).toEqual([]);
});

test("source add and set refuse unknown kinds and non-plain names", async () => {
  const badKind = await run(
    "source",
    "add",
    "bad",
    "--kind",
    "nope",
    "--spacedock",
    "demo",
  );
  expect(badKind.code).toBe(1);
  expect(badKind.err.join("\n")).toContain("--kind");

  for (const badName of ["../x", "a b", "..", "/abs", "a/b"]) {
    const r = await run("source", "add", badName, "--spacedock", "demo");
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("invalid source name");
  }

  expect(
    json(await run("source", "ls", "--json", "--spacedock", "demo")).sources,
  ).toEqual([]);

  await run("source", "add", "good", "--spacedock", "demo");
  const badSet = await run(
    "source",
    "set",
    "good",
    "--kind",
    "nope",
    "--spacedock",
    "demo",
  );
  expect(badSet.code).toBe(1);
  expect(badSet.err.join("\n")).toContain("--kind");
  await run("source", "rm", "good", "--spacedock", "demo");
});
