// `fleetctl retro project <name>` (spec part 4.6): the facts of a project's retrospective, with no
// model. Throwaway fleet home and repository.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { writeSpacedockRegistry } from "../src/fleet-home.ts";
import { appendEvent } from "../src/ledger.ts";
import { acceptItem, updatePlan } from "../src/plan-store.ts";

let before: string | undefined;
let base: string;
let home: string;
let project: string;

function git(...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { cwd: project, encoding: "utf8" },
  );
  expect(r.stderr === "" || r.status === 0).toBe(true);
  expect(r.status).toBe(0);
  return r.stdout.trim();
}

async function fleetctl(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n"), lines: out };
}

const add = async (...args: string[]) =>
  expect((await fleetctl("plan", "add", "--root", project, ...args)).err).toBe(
    "",
  );

const mission = (id: string, title: string, status: string) =>
  add(
    ...["--level", "task", "--id", id, "--title", title],
    ...["--status", status, "--parent", "P1.SS1.SH1"],
  );

/** A Mission the owner accepted, then set done. */
async function doneMission(id: string, title: string) {
  await mission(id, title, "review");
  await acceptItem(project, id, "good");
  expect(
    (await fleetctl("plan", "set", id, "--root", project, "--status", "done"))
      .err,
  ).toBe("");
}

/** A Mission's branch with one commit that writes `file`; returns the commit. */
function branch(id: string, file: string, text: string): string {
  git("switch", "-q", "-c", `fleet/cmd/${id}`);
  writeFileSync(join(project, file), text);
  git("add", file);
  git("commit", "-q", "-m", `work of ${id}`);
  const commit = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  return commit;
}

const merge = (id: string) =>
  git("merge", "-q", "--no-ff", "-m", `merge ${id}`, `fleet/cmd/${id}`);

const detail = (id: string, values: Record<string, string | number>) =>
  updatePlan(project, {}, (plan) => {
    const item = plan?.items.find((i) => i.id === id);
    if (item) item.detail = { ...item.detail, ...values };
    return { plan, result: undefined };
  });

const STOPPED = "P1.SS1.SH1.T1";
const CONFLICT = "P1.SS1.SH1.T2";
const LANDED = "P1.SS1.SH1.T3";

beforeEach(async () => {
  before = process.env.FLEET_HOME;
  base = realpathSync(mkdtempSync(join(tmpdir(), "retro-project-")));
  home = join(base, "home");
  project = join(base, "demo");
  mkdirSync(project);
  process.env.FLEET_HOME = home;

  git("init", "-q", "-b", "main");
  writeFileSync(join(project, "a.txt"), "a\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "first");
  commission(project, { fleetHome: home });
  writeSpacedockRegistry(home, [{ name: "demo", path: project }]);
  expect((await fleetctl("plan", "init", "--root", project)).err).toBe("");
  await add("--level", "epic", "--id", "P1", "--title", "Accounts");
  await add(
    ...["--level", "feature", "--id", "P1.SS1", "--title", "Sign-in"],
    ...["--parent", "P1"],
  );
  await add(
    ...["--level", "sprint", "--id", "P1.SS1.SH1", "--title", "First"],
    ...["--parent", "P1.SS1"],
  );
});

afterEach(() => {
  if (before === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = before;
  rmSync(base, { recursive: true, force: true });
});

/** One Mission stopped in progress, one finished branch that conflicts, one finished and on main. */
async function leftOver() {
  await mission(STOPPED, "The login page", "doing");
  await mission(CONFLICT, "The search box", "review");
  await doneMission(LANDED, "The footer");
  const stopped = branch(STOPPED, "login.txt", "half");
  const conflict = branch(CONFLICT, "a.txt", "theirs\n");
  branch(LANDED, "footer.txt", "footer");
  merge(LANDED);
  writeFileSync(join(project, "a.txt"), "ours\n");
  git("commit", "-q", "-am", "main moves on");
  return { stopped, conflict };
}

describe("retro project", () => {
  test("the Mission stopped in progress and the branch that conflicts are at the top, each with its branch and commit", async () => {
    const { stopped, conflict } = await leftOver();

    const r = await fleetctl("retro", "project", "demo");

    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.lines.slice(0, 7)).toEqual([
      "Retrospective of demo",
      "Left unfinished: 1",
      `  ${STOPPED}  The login page`,
      `    fleet/cmd/${STOPPED}  ${stopped.slice(0, 8)}  work of ${STOPPED}`,
      "Finished but not on main: 1",
      `  ${CONFLICT}  The search box`,
      `    fleet/cmd/${CONFLICT}  ${conflict.slice(0, 8)}  work of ${CONFLICT}`,
    ]);
    expect(r.lines[7]).toBe("    conflicts with main in a.txt");
    expect(r.out).not.toContain("All finished work is on main.");
  });

  test("the reason is the landing's own words when the landing queue stopped on the branch", async () => {
    await leftOver();
    mkdirSync(join(project, ".fleet", "land"), { recursive: true });
    writeFileSync(
      join(project, ".fleet", "land", "queue.json"),
      JSON.stringify({
        schema_version: 1,
        entries: [
          {
            task: CONFLICT,
            accepted_at: "2027-01-01T00:00:00Z",
            state: "stuck",
            steps: [],
            reason: "the check failed at lint",
            catchups: 0,
            warnings: [],
          },
        ],
      }),
    );

    const r = await fleetctl("retro", "project", "demo");

    expect(r.out).toContain("    the check failed at lint");
  });

  test("with nothing left and nothing unmerged it says all finished work is on main", async () => {
    await doneMission(LANDED, "The footer");
    branch(LANDED, "footer.txt", "footer");
    merge(LANDED);

    const r = await fleetctl("retro", "project", "demo");

    expect(r.code).toBe(0);
    expect(r.lines[1]).toBe("All finished work is on main.");
    expect(r.out).not.toContain("Left unfinished");
    expect(r.out).not.toContain("not on main:");
    // The de-register run keeps the last line as the step's result.
    expect(r.lines.at(-1)).toBe(
      "demo: 1 Mission finished, 0 left unfinished, 0 finished but not on main",
    );
  });

  test("finished work is listed by Planet with its cost in tokens and the recorded retros", async () => {
    await leftOver();
    await detail(LANDED, {
      tokens: 1200,
      retro: JSON.stringify({
        state: "written",
        at: "2027-01-01T00:00:00Z",
        wrong: ["The first test run failed."],
        fixes: [{ tag: "lesson", text: "Run the tests first." }],
      }),
    });
    await detail("P1", {
      retro: JSON.stringify({
        at: "2027-01-01T00:00:00Z",
        epic: true,
        retros: 2,
        mistakes: [
          { tag: "lesson", text: "Commit often.", items: [], count: 2 },
        ],
      }),
    });
    // The stopped Mission never reported done: its count is only in the ledger.
    await appendEvent(project, {
      kind: "usage.tokens",
      actor: "fleetctl",
      data: { task: STOPPED, input: 100, output: 34 },
    });

    const r = await fleetctl("retro", "project", "demo");

    expect(r.out).toContain(
      [
        "Finished work: 2 Missions",
        "  P1  Accounts  (1200 tokens)",
        `    ${CONFLICT}  The search box  (not counted, not on main)`,
        `    ${LANDED}  The footer  (1200 tokens)`,
        "Cost: 1334 tokens (1 Mission has no count)",
        "Mission retros: 1",
        `  ${LANDED}  went wrong: The first test run failed.`,
        `  ${LANDED}  fix (lesson): Run the tests first.`,
        "Planet retros: 1",
        "  P1  2x Commit often.",
      ].join("\n"),
    );
  });

  test("--json gives the same facts", async () => {
    const { stopped, conflict } = await leftOver();
    await detail(LANDED, { tokens: 1200 });

    const r = await fleetctl("retro", "project", "demo", "--json");

    expect(r.code).toBe(0);
    expect(r.lines).toHaveLength(1);
    expect(JSON.parse(r.out)).toEqual({
      project: "demo",
      path: expect.any(String),
      unfinished: [
        {
          mission: STOPPED,
          title: "The login page",
          status: "doing",
          branch: `fleet/cmd/${STOPPED}`,
          commit: stopped,
          subject: `work of ${STOPPED}`,
        },
      ],
      unmerged: [
        {
          mission: CONFLICT,
          title: "The search box",
          status: "review",
          branch: `fleet/cmd/${CONFLICT}`,
          commit: conflict,
          subject: `work of ${CONFLICT}`,
          reason: "conflicts with main in a.txt",
        },
      ],
      finished: [
        {
          planet: "P1",
          title: "Accounts",
          tokens: 1200,
          missions: [
            {
              mission: CONFLICT,
              title: "The search box",
              tokens: null,
              onMain: false,
            },
            {
              mission: LANDED,
              title: "The footer",
              tokens: 1200,
              onMain: true,
            },
          ],
        },
      ],
      tokens: { total: 1200, uncounted: 2 },
      retros: { missions: [], planets: [] },
    });
  });

  test("a name that is on no list is refused", async () => {
    const r = await fleetctl("retro", "project", "nope");

    expect(r.code).toBe(1);
    expect(r.err).toBe("fleetctl retro project: no project named nope");
  });
});
