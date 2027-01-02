// Task P30.SS2.SH1.T11 (lands with P30.SS2.SH3.T1): the counts the pages make from a plan, by their shared rules, held
// against what fleetctl itself says of the same made-up plan.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { type Plan, planPath } from "../src/plan-store.ts";
import "./herdr-mod-mock.ts";

setDefaultTimeout(60_000);
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript and fleetctl answers JSON
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
const counts = await load("counts.js");
const planmodel = await load("planmodel.js");
const projects = await load("projectsmodel.js");
const artifacts = await load("artifacts.js");

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-d1-")));
const home = join(base, "home");
const repo = join(base, "repo");
const was = process.env.FLEET_HOME;
afterAll(() => {
  if (was === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = was;
  rmSync(base, { recursive: true, force: true });
});

async function fleetctl(...args: string[]): Promise<string> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    [...args, "--root", repo],
    (l) => out.push(l),
    (l) => err.push(l),
  );
  if (code !== 0) throw new Error(`${args.join(" ")}: ${err.join("\n")}`);
  return out.join("\n");
}

const item = (
  id: string,
  level: string,
  parent: string | null,
  status: string,
  ref: number,
) => ({
  id,
  level,
  parent,
  title: `Item ${id}`,
  status,
  desc: "",
  ...(level === "task" ? { ref, after: [], priority: "normal" } : {}),
});
const SHIP = "P1.SS1.SH1";
const STATUSES = ["doing", "doing", "todo", "blocked", "done", "review"];

describe("the pages' counts and fleetctl's", () => {
  test("agree on a plan with open and answered decisions", async () => {
    mkdirSync(repo);
    spawnSync("git", ["init", "-q"], { cwd: repo });
    commission(repo, { fleetHome: home });
    process.env.FLEET_HOME = home;
    registerSpacedock({
      fleetHome: home,
      spacedock: { name: "repo", path: repo },
    });
    const plan = {
      title: "t",
      project: "p",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [
        item("P1", "epic", null, "doing", 1),
        item("P1.SS1", "feature", "P1", "doing", 2),
        item(SHIP, "sprint", "P1.SS1", "doing", 3),
        ...STATUSES.map((s, i) =>
          item(`${SHIP}.T${i + 1}`, "task", SHIP, s, i + 4),
        ),
      ],
    } as unknown as Plan;
    mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
    await Bun.write(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);
    for (const t of [`${SHIP}.T1`, `${SHIP}.T2`])
      await fleetctl(
        "hold",
        t,
        "--prompt",
        `Which store for ${t}?`,
        "--option",
        "sqlite",
        "--option",
        "files",
        "--reasons",
        "one file, no server",
      );
    await fleetctl(
      "hold",
      "answer",
      `${SHIP}.T2.D1`,
      "--option",
      "1",
      "--words",
      "that one",
    );

    const listed = JSON.parse(await fleetctl("plan", "list", "--json"));
    const items: Any[] = Array.isArray(listed) ? listed : listed.items;
    const held = JSON.parse(await fleetctl("hold", "list", "--json"));
    const holds: Any[] = Array.isArray(held) ? held : held.holds;
    // What fleetctl says: the plan's Tasks by their ids, and the decisions open.
    const tasks = items.filter((x) => /\.T\d+$/.test(x.id));
    const of = (s: string) => tasks.filter((x) => x.status === s).length;
    expect(tasks).toHaveLength(STATUSES.length);
    expect(holds).toHaveLength(1);

    // The Tasks page and the Dashboard.
    const tally = counts.taskTally(items.filter((x) => x.level === "task"));
    expect(tally).toMatchObject({
      open: tasks.length - of("done"),
      doing: of("doing"),
      blocked: of("blocked"),
      review: of("review"),
      done: of("done"),
    });
    const board = counts.boardColumnsOf(
      items.filter((x) => x.level === "task"),
      counts.TASK_COLS,
    ).cols;
    for (const s of ["todo", "doing", "review", "blocked", "done"])
      expect([s, board[s].length]).toEqual([s, of(s)]);
    // Plan, Epics and Artifacts.
    expect(items.filter(planmodel.isTaskItem)).toHaveLength(tasks.length);
    // Artifacts' own figures: the plan's file, and a Planet on the map.
    const entry = artifacts.spacedockPlanEntry(
      { name: "repo", path: repo, slug: "repo", fleet: "local" },
      items,
    );
    expect(entry.body.text).toContain(
      `${of("done")} of ${tasks.length} Missions done`,
    );
    expect(
      artifacts.mapSum(
        items.find((x) => x.id === "P1"),
        items.filter(planmodel.isCounted),
      ),
    ).toMatchObject({
      n: tasks.length,
      d: of("done"),
      a: of("doing") + of("review"),
      b: of("blocked"),
    });
    // Projects.
    const card = projects.projectSummary({ name: "repo", plan: items });
    expect(card.progress).toMatchObject({
      total: tasks.length,
      done: of("done"),
    });
    // Waiting on you: the decisions' part.
    expect(
      items.filter((x) => x.hold?.state === "open" && !counts.heldBelow(x)),
    ).toHaveLength(holds.length);
  });
});
