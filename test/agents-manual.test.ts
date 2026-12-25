// The generated Agents manual must match agents/templates/*.toml (task P23.SS1.SH1.T8).
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import {
  MANUAL_PATH,
  renderAgentsManual,
  TEMPLATES_DIR,
} from "../scripts/generate-agents-manual.ts";

describe("Agents manual", () => {
  test("docs/manuals/agents/README.md is current; run bun run generate:agents", () => {
    const page = readFileSync(MANUAL_PATH, "utf8").replace(/\r\n/g, "\n");
    expect(page).toBe(renderAgentsManual());
  });

  test("it lists every template once", () => {
    const page = renderAgentsManual();
    const slugs = readdirSync(TEMPLATES_DIR)
      .filter((n) => n.endsWith(".toml"))
      .map((n) => n.slice(0, -5));
    expect(slugs.length).toBe(19);
    for (const s of slugs) expect(page).toContain(`| \`${s}\` |`);
  });
});
