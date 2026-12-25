// A rule card per level, made from the rule pack into the fleet home (task P29.SS5.SH1.T1).
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAIN_RANKS } from "../src/chain.ts";
import { defaultFleetSettings, writeFleetSettings } from "../src/fleet-home.ts";
import { findLibraryRoot } from "../src/library-lessons.ts";
import {
  launchRuleCard,
  MUST_RULES,
  RULE_CARD_LINE_BUDGET,
  RULE_CARD_NOTE,
  RuleCardError,
  ruleCardLines,
  ruleCards,
  ruleCardsDir,
  ruleCount,
  taggedRules,
  writeRuleCards,
} from "../src/rule-cards.ts";

const ROOT = join(import.meta.dir, "..");
const SAMPLE = join(ROOT, "test", "fixtures", "rule-pack-sample.md");
const sample = readFileSync(SAMPLE, "utf8");
const base = mkdtempSync(join(tmpdir(), "rule-cards-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string) => {
  const dir = join(base, `${name}-${++n}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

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

/** A fleet home whose settings name `pack` as the rule pack. */
function homeWith(pack: string | null): string {
  const home = fresh("home");
  writeFleetSettings(home, {
    ...defaultFleetSettings("linux"),
    ...(pack === null ? {} : { rule_pack: pack }),
  });
  return home;
}

/** A copy of the sample pack the test may change, with its time set (seconds). */
function packCopy(text = sample, at = 1_000): string {
  const file = join(fresh("pack"), "pack.md");
  writeFileSync(file, text);
  utimesSync(file, at, at);
  return file;
}

describe("the cards of a pack", () => {
  test("one card for every rank of the chain, in the chain's order", () => {
    expect(ruleCards(sample).map(([r]) => r)).toEqual([...CHAIN_RANKS]);
  });

  test("a card holds the rules tagged for its rank and the rules every card carries, under their headings, with the tags taken out", () => {
    expect(cardOf("fighter")).toBe(
      [
        RULE_CARD_NOTE,
        "# Rule card: Fighter",
        "",
        "## 1. Decisions and approvals",
        "",
        "- Report to the level above you and never write to the owner.",
        "",
        "## 2. Finishing and landing work",
        "",
        "- Work only in your own copy of the repo.",
        "- Commit each working piece and push it at once.",
        "- Never credit an agent as co-author.",
        "- Never use GitHub Actions.",
        "",
        "### Proof",
        "",
        "- Run the try-it steps yourself before you report done.",
        "- Run only the tests that cover your change, never the full check.",
        "",
        "## 3. Running things",
        "",
        "- Open no window on the owner's desktop.",
        "- A secret never goes in chat, a report, a commit or a file.",
        "",
      ].join("\n"),
    );
  });

  test("a rule tagged for another rank, and a rule with no tag, are left out", () => {
    const card = cardOf("commander");
    expect(card).toContain("- Ask an item once");
    expect(card).toContain(
      "- A rule that runs over two lines keeps both lines\n  on its card, as one bullet.",
    );
    expect(card).not.toContain("job application");
    expect(card).not.toContain("no tag");
    expect(card.slice(RULE_CARD_NOTE.length)).not.toContain("<!--");
    expect(cardOf("orchestrator")).toContain("job application");
    expect(cardOf("fighter")).not.toContain("Ask an item once");
  });

  test("every card carries every rule no agent may lose, whatever the tags say", () => {
    const must = taggedRules(sample).filter((r) => r.must.length > 0);
    expect(must.flatMap((r) => r.must).sort()).toEqual(
      Object.keys(MUST_RULES).sort(),
    );
    for (const [, card] of ruleCards(sample))
      for (const rule of must) expect(card).toContain(rule.text.join("\n"));
  });

  test("a pack without a line for one of those rules is refused with its name", () => {
    for (const key of Object.keys(MUST_RULES)) {
      const without = sample
        .split("\n")
        .filter((l) => !l.includes(`<!-- must: ${key} -->`))
        .join("\n");
      expect(() => ruleCards(without)).toThrow(`"must: ${key}"`);
    }
    // A pack with no tag at all (the owner's, until it is tagged) is refused the same way.
    expect(() => ruleCards("## Rules\n\n- a rule\n")).toThrow('"must: ');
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

  test("an unknown must key, an empty tag, and a tag on a heading or outside a bullet fail with their line", () => {
    expect(() => taggedRules("- x <!-- must: tidy-desk -->\n")).toThrow(
      'line 1: unknown key "tidy-desk"',
    );
    expect(() => taggedRules("- x <!-- ranks: -->\n")).toThrow("line 1:");
    expect(() => taggedRules("\n## H <!-- ranks: fighter -->\n")).toThrow(
      "line 2: a tag on a heading",
    );
    expect(() => taggedRules("- x\n\nwords <!-- must: secrets -->\n")).toThrow(
      "line 3: a tag outside a bullet",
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
    expect(() => ruleCards(`${sample}\n## More\n\n${many}\n`)).toThrow(
      /the fighter card is \d+ lines, over its budget of \d+/,
    );
  });

  test("a card as brief lines: a heading and its rules, indented, with no note or blank line", () => {
    const lines = ruleCardLines("fighter", cardOf("fighter"));
    expect(lines[0]).toBe(
      "Rule card (Fighter: the owner's standing rules for your level)",
    );
    expect(lines).toContain("  2. Finishing and landing work");
    expect(lines).toContain("  - Never credit an agent as co-author.");
    expect(lines.some((l) => l.trim() === "" || l.includes("GENERATED"))).toBe(
      false,
    );
    expect(ruleCount(cardOf("fighter"))).toBe(9);
  });
});

describe("bun scripts/rule-cards.ts", () => {
  test("writes one card per level; a second run gives byte-identical cards and writes nothing", () => {
    const out = join(fresh("out"), "cards");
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
  });

  test("with nothing named, the pack is the fleet setting rule_pack and the cards go into the fleet home", () => {
    const none = script([], { FLEET_HOME: homeWith(null) });
    expect(none.code).toBe(2);
    expect(none.err).toContain("rule_pack");
    const home = homeWith(SAMPLE);
    const r = script([], { FLEET_HOME: home });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(readFileSync(join(ruleCardsDir(home), "commander.md"), "utf8")).toBe(
      cardOf("commander"),
    );
  });

  test("an unknown rank fails with the pack's line number and writes nothing", () => {
    const dir = fresh("bad");
    const pack = join(dir, "pack.md");
    writeFileSync(pack, `${sample}\n- bad <!-- ranks: ensign -->\n`);
    const r = script([pack, "--out", join(dir, "cards")]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(
      `line ${sample.split("\n").length + 1}: unknown rank "ensign"`,
    );
    expect(readdirSync(dir)).toEqual(["pack.md"]);
  });

  test("a folder inside a git repository is refused: the cards hold private rules", () => {
    const inRepo = join(ROOT, "agents", "rule-cards");
    const r = script([SAMPLE, "--out", inRepo]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("never written into a repo");
    expect(existsSync(inRepo)).toBe(false);
  });
});

describe("the card a launch gets", () => {
  test("a tagged pack: the card is made into the fleet home and comes back as brief lines", () => {
    const home = homeWith(packCopy());
    const lines = launchRuleCard("commander", { fleetHome: home });
    expect(lines).toEqual(ruleCardLines("commander", cardOf("commander")));
    expect(readdirSync(ruleCardsDir(home)).sort()).toEqual(
      CHAIN_RANKS.map((r) => `${r}.md`).sort(),
    );
  });

  test("a pack with no tags: no card, and none is written", () => {
    const home = homeWith(packCopy("## Rules\n\n- a rule with no tag\n"));
    expect(launchRuleCard("commander", { fleetHome: home })).toBeNull();
    expect(existsSync(join(ruleCardsDir(home), "commander.md"))).toBe(false);
  });

  test("a card older than its pack is made again before the launch", () => {
    const pack = packCopy(sample, 1_000);
    const home = homeWith(pack);
    writeRuleCards(pack, ruleCardsDir(home));
    const file = join(ruleCardsDir(home), "commander.md");
    // The pack gains a rule after the card was made.
    writeFileSync(
      pack,
      `${sample}\n- A rule added later. <!-- ranks: commander -->\n`,
    );
    utimesSync(file, 2_000, 2_000);
    utimesSync(pack, 3_000, 3_000);
    expect(readFileSync(file, "utf8")).not.toContain("A rule added later.");
    const lines = launchRuleCard("commander", { fleetHome: home });
    expect(lines).toContain("  - A rule added later.");
    expect(readFileSync(file, "utf8")).toContain("- A rule added later.");
    // Now it is newer than the pack, and the next launch reads it as it is.
    expect(launchRuleCard("commander", { fleetHome: home })).toEqual(lines);
  });

  test("an old card whose pack can no longer be made into cards: no card, the whole pack is used", () => {
    const pack = packCopy(sample, 1_000);
    const home = homeWith(pack);
    writeRuleCards(pack, ruleCardsDir(home));
    const file = join(ruleCardsDir(home), "commander.md");
    const before = readFileSync(file, "utf8");
    writeFileSync(pack, `${sample}\n- bad <!-- ranks: ensign -->\n`);
    utimesSync(file, 2_000, 2_000);
    utimesSync(pack, 3_000, 3_000);
    expect(launchRuleCard("commander", { fleetHome: home })).toBeNull();
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  test("a missing pack, and no rule_pack setting: no card", () => {
    const gone = homeWith(join(base, "no-such-pack.md"));
    expect(launchRuleCard("commander", { fleetHome: gone })).toBeNull();
    expect(launchRuleCard("fighter", { fleetHome: homeWith(null) })).toBeNull();
    // A card left from an earlier pack is not used once the pack is gone.
    const pack = packCopy();
    const home = homeWith(pack);
    expect(launchRuleCard("commander", { fleetHome: home })).not.toBeNull();
    rmSync(pack);
    expect(launchRuleCard("commander", { fleetHome: home })).toBeNull();
  });
});

describe("nothing of the pack is in the repo", () => {
  const tracked = spawnSync("git", ["ls-files"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .stdout.split("\n")
    .filter((f) => f !== "");

  test("no card file and no embedded copy is tracked", () => {
    expect(tracked.length).toBeGreaterThan(100);
    expect(
      tracked.filter(
        (f) =>
          /(^|\/)rule-cards\/[^/]+\.md$/.test(f) ||
          f.includes("rule-cards-embedded"),
      ),
    ).toEqual([]);
  });

  test("no tagged rule of this machine's real pack is in a tracked file", () => {
    const library = findLibraryRoot({}).root;
    const pack =
      library === undefined
        ? null
        : join(library, "skills", "prm-rules", "rule-pack.md");
    if (pack === null || !existsSync(pack)) return;
    let rules: string[] = [];
    try {
      rules = taggedRules(readFileSync(pack, "utf8"))
        .map((r) =>
          r.text
            .join(" ")
            .replace(/^\s*[-*+]\s+/, "")
            .trim(),
        )
        .filter((t) => t.length >= 40);
    } catch {
      // A pack with a bad tag gives no card, so there is nothing of it to find.
    }
    if (rules.length === 0) return;
    const patterns = join(fresh("patterns"), "rules.txt");
    writeFileSync(patterns, `${rules.join("\n")}\n`);
    const found = spawnSync("git", ["grep", "-l", "-F", "-f", patterns], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(found.stdout.trim()).toBe("");
  });
});
