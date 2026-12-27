// `fleetctl agent template new` (task P27.SS4.SH1.T2; spec .scratch/settings-agents/spec.md, feature 4;
// ADR 0013 / D4). Builds a template from a starting template (or blank) and kits, prints it with its
// check, and saves it through the same writer as `template set` (saveTemplate). A template that fails
// the check is never saved; --dry-run prints and writes nothing. `--trial <task>` marks a project template
// for that one Task until it is accepted, and a level agent saves only such a one (task P29.SS3.SH1.T1).
import { hostname } from "node:os";
import { applyKits, loadKits } from "./agent-kits.ts";
import {
  applyFieldFlags,
  checkTemplate,
  type LoadedTemplate,
  levelSaveProblems,
  loadTemplates,
  type SaveScope,
  savedTemplatePath,
  saveTemplate,
  type TemplateCommandOptions,
  type TemplateMachine,
  templateJson,
  writeToolOf,
} from "./agent-templates.ts";
import { flagString, parseArgs } from "./args.ts";
import { BASH_LIMITED_RANKS } from "./level-bash.ts";
import { planHolder, type RightsIo } from "./plan-rights.ts";
import { readPlan } from "./plan-store.ts";
import { parseToml, stringifyToml, type TomlTable } from "./toml.ts";

export const TEMPLATE_NEW_USAGE = `Usage: fleetctl agent template new <slug> [--from <template>] [--kit <kit> ...] [--title <text>] [--rank <rank>] [--model <model>] [--class <class>] [--effort <effort>] [--role <role>] [--skills <skills>] [--tools <tools>] [--mcp <mcp>] [--machines <machines>] [--done <steps>] [--read-only] [--trial <task>] [--scope <project|fleet>] [--why <reason>] [--root <repo>] [--skills-dir <dir>] [--dry-run] [--json]
       (--kit may repeat or be a comma list; see fleetctl agent kit list)`;

const SLUG = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** What a template that starts blank holds before the flags and kits are applied. */
function blankTable(slug: string): TomlTable {
  return {
    slug,
    title: slug,
    rank: "commander",
    role: "",
    class: "claude-code",
    model: "sonnet",
    effort: "medium",
    skills: [],
    machines: [],
    tools: { allow: [], mcp: [], read_only: false },
    done: {
      checked_by: "the First Mate",
      steps:
        "The Task's Try it steps, run in the berth; only the test files that cover the changed lines (at most 15, one run at a time, named in the report), lint and the type check pass. The landing runs the whole check.",
    },
    brief: { lines: [] },
  };
}

/** Take every `--kit <a,b>` / `--kit=<a>` out of the arguments; the rest go on to the option parser. */
function takeKits(args: string[]): { rest: string[]; kits: string[] } {
  const rest: string[] = [];
  const kits: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    let value: string | undefined;
    if (a === "--kit") value = args[++i] ?? "";
    else if (a.startsWith("--kit=")) value = a.slice("--kit=".length);
    else {
      rest.push(a);
      continue;
    }
    for (const k of value.split(","))
      if (k.trim() !== "" && !kits.includes(k.trim())) kits.push(k.trim());
  }
  return { rest, kits };
}

/** Run `fleetctl agent template new`; returns the exit code. */
export async function runTemplateNew(
  args: string[],
  o: TemplateCommandOptions & Pick<RightsIo, "callerLabels">,
): Promise<number> {
  const taken = takeKits(args);
  const parsed = parseArgs(
    taken.rest,
    [
      "root",
      "skills-dir",
      "from",
      "title",
      "rank",
      "model",
      "class",
      "effort",
      "role",
      "skills",
      "tools",
      "mcp",
      "machines",
      "done",
      "scope",
      "why",
      "trial",
    ],
    ["json", "read-only", "dry-run"],
  );
  const fail = (message: string, usage = false): number => {
    o.err(`fleetctl agent template new: ${message}`);
    if (usage) o.err(TEMPLATE_NEW_USAGE);
    return 1;
  };
  if (parsed.error !== undefined) return fail(parsed.error, true);
  const [slug, ...extra] = parsed.positional;
  if (slug === undefined || extra.length > 0) {
    o.err(TEMPLATE_NEW_USAGE);
    return 1;
  }
  const scope = flagString(parsed.flags, "scope");
  if (scope !== undefined && scope !== "project" && scope !== "fleet")
    return fail(`scope must be 'project' or 'fleet', got '${scope}'`);
  if (!SLUG.test(slug))
    return fail(`slug "${slug}" must be lower-case words joined by -`);

  const repoRoot = flagString(parsed.flags, "root") ?? o.cwd ?? process.cwd();
  const skillsDir = flagString(parsed.flags, "skills-dir");
  const all = loadTemplates({
    repoRoot,
    builtin: o.builtin,
    platform: o.platform,
    home: o.home,
  });
  if (all.some((t) => t.slug === slug))
    return fail(
      `${slug} is already a template; change it with fleetctl agent template set ${slug}, or pick another name`,
    );

  // 1. The starting table: a copy of the template named by --from, or blank.
  const fromSlug = flagString(parsed.flags, "from");
  let table: TomlTable;
  if (fromSlug === undefined) table = blankTable(slug);
  else {
    const from = all.find((t) => t.slug === fromSlug);
    if (from === undefined)
      return fail(
        `no template named ${fromSlug} (known: ${all.map((t) => t.slug).join(", ") || "none"})`,
      );
    if (from.table === undefined)
      return fail(`template ${fromSlug} is not valid TOML`);
    table = JSON.parse(JSON.stringify(from.table)) as TomlTable;
    table.slug = slug;
    table.title = slug;
  }

  const trial = flagString(parsed.flags, "trial");
  if (trial !== undefined) {
    if (scope === "fleet")
      return fail("a trial template is a project template: leave out --scope");
    const open = readPlan(repoRoot)?.items.some(
      (i) => i.id === trial && i.level === "task" && i.accepted === undefined,
    );
    if (!open)
      return fail(
        `${trial} is not a Task of this plan that is still to be accepted`,
      );
  }

  // 2. The field flags, then the kits (a kit adds to what the template has).
  applyFieldFlags(table, parsed.flags);
  if (trial !== undefined) table.trial = trial;
  const kitProblems: string[] = [];
  const dropped: string[] = [];
  const listed = Array.isArray(table.kits) ? (table.kits as string[]) : [];
  const kitNames = [...new Set([...listed, ...taken.kits])];
  if (kitNames.length > 0) {
    table.kits = kitNames;
    const r = applyKits(
      table,
      loadKits({
        repoRoot,
        platform: o.platform,
        home: o.home,
      }),
    );
    table = r.table;
    kitProblems.push(...r.problems);
  }

  // 3. A read-only kit makes the agent read-only: the write tools it started with go, unless the
  //    caller listed tools by hand (then the check says what is wrong rather than guessing).
  const tools = table.tools as TomlTable | undefined;
  if (
    tools !== undefined &&
    tools.read_only === true &&
    parsed.flags.get("tools") === undefined &&
    Array.isArray(tools.allow)
  ) {
    const keep: string[] = [];
    for (const entry of tools.allow as string[]) {
      if (writeToolOf(entry) === undefined) keep.push(entry);
      else dropped.push(entry);
    }
    tools.allow = keep;
  }

  // 4. The check: the fields, the kits, and every skill on this machine.
  const text = stringifyToml(table);
  const path = savedTemplatePath(repoRoot, slug, {
    platform: o.platform,
    home: o.home,
  });
  const built: LoadedTemplate = {
    slug,
    source: "repo",
    path,
    text,
    overrides: false,
    table: parseToml(text),
    ...(kitProblems.length > 0 ? { kitProblems } : {}),
  };
  const skillOpts = {
    ...(skillsDir === undefined ? {} : { skillsDir }),
    platform: o.platform,
    home: o.home,
    fleetHome: o.fleetHome,
    env: o.env,
  };
  const problems = checkTemplate(built, skillOpts).map((p) => p.message);
  const ok = problems.length === 0;

  const dryRun = parsed.flags.get("dry-run") === true;
  const json = parsed.flags.get("json") === true;
  const chosen: SaveScope = scope ?? "project";
  let saved: Awaited<ReturnType<typeof saveTemplate>> | undefined;
  let saveError: string | undefined;
  if (ok && !dryRun) {
    const caller = await planHolder(o);
    if (caller !== undefined && BASH_LIMITED_RANKS.includes(caller.rank)) {
      const refused = [
        ...(chosen === "project" ? [] : ["its scope is not project"]),
        ...levelSaveProblems(table),
      ];
      if (refused.length > 0)
        return fail(
          `refused: a ${caller.rank} does not save this template: ${refused.join("; ")}`,
        );
    }
    saved = await saveTemplate({
      slug,
      text,
      scope: chosen,
      reason: flagString(parsed.flags, "why") ?? "",
      repoRoot,
      o,
    });
    if (!saved.ok) saveError = saved.error;
  }
  const didSave = saved?.ok === true;

  if (json) {
    const machines: readonly TemplateMachine[] = o.machines ?? [
      { name: hostname(), skills: skillOpts },
    ];
    const view = templateJson(built, machines);
    const extraProblems = kitProblems.map((message) => ({
      kind: "field" as const,
      message,
    }));
    const check = {
      ok: view.check.ok && extraProblems.length === 0,
      problems: [...extraProblems, ...view.check.problems],
    };
    o.out(
      JSON.stringify(
        {
          slug,
          text,
          fields: view.fields,
          check,
          dropped_write_tools: dropped,
          saved: didSave,
          scope: chosen,
          ...(saved?.ok && saved.scope === "project"
            ? { path: saved.path }
            : {}),
          ...(saved?.ok && saved.scope === "fleet"
            ? { task: saved.taskId }
            : {}),
          ...(saveError === undefined ? {} : { error: saveError }),
        },
        null,
        2,
      ),
    );
    return ok && saveError === undefined ? 0 : 1;
  }

  o.out(
    `# new template ${slug}${fromSlug === undefined ? " (blank)" : ` (from ${fromSlug})`}`,
  );
  for (const line of text.trimEnd().split("\n")) o.out(line);
  o.out("");
  if (dropped.length > 0)
    o.out(
      `note: the template is read-only, so dropped the write tools: ${dropped.join(", ")}`,
    );
  if (ok) o.out("check: ok");
  else {
    o.out("check: failed");
    for (const p of problems) o.out(`  - ${p}`);
  }
  if (!ok) {
    o.out(
      dryRun
        ? "dry run: nothing written"
        : `not saved: ${slug} fails the check`,
    );
    return 1;
  }
  if (dryRun) {
    o.out(
      `dry run: nothing written (would save with --scope ${chosen}${chosen === "project" ? ` to ${path}` : " as a FleetCommand Task"})`,
    );
    return 0;
  }
  if (saved === undefined || !saved.ok) {
    o.err(`fleetctl agent template new: ${saveError ?? "not saved"}`);
    return 1;
  }
  o.out(
    saved.scope === "project"
      ? trial === undefined
        ? `saved: ${slug} in ${saved.path}; dispatch it with fleetctl dispatch <task> --agent ${slug}`
        : `saved: ${slug} in ${saved.path}, on trial: it is used only for ${trial}; prepare that Task with --agent ${slug}`
      : `Task ${saved.taskId} created in FleetCommand's plan for the ${slug} template; it ships with the next upgrade`,
  );
  return 0;
}
