// The rule card in the brief, and a Task agent's and a work item agent's launch with the owner's
// global instructions off (task P29.SS5.SH1.T1).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findShipClass, harnessLimits } from "../src/adapters.ts";
import { renderBrief } from "../src/brief.ts";
import { parseCharter } from "../src/charter.ts";
import { renderLieutenantBrief } from "../src/fighter.ts";
import {
  globalInstructionsOff,
  type LimitsContext,
  OPENCODE_NO_GLOBAL_ENV,
} from "../src/harness-limits.ts";
import type { Plan, PlanItem } from "../src/plan-store.ts";
import { ruleCardLines, ruleCards } from "../src/rule-cards.ts";

const FIXTURES = join(import.meta.dir, "fixtures");
const PLAN = JSON.parse(
  readFileSync(join(FIXTURES, "plan-sample.json"), "utf8"),
) as Plan;
const TASK = PLAN.items.find((i) => i.id === "P1.SS1.SH2.T1") as PlanItem;
const CHARTER = parseCharter("schema_version = 1\n");
const SAMPLE = new Map(
  ruleCards(readFileSync(join(FIXTURES, "rule-pack-sample.md"), "utf8")),
);

/** The owner's `~/.claude/settings.json`, stood in. */
const USER_SETTINGS = {
  includeCoAuthoredBy: true,
  model: "opus",
  env: { A_TOKEN: "not-for-a-command-line" },
  enabledPlugins: { "x@y": true },
  permissions: { allow: ["Bash(*)"], defaultMode: "acceptEdits" },
  hooks: { Stop: [{ hooks: [{ type: "command", command: "echo log" }] }] },
};
const ctx: LimitsContext = {
  platform: "linux",
  home: "/stand-in/home",
  env: {},
  readText: (p) =>
    p.endsWith(".claude/settings.json") ? JSON.stringify(USER_SETTINGS) : null,
  probe: () => null,
};

describe("the brief includes its level's card", () => {
  test("a Commander's brief has the commander card before the Rules, and no rule of another level", () => {
    const card = ruleCardLines("commander", SAMPLE.get("commander"));
    const text = renderBrief({
      kind: "build",
      plan: PLAN,
      item: TASK,
      charter: CHARTER,
      card,
    });
    expect(text).toContain(`\n\n${card.join("\n")}\n\nRules\n`);
    expect(text).toContain(
      "Rule card (Commander: the owner's standing rules for your level)",
    );
    expect(text).toContain(
      "  - Commit at each working step and push the branch as it moves.",
    );
    expect(text).not.toContain("job application");
  });

  test("with no card named, the brief carries the card inside the program", () => {
    const text = renderBrief({
      kind: "build",
      plan: PLAN,
      item: TASK,
      charter: CHARTER,
    });
    expect(text).toContain(
      `\n\n${ruleCardLines("commander").join("\n")}\n\nRules\n`,
    );
  });

  test("a Fighter's brief has the fighter card", () => {
    const target: PlanItem = {
      ...TASK,
      id: `${TASK.id}.TG1`,
      level: "item",
      title: "One work item",
    };
    const card = ruleCardLines("fighter", SAMPLE.get("fighter"));
    const text = renderLieutenantBrief({
      plan: PLAN,
      item: target,
      task: TASK,
      files: ["src/a.ts"],
      parent: "t7",
      card,
    });
    expect(text).toContain(`\n\n${card.join("\n")}\n\nRules\n`);
    expect(text).toContain("  - Never credit an agent as co-author.");
    expect(text).not.toContain("Commit at each working step");
    expect(
      renderLieutenantBrief({
        plan: PLAN,
        item: target,
        task: TASK,
        files: ["src/a.ts"],
        parent: "t7",
      }),
    ).toContain(ruleCardLines("fighter").join("\n"));
  });
});

describe("a launch with global instructions off", () => {
  test("claude-code with no template: project and local settings only; his hooks and permission rules come back, his env, model and plugins do not", () => {
    const r = globalInstructionsOff("claude-code", ctx);
    expect(r.extraArgs.slice(0, 3)).toEqual([
      "--setting-sources",
      "project,local",
      "--settings",
    ]);
    expect(r.extraArgs).toHaveLength(4);
    const kept = JSON.parse(r.extraArgs[3] as string);
    expect(Object.keys(kept).sort()).toEqual([
      "attribution",
      "hooks",
      "includeCoAuthoredBy",
      "permissions",
    ]);
    expect(kept.hooks).toEqual(USER_SETTINGS.hooks);
    expect(kept.permissions).toEqual(USER_SETTINGS.permissions);
    expect(kept.includeCoAuthoredBy).toBe(false);
    expect(r.extraArgs[3]).not.toContain("not-for-a-command-line");
    expect(r.env).toEqual({});
    expect(r.applied.join(" ")).toContain("global instructions off");
  });

  test("perplexity is the same program and gets the same", () => {
    expect(globalInstructionsOff("perplexity", ctx).extraArgs).toEqual(
      globalInstructionsOff("claude-code", ctx).extraArgs,
    );
  });

  test("a templated claude-code launch leaves the user scope out too", () => {
    const r = harnessLimits(
      findShipClass("claude-code"),
      { effort: "low" },
      ctx,
    );
    expect(r.extraArgs[r.extraArgs.indexOf("--setting-sources") + 1]).toBe(
      "project,local",
    );
  });

  test("opencode is told not to read the global instructions, with a template and without", () => {
    const off = globalInstructionsOff("opencode", ctx);
    expect(off.extraArgs).toEqual([]);
    expect(off.env).toEqual({ [OPENCODE_NO_GLOBAL_ENV]: "1" });
    expect(OPENCODE_NO_GLOBAL_ENV).toBe("OPENCODE_DISABLE_CLAUDE_CODE_PROMPT");
    const templated = harnessLimits(
      findShipClass("opencode"),
      { effort: "low" },
      ctx,
    );
    expect(templated.env[OPENCODE_NO_GLOBAL_ENV]).toBe("1");
    expect(templated.applied.join(" ")).toContain("global instructions off");
  });

  test("a class with no such option gets nothing (ADR 0002's table says so)", () => {
    for (const cls of ["codex", "antigravity", "gemini", "pi", "cursor"]) {
      const r = globalInstructionsOff(cls, ctx);
      expect(r.extraArgs).toEqual([]);
      expect(r.env).toEqual({});
      expect(r.applied).toEqual([]);
    }
  });

  test("ADR 0002's table has a word on global instructions for every Ship Class in it", () => {
    const adr = readFileSync(
      join(
        import.meta.dir,
        "..",
        "docs",
        "adr",
        "0002-ship-class-approvals-and-the-berth-boundary.md",
      ),
      "utf8",
    );
    const rows = adr
      .split("\n")
      .filter((l) => /^\| `[a-z-]+` \|/.test(l))
      .map((l) => l.split("|").map((c) => c.trim()));
    expect(rows.length).toBeGreaterThanOrEqual(6);
    for (const cells of rows) {
      const last = cells[cells.length - 2] as string;
      expect(last).toMatch(/^(Off|None)\b/);
    }
    expect(adr).toContain("--setting-sources project,local");
    expect(adr).toContain(OPENCODE_NO_GLOBAL_ENV);
  });
});
