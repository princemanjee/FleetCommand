// Writes docs/manuals/agents/README.md from agents/templates/*.toml (task P23.SS1.SH1.T8),
// so the Agents manual always lists every built-in template and every field.
// Run with: bun run generate:agents
//
// With --check nothing is written and the exit code is non-zero when the page is stale.
// A test (test/agents-manual.test.ts) runs the same check inside `bun run check`.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseToml, type TomlTable } from "../src/toml.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const TEMPLATES_DIR = join(root, "agents", "templates");
export const MANUAL_PATH = join(root, "docs", "manuals", "agents", "README.md");

const RANK_ORDER = [
  "orchestrator",
  "machine",
  "first-mate",
  "admiral",
  "commodore",
  "captain",
  "commander",
  "lieutenant",
];

function strs(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : [];
}

/** A table cell: the values as code, or a dash for none. */
function list(v: string[], none = "none"): string {
  return v.length === 0 ? none : v.map((x) => `\`${x}\``).join("<br>");
}

function cell(s: string): string {
  return s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
}

export const KITS_DIR = join(root, "agents", "kits");

export function renderAgentsManual(
  templatesDir = TEMPLATES_DIR,
  kitsDir = KITS_DIR,
): string {
  const kits = readdirSync(kitsDir)
    .filter((n) => n.endsWith(".toml"))
    .sort()
    .map((n) => ({
      slug: n.slice(0, -5),
      t: parseToml(
        readFileSync(join(kitsDir, n), "utf8").replace(/\r\n/g, "\n"),
      ) as TomlTable,
    }));
  const rows = readdirSync(templatesDir)
    .filter((n) => n.endsWith(".toml"))
    .sort()
    .map((n) => {
      const t: TomlTable = parseToml(
        readFileSync(join(templatesDir, n), "utf8").replace(/\r\n/g, "\n"),
      );
      const tools = (t.tools ?? {}) as TomlTable;
      const done = (t.done ?? {}) as TomlTable;
      return { t, tools, done, slug: n.slice(0, -5) };
    })
    .sort((a, b) => {
      const ra = RANK_ORDER.indexOf(String(a.t.rank));
      const rb = RANK_ORDER.indexOf(String(b.t.rank));
      return ra - rb || a.slug.localeCompare(b.slug);
    });
  const lines: string[] = [];
  lines.push(
    "# FleetCommand Agents manual",
    "",
    "<!-- Generated from agents/templates/*.toml by `bun run generate:agents`; do not edit. -->",
    "",
    "This page lists the built-in agent templates. It is written by a script from the template files, so it always matches them.",
    "",
    "## Contents",
    "",
    "- [What a template is](#what-a-template-is)",
    "- [How the First Mate and a Commander use one](#how-the-first-mate-and-a-commander-use-one)",
    `- [The ${rows.length} built-in templates](#the-${rows.length}-built-in-templates)`,
    `- [The ${kits.length} starter kits](#the-${kits.length}-starter-kits)`,
    "- [Index](#index)",
    "",
    "## What a template is",
    "",
    "A template is one small file that describes one kind of agent: its rank, its role, the agent program and model it runs on, how hard it thinks (effort), the skills it is given, the tools and MCP servers it may use, the machines it may run on, and what counts as done. The built-in templates live in `agents/templates/` and are built into `fleetctl`. A repo can add its own, or replace a built-in one, with a file named `<slug>.toml` in the repo's `.fleet/agents/` folder.",
    "",
    "## How the First Mate and a Commander use one",
    "",
    "- The First Mate picks the template that fits a Task, and starts the agent from it. The Task's own harness and model, when it names them, win over the template's.",
    "- A Commander is the agent that works one Task in its own copy of the repo. It starts with the template's role, skills, tools and brief, and it ends only when the template's done steps are met.",
    "- The agent's work is checked by the person named in the template's done section, never by the agent itself.",
    "- To see the templates in force for a repo, run `fleetctl agent template check`.",
    "",
    `## The ${rows.length} built-in templates`,
    "",
    "| Template | Rank | Role | Harness and model | Effort | Skills | Tools | MCP servers | Machines | Done steps |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const { t, tools, done, slug } of rows) {
    const allow = strs(tools.allow);
    const mcp = strs(tools.mcp);
    const toolCell = `${list(allow)}${tools.read_only === true ? "<br>read-only" : ""}`;
    const machines = strs(t.machines);
    const checked = String(done.checked_by ?? "");
    lines.push(
      `| \`${slug}\` | ${cell(String(t.rank ?? ""))} | ${cell(String(t.role ?? ""))} | ${cell(`${t.class ?? ""}, ${t.model ?? ""}`)} | ${cell(String(t.effort ?? ""))} | ${list(strs(t.skills))} | ${toolCell} | ${list(mcp)} | ${machines.length === 0 ? "any" : list(machines)} | ${cell(String(done.steps ?? ""))}${checked ? ` Checked by ${cell(checked)}.` : ""} |`,
    );
  }
  lines.push(
    "",
    "Machines: `any` means the template may run on every machine in the fleet. A template marked read-only may not change files.",
    "",
    `## The ${kits.length} starter kits`,
    "",
    "A kit is a named preset of skills, tools and MCP servers for one craft. A template may list `kits = [...]`; when the template is loaded they are merged into its skills, tools and MCP servers (the template's own entries first, no duplicates, and a read-only kit makes the template read-only), and `fleetctl agent template check` checks the result. The built-in kits live in `agents/kits/` and are built into `fleetctl`; a repo can add its own, or replace a built-in one, with a file named `<slug>.toml` in the repo's `.fleet/kits/` folder. See them with `fleetctl agent kit list` and check them with `fleetctl agent kit check`.",
    "",
    "To build a new template from a starting template and kits, run `fleetctl agent template new <slug> --from <template> --kit <kit> [--model ...] [--dry-run]`. It prints the template and its check; a template that fails the check is not saved. A read-only kit drops the write tools the starting template had. `--scope project` (the default) writes `<repo>/.fleet/agents/<slug>.toml` at once; `--scope fleet` adds a FleetCommand Task so the built-in library is changed through review. Then dispatch it with `fleetctl dispatch <task> --agent <slug>`.",
    "",
    "| Kit | What it is for | Skills | Tools | MCP servers |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const { slug, t } of kits)
    lines.push(
      `| \`${slug}\` | ${cell(String(t.what ?? ""))} | ${list(strs(t.skills))} | ${list(strs(t.tools))}${t.read_only === true ? "<br>read-only" : ""} | ${list(strs(t.mcp))} |`,
    );
  lines.push(
    "",
    "## Index",
    "",
    "- **agent template** — [What a template is](#what-a-template-is)",
    "- **Commander** — [How the First Mate and a Commander use one](#how-the-first-mate-and-a-commander-use-one)",
    `- **done steps** — [The ${rows.length} built-in templates](#the-${rows.length}-built-in-templates)`,
    `- **effort** — [The ${rows.length} built-in templates](#the-${rows.length}-built-in-templates)`,
    "- **First Mate** — [How the First Mate and a Commander use one](#how-the-first-mate-and-a-commander-use-one)",
    `- **kit** — [The ${kits.length} starter kits](#the-${kits.length}-starter-kits)`,
    `- **MCP servers** — [The ${rows.length} built-in templates](#the-${rows.length}-built-in-templates)`,
    "- **repo templates** — [What a template is](#what-a-template-is)",
    `- **skills** — [The ${rows.length} built-in templates](#the-${rows.length}-built-in-templates)`,
    "",
  );
  return lines.join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== "--check")) {
    console.error("usage: bun scripts/generate-agents-manual.ts [--check]");
    process.exit(2);
  }
  const next = renderAgentsManual();
  const current = existsSync(MANUAL_PATH)
    ? readFileSync(MANUAL_PATH, "utf8").replace(/\r\n/g, "\n")
    : "";
  if (current === next) {
    console.log("docs/manuals/agents/README.md is up to date");
  } else if (args.includes("--check")) {
    console.error(
      "docs/manuals/agents/README.md is stale; run bun run generate:agents",
    );
    process.exit(1);
  } else {
    writeFileSync(MANUAL_PATH, next);
    console.log("wrote docs/manuals/agents/README.md");
  }
}
