// The rule card in the brief, and the launch settings that leave the owner's global instructions
// out when a brief carries one (task P29.SS5.SH1.T1). The dispatch and Fighter wiring is tested in
// test/dispatch.test.ts and test/fighter.test.ts.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findShipClass, harnessLimits } from "../src/adapters.ts";
import { renderBrief } from "../src/brief.ts";
import { parseCharter } from "../src/charter.ts";
import { renderLieutenantBrief } from "../src/fighter.ts";
import {
  CLAUDE_LEFT_OUT,
  claudeKeptSettings,
  globalInstructionsOff,
  type LimitsContext,
  OPENCODE_NO_GLOBAL_ENV,
  withLimitsEnv,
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
const cardLines = (rank: "commander" | "fighter") =>
  ruleCardLines(rank, SAMPLE.get(rank) as string);

/** The owner's `~/.claude/settings.json`, stood in. */
const USER_SETTINGS = {
  includeCoAuthoredBy: true,
  model: "opus",
  env: { A_TOKEN: "not-for-a-command-line", ANTHROPIC_BASE_URL: "his-own" },
  enabledPlugins: { "x@y": true },
  extraKnownMarketplaces: { y: { source: { source: "github", repo: "y/y" } } },
  autoMode: { allow: ["run the tests"] },
  deniedMcpServers: [{ serverName: "never-this-one" }],
  permissions: {
    allow: ["Bash(*)"],
    deny: ["Read(~/.ssh/**)"],
    defaultMode: "acceptEdits",
  },
  sandbox: { enabled: true },
  cleanupPeriodDays: 3650,
  claudeMdExcludes: ["/elsewhere/CLAUDE.md"],
  aKeyAddedNextYear: { kept: true },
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
const settingsOf = (argv: string[]) =>
  JSON.parse(argv[argv.indexOf("--settings") + 1] as string);

describe("the brief and its level's card", () => {
  test("a Commander's brief with a card has it before the Rules, and no rule of another level", () => {
    const card = cardLines("commander");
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
    expect(text).toContain("  - Never credit an agent as co-author.");
    expect(text).not.toContain("one line of status");
  });

  test("with no card the brief says nothing about cards", () => {
    const text = renderBrief({
      kind: "build",
      plan: PLAN,
      item: TASK,
      charter: CHARTER,
    });
    expect(text).not.toContain("Rule card");
    expect(text).not.toContain("\n\n\n");
  });

  test("a Fighter's brief: the fighter card when there is one, nothing about cards when not", () => {
    const target: PlanItem = {
      ...TASK,
      id: `${TASK.id}.TG1`,
      level: "item",
      title: "One work item",
    };
    const a = {
      plan: PLAN,
      item: target,
      task: TASK,
      files: ["src/a.ts"],
      parent: "t7",
    };
    const card = cardLines("fighter");
    const text = renderLieutenantBrief({ ...a, card });
    expect(text).toContain(`\n\n${card.join("\n")}\n\nRules\n`);
    expect(text).toContain(
      "  - Run the try-it steps yourself before you report done.",
    );
    expect(text).not.toContain("Ask an item once");
    const none = renderLieutenantBrief(a);
    expect(none).not.toContain("Rule card");
    expect(none).not.toContain("\n\n\n");
  });
});

describe("a launch with global instructions off", () => {
  test("claude-code with no template: the user scope is left out, his global files are skipped, and every other setting of his comes back, one never heard of included", () => {
    const r = globalInstructionsOff("claude-code", ctx);
    expect(r.extraArgs.slice(0, 3)).toEqual([
      "--setting-sources",
      "project,local",
      "--settings",
    ]);
    expect(r.extraArgs).toHaveLength(4);
    const kept = settingsOf(r.extraArgs);
    // Left out on purpose, and nothing else: env (it goes in the environment) and his two
    // co-author keys (replaced).
    expect(Object.keys(CLAUDE_LEFT_OUT).sort()).toEqual([
      "attribution",
      "env",
      "includeCoAuthoredBy",
    ]);
    expect(Object.keys(kept).sort()).toEqual(
      [
        ...Object.keys(USER_SETTINGS).filter((k) => k !== "env"),
        "attribution",
      ].sort(),
    );
    for (const key of [
      "hooks",
      "permissions",
      "autoMode",
      "deniedMcpServers",
      "enabledPlugins",
      "extraKnownMarketplaces",
      "sandbox",
      "cleanupPeriodDays",
      "model",
      "aKeyAddedNextYear",
    ] as const)
      expect([key, kept[key]]).toEqual([key, USER_SETTINGS[key]]);
    expect(kept.includeCoAuthoredBy).toBe(false);
    expect(kept.attribution).toEqual({ commit: "", pr: "" });
    // His own list of skipped files is kept, with his global files added.
    expect(kept.claudeMdExcludes).toEqual([
      "/elsewhere/CLAUDE.md",
      "/stand-in/home/.claude/CLAUDE.md",
      "/stand-in/home/.claude/rules/**",
    ]);
    expect(r.applied.join(" ")).toContain("global instructions off");
  });

  test("when his settings file is missing or cannot be read, the user scope stays on, so his hooks, deny rules and denied servers are not lost", () => {
    for (const text of [null, "{ not json", "[]"]) {
      const broken: LimitsContext = { ...ctx, readText: () => text };
      const r = globalInstructionsOff("claude-code", broken);
      expect(r.extraArgs).not.toContain("--setting-sources");
      expect(r.extraArgs[0]).toBe("--settings");
      expect(settingsOf(r.extraArgs)).toEqual({
        attribution: { commit: "", pr: "" },
        includeCoAuthoredBy: false,
        claudeMdExcludes: [
          "/stand-in/home/.claude/CLAUDE.md",
          "/stand-in/home/.claude/rules/**",
        ],
      });
      expect(r.applied.join(" ")).toContain("the user scope stays on");
      // The same for a templated launch.
      const templated = harnessLimits(
        findShipClass("claude-code"),
        { effort: "low" },
        broken,
      );
      expect(templated.extraArgs).not.toContain("--setting-sources");
      expect(templated.applied.join(" ")).toContain("the user scope stays on");
    }
  });

  test("his env goes into the launch's environment, never onto the command line, and never over a route's own", () => {
    const r = globalInstructionsOff("claude-code", ctx);
    expect(r.extraArgs.join(" ")).not.toContain("not-for-a-command-line");
    expect(r.userEnv).toEqual(USER_SETTINGS.env);
    expect(r.env).toEqual({});
    expect(
      withLimitsEnv({ ANTHROPIC_BASE_URL: "the-route", FLEET_HOME: "x" }, r),
    ).toEqual({
      A_TOKEN: "not-for-a-command-line",
      ANTHROPIC_BASE_URL: "the-route",
      FLEET_HOME: "x",
    });
  });

  test("perplexity is the same program and gets the same", () => {
    expect(globalInstructionsOff("perplexity", ctx).extraArgs).toEqual(
      globalInstructionsOff("claude-code", ctx).extraArgs,
    );
  });

  test("a templated claude-code launch keeps what he refused, and skips his global files only when its brief carries a card", () => {
    const cls = findShipClass("claude-code");
    const withCard = harnessLimits(
      cls,
      { effort: "low" },
      { ...ctx, ruleCard: true },
    );
    expect(withCard.extraArgs).toContain("--setting-sources");
    expect(settingsOf(withCard.extraArgs).claudeMdExcludes).toEqual([
      "/stand-in/home/.claude/CLAUDE.md",
      "/stand-in/home/.claude/rules/**",
    ]);
    // Neither a card nor the pack: his user scope stays, and his global rules with it, whatever
    // folder it starts in.
    const without = harnessLimits(
      cls,
      { effort: "low" },
      { ...ctx, ruleCard: false },
    );
    expect(without.extraArgs).not.toContain("--setting-sources");
    expect(without.applied.join(" ")).toContain("the owner's full rules");
    // His hooks come from his own file, once; his plugins stay off, and no co-author line.
    expect(settingsOf(without.extraArgs)).toEqual({
      attribution: { commit: "", pr: "" },
      includeCoAuthoredBy: false,
      enabledPlugins: { "x@y": false },
    });
    expect(without.extraArgs).toContain("--disable-slash-commands");
    // Strict: his hooks, his deny rules and the servers he denied; no allow rule, plugin or model.
    expect(claudeKeptSettings(ctx)).toEqual({
      attribution: { commit: "", pr: "" },
      includeCoAuthoredBy: false,
      hooks: USER_SETTINGS.hooks,
      permissions: { deny: USER_SETTINGS.permissions.deny },
      deniedMcpServers: USER_SETTINGS.deniedMcpServers,
    });
  });

  test("opencode is told not to read the global instructions only when the brief carries a card", () => {
    const off = globalInstructionsOff("opencode", ctx);
    expect(off.extraArgs).toEqual([]);
    expect(off.env).toEqual({ [OPENCODE_NO_GLOBAL_ENV]: "1" });
    expect(OPENCODE_NO_GLOBAL_ENV).toBe("OPENCODE_DISABLE_CLAUDE_CODE_PROMPT");
    const cls = findShipClass("opencode");
    const withCard = harnessLimits(
      cls,
      { effort: "low" },
      { ...ctx, ruleCard: true },
    );
    expect(withCard.env[OPENCODE_NO_GLOBAL_ENV]).toBe("1");
    const without = harnessLimits(cls, { effort: "low" }, ctx);
    expect(without.env[OPENCODE_NO_GLOBAL_ENV]).toBeUndefined();
    expect(without.applied.join(" ")).not.toContain("global instructions");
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
    expect(adr).toContain("claudeMdExcludes");
    expect(adr).toContain(OPENCODE_NO_GLOBAL_ENV);
  });
});
