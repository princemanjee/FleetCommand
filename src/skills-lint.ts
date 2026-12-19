// `fleetctl lint skills [path]` (plan task 55, task P18.SS4.SH1.T1): checks each skill file
// (`<name>/SKILL.md`) for front matter (`name` matching its folder, a `description`) and that
// every `fleetctl` command it names in code exists, and checks every skill named on Tasks in
// the plan or on agent cards against the owner's skills library. Standard library only; paths
// go through ./paths.ts. Line endings are normalized first, so a file checked out with CRLF on
// Windows reads the same.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { checkTemplate, loadTemplates } from "./agent-templates.ts";
import { type LintProblem, lintFleetctlCommands } from "./agents-lint.ts";
import { flagString, parseArgs } from "./args.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  findItem,
  findSpacedockRoot,
  PlanError,
  readPlan,
} from "./plan-store.ts";
import { readRoster } from "./roster.ts";
import {
  collectTaskSkills,
  mergeSkillRefs,
  type NamedSkillRef,
  resolveSkillsFromLibrary,
} from "./skills.ts";

export const SKILL_FILE = "SKILL.md";
const NAME_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const MAX_DESCRIPTION = 1024;

export const SKILLS_LINT_USAGE =
  "Usage: fleetctl lint skills [folder|file] [--root <repo>] [--skills-dir <dir>] [--task <id>] [--agent <name>]";

/** The front matter keys of a skill text and the line the body starts on, or a problem. */
function frontMatter(
  lines: string[],
): { keys: Map<string, string>; bodyLine: number } | LintProblem {
  if (lines[0]?.trim() !== "---")
    return {
      line: 1,
      message: "front matter must start on the first line with ---",
    };
  const keys = new Map<string, string>();
  let lastKey: string | undefined;
  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i] as string;
    if (raw.trim() === "---") return { keys, bodyLine: i + 2 };
    if (raw.trim() === "" || raw.trim().startsWith("#")) continue;
    if (/^[ \t]+/.test(raw) && lastKey !== undefined) {
      const prev = keys.get(lastKey) ?? "";
      const cont = raw.trim();
      const base =
        prev === "|" || prev === ">" || prev === "|-" || prev === ">-"
          ? ""
          : prev;
      keys.set(lastKey, base === "" ? cont : `${base} ${cont}`);
      continue;
    }
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(raw);
    if (!m)
      return { line: i + 1, message: `front matter line is not "key: value"` };
    lastKey = m[1] as string;
    keys.set(lastKey, (m[2] as string).trim().replace(/^(["'])(.*)\1$/, "$2"));
  }
  return { line: 1, message: "front matter is not closed with ---" };
}

/** Lint one skill's text; `folder` is the name of the folder it sits in. */
export function lintSkillText(text: string, folder: string): LintProblem[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const fm = frontMatter(lines);
  if ("message" in fm) return [fm];
  const problems: LintProblem[] = [];
  const name = fm.keys.get("name");
  if (name === undefined || name === "")
    problems.push({ line: 1, message: "front matter needs a name" });
  else if (!NAME_PATTERN.test(name))
    problems.push({
      line: 1,
      message: `name "${name}" must be lower-case words joined by -`,
    });
  else if (name !== folder)
    problems.push({
      line: 1,
      message: `name "${name}" does not match its folder "${folder}"`,
    });
  const desc = fm.keys.get("description");
  if (desc === undefined || desc === "")
    problems.push({ line: 1, message: "front matter needs a description" });
  else if (desc.length > MAX_DESCRIPTION)
    problems.push({
      line: 1,
      message: `description is longer than ${MAX_DESCRIPTION} characters`,
    });
  if (lines.slice(fm.bodyLine - 1).every((l) => l.trim() === ""))
    problems.push({ line: fm.bodyLine, message: "the skill has no body" });
  return [...problems, ...lintFleetctlCommands(lines.join("\n"))];
}

function folderOf(file: string): string {
  const parts = file.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 2] ?? "";
}

/** The skill files under a path: the file itself, or `<name>/SKILL.md` in each folder of it. */
function skillFiles(path: string, p: { platform: Platform; home: string }) {
  if (statSync(path).isFile()) return [{ folder: folderOf(path), file: path }];
  const found: { folder: string; file: string }[] = [];
  for (const e of readdirSync(path, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const file = joinPath(p, path, e.name, SKILL_FILE);
    if (e.isDirectory() && existsSync(file))
      found.push({ folder: e.name, file });
  }
  return found;
}

export interface SkillsLintOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  home?: string;
  fleetHome?: string;
  platform?: Platform;
  env?: Record<string, string | undefined>;
}

/** Collect every skill named on Tasks in `spacedockRoot`'s plan and on agent cards. */
function collectNamedSkills(opts: {
  rootArg?: string;
  taskId?: string;
  agentName?: string;
  cwd: string;
  fleetHome?: string;
  platform: Platform;
  home: string;
}): { refs: NamedSkillRef[]; error?: string } {
  const p = { platform: opts.platform, home: opts.home };
  const entries: Array<{ name: string; source: string }> = [];
  const checkTasks = opts.agentName === undefined || opts.taskId !== undefined;
  const checkAgents = opts.taskId === undefined || opts.agentName !== undefined;

  if (checkTasks) {
    let spacedockRoot: string | undefined;
    try {
      spacedockRoot = findSpacedockRoot(opts.rootArg ?? opts.cwd, p);
    } catch (e) {
      if (opts.rootArg !== undefined || opts.taskId !== undefined) {
        return {
          refs: [],
          error: e instanceof Error ? e.message : String(e),
        };
      }
    }
    if (spacedockRoot !== undefined) {
      const plan = readPlan(spacedockRoot, p);
      if (opts.taskId !== undefined) {
        if (plan === undefined)
          return { refs: [], error: `no plan in ${spacedockRoot}` };
        try {
          const item = findItem(plan, opts.taskId);
          if (item.level !== "task")
            return { refs: [], error: `${opts.taskId} is not a task` };
          for (const ref of collectTaskSkills(item, {
            fleetHome: opts.fleetHome,
          })) {
            for (const source of ref.sources)
              entries.push({ name: ref.name, source });
          }
        } catch (e) {
          if (e instanceof PlanError) return { refs: [], error: e.message };
          throw e;
        }
      } else if (plan !== undefined) {
        for (const item of plan.items) {
          if (item.level !== "task" || !item.skills?.length) continue;
          for (const s of item.skills)
            entries.push({ name: s, source: `task ${item.id}` });
        }
      }
    }
  }

  if (checkAgents) {
    const roster = readRoster(opts.fleetHome);
    if (opts.agentName !== undefined) {
      const agent = roster.find((a) => a.name === opts.agentName);
      if (agent === undefined)
        return { refs: [], error: `no agent named ${opts.agentName}` };
      for (const s of agent.skills ?? [])
        entries.push({ name: s, source: `agent card ${agent.name}` });
    } else {
      for (const agent of roster) {
        for (const s of agent.skills ?? [])
          entries.push({ name: s, source: `agent card ${agent.name}` });
      }
    }
  }

  return { refs: mergeSkillRefs(entries) };
}

export function runSkillsLint(args: string[], io: SkillsLintOptions): number {
  const parsed = parseArgs(args, ["root", "skills-dir", "task", "agent"], []);
  if (parsed.error !== undefined || parsed.positional.length > 1) {
    if (parsed.error !== undefined)
      io.err(`fleetctl lint skills: ${parsed.error}`);
    io.err(SKILLS_LINT_USAGE);
    return 1;
  }

  const platform = io.platform ?? (process.platform as Platform);
  const home = io.home ?? homedir();
  const cwd = io.cwd ?? process.cwd();
  const p = { platform, home };
  const targetArg = parsed.positional[0];
  const rootArg = flagString(parsed.flags, "root");
  const skillsDir = flagString(parsed.flags, "skills-dir");
  const taskId = flagString(parsed.flags, "task");
  const agentName = flagString(parsed.flags, "agent");
  const hasScopeFlag =
    rootArg !== undefined || taskId !== undefined || agentName !== undefined;

  let bad = 0;
  let checkedLocal = 0;

  const lintTarget = (
    target: string,
    requirePresent: boolean,
  ): number | null => {
    if (!existsSync(target)) {
      if (!requirePresent) return null;
      io.err(`fleetctl lint skills: no such path: ${target}`);
      return 1;
    }
    const files = skillFiles(target, p);
    if (files.length === 0) {
      if (!requirePresent) return null;
      io.err(`fleetctl lint skills: no ${SKILL_FILE} found in ${target}`);
      return 1;
    }
    for (const f of files) {
      checkedLocal++;
      const problems = lintSkillText(readFileSync(f.file, "utf8"), f.folder);
      for (const x of problems)
        io.err(`fleetctl lint skills: ${f.file}: line ${x.line}: ${x.message}`);
      if (problems.length > 0) bad++;
      else io.out(`skill ok: ${f.file}`);
    }
    return null;
  };

  // Explicit folder/file alone keeps the original directory/file lint behavior.
  if (targetArg !== undefined && !hasScopeFlag) {
    const stop = lintTarget(targetArg, true);
    if (stop !== null) return stop;
    return bad > 0 ? 1 : 0;
  }

  if (targetArg !== undefined) {
    const stop = lintTarget(targetArg, true);
    if (stop !== null) return stop;
  } else if (taskId === undefined && agentName === undefined) {
    const baseDir = rootArg ?? cwd;
    const defaultDir = joinPath(p, baseDir, "skills");
    if (existsSync(defaultDir) && statSync(defaultDir).isDirectory()) {
      lintTarget(defaultDir, false);
    }
  }

  const named = collectNamedSkills({
    rootArg,
    taskId,
    agentName,
    cwd,
    fleetHome: io.fleetHome,
    platform,
    home,
  });
  if (named.error !== undefined) {
    io.err(`fleetctl lint skills: ${named.error}`);
    return 1;
  }

  if (named.refs.length > 0) {
    const { found, missing } = resolveSkillsFromLibrary(named.refs, {
      skillsDir,
      platform,
      home,
      fleetHome: io.fleetHome,
      env: io.env,
    });
    for (const m of missing) {
      io.err(`fleetctl lint skills: ${m.reason}`);
      bad++;
    }
    for (const f of found) {
      const problems = lintSkillText(readFileSync(f.skillFile, "utf8"), f.name);
      for (const x of problems)
        io.err(
          `fleetctl lint skills: ${f.skillFile} (${f.sources.join(", ")}): line ${x.line}: ${x.message}`,
        );
      if (problems.length > 0) bad++;
      else io.out(`skill ok: ${f.name} (${f.skillFile})`);
    }
  }

  // Agent templates (task P23.SS1.SH1.T1): every skill a template names must exist, and every
  // template must pass its own check. Only when the lint is not narrowed to one Task or agent.
  let templatesChecked = 0;
  if (taskId === undefined && agentName === undefined) {
    const templates = loadTemplates({
      repoRoot: rootArg ?? cwd,
      platform,
      home,
    });
    for (const t of templates) {
      templatesChecked++;
      const problems = checkTemplate(t, {
        skillsDir,
        platform,
        home,
        fleetHome: io.fleetHome,
        env: io.env,
      });
      for (const x of problems)
        io.err(
          `fleetctl lint skills: template ${x.slug} (${x.path}): ${x.message}`,
        );
      if (problems.length > 0) bad++;
      else io.out(`template ok: ${t.slug} (${t.source})`);
    }
  }

  if (checkedLocal === 0 && named.refs.length === 0) {
    if (hasScopeFlag) {
      io.out("no skills named");
      return bad > 0 ? 1 : 0;
    }
    if (templatesChecked > 0) return bad > 0 ? 1 : 0;
    const defaultDir = joinPath(p, cwd, "skills");
    io.err(
      `fleetctl lint skills: no ${SKILL_FILE} found in ${defaultDir} and no named skills on Tasks or agent cards`,
    );
    return 1;
  }

  return bad > 0 ? 1 : 0;
}
