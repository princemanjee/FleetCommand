// A rule card per level, generated from the rule pack (task P29.SS5.SH1.T1).
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAIN_RANKS } from "../src/chain.ts";
import {
  defaultFleetSettings,
  readFleetSettings,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import {
  embeddedRuleCard,
  RULE_CARD_EMPTY,
  RULE_CARD_LINE_BUDGET,
  RULE_CARD_NOTE,
  RULE_CARDS_DIR,
  RuleCardError,
  ruleCardLines,
  ruleCards,
  taggedRules,
} from "../src/rule-cards.ts";
import { EMBEDDED_RULE_CARDS } from "../src/rule-cards-embedded.ts";

const ROOT = join(import.meta.dir, "..");
const SAMPLE = join(ROOT, "test", "fixtures", "rule-pack-sample.md");
const sample = readFileSync(SAMPLE, "utf8");

function cardOf(rank: string, pack = sample): string {
  return ruleCards(pack).find(([r]) => r === rank)?.[1] ?? "";
}

function script(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(
    process.execPath,
    [join(ROOT, "scripts", "rule-cards.ts"), ...args],
    { cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env } },
  );
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("the cards of a pack", () => {
  test("one card for every rank of the chain, in the chain's order", () => {
    expect(ruleCards(sample).map(([r]) => r)).toEqual([...CHAIN_RANKS]);
  });

  test("a card holds the rules tagged for its rank, under their headings, with the tags taken out", () => {
    expect(cardOf("commander")).toBe(
      [
        RULE_CARD_NOTE,
        "# Rule card: Commander",
        "",
        "## 1. Decisions and approvals",
        "",
        "- Ask an item once; never restate it in a later report.",
        "",
        "## 2. Finishing and landing work",
        "",
        "- Commit at each working step and push the branch as it moves.",
        "- Never credit an agent as co-author.",
        "- A rule that runs over two lines keeps both lines",
        "  on its card, as one bullet.",
        "",
        "### Proof",
        "",
        "- Run the try-it steps yourself before you report done.",
        "",
      ].join("\n"),
    );
  });

  test("a rule tagged for another rank, and a rule with no tag, are left out", () => {
    const card = cardOf("commander");
    expect(card).not.toContain("job application");
    expect(card).not.toContain("no tag");
    expect(cardOf("orchestrator")).toContain("job application");
    expect(cardOf("fighter")).not.toContain("Decisions and approvals");
  });

  test("a rank with no rule gets a card that says so", () => {
    expect(cardOf("director", "## A\n\n- x <!-- ranks: fighter -->\n")).toBe(
      `${RULE_CARD_NOTE}\n# Rule card: Director\n\n${RULE_CARD_EMPTY}\n`,
    );
  });

  test("the same pack gives the same cards, with CRLF line ends too", () => {
    expect(ruleCards(sample)).toEqual(ruleCards(sample));
    expect(ruleCards(sample.replace(/\n/g, "\r\n"))).toEqual(ruleCards(sample));
  });

  test("a tag naming an unknown rank fails with the line number", () => {
    const pack =
      "# Pack\n\n- fine <!-- ranks: fighter -->\n- bad <!-- ranks: commander, ensign -->\n";
    let caught: unknown;
    try {
      taggedRules(pack);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(RuleCardError);
    expect((caught as RuleCardError).line).toBe(4);
    expect((caught as RuleCardError).message).toContain(
      'line 4: unknown rank "ensign"',
    );
  });

  test("a tag with no rank, on a heading or outside a bullet fails with its line", () => {
    expect(() => taggedRules("- x <!-- ranks: -->\n")).toThrow("line 1:");
    expect(() => taggedRules("\n## H <!-- ranks: fighter -->\n")).toThrow(
      "line 2: a ranks tag on a heading",
    );
    expect(() => taggedRules("- x\n\nwords <!-- ranks: fighter -->\n")).toThrow(
      "line 3: a ranks tag outside a bullet",
    );
  });

  test("a tag inside a code fence is an example, not a tag", () => {
    expect(taggedRules("```\n- x <!-- ranks: ensign -->\n```\n")).toEqual([]);
  });

  test("a card longer than its line budget fails, naming the rank", () => {
    const many = Array.from(
      { length: RULE_CARD_LINE_BUDGET.fighter },
      (_, i) => `- rule ${i} <!-- ranks: fighter -->`,
    ).join("\n");
    expect(() => ruleCards(`## Rules\n\n${many}\n`)).toThrow(
      /the fighter card is \d+ lines, over its budget of \d+/,
    );
  });
});

describe("bun scripts/rule-cards.ts", () => {
  test("writes one card per level; a second run gives byte-identical cards", () => {
    const out = mkdtempSync(join(tmpdir(), "rule-cards-"));
    try {
      const first = script([SAMPLE, "--out", out]);
      expect(first.err).toBe("");
      expect(first.code).toBe(0);
      expect(readdirSync(out).sort()).toEqual(
        CHAIN_RANKS.map((r) => `${r}.md`).sort(),
      );
      const read = () =>
        CHAIN_RANKS.map((r) => readFileSync(join(out, `${r}.md`), "utf8"));
      const one = read();
      expect(one).toEqual(ruleCards(sample).map(([, text]) => text));
      const second = script([SAMPLE, "--out", out]);
      expect(second.code).toBe(0);
      expect(second.out).not.toContain("wrote");
      expect(read()).toEqual(one);
      expect(script([SAMPLE, "--out", out, "--check"]).code).toBe(0);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  test("the pack's path comes from the fleet setting rule_pack", () => {
    const home = mkdtempSync(join(tmpdir(), "rule-cards-home-"));
    const out = mkdtempSync(join(tmpdir(), "rule-cards-"));
    try {
      const none = script(["--out", out], { FLEET_HOME: home });
      expect(none.code).toBe(2);
      expect(none.err).toContain("rule_pack");
      writeFleetSettings(home, {
        ...defaultFleetSettings("linux"),
        rule_pack: SAMPLE,
      });
      expect(readFleetSettings(home)?.rule_pack).toBe(SAMPLE);
      expect(script(["--out", out], { FLEET_HOME: home }).code).toBe(0);
      expect(readFileSync(join(out, "commander.md"), "utf8")).toBe(
        cardOf("commander"),
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(out, { recursive: true, force: true });
    }
  });

  test("an unknown rank fails with the pack's line number and writes nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "rule-cards-"));
    try {
      const pack = join(dir, "pack.md");
      writeFileSync(pack, "# Pack\n\n- bad <!-- ranks: ensign -->\n");
      const r = script([pack, "--out", join(dir, "cards")]);
      expect(r.code).toBe(1);
      expect(r.err).toContain('line 3: unknown rank "ensign"');
      expect(readdirSync(dir)).toEqual(["pack.md"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the embedded cards", () => {
  test("match agents/rule-cards (regenerate with bun scripts/rule-cards.ts)", () => {
    expect(EMBEDDED_RULE_CARDS.map(([r]) => r)).toEqual([...CHAIN_RANKS]);
    expect(readdirSync(join(ROOT, RULE_CARDS_DIR)).sort()).toEqual(
      CHAIN_RANKS.map((r) => `${r}.md`).sort(),
    );
    for (const [rank, text] of EMBEDDED_RULE_CARDS) {
      expect(text).toBe(
        readFileSync(join(ROOT, RULE_CARDS_DIR, `${rank}.md`), "utf8"),
      );
      expect(embeddedRuleCard(rank)).toBe(text);
    }
  });
});

describe("a card in a brief", () => {
  test("the block is a heading and the card's rules, indented, with no note or blank line", () => {
    expect(ruleCardLines("fighter", cardOf("fighter"))).toEqual([
      "Rule card (Fighter: the owner's standing rules for your level)",
      "  2. Finishing and landing work",
      "  - Never credit an agent as co-author.",
      "  Proof",
      "  - Run the try-it steps yourself before you report done.",
      "  3. Running things",
      "  - Keep every window an agent opens closed when it ends.",
    ]);
  });

  test("a card with no rule says so in one line", () => {
    expect(
      ruleCardLines("director", `${RULE_CARD_NOTE}\n# Rule card: Director\n`),
    ).toEqual([
      "Rule card (Director: the owner's standing rules for your level)",
      `  ${RULE_CARD_EMPTY}`,
    ]);
  });
});
