// The ranks diagram (task P10.SS1.SH1.T215) is drawn from src/chain.ts by scripts/ranks-diagram.ts.
// The committed pictures must be what the script draws now, and the docs and the home page must show them.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DIAGRAM_FILE, renderDiagram, wrap } from "../scripts/ranks-diagram.ts";
import { CHAIN_RANKS, RANKS } from "../src/chain.ts";

const root = join(import.meta.dir, "..");

test("the committed diagram is what the script draws (run bun scripts/ranks-diagram.ts)", () => {
  expect(readFileSync(DIAGRAM_FILE, "utf8")).toBe(renderDiagram());
});

test("the diagram names the Fleet Admiral, every rank of the chain, the plan levels and the Sectors", () => {
  const svg = renderDiagram();
  for (const rank of CHAIN_RANKS) {
    expect(svg).toContain(`>${RANKS[rank].title}</text>`);
  }
  for (const word of [
    "Fleet Admiral",
    "Lieutenant",
    "Epic and its",
    "Features",
    "Sprint",
    "Task",
    "Work item",
    "Sectors",
    "Compute",
    "Memory",
    "AI models",
  ]) {
    expect(svg).toContain(word);
  }
  expect(svg).toContain('role="img"');
  expect(svg).toMatch(/<title id="t">[^<]+<\/title>/);
});

test("wrap keeps every line within its width", () => {
  const lines = wrap(
    "the brief of its epic: the Planet, its Space Stations and Ships by title and status",
    200,
    13,
  );
  expect(lines.length).toBeGreaterThan(1);
  for (const l of lines) expect(l.length).toBeLessThanOrEqual(27);
});

test("the Chain of Command docs and the home page show the diagram and the infographic slot", () => {
  const docs = readFileSync(
    join(root, "docs", "manuals", "instructions", "README.md"),
    "utf8",
  );
  expect(docs).toContain("](img/chain-of-command.svg)");
  const home = readFileSync(join(root, "_includes", "home-how.html"), "utf8");
  expect(home).toContain("docs/manuals/instructions/img/chain-of-command.svg");
  expect(home).toContain('slot="ranks-infographic-4x5"');
  // The picture's size on the home page is the diagram's own, so the page does not jump as it loads.
  const size = renderDiagram().match(/width="(\d+)" height="(\d+)"/);
  expect(home).toContain(`width="${size?.[1]}" height="${size?.[2]}"`);
  // The infographic is one file, shown by the home page's slot and by the docs, with the same words for screen readers.
  const art = Bun.YAML.parse(
    readFileSync(join(root, "_data", "home_art.yml"), "utf8"),
  ) as { slots: { id: string; file?: string; alt: string }[] };
  const slot = art.slots.find((s) => s.id === "ranks-infographic-4x5");
  expect(slot?.file).toBe("ranks-chain-of-command.webp");
  expect(
    Bun.file(join(root, "assets", "img", "home", slot?.file as string)).size,
  ).toBeGreaterThan(0);
  // The manuals site reaches only a manual's own img/ folder, so the docs keep a copy, byte for byte the same.
  expect(docs).toContain(`![${slot?.alt}](img/${slot?.file})`);
  const inDocs = readFileSync(
    join(root, "docs", "manuals", "instructions", "img", slot?.file as string),
  );
  const onSite = readFileSync(
    join(root, "assets", "img", "home", slot?.file as string),
  );
  expect(inDocs.equals(onSite)).toBe(true);
});
