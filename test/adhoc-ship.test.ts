// Ticket 12 (review fixes d33728a, D20): an older FleetView runs `fleetctl task add --adhoc` for an agent started
// without a Task. Since task P29.SS1.SH1.T1 (D32) it is an ask like any other: a Space Station under the standing Ad hoc
// Planet with an Intake Task, never a bare build Task. Everything runs in temporary repositories.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { requirePlan } from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-adhoc-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

let n = 0;
function registeredRepo(): string {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  const git = (...a: string[]) =>
    spawnSync("git", a, { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git(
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

const message =
  "Make the header blue\n\nUse the brand colour, and keep the logo white.";

test("task add --adhoc makes an Intake Task under the Ad hoc Planet, and prints its id last", async () => {
  const repo = registeredRepo();
  const r = await task(
    ["add", "--adhoc", "--desc", message, "--assignee", "ann"],
    repo,
  );
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  const items = requirePlan(repo).items;
  expect(items.map((i) => [i.level, i.title])).toEqual([
    ["epic", "Ad hoc"],
    ["feature", "Make the header blue"],
    ["sprint", "Intake"],
    ["task", "Grill, spec and tickets: Make the header blue"],
  ]);
  const t = items.at(-1);
  expect(t).toMatchObject({ status: "todo", assignee: "ann" });
  expect(t?.detail?.ask).toBe(message);
  expect(r.out).toEqual([`added ${t?.id}`]);
});

test("a second --adhoc shares the Ad hoc Planet, beside a plan that already has work", async () => {
  const repo = registeredRepo();
  await task(["add", "--title", "Existing work"], repo);
  await task(["add", "--adhoc", "--desc", "First"], repo);
  await task(
    ["add", "--adhoc", "--title", "Own title", "--desc", "  \nFix it\nnow"],
    repo,
  );
  const items = requirePlan(repo).items;
  const planet = items.filter((i) => i.title === "Ad hoc");
  expect(planet.map((i) => i.level)).toEqual(["epic"]);
  expect(
    items.filter((i) => i.parent === planet[0]?.id).map((i) => i.title),
  ).toEqual(["First", "Own title"]);
  expect(items.at(-1)?.detail?.ask).toBe("  \nFix it\nnow");
});

test("--adhoc refuses --parent and an empty message", async () => {
  const repo = registeredRepo();
  const both = await task(
    ["add", "--adhoc", "--parent", "P1.SS1.SH1", "--desc", "x"],
    repo,
  );
  expect(both.code).toBe(1);
  expect(both.err.join("\n")).toContain("--adhoc");
  const empty = await task(["add", "--adhoc", "--desc", "  \n "], repo);
  expect(empty.code).toBe(1);
});
