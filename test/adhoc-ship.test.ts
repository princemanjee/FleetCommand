// Ticket 12 (review fixes d33728a, D20): an agent started from FleetView without a Task gets one in the
// Spacedock's standing Ad hoc Ship (Planet "Ad hoc" > Space Station "Ad hoc" > Ship "Ad hoc"), made on
// first use and reused after. `fleetctl task add --adhoc` adds it: the title is the message's first line
// and the description the whole message. Everything runs in temporary repositories.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { readPlan, requirePlan } from "../src/plan-store.ts";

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

test("task add --adhoc makes the Ad hoc Ship and puts the Task in it", async () => {
  const repo = registeredRepo();
  const r = await task(["add", "--adhoc", "--desc", message], repo);
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  const plan = requirePlan(repo);
  const adhoc = plan.items.filter((i) => i.title === "Ad hoc");
  expect(adhoc.map((i) => i.level)).toEqual(["epic", "feature", "sprint"]);
  const [planet, station, ship] = adhoc;
  expect(planet?.parent).toBeNull();
  expect(station?.parent).toBe(planet?.id as string);
  expect(ship?.parent).toBe(station?.id as string);
  const t = plan.items.find((i) => i.level === "task");
  expect(t).toMatchObject({
    parent: ship?.id,
    title: "Make the header blue",
    desc: message,
    status: "todo",
  });
  expect(r.out).toEqual([`added ${t?.id}`]);
  // Made in the same plan write as the Task.
  for (const i of adhoc) expect(i.created).toBe(t?.created as string);
});

test("a second --adhoc Task reuses the Ad hoc Ship", async () => {
  const repo = registeredRepo();
  await task(["add", "--adhoc", "--desc", "First"], repo);
  const before = requirePlan(repo).items.filter((i) => i.title === "Ad hoc");
  await task(["add", "--adhoc", "--desc", "Second\nmore"], repo);
  const plan = requirePlan(repo);
  expect(plan.items.filter((i) => i.title === "Ad hoc")).toEqual(before);
  const tasks = plan.items.filter((i) => i.level === "task");
  expect(tasks.map((t) => t.title)).toEqual(["First", "Second"]);
  expect(new Set(tasks.map((t) => t.parent)).size).toBe(1);
});

test("the Ad hoc Ship sits beside a plan that already has work", async () => {
  const repo = registeredRepo();
  await task(["add", "--title", "Existing work"], repo);
  const existing = requirePlan(repo).items.length;
  const r = await task(
    ["add", "--adhoc", "--title", "Own title", "--desc", "  \nFix it\nnow"],
    repo,
  );
  expect(r.code).toBe(0);
  const plan = readPlan(repo);
  expect(plan?.items.length).toBe(existing + 4);
  const t = plan?.items.at(-1);
  expect(t?.title).toBe("Own title");
  expect(t?.desc).toBe("  \nFix it\nnow");
  // With no --title, the first line with words in it is the title.
  await task(["add", "--adhoc", "--desc", "  \nFix it\nnow"], repo);
  expect(readPlan(repo)?.items.at(-1)?.title).toBe("Fix it");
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
