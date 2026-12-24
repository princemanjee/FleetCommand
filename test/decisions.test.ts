import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { validateBearings } from "../src/bearings.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { acceptItem, type Plan, planPath } from "../src/plan-store.ts";
import {
  resetSharedStore,
  setAgentsList,
  setExecHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

setDefaultTimeout(60_000);

interface Mod {
  decisionGroups: (b: unknown) => {
    spacedock: string;
    path: string;
    holds: { id: string; options: string[]; recommendation: string }[];
  }[];
  bearingsToRaw: (b: unknown) => {
    project: string;
    path: string;
    items: {
      key: string;
      title: string;
      options: string[];
      blocking: boolean;
      why: string;
      answer: { words?: string; option?: string } | null;
    }[];
  }[];
  build: (projects: unknown[]) => {
    project: string;
    waiting: number;
    level: string | null;
    items: { key: string; blocking: boolean; answer: unknown }[];
  }[];
  loadDecisions: (force?: boolean) => Promise<unknown[]>;
  saveDecision: (
    d: Record<string, unknown>,
    choice: string,
    text: string,
  ) => Promise<string | null>;
  answerArgs: (
    g: { path: string },
    h: { id: string; options: string[] },
    a: { mode: string; index?: number; words?: string },
  ) => string[] | null;
  optionLabel: (h: { options: string[] }, i: number) => string;
  planDecision: (
    g: { project: string; path: string; fleet: string },
    it: { x: Record<string, unknown>; p: Record<string, unknown> },
  ) => Record<string, unknown>;
  planHoldArgs: (d: Record<string, unknown>) => string[];
  heldId: (out: string) => string | null;
}
const p = { platform: process.platform as Platform };
const modUrl = pathToFileURL(
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
).href;

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-dec-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");
const repo = join(base, "repo");
mkdirSync(repo);
spawnSync("git", ["init", "-q"], { cwd: repo });
commission(repo, { fleetHome });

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
const root = ["--root", repo];
const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";

describe("decisions: options, answers and the screen's logic", () => {
  test("three options show in bearings; an option and a custom answer close them with the words", async () => {
    const task = (id: string, ref: number) => ({
      id,
      level: "task" as const,
      parent: "P1.SS1.SH1",
      title: `Build ${id}`,
      status: "doing" as const,
      desc: "",
      ref,
      after: [],
      priority: "normal" as const,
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
        {
          id: "P1",
          level: "epic",
          parent: null,
          title: "e",
          status: "doing",
          desc: "",
        },
        {
          id: "P1.SS1",
          level: "feature",
          parent: "P1",
          title: "f",
          status: "doing",
          desc: "",
        },
        {
          id: "P1.SS1.SH1",
          level: "sprint",
          parent: "P1.SS1",
          title: "s",
          status: "doing",
          desc: "",
        },
        task(T1, 1),
        task(T2, 2),
      ],
    };
    mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
    await Bun.write(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);
    process.env.FLEET_HOME = fleetHome;
    registerSpacedock({ fleetHome, spacedock: { name: "repo", path: repo } });

    for (const t of [T1, T2]) {
      const h = await run(
        "hold",
        t,
        ...root,
        "--prompt",
        `Which store for ${t}?`,
        "--option",
        "sqlite",
        "--option",
        "files",
        "--option",
        "postgres",
        "--reasons",
        "one file, no server",
      );
      expect(h.code).toBe(0);
    }
    const id1 = `${T1}.D1`;
    const id2 = `${T2}.D1`;

    const b = JSON.parse((await run("bearings", "--json")).out);
    expect(validateBearings(b)).toEqual([]);

    // The screen's data: by spacedock, the recommendation, and the three options, recommended first.
    const mod = (await import(modUrl)) as Mod;
    const groups = mod.decisionGroups(b);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.spacedock).toBe("repo");
    const hold = groups[0]?.holds.find((x) => x.id === id1);
    expect(hold?.recommendation).toBe("sqlite");
    expect(hold?.options).toEqual(["sqlite", "files", "postgres"]);
    expect(mod.optionLabel(hold as never, 0)).toBe("sqlite (recommended)");
    expect(mod.optionLabel(hold as never, 2)).toBe("postgres");

    // Choosing the second option runs `fleetctl answer` with the option number.
    const g = groups[0] as { path: string };
    const args1 = mod.answerArgs(g, hold as never, {
      mode: "option",
      index: 1,
    }) as string[];
    expect(args1).toEqual([
      "answer",
      id1,
      "--by",
      "fleet-admiral",
      "--root",
      repo,
      "--option",
      "2",
    ]);
    expect(
      mod.answerArgs(g, hold as never, { mode: "option", index: 3 }),
    ).toBeNull();
    expect(
      mod.answerArgs(g, hold as never, { mode: "custom", words: "  " }),
    ).toBeNull();
    const a1 = await run(...args1);
    expect(a1.code).toBe(0);

    // A custom decision: the words alone.
    const words = "Neither: keep it in the plan file, no store.";
    const decided = (mod as unknown as { decidedBy: (a: object) => string })
      .decidedBy;
    expect(decided({ by: "first-mate" })).toBe("Decided by the First Mate");
    expect(decided({ by: "fleet-admiral" })).toBe(
      "Decided by the Fleet Admiral",
    );
    expect(decided({})).toBe("Decided");
    const args2 = mod.answerArgs(
      g,
      { id: id2, options: [] },
      { mode: "custom", words },
    ) as string[];
    expect(args2).toEqual([
      "answer",
      id2,
      "--by",
      "fleet-admiral",
      "--root",
      repo,
      "--words",
      words,
    ]);
    const a2 = await run(...args2);
    expect(a2.code).toBe(0);

    const after = JSON.parse((await run("bearings", "--json")).out);
    expect(validateBearings(after)).toEqual([]);
    expect(after.decisions ?? []).toEqual([]);
    const answered = after.answered[0].holds as {
      id: string;
      option: string;
      words: string;
    }[];
    expect(answered.find((x) => x.id === id1)).toMatchObject({
      option: "files",
      words: "files",
    });
    expect(answered.find((x) => x.id === id2)).toMatchObject({
      option: "custom",
      words,
    });
    // The work they gated can finish now.
    // The owner's acceptance comes first (working slice, ticket 10).
    await acceptItem(repo, T1, "accepted for the test");
    expect((await run("task", "done", T1, ...root)).code).toBe(0);
  });

  test("answer: an option with extra words keeps both; bad input is refused", async () => {
    const h = await run(
      "hold",
      T2,
      ...root,
      "--prompt",
      "Second question?",
      "--option",
      "yes",
      "--option",
      "no",
      "--reasons",
      "yes is cheaper",
    );
    expect(h.code).toBe(0);
    const id = `${T2}.D2`;
    expect((await run("answer", id, ...root)).code).toBe(1);
    expect((await run("answer", id, "--option", "9", ...root)).code).toBe(1);
    expect((await run("answer", "nope", "--words", "x", ...root)).code).toBe(1);
    const ok = await run(
      "answer",
      id,
      "--option",
      "yes",
      "--words",
      "yes, but only on Mondays",
      ...root,
    );
    expect(ok.code).toBe(0);
    expect((await run("answer", id, "--option", "no", ...root)).code).toBe(1);
    const j = JSON.parse((await run("bearings", "--json", ...root)).out);
    expect(
      j.answered[0].holds.find((x: { id: string }) => x.id === id),
    ).toMatchObject({ option: "yes", words: "yes, but only on Mondays" });
  });

  test("loadDecisions and saveDecision use fleetctl only (no firstmate homes) and publish alert states", async () => {
    const decSrc = readFileSync(
      joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
      "utf8",
    );
    expect(decSrc).not.toMatch(/firstmate-homes|fmHomes|fmExec|fs\/promises/);
    expect(decSrc).not.toMatch(/\.herdr/);

    const h = await run(
      "hold",
      T2,
      ...root,
      "--prompt",
      "Third question?",
      "--option",
      "alpha",
      "--option",
      "beta",
      "--reasons",
      "alpha is smaller",
    );
    expect(h.code).toBe(0);
    const id = `${T2}.D3`;

    resetSharedStore();
    const calls: string[][] = [];
    setExecHandler(async (_cmd, args = []) => {
      calls.push(args);
      const res = await run(...args);
      return { code: res.code, stdout: res.out, stderr: res.err };
    });

    try {
      const mod = (await import(modUrl)) as Mod;
      await mod.loadDecisions(true);
      expect(
        calls.some((c) => c[0] === "bearings" && c.includes("--json")),
      ).toBe(true);
      const groups = mod.build([]);
      expect(groups).toHaveLength(1);
      expect(groups[0]?.waiting).toBe(1);
      expect(groups[0]?.level).toBe("red");
      expect(sharedStore.get("mp.decisions")).toMatchObject({
        n: 1,
        level: "red",
      });
      // Bug B46: one published count; the second key ("mp.decisionsN", holds only) is gone.
      expect(sharedStore.has("mp.decisionsN")).toBe(false);

      // A Commander still working in the spacedock: yellow alert; once it stops: red alert.
      const proj = [
        { name: "repo", path: repo, tasks: [], agents: [{ name: "cmd" }] },
      ];
      setAgentsList([
        { space_name: "repo", tab_name: "cmd", status: "working" },
      ]);
      expect(mod.build(proj)[0]?.level).toBe("yellow");
      await null; // the app's lists change between two turns, never inside one
      setAgentsList([{ space_name: "repo", tab_name: "cmd", status: "idle" }]);
      expect(mod.build(proj)[0]?.level).toBe("red");
      setAgentsList([]);

      // Answering via saveDecision calls `fleetctl answer` and clears the alert.
      const err = await mod.saveDecision(
        {
          project: "repo",
          path: repo,
          id,
          key: id,
          options: ["alpha", "beta"],
        },
        "beta",
        "beta with guardrails",
      );
      expect(err).toBeNull();
      expect(
        calls.some(
          (c) =>
            c[0] === "answer" &&
            c[1] === id &&
            c.includes("--option") &&
            c.includes("2") &&
            c.includes("--words") &&
            c.includes("beta with guardrails"),
        ),
      ).toBe(true);
      expect(sharedStore.get("mp.decisions")).toEqual({ n: 0, level: null });
      expect(sharedStore.has("mp.decisionsN")).toBe(false);

      const after = JSON.parse((await run("bearings", "--json")).out);
      expect(
        after.answered[0].holds.find((x: { id: string }) => x.id === id),
      ).toMatchObject({ option: "beta", words: "beta with guardrails" });
    } finally {
      setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
      const g = (
        globalThis as unknown as {
          __fvDec3?: { raw: unknown[]; projects: unknown[]; at: number };
        }
      ).__fvDec3;
      if (g) {
        g.raw = [];
        g.projects = [];
        g.at = 0;
      }
      resetSharedStore();
    }
  });

  test("a blocked plan task with no decision on record is decided from its own dialog", async () => {
    expect((await run("task", "block", T2, ...root)).code).toBe(0);
    const calls: string[][] = [];
    setExecHandler(async (_cmd, args = []) => {
      calls.push(args);
      const res = await run(...args);
      return { code: res.code, stdout: res.out, stderr: res.err };
    });
    try {
      const mod = (await import(modUrl)) as Mod;
      const d = mod.planDecision(
        { project: "repo", path: repo, fleet: "local" },
        {
          x: {
            id: T2,
            title: "Which store?",
            blocked_reason: "waits on the owner",
            desc: "Options: files or a database.\nRecommended: files.",
          },
          p: { name: "repo", path: repo },
        },
      );
      // The dialog shows the question and everything the plan says, and (no model asked yet) the fixed
      // blocked-task fallback, the first recommended (P8.SS1.SH1.T52).
      expect(d).toMatchObject({
        task: T2,
        title: "Which store?",
        recommended: true,
      });
      expect((d.options as { text: string }[]).map((o) => o.text)).toEqual([
        "Unblock it: carry on with the recommended next step",
        "Keep it blocked for now",
        "Drop this task",
      ]);
      expect(String(d.why)).toStartWith(
        "waits on the owner\n\nOptions: files or a database.\nRecommended: files.",
      );
      expect(mod.heldId("held A.B.D7: A.B waits for the Fleet Admiral")).toBe(
        "A.B.D7",
      );
      expect(mod.heldId("nothing")).toBeNull();

      // No words: nothing is put on record.
      expect(await mod.saveDecision(d, "__custom", "  ")).toBe(
        "Choose an option or write your decision.",
      );
      expect(calls.some((c) => c[0] === "hold")).toBe(false);

      const words = "Files, and revisit after phase 2.";
      expect(await mod.saveDecision(d, "__custom", words)).toBeNull();
      const hold = calls.find((c) => c[0] === "hold") as string[];
      expect(hold.slice(0, 2)).toEqual(["hold", T2]);
      expect(hold).toContain("Which store?");
      const answer = calls.find((c) => c[0] === "answer") as string[];
      const id = answer[1] as string;
      expect(id.startsWith(`${T2}.D`)).toBe(true);
      expect(answer).toEqual([
        "answer",
        id,
        "--by",
        "fleet-admiral",
        "--root",
        repo,
        "--words",
        words,
      ]);

      const after = JSON.parse((await run("bearings", "--json")).out);
      expect(
        after.answered[0].holds.find((x: { id: string }) => x.id === id),
      ).toMatchObject({ option: "custom", words, prompt: "Which store?" });
      expect(after.decisions ?? []).toEqual([]);
    } finally {
      setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
      const g = (
        globalThis as unknown as {
          __fvDec3?: { raw: unknown[]; projects: unknown[]; at: number };
        }
      ).__fvDec3;
      if (g) {
        g.raw = [];
        g.projects = [];
        g.at = 0;
      }
      resetSharedStore();
    }
  });
});

describe("a decision's id names its task (P1.SS2.SH1.T13)", () => {
  test("two D1s of one spacedock read apart", async () => {
    const m = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
      ).href
    );
    expect(m.shortKey("P8.SS1.SH1.T34.D1")).toBe("T34·D1");
    expect(m.shortKey("P8.SS1.SH1.T19.D1")).toBe("T19·D1");
    expect(m.shortKey("D2")).toBe("D2");
    expect(m.shortKey("blocked-task")).toBe("");
  });
  test("a plan task's row shows its id, not a blank column", async () => {
    const m = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "decisions.js"),
      ).href
    );
    expect(m.shortPlanId("E4.SS1.SH1.T1")).toBe("E4·T1");
    expect(m.shortPlanId("P1.SS1.SH1.T12")).toBe("P1·T12");
    expect(m.shortPlanId("12")).toBe("12");
  });
});

// Task P2.SS1.SH1.T42: on 3 Dec "Publish the docs update" was recorded and nothing was published, and the
// page never said so. The answered docs decision now carries its publish's outcome, shown under the answer.
describe("the docs update decision's publish on the Decisions page", () => {
  const answered = (publish?: Record<string, unknown>) => ({
    schema: 1,
    answered: [
      {
        spacedock: "FleetCommand",
        path: "/x/FleetCommand",
        holds: [
          {
            id: "P12.SS1.SH1.T1.D2",
            prompt: "The manuals changed: publish the docs update?",
            option: "Publish the docs update",
            words: "Publish the docs update",
            at: "2026-12-03T00:20:00.000Z",
            ...(publish === undefined ? {} : { publish }),
          },
        ],
      },
    ],
  });

  test("the bearings carry the publish and the page tells running, published and failed apart", async () => {
    const m = (await import(modUrl)) as Mod & {
      publishNote: (
        p: unknown,
      ) => { tone: string; icon: string; text: string } | null;
    };
    const failed = {
      state: "failed",
      line: "Not published: Docker answered on no machine (this machine (pc): no daemon).",
      at: "2026-12-03T00:21:00.000Z",
      commit: "6b935d1b862be95d0faac4ac7a92d4add5ede942",
    };
    const doc = answered(failed);
    const problems = validateBearings(doc).filter((p) =>
      p.includes("answered"),
    );
    expect(problems).toEqual([]);
    expect(
      validateBearings(answered({ ...failed, state: "maybe" })).some((p) =>
        p.includes("publish"),
      ),
    ).toBe(true);
    const item = m.bearingsToRaw(doc)[0]?.items[0] as unknown as {
      publish: unknown;
    };
    expect(item.publish).toEqual(failed);
    expect(m.publishNote(item.publish)).toEqual({
      tone: "bad",
      icon: "alert",
      text: `${failed.line} (2026-12-03 00:21)`,
    });
    expect(
      m.publishNote({
        ...failed,
        state: "running",
        line: "Publishing 6b935d1.",
      })?.tone,
    ).toBe("info");
    expect(
      m.publishNote({
        ...failed,
        state: "published",
        line: "Published 6b935d1 to gh-pages from Sector macos (mac).",
      }),
    ).toMatchObject({ tone: "ok", icon: "check-circle" });
    // Any other answered decision shows nothing more.
    const plain = m.bearingsToRaw(answered())[0]?.items[0] as unknown as {
      publish: unknown;
    };
    expect(m.publishNote(plain.publish)).toBeNull();
  });
});
