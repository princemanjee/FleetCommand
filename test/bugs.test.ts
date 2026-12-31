// P8.SS1.SH1.T71: `fleetctl bug add|list|show`. A reported bug is recorded beside the plan and, at once,
// gets an Intake in a Space Station of its own under the project's standing Bugs Planet (made on first use, D32); the
// bug's state follows the Tasks of that Space Station and the bug closes when its fix Tasks are done. Everything runs in temporary repositories.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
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
import {
  addBug,
  type BugRecord,
  bugsPath,
  newestFirst,
  readBugs,
  stateOf,
  viewOf,
} from "../src/bugs.ts";
import { runBugCommand } from "../src/bugs-cli.ts";
import { commission } from "../src/commission.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import {
  type Plan,
  planPath,
  readPlan,
  serializePlan,
  setItem,
} from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-t71-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function makeRepo(name: string): string {
  const repo = join(base, name);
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
    "i",
  );
  commission(repo);
  return repo;
}
const alpha = makeRepo("alpha");
const beta = makeRepo("beta");
const roots = () => [
  { name: "alpha", path: alpha },
  { name: "beta", path: beta },
];

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runBugCommand(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    here: "windows",
    roots,
  });
  return { code, out, err, json: () => JSON.parse(out.join("\n")) };
}

test("bug add records the bug and makes its Intake under a new Bugs Planet, linked", async () => {
  const r = await run(
    "add",
    "--project",
    "alpha",
    "--title",
    "Save does nothing",
    "--happens",
    "Clicking Save leaves the file unsaved.",
    "--should",
    "The file is saved.",
    "--steps",
    "1. Open a file\n2. Click Save",
    "--severity",
    "high",
    "--screenshot",
    "C:/shots/save.png",
    "--json",
  );
  expect(r.err).toEqual([]);
  expect(r.code).toBe(0);
  const b = r.json();
  expect(b).toMatchObject({
    id: "B1",
    project: "alpha",
    state: "open",
    task_status: "todo",
    machine: "windows",
  });
  const plan = readPlan(alpha);
  const ship = plan?.items.find((i) => i.id === b.ship);
  expect(ship).toMatchObject({
    level: "sprint",
    title: "Intake",
    parent: b.station,
  });
  const planet = plan?.items.find((i) => i.level === "epic");
  expect(planet?.title).toBe("Bugs");
  const task = plan?.items.find((i) => i.id === b.task);
  expect(task).toMatchObject({
    level: "task",
    parent: b.ship,
    status: "todo",
    priority: "high",
    title: "Grill, spec and tickets: Fix bug B1: Save does nothing",
  });
  // The bug's words are the Task's description.
  for (const words of [
    "Clicking Save leaves the file unsaved.",
    "The file is saved.",
    "1. Open a file\n2. Click Save",
    "Screenshot: C:/shots/save.png",
  ])
    expect(task?.desc).toContain(words);
  expect(readBugs(alpha)[0]?.task).toBe(b.task);
});

test("a second bug gets its own Space Station under the same Bugs Planet", async () => {
  const before = readPlan(alpha)?.items.filter((i) => i.title === "Bugs");
  const r = await run(
    "add",
    "--project",
    "alpha",
    "--title",
    "Crash on start",
    "--happens",
    "It crashes.",
    "--should",
    "It starts.",
    "--severity",
    "critical",
    "--json",
  );
  const b = r.json();
  expect(b.id).toBe("B2");
  const after = readPlan(alpha)?.items.filter((i) => i.title === "Bugs");
  expect(after?.length).toBe(1);
  expect(after).toEqual(before);
  expect(readPlan(alpha)?.items.find((i) => i.id === b.task)?.priority).toBe(
    "urgent",
  );
});

test("a bug in a project with no plan yet makes one", async () => {
  await run(
    "add",
    "--project",
    "beta",
    "--title",
    "Typo",
    "--happens",
    "Teh",
    "--should",
    "The",
  );
  const plan = readPlan(beta);
  expect(plan?.items.map((i) => i.id)).toEqual([
    "P1",
    "P1.SS1",
    "P1.SS1.SH1",
    "P1.SS1.SH1.T1",
  ]);
});

test("bug list is newest first, filters by project and state, and shows the Task's live status", async () => {
  const all = (await run("list", "--json")).json();
  expect(all.machine).toBe("windows");
  expect(
    all.bugs.map(
      (b: { id: string; project: string }) => `${b.project}:${b.id}`,
    ),
  ).toEqual(["beta:B1", "alpha:B2", "alpha:B1"]);
  const onlyAlpha = (await run("list", "--project", "alpha", "--json")).json();
  expect(
    onlyAlpha.bugs.map((b: { id: string; project: string }) => b.id),
  ).toEqual(["B2", "B1"]);

  const b1 = readBugs(alpha).find((b) => b.id === "B1");
  await setItem(alpha, b1?.task as string, { status: "doing" });
  const fixing = (await run("list", "--state", "fixing", "--json")).json();
  expect(fixing.bugs.map((b: { id: string; project: string }) => b.id)).toEqual(
    ["B1"],
  );
  expect(fixing.bugs[0].task_status).toBe("doing");
  const text = await run("list");
  expect(text.out[2]).toContain("B1  fixing  high  alpha");
});

test("a bug closes when its fix Tasks are done, not when its Intake is", async () => {
  const b1 = readBugs(alpha).find((b) => b.id === "B1");
  const state = async () =>
    (await run("show", "B1", "--project", "alpha", "--json")).json();
  const finish = (id: string, completed: string) => {
    // A task is done once accepted (task accept); the store's own write stands in here.
    const plan = readPlan(alpha);
    if (plan === undefined) throw new Error("no plan");
    writeFileSync(
      planPath(alpha),
      serializePlan({
        ...plan,
        items: plan.items.map((i) =>
          i.id === id ? { ...i, status: "done" as const, completed } : i,
        ),
      }),
    );
  };
  const intake = b1?.task as string;
  finish(intake, "2026-11-28T11:00:00.000Z");
  expect(await state()).toMatchObject({ state: "fixing", closed: null });
  const file = join(base, "tickets.json");
  const ticket = {
    desc: "d",
    files: "src/a.ts",
    try: ["by eye in the window: look"],
  };
  writeFileSync(
    file,
    JSON.stringify({
      stations: [
        {
          title: "Fix",
          ships: [
            {
              title: "Fix",
              tickets: [
                { title: "Save", ...ticket },
                { title: "Say so", ...ticket },
              ],
            },
          ],
        },
      ],
    }),
  );
  const added = await runPlanCommand(
    "plan",
    ["tickets", intake, "--file", file],
    { out: () => {}, err: () => {}, cwd: alpha },
  );
  expect(added).toBe(0);
  const [one, two] = (readPlan(alpha)?.items ?? []).filter((i) =>
    ["Save", "Say so"].includes(i.title),
  );
  // They wait for the owner's go: the bug is open, and shows the Task that comes next.
  expect(await state()).toMatchObject({ state: "open", task: one?.id });
  finish(one?.id as string, "2026-11-28T11:30:00.000Z");
  expect(await state()).toMatchObject({ state: "fixing", task: two?.id });
  finish(two?.id as string, "2026-11-28T12:00:00.000Z");
  const shown = (
    await run("show", "B1", "--project", "alpha", "--json")
  ).json();
  expect(shown).toMatchObject({
    state: "closed",
    closed: "2026-11-28T12:00:00.000Z",
  });
  const closed = (await run("list", "--state", "closed", "--json")).json();
  expect(closed.bugs.map((b: { id: string; project: string }) => b.id)).toEqual(
    ["B1"],
  );
  const text = await run("show", "B1", "--project", "alpha");
  expect(text.out).toContain("state: closed (closed 2026-11-28T12:00:00.000Z)");
});

test("a bug with nothing to build closes with its Intake; one from before asks had an Intake follows its own Task", async () => {
  const at = "2026-11-28T12:00:00.000Z";
  const plan = readPlan(beta);
  const bug = readBugs(beta)[0] as BugRecord;
  const items = (nothing: boolean) =>
    (plan?.items ?? []).map((i) =>
      i.id === bug.task
        ? {
            ...i,
            status: "done" as const,
            completed: at,
            detail: {
              ...i.detail,
              ...(nothing ? { ask_nothing_to_build: "it is right" } : {}),
            },
          }
        : i,
    );
  const seen = (b: BugRecord, nothing: boolean) =>
    viewOf(b, { ...(plan as Plan), items: items(nothing) });
  expect(seen(bug, true)).toMatchObject({ state: "closed", closed: at });
  expect(seen(bug, false)).toMatchObject({ state: "fixing", closed: null });
  const { station: _, ...old } = bug;
  expect(seen(old, false)).toMatchObject({ state: "closed", closed: at });
});

test("bug show asks for --project when two projects have the same id", async () => {
  const r = await run("show", "B1");
  expect(r.code).toBe(1);
  expect(r.err[0]).toContain("name one with --project");
});

test("bad input is refused with a line that says what is needed", async () => {
  expect((await run("add", "--title", "x")).err[0]).toContain("--project");
  expect(
    (await run("add", "--project", "alpha", "--title", "x", "--happens", "y"))
      .err[0],
  ).toContain("--should");
  expect(
    (
      await run(
        "add",
        "--project",
        "nope",
        "--title",
        "x",
        "--happens",
        "y",
        "--should",
        "z",
      )
    ).err[0],
  ).toContain("no project nope");
  expect(
    (
      await run(
        "add",
        "--project",
        "alpha",
        "--title",
        "x",
        "--happens",
        "y",
        "--should",
        "z",
        "--severity",
        "meh",
      )
    ).err[0],
  ).toContain("--severity must be one of");
  expect((await run("list", "--state", "gone")).code).toBe(1);
  expect((await run("frob")).code).toBe(2);
  await expect(
    addBug({
      root: alpha,
      project: "alpha",
      title: " ",
      happens: "a",
      should: "b",
    }),
  ).rejects.toThrow("--title");
});

test("state follows the Task status", () => {
  expect(stateOf("backlog")).toBe("open");
  expect(stateOf("todo")).toBe("open");
  expect(stateOf("blocked")).toBe("open");
  expect(stateOf("doing")).toBe("fixing");
  expect(stateOf("review")).toBe("fixing");
  expect(stateOf("done")).toBe("closed");
  expect(stateOf("missing")).toBe("open");
  expect(bugsPath(alpha).replace(/\\/g, "/")).toMatch(
    /\.fleet\/ledger\/bugs\.json$/,
  );
});

test("bugs made in the same millisecond, in two projects, list in the order they were made (G11)", async () => {
  const gamma = makeRepo("gamma");
  const delta = makeRepo("delta");
  const sameMs = () => new Date("2026-12-01T10:00:00.000Z");
  const add = (root: string, project: string) =>
    addBug({ root, project, title: "t", happens: "h", should: "s" }, sameMs);
  const g1 = await add(gamma, "gamma");
  const d1 = await add(delta, "delta");
  const g2 = await add(gamma, "gamma");
  expect(new Set([g1.created, d1.created, g2.created]).size).toBe(1);
  expect((d1.order ?? 0) > (g1.order ?? 0)).toBe(true);
  expect((g2.order ?? 0) > (d1.order ?? 0)).toBe(true);
  const listed = [g1, g2, d1].sort(newestFirst);
  expect(listed.map((b) => `${b.project}:${b.id}`)).toEqual([
    "gamma:B2",
    "delta:B1",
    "gamma:B1",
  ]);
  expect(readBugs(delta)[0]?.order).toBe(d1.order);
});

test("records without an order sort by created time, then by number", () => {
  const rec = (id: string, created: string, order?: number): BugRecord => ({
    id,
    project: "p",
    title: "",
    happens: "",
    should: "",
    steps: "",
    severity: "normal",
    screenshot: "",
    task: "",
    ship: "",
    created,
    ...(order === undefined ? {} : { order }),
  });
  const at = "2026-12-01T10:00:00.000Z";
  const later = "2026-12-01T10:00:00.001Z";
  const list = [
    rec("B1", at),
    rec("B2", at),
    rec("B3", later),
    rec("B4", at, Date.parse(at) + 0.5),
  ].sort(newestFirst);
  expect(list.map((b) => b.id)).toEqual(["B3", "B4", "B2", "B1"]);
});
