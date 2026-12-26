// A made-up fleet as large as the real one (task P30.SS1.SH1.T64), for proofs of the window: about 5,900 live values and
// some 9,000 ledger lines, the same at every run. Every name and text is invented; nothing is read from this machine.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DAY = 86_400_000;
const WORDS =
  "the window reads each page from its copy and says when that was so a slow machine still shows what it last knew while the store is asked again".split(
    " ",
  );
/** `n` made-up words, others for another `seed`. */
const words = (n: number, seed: number) =>
  Array.from({ length: n }, (_, i) => WORDS[(seed * 7 + i * 5) % WORDS.length])
    .join(" ")
    .replace(/^./, (c) => c.toUpperCase());
const iso = (at: number) => new Date(at).toISOString();
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

export interface MadeUpPlan {
  title: string;
  project: string;
  labels: string[];
  items: Record<string, unknown>[];
}

/** A plan of `tasks` Tasks (and what holds them), most of them done, as a project that ran for some weeks has. */
export function madeUpPlan(
  project: string,
  tasks: number,
  now = Date.now(),
): MadeUpPlan {
  const items: Record<string, unknown>[] = [];
  const perShip = 11;
  const ships = Math.ceil(tasks / perShip);
  for (let s = 0, n = 0; s < ships; s++) {
    const p = Math.floor(s / 5) + 1;
    const ss = Math.floor((s % 5) / 2) + 1;
    const sh = ((s % 5) % 2) + 1;
    const planet = `P${p}`;
    const station = `${planet}.SS${ss}`;
    const ship = `${station}.SH${sh}`;
    const made = iso(now - 40 * DAY + s * 3_600_000);
    const open = s >= ships - 4;
    const head = (id: string, level: string, parent: string | null) =>
      items.push({
        id,
        level,
        parent,
        title: words(5, s + id.length),
        status: open ? "doing" : "done",
        desc: "",
        created: made,
        ...(open ? {} : { completed: iso(now - 3 * DAY) }),
      });
    if (s % 5 === 0) head(planet, "epic", null);
    if (sh === 1) head(station, "feature", planet);
    head(ship, "sprint", station);
    for (let t = 1; t <= perShip && n < tasks; t++, n++) {
      const id = `${ship}.T${t}`;
      const status = !open
        ? "done"
        : (["doing", "review", "backlog", "blocked"][t % 4] as string);
      const at = now - DAY * 30 * (1 - n / tasks);
      items.push({
        id,
        level: "task",
        parent: ship,
        title: `${words(9, n)} (${n + 1})`,
        status,
        desc: words(60, n),
        detail: words(70, n + 3),
        ref: n + 1,
        after: t > 1 && t % 3 === 0 ? [`${ship}.T${t - 1}`] : [],
        priority: ["high", "normal", "urgent", "low"][n % 4],
        created: iso(at - DAY),
        ...(status === "backlog" ? {} : { started: iso(at - 3_600_000) }),
        ...(status === "done" ? { completed: iso(at) } : {}),
        ...(status === "blocked" ? { blocked_reason: words(8, n) } : {}),
        ...(n % 5 < 2
          ? {
              hold: {
                origin: id,
                prompt: `${words(24, n)}?`,
                options: [1, 2, 3].map((k) => ({
                  text: words(7, n + k),
                  reason: words(16, n + k),
                  ...(k === 1 ? { recommended: true } : {}),
                })),
                state: "answered",
                answer: { option: words(7, n + 1), at: iso(at), by: "ty" },
              },
            }
          : {}),
      });
      if (n % 2 === 0)
        items.push({
          id: `${id}.I1`,
          level: "item",
          parent: id,
          title: words(6, n + 9),
          status,
          desc: words(10, n + 2),
          created: iso(at - DAY),
          ...(status === "done" ? { completed: iso(at) } : {}),
        });
    }
  }
  return { title: `${project} build plan`, project, labels: [], items };
}

/** The ledger lines of that plan's work, oldest first: its agents sent out, their reports, the talk and their tokens. */
export function madeUpRecords(plan: MadeUpPlan, now = Date.now()) {
  const tasks = plan.items.filter((x) => x.level === "task");
  const out: Record<string, unknown>[] = [];
  let n = 0;
  const add = (at: number, kind: string, data: object, actor?: string) =>
    out.push({
      v: 1,
      id: uuid(++n),
      ts: iso(at),
      kind,
      ...(actor ? { actor } : {}),
      data,
    });
  // The last 360 Tasks had an agent each; as many lines fall on today as on the two weeks before.
  const agents = tasks.slice(-360);
  agents.forEach((task, i) => {
    const back = 14 * (1 - i / agents.length) ** 2;
    const at = now - back * DAY - 4 * 3_600_000;
    const id = String(task.id);
    const name = `cmd-${id}`;
    add(at, "ship.dispatch", {
      task: id,
      ship: String(task.parent),
      spacedock: plan.project,
      class: "claude-code",
      kind: "scout",
      terminal: `t${i}`,
      name,
      branch: `fleet/cmd/${id}`,
      space: plan.project,
      tab: id,
    });
    for (let k = 0; k < 4; k++)
      add(
        at + (k + 1) * 600_000,
        "ship.report",
        { state: k === 3 ? "done" : "working", line: words(45, i + k) },
        name,
      );
    for (let k = 0; k < 18; k++)
      add(at + (k + 1) * 130_000, "usage.tokens", {
        task: id,
        session: uuid(900_000 + i),
        class: "claude-code",
        model: "claude-opus-5-6",
        turn: k,
        input: 1200 + k,
        cached: 90_000 + k * 700,
        cacheWrite: 4000,
        output: 900,
        source: "made-up",
      });
    add(
      at + 700_000,
      "message.say",
      { from: "first-mate", to: name, text: words(40, i), task: id },
      "first-mate",
    );
    // All but the last 25 are done and gone, as in a real project.
    if (i < agents.length - 25)
      add(at + 3_000_000, "ship.teardown", {
        task: id,
        ship: String(task.parent),
        closed: [],
        branch: `fleet/cmd/${id}`,
        report: { state: "done", line: words(20, i) },
        forced: false,
        overridden: [],
      });
    if (i % 3 === 0)
      add(
        at + 900_000,
        "message.say",
        { from: "first-mate", to: "admiral", text: words(50, i) },
        "first-mate",
      );
  });
  return out.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
}

/** Writes the plan and its records as the spacedock at `repo` keeps them. */
export function writeMadeUpProject(repo: string, plan: MadeUpPlan) {
  const dir = join(repo, ".fleet", "ledger");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plan.json"), JSON.stringify(plan));
  writeFileSync(
    join(dir, "events.jsonl"),
    `${madeUpRecords(plan)
      .map((r) => JSON.stringify(r))
      .join("\n")}\n`,
  );
}
