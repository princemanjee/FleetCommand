// Agent kits (task P27.SS4.SH1.T1; spec .scratch/settings-agents/spec.md, section 4).
// A kit is a named preset of skills, tools and MCP servers for one craft. The built-in kits are
// embedded in fleetctl (src/agent-kits-embedded.ts, made by scripts/embed-agent-templates.ts from
// agents/kits/*.toml); a repo adds or overrides kits in <repo>/.fleet/kits/<slug>.toml. A template
// that lists `kits = [...]` has them merged into its skills, tools and MCP servers when it is loaded.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { EMBEDDED_AGENT_KITS } from "./agent-kits-embedded.ts";
import { KNOWN_MCP_SERVERS, WRITE_TOOLS } from "./agent-templates.ts";
import { flagString, parseArgs } from "./args.ts";
import { joinPath, type Platform } from "./paths.ts";
import { resolveTemplateSkills, type SkillsLibraryOptions } from "./skills.ts";
import { parseToml, type TomlTable } from "./toml.ts";

export const REPO_KITS_DIR = ".fleet/kits";

export interface LoadedKit {
  slug: string;
  source: "built-in" | "repo";
  path: string;
  text: string;
  overrides: boolean;
  parseError?: string;
  table?: TomlTable;
}

export interface Kit {
  slug: string;
  title: string;
  what: string;
  skills: string[];
  tools: string[];
  mcp: string[];
  read_only: boolean;
}

const SLUG = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

function strList(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === "string")
    ? (v as string[])
    : undefined;
}

function loadedKit(
  slug: string,
  source: "built-in" | "repo",
  path: string,
  text: string,
  overrides: boolean,
): LoadedKit {
  const k: LoadedKit = { slug, source, path, text, overrides };
  try {
    k.table = parseToml(text);
  } catch (e) {
    k.parseError = e instanceof Error ? e.message : String(e);
  }
  return k;
}

/** The built-in kits, from the embedded copy. */
export function builtinKits(): LoadedKit[] {
  return EMBEDDED_AGENT_KITS.map(([slug, text]) =>
    loadedKit(slug, "built-in", `agents/kits/${slug}.toml`, text, false),
  );
}

/** The kits in force for a repo: the built-in ones, each replaced by the repo's file of the same slug, plus the repo's own. */
export function loadKits(
  opts: {
    repoRoot?: string;
    builtin?: readonly LoadedKit[];
    platform?: Platform;
    home?: string;
  } = {},
): LoadedKit[] {
  const p = {
    platform: opts.platform ?? (process.platform as Platform),
    home: opts.home ?? homedir(),
  };
  const bySlug = new Map<string, LoadedKit>();
  for (const k of opts.builtin ?? builtinKits()) bySlug.set(k.slug, k);
  if (opts.repoRoot !== undefined) {
    const dir = joinPath(p, opts.repoRoot, ...REPO_KITS_DIR.split("/"));
    if (existsSync(dir)) {
      for (const name of readdirSync(dir).sort()) {
        if (!name.endsWith(".toml")) continue;
        const slug = name.slice(0, -".toml".length);
        const file = joinPath(p, dir, name);
        bySlug.set(
          slug,
          loadedKit(
            slug,
            "repo",
            file,
            readFileSync(file, "utf8"),
            bySlug.has(slug),
          ),
        );
      }
    }
  }
  return [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}

/** Every problem with a kit's fields, without touching the disk. */
export function validateKitTable(
  table: TomlTable,
  slugOfFile: string,
): string[] {
  const out: string[] = [];
  const str = (key: string): void => {
    const v = table[key];
    if (v === undefined) out.push(`missing field: ${key}`);
    else if (typeof v !== "string" || v.trim() === "")
      out.push(`field ${key} must be a non-empty string`);
  };
  str("slug");
  if (typeof table.slug === "string") {
    if (!SLUG.test(table.slug))
      out.push(`slug "${table.slug}" must be lower-case words joined by -`);
    else if (table.slug !== slugOfFile)
      out.push(
        `slug "${table.slug}" does not match its file name "${slugOfFile}"`,
      );
  }
  str("title");
  str("what");
  const list = (key: string): string[] | undefined => {
    if (table[key] === undefined) {
      out.push(`missing field: ${key}`);
      return undefined;
    }
    const v = strList(table[key]);
    if (v === undefined) out.push(`field ${key} must be a list of names`);
    return v;
  };
  list("skills");
  const tools = list("tools");
  const mcp = list("mcp");
  for (const s of mcp ?? [])
    if (!KNOWN_MCP_SERVERS.includes(s))
      out.push(
        `MCP server "${s}" is not one FleetCommand knows (${KNOWN_MCP_SERVERS.join(", ")})`,
      );
  if (table.read_only === undefined) out.push("missing field: read_only");
  else if (typeof table.read_only !== "boolean")
    out.push("field read_only must be true or false");
  else if (table.read_only)
    for (const entry of tools ?? []) {
      const name = entry.split("(")[0]?.trim() ?? entry;
      if (
        WRITE_TOOLS.includes(name) &&
        !(name === "Bash" && entry.includes("("))
      )
        out.push(
          `read_only kit has the write tool ${name} on its tool list (${entry})`,
        );
    }
  return out;
}

export interface KitProblem {
  slug: string;
  path: string;
  message: string;
}

/** Check one kit: its fields, then each skill it names on this machine. */
export function checkKit(
  k: LoadedKit,
  opts: SkillsLibraryOptions = {},
): KitProblem[] {
  const at = (message: string): KitProblem => ({
    slug: k.slug,
    path: k.path,
    message,
  });
  if (k.parseError !== undefined || k.table === undefined)
    return [at(`not valid TOML: ${k.parseError ?? "unreadable"}`)];
  const problems = validateKitTable(k.table, k.slug).map(at);
  const names = strList(k.table.skills) ?? [];
  if (names.length > 0) {
    const { missing } = resolveTemplateSkills(
      names.map((name) => ({ name, sources: [`kit ${k.slug}`] })),
      opts,
    );
    for (const m of missing) problems.push(at(m.reason));
  }
  return problems;
}

/** A kit's typed form; throws when it does not validate. */
export function toKit(k: LoadedKit): Kit {
  const bad =
    k.table === undefined
      ? ["not valid TOML"]
      : validateKitTable(k.table, k.slug);
  if (bad.length > 0 || k.table === undefined)
    throw new Error(`kit ${k.slug}: ${bad.join("; ")}`);
  const g = k.table;
  return {
    slug: g.slug as string,
    title: g.title as string,
    what: g.what as string,
    skills: strList(g.skills) ?? [],
    tools: strList(g.tools) ?? [],
    mcp: strList(g.mcp) ?? [],
    read_only: g.read_only === true,
  };
}

function union(a: readonly string[], b: readonly string[]): string[] {
  return [...new Set([...a, ...b])];
}

/**
 * Merge the kits a template table lists into its skills, tools.allow, tools.mcp and tools.read_only
 * (the template's own entries first, then each kit's, no duplicates). A table that lists no kits is
 * returned as it is. Returns the problems when a listed kit is unknown or invalid.
 */
export function applyKits(
  table: TomlTable,
  kits: readonly LoadedKit[],
): { table: TomlTable; problems: string[] } {
  const listed = table.kits;
  if (listed === undefined) return { table, problems: [] };
  const names = strList(listed);
  if (names === undefined)
    return { table, problems: ["field kits must be a list of kit names"] };
  const problems: string[] = [];
  let skills = strList(table.skills) ?? [];
  const tools =
    typeof table.tools === "object" &&
    table.tools !== null &&
    !Array.isArray(table.tools)
      ? (table.tools as TomlTable)
      : {};
  let allow = strList(tools.allow) ?? [];
  let mcp = strList(tools.mcp) ?? [];
  let readOnly = tools.read_only === true;
  for (const name of names) {
    const loaded = kits.find((k) => k.slug === name);
    if (loaded === undefined) {
      problems.push(
        `kit "${name}" is not a kit (known: ${kits.map((k) => k.slug).join(", ") || "none"})`,
      );
      continue;
    }
    let kit: Kit;
    try {
      kit = toKit(loaded);
    } catch (e) {
      problems.push(e instanceof Error ? e.message : String(e));
      continue;
    }
    skills = union(skills, kit.skills);
    allow = union(allow, kit.tools);
    mcp = union(mcp, kit.mcp);
    readOnly = readOnly || kit.read_only;
  }
  const merged: TomlTable = {
    ...table,
    skills,
    tools: { ...tools, allow, mcp, read_only: readOnly },
  };
  return { table: merged, problems };
}

export interface KitCommandOptions extends SkillsLibraryOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  /** Replaces the embedded library (tests). */
  builtin?: readonly LoadedKit[];
}

export const KIT_USAGE = `Usage: fleetctl agent kit list [--root <repo>]
       fleetctl agent kit show <slug> [--root <repo>]
       fleetctl agent kit check [slug] [--root <repo>] [--skills-dir <dir>]`;

function column(rows: string[][]): string[] {
  const widths = (rows[0] ?? []).map((_, i) =>
    Math.max(...rows.map((r) => (r[i] ?? "").length)),
  );
  return rows.map((r) =>
    r
      .map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] as number)))
      .join("  "),
  );
}

/** Run `fleetctl agent kit list|show|check`; returns the exit code. */
export function runKitCommand(args: string[], o: KitCommandOptions): number {
  const parsed = parseArgs(args, ["root", "skills-dir"], []);
  if (parsed.error !== undefined) {
    o.err(`fleetctl agent kit: ${parsed.error}`);
    o.err(KIT_USAGE);
    return 1;
  }
  const [verb, slug, ...extra] = parsed.positional;
  if (
    (verb !== "list" && verb !== "show" && verb !== "check") ||
    extra.length > 0 ||
    (verb === "list" && slug !== undefined) ||
    (verb === "show" && slug === undefined)
  ) {
    o.err(KIT_USAGE);
    return 1;
  }
  const repoRoot = flagString(parsed.flags, "root") ?? o.cwd ?? process.cwd();
  const skillsDir = flagString(parsed.flags, "skills-dir");
  const all = loadKits({
    repoRoot,
    builtin: o.builtin,
    platform: o.platform,
    home: o.home,
  });
  if (verb === "list") {
    if (all.length === 0) {
      o.out("no agent kits");
      return 0;
    }
    const s = (k: LoadedKit, f: string): string =>
      typeof k.table?.[f] === "string" ? (k.table[f] as string) : "-";
    for (const line of column([
      ["SLUG", "TITLE", "COPY", "WHAT"],
      ...all.map((k) => [
        k.slug,
        s(k, "title"),
        k.source === "repo"
          ? k.overrides
            ? "repo copy (overrides built-in)"
            : "repo copy"
          : "built-in",
        s(k, "what"),
      ]),
    ]))
      o.out(line);
    return 0;
  }
  const picked = slug === undefined ? all : all.filter((k) => k.slug === slug);
  if (slug !== undefined && picked.length === 0) {
    o.err(
      `fleetctl agent kit: no kit named ${slug} (known: ${all.map((k) => k.slug).join(", ") || "none"})`,
    );
    return 1;
  }
  if (verb === "show") {
    const k = picked[0] as LoadedKit;
    o.out(
      `# ${k.slug}: ${k.source === "repo" ? `repo copy${k.overrides ? " (overrides the built-in one)" : ""}` : "built-in"}, ${k.path}`,
    );
    for (const line of k.text.replace(/\r\n/g, "\n").trimEnd().split("\n"))
      o.out(line);
    return 0;
  }
  let bad = 0;
  for (const k of picked) {
    const problems = checkKit(k, {
      ...(skillsDir === undefined ? {} : { skillsDir }),
      platform: o.platform,
      home: o.home,
      fleetHome: o.fleetHome,
      env: o.env,
    });
    for (const x of problems)
      o.err(
        `fleetctl agent kit check: kit ${x.slug} (${x.path}): ${x.message}`,
      );
    if (problems.length > 0) bad++;
    else o.out(`kit ok: ${k.slug} (${k.source})`);
  }
  return bad > 0 ? 1 : 0;
}
