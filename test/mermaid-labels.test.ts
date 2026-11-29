// Mermaid labels Mermaid 11 would draw as "Unsupported markdown: <kind>" (P10.SS1.SH1.T6, bug B5).
import { describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  badMermaidLabels,
  flowchartLabels,
  mermaidParseProblems,
  stateLabels,
  unsupportedMarkdown,
} from "../scripts/mermaid-labels.ts";

const repo = join(import.meta.dir, "..");

describe("unsupportedMarkdown", () => {
  test("passes the labels Mermaid draws: plain text, bold, italic, inline HTML", () => {
    for (const l of [
      "Step 1: Install prerequisites (Git 2.20+, Herdr, Bun)",
      "Fleet Admiral - the owner",
      "**bold** and *italic*",
      "FleetCommand/.fleet/home<br/>Fleet Home: settings.json",
      "<Any Spacedock>/.fleet/",
      "Add a second machine?",
      "1.5 seconds",
    ])
      expect(unsupportedMarkdown(l)).toEqual([]);
  });

  test("names what Mermaid refuses: lists, headings, quotes, code, links", () => {
    expect(unsupportedMarkdown("1. Install prerequisites")).toEqual(["list"]);
    expect(unsupportedMarkdown("1) Install")).toEqual(["list"]);
    expect(unsupportedMarkdown("- yes")).toEqual(["list"]);
    expect(unsupportedMarkdown("* item")).toEqual(["list"]);
    expect(unsupportedMarkdown("# Title")).toEqual(["heading"]);
    expect(unsupportedMarkdown("> quoted")).toEqual(["blockquote"]);
    expect(unsupportedMarkdown("run `fleetctl`")).toEqual(["codespan"]);
    expect(unsupportedMarkdown("see https://example.com")).toEqual(["link"]);
  });
});

describe("label extraction", () => {
  test("reads node shapes, quoted labels, edge labels and subgraph titles of a flowchart", () => {
    expect(
      flowchartLabels(
        'A["1. Install (x)"] -- "Yes" --> B{"Add?"} -->|- no| C([round])',
      ),
    ).toEqual(["- no", "Yes", "1. Install (x)", "Add?", "round"]);
    expect(flowchartLabels('subgraph Root["Fleet Root"]')).toEqual([
      "Fleet Root",
    ]);
    expect(flowchartLabels("reg -. lists .-> r1[(spacedock A)]")).toEqual([
      "lists",
      "spacedock A",
    ]);
    expect(flowchartLabels("A --> B")).toEqual([]);
  });

  test("reads transition labels and descriptions of a state diagram", () => {
    expect(stateLabels("todo --> doing: 1. dispatch")).toEqual(["1. dispatch"]);
    expect(stateLabels('state "- waiting" as W')).toEqual(["- waiting"]);
    expect(stateLabels("[*] --> backlog")).toEqual([]);
  });

  test("flags the installation diagram's old numbered steps and skips sequence diagrams", () => {
    const md =
      '```mermaid\nflowchart TD\n    A["1. Install prerequisites"] --> B["Step 2: Install fleetctl"]\n```\n\n```mermaid\nsequenceDiagram\n  A->>B: 1. hello\n```\n';
    expect(badMermaidLabels(md)).toEqual([
      { block: 1, label: "1. Install prerequisites", kinds: ["list"] },
    ]);
  });
});

describe("mermaidParseProblems", () => {
  test("names the block Mermaid refuses: a dotted edge label holding a dot", () => {
    const dir = mkdtempSync(join(tmpdir(), "mermaid-parse-"));
    try {
      writeFileSync(
        join(dir, "a.md"),
        [
          "```mermaid",
          "flowchart LR",
          "  A --> B",
          "```",
          "",
          "```mermaid",
          "flowchart LR",
          "  UI -. runs fleetctl.json .-> FC",
          "```",
          "",
        ].join("\n"),
      );
      const p = mermaidParseProblems(dir, ["a.md"]);
      expect(p.map((x) => [x.file, x.block])).toEqual([["a.md", 2]]);
      expect(p[0]?.error).toContain("Lexical error");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("every Mermaid diagram in this repository", () => {
  const files = [
    "README.md",
    ...readdirSync(join(repo, "docs"), { recursive: true })
      .map((f) => String(f).split(sep).join("/"))
      .filter((f) => f.endsWith(".md") && !f.startsWith("manuals/site/"))
      .map((f) => `docs/${f}`),
  ];

  test("covers the README and the ten manuals that hold diagrams", () => {
    const withDiagrams = files.filter((f) =>
      readFileSync(join(repo, f), "utf8").includes("```mermaid"),
    );
    expect(withDiagrams.length).toBeGreaterThanOrEqual(11);
  });

  test("all parse with Mermaid itself, so none is drawn as 'Syntax error in text'", () => {
    const withDiagrams = files.filter((f) =>
      readFileSync(join(repo, f), "utf8").includes("```mermaid"),
    );
    expect(mermaidParseProblems(repo, withDiagrams)).toEqual([]);
  });

  test("has no label Mermaid would draw as 'Unsupported markdown'", () => {
    const bad = files.flatMap((f) =>
      badMermaidLabels(readFileSync(join(repo, f), "utf8")).map(
        (p) => `${f}: ${p.label} (${p.kinds.join(", ")})`,
      ),
    );
    expect(bad).toEqual([]);
  });
});
