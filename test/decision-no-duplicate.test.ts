// Plan task P8.SS1.SH1.T70: deciding on the Decisions page records exactly one decision, the blocked task is
// released, and its row is gone at the next refresh, with no duplicate when the row is decided again from a
// stale screen. Covers a plan-task row (an option and own words), a Review row, a held decision, a decision
// whose answer failed half way, and the route to another fleet (`fleetctl --fleet <f> ...`).
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
} from "../src/plan-store.ts";
import { resetSharedStore, setExecHandler } from "./herdr-mod-mock.ts";

setDefaultTimeout(60_000);
// biome-ignore lint/suspicious/noExplicitAny: testing a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const modUrl = pathToFileURL(
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
).href;
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-nodup-")));
const fleetHome = join(base, "home");
const repo = join(base, "repo");
mkdirSync(repo);
spawnSync("git", ["init", "-q"], { cwd: repo });
commission(repo, { fleetHome });
process.env.FLEET_HOME = fleetHome;
registerSpacedock({ fleetHome, spacedock: { name: "repo", path: repo } });

const id = (n: number) => `P1.SS1.SH1.T${n}`;
const task = (n: number, status: "blocked" | "review" | "doing") => ({
  id: id(n),
  level: "task" as const,
  parent: "P1.SS1.SH1",
  title: `Task ${n}`,
  status,
  desc: `description ${n}`,
  ref: n,
  after: [],
  priority: "normal" as const,
  ...(status === "blocked" ? { blocked_reason: "waits on the owner" } : {}),
  ...(status === "review" ? { started: "2026-11-28T00:00:00.000Z" } : {}),
});
const lvl = (
  n: string,
  level: "epic" | "feature" | "sprint",
  parent: string | null,
) => ({
  id: n,
  level,
  parent,
  title: n,
  status: "doing" as const,
  desc: "",
});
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
    task(1, "blocked"),
    task(2, "blocked"),
    task(3, "review"),
    task(4, "blocked"),
    task(5, "blocked"),
    task(6, "blocked"),
  ],
};
mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
await Bun.write(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const calls: string[][] = [];
let failAnswer = false;
resetSharedStore();
setExecHandler(async (_c, args = []) => {
  calls.push(args);
  // The other machine's fleet is this same throwaway repo, reached through `--fleet other`.
  const a = args[0] === "--fleet" ? args.slice(2) : args;
  if (a[0] === "fleet" && a[1] === "ls")
    return {
      code: 0,
      stdout: JSON.stringify({
        fleets: [{ name: "local", local: true, compatible: true }],
        unreachable: [],
      }),
      stderr: "",
    };
  if (a[0] === "hold" && a[1] === "suggest")
    return {
      code: 0,
      stdout: JSON.stringify({ options: null, fallback: true }),
      stderr: "",
    };
  if (a[0] === "answer" && failAnswer)
    return { code: 1, stdout: "", stderr: "answer failed" };
  const r = await run(...a);
  return { code: r.code, stdout: r.out, stderr: r.err };
});
afterAll(() => {
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
  resetSharedStore();
  rmSync(base, { recursive: true, force: true });
});

const mod: Mod = await import(modUrl);
const items = (): PlanItem[] => (readPlan(repo) as Plan).items;
const item = (n: string) => items().find((i) => i.id === n) as PlanItem;
const holdsOf = (n: number) => items().filter((i) => i.hold?.origin === id(n));
// The spacedock as the page sees it; `stale` keeps the plan as it was before the decision (a snapshot that
// has not caught up yet, as the screen's own refresh lags `fleetctl bearings`).
const projectOf = (tasks: PlanItem[]) => ({
  name: "repo",
  slug: "repo",
  path: repo,
  fleet: "local",
  tasks: tasks.filter((i) => i.level === "task" && i.hold === undefined),
});
const before = projectOf(plan.items as PlanItem[]);
const shown = async (projects: unknown[]) => {
  await mod.loadDecisions(true);
  const gs = mod.build(projects);
  return {
    plan: gs.flatMap((g: Mod) => g.plan.map((it: Mod) => String(it.x.id))),
    review: gs.flatMap((g: Mod) => g.review.map((it: Mod) => String(it.x.id))),
    open: gs.flatMap((g: Mod) =>
      g.items.filter((d: Mod) => !d.answer).map((d: Mod) => String(d.key)),
    ),
  };
};
const planRowOf = async (n: number) => {
  await mod.loadDecisions(true);
  const all = mod.build([projectOf(items())]);
  const g = all.find(
    (x: Mod) =>
      x.plan.some((it: Mod) => it.x.id === id(n)) ||
      x.review.some((it: Mod) => it.x.id === id(n)),
  );
  const it = [...g.plan, ...g.review].find((x: Mod) => x.x.id === id(n));
  return mod.planDecision(g, it, undefined);
};
const expectDecidedOnce = async (n: number) => {
  expect(holdsOf(n)).toHaveLength(1);
  expect(holdsOf(n)[0]?.hold?.state).toBe("answered");
  const fresh = await shown([projectOf(items())]);
  const stale = await shown([before]);
  for (const s of [fresh, stale]) {
    expect(s.plan).not.toContain(id(n));
    expect(s.review).not.toContain(id(n));
    expect(s.open.filter((k: string) => k.startsWith(`${id(n)}.`))).toEqual([]);
  }
};

describe("deciding on the Decisions page: one record, the task released, the row gone", () => {
  test("a blocked plan-task row, decided with an option", async () => {
    const d = await planRowOf(1);
    expect(await mod.saveDecision(d, d.options[0].text, "")).toBeNull();
    expect(item(id(1)).status).toBe("todo");
    await expectDecidedOnce(1);
  });

  test("a blocked plan-task row, decided in own words", async () => {
    const d = await planRowOf(2);
    expect(
      await mod.saveDecision(d, "__custom", "Use the files store"),
    ).toBeNull();
    expect(item(id(2)).status).toBe("todo");
    expect(holdsOf(2)[0]?.hold?.answer?.words).toBe("Use the files store");
    await expectDecidedOnce(2);
  });

  test("a Review row: decided once, the row goes, no second hold", async () => {
    const d = await planRowOf(3);
    expect(await mod.saveDecision(d, d.options[0].text, "")).toBeNull();
    await expectDecidedOnce(3);
  });

  test("a held decision row (the fixed fallback), decided with an option and with own words", async () => {
    // Raised by a Commander, not from this page: the page's kept reads (READ_TTL) do not know of it yet.
    expect(
      (
        await run(
          "hold",
          id(4),
          "--root",
          repo,
          "--prompt",
          "Go on with 4?",
          "--no-suggest",
        )
      ).code,
    ).toBe(0);
    (globalThis as Mod).__fvReads?.cache?.clear();
    await mod.loadDecisions(true);
    const g = mod
      .build([projectOf(items())])
      .find((x: Mod) => x.items.some((d: Mod) => d.key === `${id(4)}.D1`));
    const row = g.items.find((d: Mod) => d.key === `${id(4)}.D1`);
    const d = mod.rowDecision(g, row);
    expect(
      await mod.saveDecision(
        d,
        d.options[0].text ?? d.options[0],
        "and quickly",
      ),
    ).toBeNull();
    expect(item(id(4)).status).toBe("todo");
    await expectDecidedOnce(4);
  });

  test("an answer that failed half way: deciding again answers the same decision, no duplicate", async () => {
    const d = await planRowOf(5);
    failAnswer = true;
    expect(await mod.saveDecision(d, d.options[0].text, "")).not.toBeNull();
    failAnswer = false;
    expect(holdsOf(5)).toHaveLength(1);
    // The row is still there (now as the open decision); decide it again from the plan row's dialog.
    expect(await mod.saveDecision(d, d.options[0].text, "")).toBeNull();
    expect(item(id(5)).status).toBe("todo");
    await expectDecidedOnce(5);
  });

  test("from the other machine: hold and answer both go `--fleet other`, recorded once, released", async () => {
    const d = { ...(await planRowOf(6)), fleet: "other" };
    calls.length = 0;
    expect(await mod.saveDecision(d, "__custom", "Go")).toBeNull();
    const sent = calls.filter(
      (c) => (c[2] === "hold" && c[3] !== "list") || c[2] === "answer",
    );
    expect(sent.map((c) => c.slice(0, 3))).toEqual([
      ["--fleet", "other", "hold"],
      ["--fleet", "other", "answer"],
    ]);
    expect(holdsOf(6)).toHaveLength(1);
    expect(item(id(6)).status).toBe("todo");
  });
});
