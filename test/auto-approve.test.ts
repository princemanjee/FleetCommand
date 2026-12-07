// Task P2.SS1.SH1.T75: a decision that only recommends carrying on is approved by the watcher and
// never shown to the owner; a finished task goes to the First Mate; real decisions still show.
import { afterAll, describe, expect, test } from "bun:test";
import "./herdr-mod-mock.ts";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { AUTO_WORDS, autoApprovePass, MAX_AUTO } from "../src/auto-approve.ts";
import { commission } from "../src/commission.ts";
import { fallbackOptions } from "../src/decision-options.ts";
import { holdTask, openHolds } from "../src/hold.ts";
import {
  moveItem,
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
} from "../src/plan-store.ts";
import type { WakeEntry } from "../src/wake-queue.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-auto-")));
const fleetHome = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

const T = (k: number) => `P1.SS1.SH1.T${k}`;
const task = (k: number, extra: Partial<PlanItem>): PlanItem => ({
  id: T(k),
  level: "task",
  parent: "P1.SS1.SH1",
  title: `Fix bug B${k}`,
  status: "blocked",
  desc: "",
  ref: k,
  after: [],
  priority: "high",
  ...extra,
});

async function repoWith(...tasks: PlanItem[]): Promise<string> {
  const repo = join(base, `repo${++n}`);
  mkdirSync(repo);
  spawnSync("git", ["init", "-q"], { cwd: repo });
  commission(repo, { fleetHome });
  const lvl = (
    id: string,
    level: "epic" | "feature" | "sprint",
    parent: string | null,
  ) => ({ id, level, parent, title: id, status: "doing" as const, desc: "" });
  const plan: Plan = {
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
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl("P1.SS1.SH1", "sprint", "P1.SS1"),
      ...tasks,
    ],
  };
  mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
  await Bun.write(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);
  return repo;
}

const item = (repo: string, id: string) =>
  (readPlan(repo) as Plan).items.find((i) => i.id === id);

function deps() {
  const wakes = new Map<string, WakeEntry>();
  const told: string[] = [];
  const dispatched: string[] = [];
  return {
    wakes,
    told,
    dispatched,
    live: new Set<string>(),
    d() {
      return {
        spacedock: "p",
        wake: (w: WakeEntry) => !wakes.has(w.id) && !!wakes.set(w.id, w),
        tell: async (id: string) => this.live.has(id) && !!told.push(id),
        redispatch: async (id: string) => void dispatched.push(id),
      };
    },
  };
}

describe("autoApprovePass", () => {
  test("the B45 case: a blocked task with no decision is approved and its Commander started again", async () => {
    const repo = await repoWith(
      task(1, { started: "2026-12-07T06:00:00.000Z" }),
    );
    mkdirSync(join(repo, ".fleet", "spacedock", `cmd-${T(1)}`), {
      recursive: true,
    });
    const f = deps();
    await autoApprovePass(repo, f.d());
    expect(item(repo, `${T(1)}.D1`)?.hold?.answer).toMatchObject({
      option: "Unblock it: carry on with the recommended next step",
      words: AUTO_WORDS,
    });
    expect(item(repo, T(1))?.status).toBe("doing");
    expect(f.dispatched).toEqual([T(1)]);
  });

  test("a fallback hold is answered and the running Commander steered", async () => {
    const repo = await repoWith(task(1, {}));
    await holdTask(repo, {
      origin: T(1),
      prompt: "Go?",
      options: fallbackOptions("hold", "Go?"),
      reasons: "r",
    });
    const f = deps();
    f.live.add(T(1));
    await autoApprovePass(repo, f.d());
    expect(openHolds(repo)).toEqual([]);
    expect(item(repo, `${T(1)}.D1`)?.hold?.answer?.option).toBe(
      "Yes, go ahead",
    );
    expect(f.told).toEqual([T(1)]);
    expect(f.dispatched).toEqual([]);
  });

  test("a real decision stays open and keeps its task blocked", async () => {
    const repo = await repoWith(task(1, {}));
    await holdTask(repo, {
      origin: T(1),
      prompt: "Which store?",
      options: ["Files", "Database"],
      reasons: "r",
    });
    await autoApprovePass(repo, deps().d());
    expect(openHolds(repo)).toHaveLength(1);
    expect(item(repo, T(1))?.status).toBe("blocked");
  });

  test("a finished task goes to the First Mate once; no decision is made", async () => {
    const repo = await repoWith(task(1, { status: "review" }));
    const f = deps();
    await autoApprovePass(repo, f.d());
    await autoApprovePass(repo, f.d());
    expect([...f.wakes.values()].map((w) => w.state)).toEqual(["review"]);
    expect(openHolds(repo)).toEqual([]);
  });

  test("blocked again and again: after the limit the First Mate is woken, not the owner", async () => {
    const repo = await repoWith(task(1, {}));
    const f = deps();
    for (let i = 0; i < MAX_AUTO; i++) {
      await autoApprovePass(repo, f.d());
      await moveItem(repo, T(1), "block");
    }
    await autoApprovePass(repo, f.d());
    expect(item(repo, T(1))?.status).toBe("blocked");
    expect(item(repo, `${T(1)}.D${MAX_AUTO + 1}`)).toBeUndefined();
    expect([...f.wakes.keys()].some((k) => k.startsWith("auto-limit"))).toBe(
      true,
    );
  });

  test("a task waiting on another task is left alone", async () => {
    const repo = await repoWith(
      task(1, { after: [T(2)] }),
      task(2, { status: "todo" }),
    );
    await autoApprovePass(repo, deps().d());
    expect(item(repo, T(1))?.status).toBe("blocked");
  });
});

describe("the Decisions page", () => {
  test("lists no fallback decision and no review task; a real decision shows", async () => {
    const mod = (await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
      ).href
    )) as {
      bearingsToRaw: (b: unknown) => { items: { key: string }[] }[];
    };
    const hold = (id: string, choices: unknown[]) => ({
      id,
      prompt: id,
      choices,
      options: [],
      state: "open",
    });
    const raw = mod.bearingsToRaw({
      decisions: [
        {
          spacedock: "s",
          path: "/s",
          holds: [
            hold("T1.D1", fallbackOptions("task")),
            hold("T2.D1", fallbackOptions("hold")),
            hold("T3.D1", [
              { text: "Files", recommended: true, reason: "a" },
              { text: "Database", recommended: false, reason: "b" },
            ]),
          ],
        },
      ],
    });
    expect(raw.flatMap((g) => g.items.map((i) => i.key))).toEqual(["T3.D1"]);
  });
});
