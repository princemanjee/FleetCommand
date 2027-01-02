// The window check judges "Move up", "Move down" and "To top" by the order of the plan (task P32.SS1.SH2.T55). It
// judged them by any change of the view, and was red on a move that was made: two moves inside one minute leave the
// same "Place saved at 22:44", and the moved line may be folded away.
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
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  type Level,
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
} from "../src/plan-store.ts";
import type { Capture } from "../src/window-check.ts";
import {
  type ButtonRule,
  judgePress,
  RULES,
} from "../src/window-check-buttons.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-checkmoves-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const LINE = "P1.SS2.SH1.T1";

// What the real window drew before and after the red "Move up" (a recorded run of the check), cut to the panel: the two
// were the same in every word and control. Of the control's names only those that matter here are kept.
const RECORDED: Capture = {
  second: 0,
  picture: "",
  cut: [],
  parts: [
    {
      part: "view project/plan",
      drawing: false,
      words: [
        `Mission ${LINE}`,
        "Deploy to staging on every merge",
        "Edit",
        "Move up",
        "Move down",
        "To top",
        "Place saved at 22:44.",
      ],
      controls: [
        `mp-pe-plan-panel-prio-${LINE}`,
        "mp-pe-plan-up",
        "mp-pe-plan-down",
        "mp-pe-plan-top",
      ].map((name) => ({ kind: "press", name })),
    },
  ],
};

function item(id: string, level: Level, status = "todo"): PlanItem {
  const dot = id.lastIndexOf(".");
  return {
    id,
    level,
    parent: dot < 0 ? null : id.slice(0, dot),
    title: `The ${id}`,
    status: status as PlanItem["status"],
    desc: "",
    created: "2026-12-01T00:00:00.000Z",
    ...(level === "task"
      ? { ref: 1, after: [], priority: "normal" as const }
      : {}),
  };
}

let n = 0;
/** A commissioned throwaway project with one Ship of three Tasks, T1 first. */
function project(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  spawnSync("git", ["init", "-q", "-b", "main", dir]);
  commission(dir, { fleetHome: join(base, "fleet-home") });
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  const plan: Plan = {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Mission",
      item: "Target",
    },
    items: [
      item("P1", "epic"),
      item("P1.SS2", "feature"),
      item("P1.SS2.SH1", "sprint"),
      item(LINE, "task"),
      item("P1.SS2.SH1.T2", "task"),
      item("P1.SS2.SH1.T3", "task"),
    ],
  };
  writeFileSync(planPath(dir), `${JSON.stringify(plan, null, 1)}\n`);
  return dir;
}

/** `fleetctl plan move`, as the page's buttons run it. */
async function move(root: string, ...args: string[]): Promise<void> {
  const err: string[] = [];
  const code = await main(
    ["plan", "move", "--root", root, ...args],
    () => {},
    (l) => err.push(l),
  );
  expect(err).toEqual([]);
  expect(code).toBe(0);
}
const items = (root: string) => readPlan(root)?.items ?? [];

const rule = (page: string, name: string): ButtonRule => {
  const r = RULES.find((x) => x.page === page && x.name === name);
  if (r === undefined) throw new Error(`no rule ${page}: ${name}`);
  return r;
};
const judge = (r: ButtonRule, before: PlanItem[], after: PlanItem[]) =>
  judgePress(r, RECORDED, RECORDED, [], undefined, r.name, {
    before: [before],
    after: [after],
  });

describe("a move of a line of the plan", () => {
  test("two moves in one minute are green, though the view reads the same", async () => {
    const root = project();
    const start = items(root);
    await move(root, LINE, "--below", "P1.SS2.SH1.T2");
    const moved = items(root);
    await move(root, LINE, "--above", "P1.SS2.SH1.T2");
    expect(
      judge(rule("project-plan", "mp-pe-plan-down"), start, moved),
    ).toEqual([]);
    expect(
      judge(rule("project-plan", "mp-pe-plan-up"), moved, items(root)),
    ).toEqual([]);
  });

  test("a move that changes no order is red", () => {
    const same = items(project());
    for (const way of ["up", "down", "top"])
      expect(
        judge(rule("project-plan", `mp-pe-plan-${way}`), same, same),
      ).toEqual([`the order of the plan did not change for ${LINE}`]);
  });

  test("a move the wrong way is red", async () => {
    const root = project();
    const start = items(root);
    await move(root, LINE, "--bottom");
    expect(
      judge(rule("project-plan", "mp-pe-plan-up"), start, items(root)),
    ).toEqual([`${LINE} went from place 1 to place 3, which is not "up"`]);
  });

  test("one step on the page that passes several lines of the file is green", async () => {
    const root = project();
    const start = items(root);
    await move(root, LINE, "--below", "P1.SS2.SH1.T3");
    expect(
      judge(rule("project-plan", "mp-pe-plan-down"), start, items(root)),
    ).toEqual([]);
  });

  test('"To top" is green only when the line is the first', async () => {
    const root = project();
    await move(root, LINE, "--bottom");
    const last = items(root);
    await move(root, LINE, "--above", "P1.SS2.SH1.T3");
    const middle = items(root);
    await move(root, LINE, "--top");
    const top = rule("project-plan", "mp-pe-plan-top");
    expect(judge(top, last, items(root))).toEqual([]);
    expect(judge(top, last, middle)).toHaveLength(1);
  });

  test("the menu's moves are judged the same, by the line it was opened on", async () => {
    const root = project();
    const start = items(root);
    await move(root, LINE, "--below", "P1.SS2.SH1.T2");
    const down = rule("project-plan", "mp-pe-plan-ctx-move-down");
    expect(judge(down, start, items(root))).toEqual([]);
    expect(judge(down, start, start)).toHaveLength(1);
  });

  test("the line moves in whichever of the made-up plans was changed", async () => {
    const shop = project();
    const docs = project();
    const start = items(docs);
    await move(docs, LINE, "--below", "P1.SS2.SH1.T2");
    const r = rule("project-plan", "mp-pe-plan-down");
    expect(
      judgePress(r, RECORDED, RECORDED, [], undefined, r.name, {
        before: [items(shop), start],
        after: [items(shop), items(docs)],
      }),
    ).toEqual([]);
  });

  test("every move button of every plan page is judged by the order", () => {
    const moves = RULES.filter((r) =>
      /-(ctx-move-)?(up|down|top)$/.test(r.name),
    )
      .filter((r) => r.name.startsWith("mp-pe-"))
      .map((r) => [r.page, r.name, r.after]);
    expect(moves.length).toBeGreaterThanOrEqual(21);
    for (const [page, name, after] of moves)
      expect([page, name, after]).toEqual([
        page,
        name,
        { moves: String(name).split("-").at(-1) as "up" | "down" | "top" },
      ]);
  });
});
