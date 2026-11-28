// Ticket 03 (REA): a plan task gains an optional kind. `fleetctl task add --kind rea` makes a
// REA task (an Assimilation) that carries the program, the feature and the machine; with no
// project it goes into the standing "REA" project, made and commissioned on first use.
// Tasks with no kind are unchanged. Everything runs in a scratch fleet home.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { listSpacedocks } from "../src/fleet-home.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  type PlanItem,
  readPlan,
  requirePlan,
  validatePlan,
} from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-rea03-")));
const fleetHome = join(base, "home");
process.env.FLEET_HOME = fleetHome;
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
function registeredRepo(): string {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(
    repo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@x.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  commission(repo);
  return repo;
}

async function task(args: string[], cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runPlanCommand("task", args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
  });
  return { code, out, err };
}

const REA = [
  "--kind",
  "rea",
  "--program",
  "/Applications/Notes.app",
  "--feature",
  "how search works",
  "--machine",
  "macstudios-mac-studio",
];

// `<fleet home>/REA` since P8.SS1.SH1.T29 (no `projects` folder is made).
const reaProject = () => join(fleetHome, "REA");

test("task add --kind rea in a project stores kind, program, feature and machine; list and --json show them", async () => {
  const repo = registeredRepo();
  const r = await task(
    ["add", ...REA, "--root", repo, "--title", "Notes search"],
    repo,
  );
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  const t = requirePlan(repo).items.find((i) => i.level === "task") as PlanItem;
  expect(t.kind).toBe("rea");
  expect(t.program).toBe("/Applications/Notes.app");
  expect(t.feature).toBe("how search works");
  expect(t.machine).toBe("macstudios-mac-studio");
  expect(validatePlan(requirePlan(repo))).toEqual([]);

  // --root names the project; the cwd is somewhere else.
  const list = await task(["list"], repo);
  expect(list.out.join("\n")).toContain("Notes search [REA]");
  const json = await task(["list", "--json"], repo);
  const rows = JSON.parse(json.out.join("\n")) as PlanItem[];
  expect(rows[0]).toMatchObject({
    kind: "rea",
    program: "/Applications/Notes.app",
    feature: "how search works",
    machine: "macstudios-mac-studio",
  });
  const show = await task(["show", t.id], repo);
  expect(show.out.join("\n")).toContain("kind: rea");
  expect(show.out.join("\n")).toContain("program: /Applications/Notes.app");
});

test("with no project the REA task lands in the standing REA project, made once and reused", async () => {
  const elsewhere = join(base, "nowhere");
  mkdirSync(elsewhere);
  expect(existsSync(reaProject())).toBe(false);
  const a = await task(["add", ...REA, "--title", "first"], elsewhere);
  expect(a.err).toEqual([]);
  expect(a.code).toBe(0);
  expect(existsSync(join(reaProject(), ".fleet"))).toBe(true);
  expect(listSpacedocks().some((s) => s.name === "REA")).toBe(true);
  const b = await task(["add", ...REA, "--title", "second"], elsewhere);
  expect(b.code).toBe(0);
  const tasks = requirePlan(reaProject()).items.filter(
    (i) => i.level === "task",
  );
  expect(tasks.map((t) => t.title)).toEqual(["first", "second"]);
  expect(listSpacedocks().filter((s) => s.name === "REA").length).toBe(1);
  // Not made as a side effect of the ordinary repo.
  expect(readFileSync(join(reaProject(), ".git", "HEAD"), "utf8")).toContain(
    "ref:",
  );
});

test("a REA task needs the program and the feature, and nothing else takes them", async () => {
  const repo = registeredRepo();
  const noProgram = await task(
    ["add", "--kind", "rea", "--feature", "x", "--title", "t"],
    repo,
  );
  expect(noProgram.code).toBe(1);
  expect(noProgram.err.join(" ")).toContain("--program");
  const noFeature = await task(
    ["add", "--kind", "rea", "--program", "p", "--title", "t"],
    repo,
  );
  expect(noFeature.code).toBe(1);
  expect(noFeature.err.join(" ")).toContain("--feature");
  const stray = await task(["add", "--program", "p", "--title", "t"], repo);
  expect(stray.code).toBe(1);
  expect(stray.err.join(" ")).toContain("--kind rea");
  const badKind = await task(["add", "--kind", "bogus", "--title", "t"], repo);
  expect(badKind.code).toBe(1);
  expect(readPlan(repo)).toBeUndefined();
});

test("tasks with no kind are unchanged: no kind keys, no [REA] mark", async () => {
  const repo = registeredRepo();
  const r = await task(["add", "--title", "plain"], repo);
  expect(r.code).toBe(0);
  const t = requirePlan(repo).items.find((i) => i.level === "task") as PlanItem;
  expect(Object.keys(t)).not.toContain("kind");
  expect(Object.keys(t)).not.toContain("program");
  expect((await task(["list"], repo)).out.join("\n")).not.toContain("[REA]");
  expect(validatePlan(requirePlan(repo))).toEqual([]);
});

test("a plan with a bad kind fails validation; kind is task-only", () => {
  const plan = {
    title: "t",
    project: "p",
    labels: { epic: "E", feature: "F", sprint: "S", task: "T", item: "I" },
    items: [
      {
        id: "P1",
        level: "epic",
        parent: null,
        title: "e",
        status: "backlog",
        desc: "",
        kind: "rea",
      },
    ],
  };
  expect(validatePlan(plan).join("\n")).toContain("only a task has this key");
});

test("the title can be plain words after the options (the try-it command)", async () => {
  const elsewhere = join(base, "words");
  mkdirSync(elsewhere);
  const r = await task(["add", ...REA, "Notes search"], elsewhere);
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  const list = await task(["list", "--root", reaProject()], elsewhere);
  expect(list.out.join("\n")).toContain("Notes search [REA]");
});
