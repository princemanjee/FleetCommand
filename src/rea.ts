// REA ("Reverse Engineer Anything") comes with the FleetCommand install (REA ticket 01).
// FleetCommand installs upstream's `rea-agents` npm package at ONE pinned version and never
// uses REA's own `rea update`. Moving the pin is a deliberate change to REA_VERSION below.
// A REA step that fails names what is missing and never fails the rest of install or upgrade.
// FleetCommand adds no refusal or filter layer to anything REA (docs/adr/0001).
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  detectPrograms,
  installPrograms,
  programLines,
  type ProgramState,
  type ProgramsInstall,
} from "./rea-programs.ts";
import { findReaTool, type ReaTool, reaToolLines } from "./rea-tool.ts";

/** The one REA version FleetCommand installs. Change it on purpose, in a commit, never at run time. */
export const REA_VERSION = "6.5.0";
export const REA_PACKAGE = "rea-agents";
export const REA_NODE_NEEDS = "Node 22.19+, 24.11+ or 26+";

/** The plugin that holds the skills a REA worker runs after its analysis (plan task P9.SS1.SH3.T7). */
export const REA_SKILLS_PLUGIN = "mattpocock-skills";
/** Those skills, in the order the stages use them; each is `skills/engineering/<name>/SKILL.md`. */
export const REA_SKILLS = [
  "grill-with-docs",
  "to-spec",
  "to-tickets",
  "implement",
  "retro",
] as const;

export interface ReaSkillStatus {
  /** The skills with no SKILL.md under the plugin on this machine; empty when all are there. */
  missing: string[];
}

/** Which of the REA stage skills this machine lacks. `claudeHome` defaults to `~/.claude`. */
export function reaSkillStatus(
  claudeHome: string = join(homedir(), ".claude"),
): ReaSkillStatus {
  const cache = join(claudeHome, "plugins", "cache");
  const roots: string[] = [];
  try {
    for (const market of readdirSync(cache)) {
      const plug = join(cache, market, REA_SKILLS_PLUGIN);
      if (!existsSync(plug)) continue;
      for (const ver of readdirSync(plug))
        roots.push(join(plug, ver, "skills", "engineering"));
    }
  } catch {
    // no plugin cache: every skill is missing
  }
  const missing = REA_SKILLS.filter(
    (name) => !roots.some((r) => existsSync(join(r, name, "SKILL.md"))),
  );
  return { missing };
}

/** Plain lines for doctor and install; empty when no skill is missing. */
export function reaSkillLines(s: ReaSkillStatus): string[] {
  if (s.missing.length === 0) return [];
  return [
    `REA: the ${REA_SKILLS_PLUGIN} plugin is missing or lacks skills (${s.missing.join(", ")}); REA workers cannot run their stages without it. Install or upgrade the ${REA_SKILLS_PLUGIN} plugin.`,
  ];
}

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}
/** Run a program; null when it cannot be started (not on PATH). */
export type Runner = (cmd: string, args: string[]) => RunResult | null;

/** The real runner: looks the program up on `env.PATH`, shell-wrapped on Windows for `.cmd` shims. */
export function makeRunner(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): Runner {
  return (cmd, args) => {
    const r = spawnSync(cmd, args, {
      encoding: "utf8",
      env: env as NodeJS.ProcessEnv,
      windowsHide: true,
      timeout: 240_000,
      shell: platform === "win32",
    });
    // Bun leaves `status` undefined (Node: null) when the program is not found.
    if (r.error !== undefined && (r.status ?? null) === null) return null;
    // On Windows the shell reports a missing program as status 1 with a "not recognized" message.
    if (
      platform === "win32" &&
      r.status === 1 &&
      /not recognized/i.test(r.stderr ?? "")
    )
      return null;
    return {
      status: r.status,
      stdout: (r.stdout ?? "").trim(),
      stderr: (r.stderr ?? "").trim(),
    };
  };
}

/** Whether a Node version satisfies REA's engines range (^22.19 || ^24.11 || >=26). */
export function nodeSupported(version: string): boolean {
  const m = /^v?(\d+)\.(\d+)\./.exec(version.trim());
  if (m === null) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major >= 26) return true;
  if (major === 24) return minor >= 11;
  if (major === 22) return minor >= 19;
  return false;
}

export interface ReaStatus {
  pinned: string;
  /** The installed REA version, or null when `rea` is not there. */
  installed: string | null;
  /** The MCP server check: `answers`, `does not answer`, or `not installed`. */
  mcp: "answers" | "does not answer" | "not installed";
  node: string | null;
  npm: string | null;
  /** What is missing or wrong, in plain words; empty when REA is fine. */
  problems: string[];
  /** Every analysis program in the table, present or missing, free or paid (REA ticket 02). */
  programs: ProgramState[];
  /** The stage skills this machine has or lacks (plan task P9.SS1.SH3.T7). */
  skills: ReaSkillStatus;
  /** The owner's clone of REA (rea-tool), or null when none is found (P4.SS1.SH1.T19). */
  tool: ReaTool | null;
}

function semver(text: string): string | null {
  const m = /(\d+\.\d+\.\d+)/.exec(text);
  return m === null ? null : (m[1] as string);
}

/** What node and npm this machine has, and what that means for installing REA. */
export function toolchainProblems(run: Runner): {
  node: string | null;
  npm: string | null;
  problems: string[];
} {
  const problems: string[] = [];
  const n = run("node", ["--version"]);
  const node = n !== null && n.status === 0 ? n.stdout : null;
  if (node === null)
    problems.push(`Node.js is missing (REA needs ${REA_NODE_NEEDS})`);
  else if (!nodeSupported(node))
    problems.push(
      `Node.js ${node.replace(/^v/, "")} is not one REA supports (it needs ${REA_NODE_NEEDS})`,
    );
  const p = run("npm", ["--version"]);
  const npm = p !== null && p.status === 0 ? p.stdout : null;
  if (npm === null) problems.push("npm is missing (it comes with Node.js)");
  return { node, npm, problems };
}

/** Read REA's state: installed version beside the pinned one, and whether the MCP server answers. */
/** The REA version installed here (`rea --version`), or null; nothing else is run (task P10.SS1.SH1.T109). */
export function reaInstalledVersion(run: Runner): string | null {
  const v = run("rea", ["--version"]);
  return v !== null && v.status === 0 ? semver(v.stdout) : null;
}

export function reaStatus(
  run: Runner,
  platform: string = process.platform,
): ReaStatus {
  const tool = toolchainProblems(run);
  const v = run("rea", ["--version"]);
  const installed = v !== null && v.status === 0 ? semver(v.stdout) : null;
  let mcp: ReaStatus["mcp"] = "not installed";
  if (v !== null && v.status === 0) {
    const d = run("rea", ["mcp", "doctor"]);
    mcp = d !== null && d.status === 0 ? "answers" : "does not answer";
  }
  const problems = [...tool.problems];
  if (installed === null)
    problems.push(`REA is not installed (FleetCommand pins ${REA_VERSION})`);
  else if (installed !== REA_VERSION)
    problems.push(
      `REA ${installed} is installed but FleetCommand pins ${REA_VERSION}; run fleetctl upgrade`,
    );
  if (mcp === "does not answer")
    problems.push("REA's MCP server does not answer (`rea mcp doctor` failed)");
  return {
    pinned: REA_VERSION,
    installed,
    mcp,
    node: tool.node,
    npm: tool.npm,
    problems,
    programs: detectPrograms(run, platform),
    skills: reaSkillStatus(),
    tool: findReaTool(),
  };
}

/** The MCP server a REA task's worker is given, per launch (REA ticket 04). */
export const REA_MCP_SERVER = { name: "rea", command: "rea", args: ["mcp"] };

/** Why a REA task cannot start on this machine, in plain words; empty when it can. */
export function reaStartProblems(s: ReaStatus): string[] {
  if (s.installed !== null && s.mcp === "answers") return [];
  return s.problems.length > 0 ? s.problems : ["REA is not working"];
}

/** The lines doctor prints for the REA section. */
export function reaLines(s: ReaStatus): string[] {
  const lines = [
    `REA: pinned ${s.pinned}, installed ${s.installed ?? "none"}`,
    `REA MCP server: ${s.mcp}`,
  ];
  for (const p of s.problems) lines.push(p.startsWith("REA") ? p : `REA: ${p}`);
  lines.push(...reaToolLines(s.tool));
  lines.push(...reaSkillLines(s.skills));
  lines.push(...programLines(s.programs));
  return lines;
}

export interface ReaInstallResult {
  state: "current" | "installed" | "moved" | "failed";
  lines: string[];
  /** The free analysis programs step; absent when only REA itself was installed. */
  programs?: ProgramsInstall;
}

/** Install REA at the pinned version; never throws: a failure is a line, not an error. */
export function installRea(run: Runner): ReaInstallResult {
  const v = run("rea", ["--version"]);
  const before = v !== null && v.status === 0 ? semver(v.stdout) : null;
  if (before === REA_VERSION)
    return {
      state: "current",
      lines: [`REA: ${REA_VERSION} is installed, as pinned`],
    };
  const tool = toolchainProblems(run);
  if (tool.problems.length > 0)
    return {
      state: "failed",
      lines: [
        `REA: not installed, because ${tool.problems.join("; and ")}. The rest of the install is done.`,
      ],
    };
  const r = run("npm", ["install", "-g", `${REA_PACKAGE}@${REA_VERSION}`]);
  if (r === null || r.status !== 0) {
    const why = (r?.stderr ?? "").split(/\r?\n/).filter(Boolean).slice(-2);
    return {
      state: "failed",
      lines: [
        `REA: could not install ${REA_PACKAGE}@${REA_VERSION}${why.length > 0 ? ` (${why.join(" ")})` : ""}. The rest of the install is done; fleetctl doctor shows REA's state.`,
      ],
    };
  }
  if (before !== null)
    return {
      state: "moved",
      lines: [
        `REA: moved from ${before} to ${REA_VERSION}, the version this FleetCommand pins`,
      ],
    };
  return {
    state: "installed",
    lines: [
      `REA: installed ${REA_VERSION}, the version this FleetCommand pins`,
    ],
  };
}

/** What `fleetctl install` and `fleetctl upgrade` call; a library caller or test passes none. */
export interface ReaHooks {
  install: () => ReaInstallResult;
}
export function makeReaHooks(
  run: Runner = makeRunner(),
  platform: string = process.platform,
): ReaHooks {
  return {
    install: () => {
      const r = installRea(run);
      // Free analysis programs go in whether or not REA did; each failure is a line.
      const programs = installPrograms(run, platform);
      return {
        ...r,
        lines: [
          ...r.lines,
          ...programs.lines,
          ...reaSkillLines(reaSkillStatus()),
        ],
        programs,
      };
    },
  };
}
