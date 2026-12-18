// Plan task P9.SS1.SH2.T15, the screen's side: suggested options reach the dialog, a pick is recorded once on a
// copy of a blocked task, and the task is gone from the open list at the next refresh.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { holdTask } from "../src/hold.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";
import { resetSharedStore, setExecHandler } from "./herdr-mod-mock.ts";

setDefaultTimeout(60_000);
interface Opt {
  text: string;
  recommended: boolean;
  reason: string;
}
interface Mod {
  planDecision: (
    g: unknown,
    it: unknown,
    sug?: { options: Opt[] | null; fallback?: boolean },
  ) => Record<string, unknown>;
  saveDecision: (
    d: Record<string, unknown>,
    choice: string | string[],
    text: string,
  ) => Promise<string | null>;
  ensureSuggestions: (projects?: unknown[]) => Promise<boolean>;
  loadDecisions: (force?: boolean) => Promise<unknown[]>;
  build: (projects: unknown[]) => {
    plan: { x: { id: string } }[];
    items: {
      key: string;
      options: string[];
      fallback?: boolean;
      filled?: boolean;
    }[];
  }[];
}
const p = { platform: process.platform as Platform };
const modUrl = pathToFileURL(
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
).href;
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-decmod-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");
const repo = join(base, "repo");
mkdirSync(repo);
spawnSync("git", ["init", "-q"], { cwd: repo });
commission(repo, { fleetHome });
const T = "P1.SS1.SH1.T1";
const OPTS: Opt[] = [
  { text: "Files", recommended: true, reason: "Simplest" },
  { text: "Database", recommended: false, reason: "Queryable" },
];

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

describe("a blocked plan task: options in the dialog, answered once", () => {
  test("suggested options are in the dialog, a pick is recorded once, the task leaves the list", async () => {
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
        {
          id: T,
          level: "task",
          parent: "P1.SS1.SH1",
          title: "Which store?",
          status: "blocked",
          blocked_reason: "waits on the owner",
          desc: "files or a database",
          ref: 1,
          after: [],
          priority: "normal",
        },
      ],
    };
    mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
    await Bun.write(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);
    process.env.FLEET_HOME = fleetHome;
    registerSpacedock({ fleetHome, spacedock: { name: "repo", path: repo } });
    resetSharedStore();
    const calls: string[][] = [];
    setExecHandler(async (_c, args = []) => {
      calls.push(args);
      if (args[0] === "hold" && args[1] === "suggest")
        return {
          code: 0,
          stdout: JSON.stringify({ options: OPTS, cached: false }),
          stderr: "",
        };
      const r = await run(...args);
      return { code: r.code, stdout: r.out, stderr: r.err };
    });
    const mod = (await import(modUrl)) as Mod;
    const item = {
      x: {
        id: T,
        title: "Which store?",
        blocked_reason: "waits on the owner",
        desc: "files or a database",
      },
      p: { name: "repo", path: repo },
    };
    const g = { project: "repo", path: repo, fleet: "local" };
    try {
      // The dialog: both options, the first recommended, a reason on each; write-my-own is the form's own box.
      const d = mod.planDecision(g, item, { options: OPTS });
      expect(d.options).toEqual(OPTS);
      expect(d.recommended).toBe(true);
      // No model answered (or not asked yet): the fixed blocked-task fallback, never none (P8.SS1.SH1.T52).
      for (const sug of [{ options: null }, undefined]) {
        const none = mod.planDecision(g, item, sug);
        expect((none.options as Opt[]).map((o) => o.text)).toEqual([
          "Unblock it: carry on with the recommended next step",
          "Keep it blocked for now",
          "Drop this task",
        ]);
        expect(
          (none.options as Opt[]).filter((o) => o.recommended),
        ).toHaveLength(1);
        expect(String(none.why)).toContain("fixed options");
      }

      // Pick the recommended option: hold with both options and reasons, then answer by number.
      expect(await mod.saveDecision(d, "Files", "")).toBeNull();
      const hold = calls.find((c) => c[0] === "hold" && c[1] === T) as string[];
      expect(hold.filter((a) => a === "--option")).toHaveLength(2);
      expect(hold.filter((a) => a === "--reason")).toHaveLength(2);
      expect(hold).toContain("--recommend");
      const answer = calls.find((c) => c[0] === "answer") as string[];
      expect(answer.slice(2)).toEqual([
        "--by",
        "fleet-admiral",
        "--root",
        repo,
        "--option",
        "1",
      ]);

      // Refresh: nothing open, recorded once, the task is released.
      const b = JSON.parse(
        (await run("bearings", "--json", "--root", repo)).out,
      );
      expect(b.decisions ?? []).toEqual([]);
      expect(b.answered[0].holds).toHaveLength(1);
      expect(b.answered[0].holds[0]).toMatchObject({
        option: "Files",
        prompt: "Which store?",
      });
      expect(
        (readPlan(repo) as Plan).items.find((i) => i.id === T)?.status,
      ).toBe("todo");
    } finally {
      setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
      resetSharedStore();
    }
  });
});

describe("a decision with one option on record gets suggested ones on the screen", () => {
  // An old hold recorded with one option (fleetctl hold now tops a thin hold up at once).
  const thin = async () =>
    (
      await holdTask(
        repo,
        {
          origin: "P1.SS1.SH1.T1",
          prompt: "Thin question?",
          options: ["Only"],
          reasons: "r",
        },
        {},
      )
    ).id;
  const itemOf = (mod: Mod, id: string) =>
    mod
      .build([])
      .flatMap((g) => g.items)
      .find((i) => i.key === id);

  test("before any answer: the fixed fallback; with a model: its options; with none: the fallback, marked", async () => {
    const id = await thin();
    resetSharedStore();
    let model = true;
    const calls: string[][] = [];
    setExecHandler(async (_c, args = []) => {
      calls.push(args);
      if (args[0] === "hold" && args[1] === "suggest" && model)
        return {
          code: 0,
          stdout: JSON.stringify({ options: OPTS, cached: false }),
          stderr: "",
        };
      const r = await run(...args);
      return { code: r.code, stdout: r.out, stderr: r.err };
    });
    try {
      const mod = (await import(modUrl)) as Mod;
      await mod.loadDecisions(true);
      // Not asked yet: the one recorded option topped up with the hold fallback, a drop-down at once.
      expect(itemOf(mod, id)?.options).toEqual([
        "Only",
        "Yes, go ahead",
        "No",
        "Not now",
      ]);
      expect(itemOf(mod, id)?.fallback).toBe(true);
      expect(await mod.ensureSuggestions([])).toBe(true);
      expect(itemOf(mod, id)?.options).toEqual(["Files", "Database"]);
      // Asked once: a second pass over the same decisions asks nothing.
      const n = calls.filter((c) => c[1] === "suggest").length;
      expect(await mod.ensureSuggestions([])).toBe(false);
      expect(calls.filter((c) => c[1] === "suggest").length).toBe(n);

      // No model (the real command, with no provider configured): the fixed fallback, marked as such.
      const g = (globalThis as unknown as { __fvDec3: { sug: object } })
        .__fvDec3;
      g.sug = {};
      model = false;
      await mod.ensureSuggestions([]);
      const it = itemOf(mod, id);
      expect(it?.fallback).toBe(true);
      expect(it?.options.length).toBeGreaterThanOrEqual(2);
      expect(it?.options).toContain("Yes, go ahead");
    } finally {
      setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
      resetSharedStore();
    }
  });
});
