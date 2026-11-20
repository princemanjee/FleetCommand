// `fleetctl lint skills [path]` (plan task 55): checks each skill file (`<name>/SKILL.md`) for
// front matter (`name` matching its folder, a one-line `description`) and that every `fleetctl`
// command it names in code exists. Standard library only; paths go through ./paths.ts. Line
// endings are normalized first, so a file checked out with CRLF on Windows reads the same.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { type LintProblem, lintFleetctlCommands } from "./agents-lint.ts";
import { joinPath, type Platform } from "./paths.ts";

export const SKILL_FILE = "SKILL.md";
const NAME_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const MAX_DESCRIPTION = 1024;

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
  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i] as string;
    if (raw.trim() === "---") return { keys, bodyLine: i + 2 };
    if (raw.trim() === "" || raw.trim().startsWith("#")) continue;
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(raw);
    if (!m)
      return { line: i + 1, message: `front matter line is not "key: value"` };
    keys.set(
      m[1] as string,
      (m[2] as string).trim().replace(/^(["'])(.*)\1$/, "$2"),
    );
  }
  return { line: 1, message: "front matter is not closed with ---" };
}

/** Lint one skill's text; `folder` is the name of the folder it sits in. */
export function lintSkillText(text: string, folder: string): LintProblem[] {
  const lines = text.replace(/^﻿/, "").split(/\r\n|\r|\n/);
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

export function runSkillsLint(
  args: string[],
  io: { out: (line: string) => void; err: (line: string) => void },
): number {
  if (args.length > 1) {
    io.err("Usage: fleetctl lint skills [folder|file]");
    return 1;
  }
  const p = { platform: process.platform as Platform, home: homedir() };
  const target = args[0] ?? joinPath(p, process.cwd(), "skills");
  if (!existsSync(target)) {
    io.err(`fleetctl lint skills: no such path: ${target}`);
    return 1;
  }
  const files = skillFiles(target, p);
  if (files.length === 0) {
    io.err(`fleetctl lint skills: no ${SKILL_FILE} found in ${target}`);
    return 1;
  }
  let bad = 0;
  for (const f of files) {
    const problems = lintSkillText(readFileSync(f.file, "utf8"), f.folder);
    for (const x of problems)
      io.err(`fleetctl lint skills: ${f.file}: line ${x.line}: ${x.message}`);
    if (problems.length > 0) bad++;
    else io.out(`skill ok: ${f.file}`);
  }
  return bad > 0 ? 1 : 0;
}
