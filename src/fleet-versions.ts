// Agent program versions on every Sector (task P17.SS3.SH1.T1, review #32). The owner: "I want
// `fleetctl doctor --fleet all` to report each agent program's version on every Sector and align them
// to the Mac's, so that version drift doesn't break dispatch."
//
// `fleetctl doctor --fleet all` asks every fleet member this machine reaches (itself, each Sector its
// herdr-core holds, and each member reached through another machine, such as the Linux containers on
// the Mac's loopback) for the `--version` of each Ship Class program, in that Sector's own login shell
// (PowerShell with the registry PATH on Windows), and prints one table per Sector. The Mac is the
// reference: a program whose version differs from the Mac's is flagged as drift, behind or ahead.
// `--align` upgrades each program that is behind the Mac to the Mac's version, with the installer that
// takes a set version for how that program is installed there (`claude install <v>`, `npm install -g
// <package>@<v>`, `opencode upgrade <v>`), then reads its version again. A program ahead of the Mac is
// never downgraded, and a program missing on a Sector is never installed: both are only reported.
//
// Nothing here depends on the other Sector's fleetctl being new: the versions are read with herdr-core's
// exec (through the relay's `fleetctl exec --on <member>` for a member reached through another machine),
// so a Sector still on an older fleetctl is read too. Standard library only.

import { SHIP_CLASSES, type ShipClass } from "./adapters.ts";
import { fleetctlOn, listFleets, remoteProgram } from "./fleets.ts";
import type { HcClient } from "./herdr/client.ts";
import { execOnSector, osLabel } from "./sector.ts";
import { psQuote, windowsShellArgv } from "./windows-path.ts";

export const FLEET_DOCTOR_USAGE =
  "Usage: fleetctl doctor --fleet all [--json] [--mac <sector>] [--align [--class <ship class>] [--sector <sector>] [--dry-run]]";

/** A fleet member as the version check reaches it. */
export interface VersionMember {
  /** `local` for this machine, else the Sector's name. */
  name: string;
  local: boolean;
  /** The machine it is reached through, when this core does not hold it. */
  via?: string;
}

export interface RunOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** How the check reaches the fleet; the real one goes through herdr-core, tests pass a stand-in. */
export interface FleetReach {
  members(): Promise<{
    members: VersionMember[];
    unreachable: { name: string; reason: string }[];
  }>;
  /** "Windows", "macOS" or "Linux". */
  os(m: VersionMember): Promise<string>;
  /** Run a program as given (no shell) on the member. */
  run(m: VersionMember, argv: string[], timeout: number): Promise<RunOutcome>;
}

/** One Ship Class program on one Sector. */
export interface ProgramVersion {
  program: string;
  /** The Ship Classes that run it (Claude Code and Perplexity both run `claude`). */
  classes: string[];
  /** Where it was found; absent when it is not installed there. */
  path?: string;
  /** The first line its `--version` printed. */
  raw?: string;
  /** The version number in it (`2.1.352` from `2.1.352 (Claude Code)`). */
  version?: string;
}

export type DriftKind = "behind" | "ahead" | "missing" | "unknown";

export interface Drift {
  program: string;
  kind: DriftKind;
  /** The version here, when there is one. */
  here?: string;
  /** The Mac's version. */
  mac: string;
}

export interface SectorVersions {
  name: string;
  os?: string;
  via?: string;
  /** The Sector the others are compared with. */
  mac: boolean;
  programs: ProgramVersion[];
  /** How its programs differ from the Mac's; empty for the Mac and for a Sector not read. */
  drift: Drift[];
  /** Why it could not be read. */
  error?: string;
}

export interface VersionReport {
  /** The Mac's Sector name; absent when no Mac answered. */
  mac?: string;
  sectors: SectorVersions[];
}

/** The Ship Class programs, each once, with the classes that run it, in SHIP_CLASSES order. */
export function shipPrograms(
  classes: readonly ShipClass[] = SHIP_CLASSES,
): { program: string; classes: string[] }[] {
  const out: { program: string; classes: string[] }[] = [];
  for (const c of classes) {
    const seen = out.find((p) => p.program === c.program);
    if (seen === undefined) out.push({ program: c.program, classes: [c.name] });
    else seen.classes.push(c.name);
  }
  return out;
}

/** The version number in a `--version` line, or undefined when it holds none. */
export function versionNumber(raw: string | undefined): string | undefined {
  const m = /\d+(?:\.\d+)+/.exec(raw ?? "");
  return m === null ? undefined : m[0];
}

/** -1, 0 or 1 as version `a` is older than, the same as or newer than `b`. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Folders an install puts these programs in that a system-started core's PATH leaves out. */
const POSIX_PATH_EXTRA =
  '"$HOME/.local/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"';

/** The login shell a POSIX Sector runs a line in. */
export function posixShell(os: string): string {
  return os === "macOS" ? "zsh" : "sh";
}

/** The argv that runs a POSIX line (in the login shell, the install folders on PATH) or a PowerShell script. */
export function shellArgv(os: string, posixLine: string, psScript: string) {
  if (os === "Windows") return windowsShellArgv(psScript);
  return [
    posixShell(os),
    "-lc",
    `export PATH=${POSIX_PATH_EXTRA}; ${posixLine}`,
  ];
}

/** The argv that prints `V<tab>program<tab>path<tab>first --version line` for each program. */
export function probeArgv(os: string, programs: string[]): string[] {
  const posix = `for p in ${programs.join(" ")}; do w=$(command -v "$p" 2>/dev/null); v=; if [ -n "$w" ]; then v=$("$p" --version 2>/dev/null </dev/null | head -n 1); fi; printf 'V\\t%s\\t%s\\t%s\\n' "$p" "$w" "$v"; done`;
  const list = programs.map(psQuote).join(", ");
  const ps =
    `foreach ($p in @(${list})) { ` +
    "$c = Get-Command $p -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1; " +
    "$w = ''; $v = ''; " +
    "if ($null -ne $c) { $w = $c.Source; $v = [string](& $c.Source --version 2>$null | Select-Object -First 1) }; " +
    '[Console]::Out.WriteLine("V`t$p`t$w`t$v") }; exit 0';
  return shellArgv(os, posix, ps);
}

/** Read the probe's lines into one entry per program asked for. */
export function parseProbe(
  text: string,
  programs: { program: string; classes: string[] }[],
): ProgramVersion[] {
  const found = new Map<string, { path: string; raw: string }>();
  for (const line of text.split(/\r?\n/)) {
    const parts = line.split("\t");
    if (parts[0] !== "V" || parts.length < 3) continue;
    found.set(parts[1] as string, {
      path: (parts[2] ?? "").trim(),
      raw: (parts[3] ?? "").trim(),
    });
  }
  return programs.map(({ program, classes }) => {
    const f = found.get(program);
    if (f === undefined || f.path === "") return { program, classes };
    const version = versionNumber(f.raw);
    return {
      program,
      classes,
      path: f.path,
      ...(f.raw === "" ? {} : { raw: f.raw }),
      ...(version === undefined ? {} : { version }),
    };
  });
}

/** How a Sector's programs differ from the Mac's. */
export function driftFrom(
  mac: ProgramVersion[],
  here: ProgramVersion[],
): Drift[] {
  const out: Drift[] = [];
  for (const m of mac) {
    if (m.version === undefined) continue;
    const h = here.find((p) => p.program === m.program);
    if (h?.path === undefined) {
      out.push({ program: m.program, kind: "missing", mac: m.version });
      continue;
    }
    if (h.version === undefined) {
      out.push({ program: m.program, kind: "unknown", mac: m.version });
      continue;
    }
    const c = compareVersions(h.version, m.version);
    if (c !== 0)
      out.push({
        program: m.program,
        kind: c < 0 ? "behind" : "ahead",
        here: h.version,
        mac: m.version,
      });
  }
  return out;
}

/** Drift that is flagged: a version that differs from the Mac's. */
export function isFlagged(d: Drift): boolean {
  return d.kind === "behind" || d.kind === "ahead";
}

/** Read every member's programs; the Mac is `mac`, else the first member whose system is macOS. */
export async function readVersions(
  reach: FleetReach,
  o: { mac?: string; classes?: readonly ShipClass[] } = {},
): Promise<VersionReport> {
  const programs = shipPrograms(o.classes);
  const names = programs.map((p) => p.program);
  const { members, unreachable } = await reach.members();
  const sectors: SectorVersions[] = await Promise.all(
    members.map(async (m): Promise<SectorVersions> => {
      const base = {
        name: m.name,
        ...(m.via === undefined ? {} : { via: m.via }),
        mac: false,
        programs: [] as ProgramVersion[],
        drift: [] as Drift[],
      };
      let os: string;
      try {
        os = await reach.os(m);
      } catch (e) {
        return { ...base, error: `its system could not be told: ${why(e)}` };
      }
      try {
        const r = await reach.run(m, probeArgv(os, names), 90);
        if (r.timedOut) return { ...base, os, error: "the probe timed out" };
        if (r.code !== 0)
          return {
            ...base,
            os,
            error: `the probe exited ${r.code ?? "abnormally"}: ${firstLine(r.stderr || r.stdout)}`,
          };
        return { ...base, os, programs: parseProbe(r.stdout, programs) };
      } catch (e) {
        return { ...base, os, error: why(e) };
      }
    }),
  );
  for (const u of unreachable)
    sectors.push({
      name: u.name,
      mac: false,
      programs: [],
      drift: [],
      error: u.reason,
    });
  const mac =
    o.mac === undefined
      ? sectors.find((s) => s.os === "macOS" && s.error === undefined)
      : sectors.find((s) => s.name === o.mac && s.error === undefined);
  if (mac !== undefined) {
    mac.mac = true;
    for (const s of sectors)
      if (s !== mac && s.error === undefined)
        s.drift = driftFrom(mac.programs, s.programs);
  }
  return { ...(mac === undefined ? {} : { mac: mac.name }), sectors };
}

function why(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function firstLine(s: string): string {
  return (s.trim().split(/\r?\n/)[0] ?? "").slice(0, 200);
}

/** The text lines of a report: one table per Sector, drift flagged on its row. */
export function reportLines(r: VersionReport): string[] {
  const lines: string[] = [];
  lines.push(
    r.mac === undefined
      ? "agent program versions on every Sector: no Mac answered, so drift cannot be told"
      : `agent program versions on every Sector, compared with the Mac (${r.mac})`,
  );
  for (const s of r.sectors) {
    const where = [s.os, s.via === undefined ? undefined : `through ${s.via}`]
      .filter(Boolean)
      .join(", ");
    const head = `${s.name}${where === "" ? "" : ` (${where})`}${s.mac ? " — the Mac" : ""}`;
    if (s.error !== undefined) {
      lines.push(`${head}: not read: ${s.error}`);
      continue;
    }
    lines.push(head);
    for (const p of s.programs) {
      const cls = p.classes.join(", ").padEnd(24);
      const prog = p.program.padEnd(9);
      const have =
        p.path === undefined
          ? "not installed"
          : (p.version ?? `version unknown${p.raw ? ` (${p.raw})` : ""}`);
      const d = s.drift.find((x) => x.program === p.program);
      const note =
        d === undefined
          ? ""
          : d.kind === "behind"
            ? `  DRIFT: behind the Mac's ${d.mac}`
            : d.kind === "ahead"
              ? `  DRIFT: ahead of the Mac's ${d.mac}`
              : d.kind === "missing"
                ? `  (the Mac has ${d.mac})`
                : `  (the Mac has ${d.mac}; this version could not be read)`;
      lines.push(`  ${cls} ${prog} ${have.padEnd(16)}${note}`.trimEnd());
    }
  }
  const flagged = r.sectors.flatMap((s) =>
    s.drift.filter(isFlagged).map((d) => ({ s, d })),
  );
  if (r.mac !== undefined) {
    if (flagged.length === 0) lines.push("no drift from the Mac");
    else {
      const behind = flagged.filter((f) => f.d.kind === "behind").length;
      const sectors = new Set(flagged.map((f) => f.s.name)).size;
      lines.push(
        `drift: ${flagged.length} program${flagged.length === 1 ? "" : "s"} on ${sectors} Sector${sectors === 1 ? "" : "s"} differ from the Mac` +
          (behind > 0
            ? `; fleetctl doctor --fleet all --align upgrades the ${behind} behind it`
            : "; none is behind it, and --align never downgrades"),
      );
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------
// --align

/** The npm package of each program installed with npm. */
export const NPM_PACKAGES: Record<string, string> = {
  claude: "@anthropic-ai/claude-code",
  codex: "@openai/codex",
  opencode: "opencode-ai",
  gemini: "@google/gemini-cli",
};

/** Whether a program's path is an npm global install (or a Node version manager's). */
export function isNpmPath(path: string): boolean {
  return /[\\/](npm|node_modules|\.npm-global|\.nvm|nvm|fnm|\.volta)[\\/]/i.test(
    path,
  );
}

/** Whether a program's path is Homebrew's. */
export function isBrewPath(path: string): boolean {
  return /\/(opt\/homebrew|Cellar|homebrew)\//.test(path);
}

/** The command (shell words, the same on every system) that installs `version` of a program found at `path`, or why there is none. */
export function alignCommand(
  program: string,
  version: string,
  path: string,
  /** The version installed now, when known. */
  from?: string,
): { command: string } | { reason: string } {
  const pkg = NPM_PACKAGES[program];
  // OpenCode 2 is not on npm (`opencode-ai` stops at 1.x), and moving to it removes OpenCode 1
  // (`opencode upgrade --major`): a change of line the owner makes, not a version alignment.
  if (
    program === "opencode" &&
    from !== undefined &&
    majorOf(version) > majorOf(from)
  )
    return {
      reason: `OpenCode ${majorOf(version)} is a new line that replaces OpenCode ${majorOf(from)} (not on npm); move to it by hand with opencode upgrade --major`,
    };
  if (isNpmPath(path) && pkg !== undefined)
    return { command: `npm install -g ${pkg}@${version}` };
  if (program === "claude") {
    if (isBrewPath(path))
      return {
        reason: "installed by Homebrew, which cannot install a set version",
      };
    return { command: `claude install ${version}` };
  }
  if (program === "opencode") {
    if (isBrewPath(path))
      return {
        reason: "installed by Homebrew, which cannot install a set version",
      };
    return { command: `opencode upgrade ${version}` };
  }
  if (isBrewPath(path))
    return {
      reason: "installed by Homebrew, which cannot install a set version",
    };
  if (program === "agy")
    return {
      reason:
        "agy update installs only its newest version, not a set one; upgrade it by hand",
    };
  if (pkg === undefined)
    return {
      reason: `no installer is known that takes a set version of ${program}; upgrade it by hand`,
    };
  return {
    reason: `installed outside npm (${path}); upgrade it by hand to ${version}`,
  };
}

/** One step of an alignment and how it went. */
export interface AlignStep {
  sector: string;
  program: string;
  from: string;
  to: string;
  command?: string;
  /** aligned: now at the Mac's version; failed: the command or the check after it failed; skipped: no command. */
  outcome: "aligned" | "failed" | "skipped" | "planned";
  detail?: string;
}

/** Bring each program behind the Mac to the Mac's version, Sector by Sector, one program at a time. */
export async function alignVersions(
  reach: FleetReach,
  report: VersionReport,
  o: {
    classes?: readonly ShipClass[];
    /** Only this Ship Class's program. */
    shipClass?: string;
    /** Only this Sector. */
    sector?: string;
    dryRun?: boolean;
    /** Seconds one install may run (herdr-core allows 600). */
    timeout?: number;
  } = {},
): Promise<AlignStep[]> {
  const programs = shipPrograms(o.classes);
  const onlyProgram =
    o.shipClass === undefined
      ? undefined
      : programs.find((p) => p.classes.includes(o.shipClass as string))
          ?.program;
  const steps: AlignStep[] = [];
  for (const s of report.sectors) {
    if (s.mac || s.error !== undefined || s.os === undefined) continue;
    if (o.sector !== undefined && s.name !== o.sector) continue;
    const member: VersionMember = {
      name: s.name,
      local: s.name === "local",
      ...(s.via === undefined ? {} : { via: s.via }),
    };
    for (const d of s.drift) {
      if (d.kind !== "behind") continue;
      if (onlyProgram !== undefined && d.program !== onlyProgram) continue;
      const p = s.programs.find((x) => x.program === d.program);
      const base = {
        sector: s.name,
        program: d.program,
        from: d.here ?? "?",
        to: d.mac,
      };
      const cmd = alignCommand(d.program, d.mac, p?.path ?? "", d.here);
      if ("reason" in cmd) {
        steps.push({ ...base, outcome: "skipped", detail: cmd.reason });
        continue;
      }
      if (o.dryRun === true) {
        steps.push({ ...base, command: cmd.command, outcome: "planned" });
        continue;
      }
      const ps = `${cmd.command}; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; exit 0`;
      let r: RunOutcome;
      try {
        r = await reach.run(
          member,
          shellArgv(s.os, cmd.command, ps),
          o.timeout ?? 600,
        );
      } catch (e) {
        steps.push({
          ...base,
          command: cmd.command,
          outcome: "failed",
          detail: why(e),
        });
        continue;
      }
      if (r.timedOut || r.code !== 0) {
        steps.push({
          ...base,
          command: cmd.command,
          outcome: "failed",
          detail: r.timedOut
            ? "timed out"
            : `exited ${r.code ?? "abnormally"}: ${lastLine(r.stderr || r.stdout)}`,
        });
        continue;
      }
      // Read it again: only the version it now answers counts.
      let now: string | undefined;
      try {
        const again = await reach.run(member, probeArgv(s.os, [d.program]), 90);
        now = parseProbe(again.stdout, [{ program: d.program, classes: [] }])[0]
          ?.version;
      } catch {}
      if (now !== undefined && compareVersions(now, d.mac) === 0)
        steps.push({ ...base, command: cmd.command, outcome: "aligned" });
      else
        steps.push({
          ...base,
          command: cmd.command,
          outcome: "failed",
          detail: `the install ran, but ${d.program} now answers ${now ?? "no version"}`,
        });
    }
  }
  return steps;
}

function majorOf(v: string): number {
  return Number(v.split(".")[0]);
}

/** What says why an install failed: npm's first two error lines other than where its log is, else the last line. */
function lastLine(s: string): string {
  const said = s
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => /error/i.test(x) && !/complete log/i.test(x))
    .slice(0, 2);
  if (said.length > 0) return said.join(" | ").slice(0, 300);
  const l = s
    .trim()
    .split(/\r?\n/)
    .filter((x) => x.trim() !== "");
  return (l[l.length - 1] ?? "").slice(0, 300);
}

/** The line one alignment step prints. */
export function stepLine(st: AlignStep): string {
  const what = `${st.sector}: ${st.program} ${st.from} -> ${st.to}`;
  if (st.outcome === "planned")
    return `would align ${what} with: ${st.command}`;
  if (st.outcome === "aligned") return `aligned ${what} (${st.command})`;
  if (st.outcome === "skipped") return `not aligned ${what}: ${st.detail}`;
  return `failed to align ${what} (${st.command}): ${st.detail}`;
}

// ---------------------------------------------------------------------------
// The real reach, through herdr-core

/** The fleet as this machine's herdr-core reaches it. */
export function coreReach(
  client: HcClient,
  o: { env?: Record<string, string | undefined>; fleetHome?: string } = {},
): FleetReach {
  const program = remoteProgram(o.env ?? process.env);
  const relayProgram = (via: string) => fleetctlOn(client, via, program);
  return {
    async members() {
      const l = await listFleets(client, {
        env: o.env,
        fleetHome: o.fleetHome,
      });
      return {
        members: l.fleets.map((f) => ({
          name: f.name,
          local: f.local,
          ...(f.via === undefined ? {} : { via: f.via }),
        })),
        unreachable: l.unreachable.map((u) => ({
          name: u.name,
          reason: u.degraded ?? u.reason,
        })),
      };
    },
    async os(m) {
      if (m.local) return osLabel(process.platform);
      const argv =
        m.via === undefined
          ? [await fleetctlOn(client, m.name, program), "sector", "here"]
          : [await relayProgram(m.via), "--fleet", m.name, "sector", "here"];
      const r = await execOnSector(client, [...argv, "--json"], {
        on: m.via ?? m.name,
        timeout: 60,
      });
      const text = Buffer.from(r.stdout).toString("utf8").trim();
      if (r.timedOut || r.code !== 0)
        throw new Error(
          `its sector here ${r.timedOut ? "timed out" : `exited ${r.code}`}`,
        );
      const os = String(
        (JSON.parse(text.split(/\r?\n/)[0] ?? "{}") as { os?: unknown }).os ??
          "",
      );
      if (os === "") throw new Error("its sector here did not name a system");
      return os;
    },
    async run(m, argv, timeout) {
      const r =
        m.via === undefined
          ? await execOnSector(client, argv, {
              on: m.local ? null : m.name,
              timeout,
            })
          : await execOnSector(
              client,
              [
                await relayProgram(m.via),
                "exec",
                "--on",
                m.name,
                "--timeout",
                String(timeout),
                "--",
                ...argv,
              ],
              { on: m.via, timeout: Math.min(600, timeout + 30) },
            );
      return {
        code: r.code,
        stdout: Buffer.from(r.stdout).toString("utf8"),
        stderr: Buffer.from(r.stderr).toString("utf8"),
        timedOut: r.timedOut,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Command line

export interface FleetDoctorArgs {
  json: boolean;
  align: boolean;
  dryRun: boolean;
  mac?: string;
  shipClass?: string;
  sector?: string;
}

/** Parse the words after `doctor` when `--fleet all` was given; an error names what is wrong. */
export function parseFleetDoctorArgs(
  args: string[],
  classes: readonly ShipClass[] = SHIP_CLASSES,
): FleetDoctorArgs | { error: string } {
  const out: FleetDoctorArgs = { json: false, align: false, dryRun: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const value = (): string | undefined => {
      const v = args[i + 1];
      if (v === undefined || v.startsWith("--")) return undefined;
      i++;
      return v;
    };
    if (a === "--json") out.json = true;
    else if (a === "--align") out.align = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--mac" || a === "--class" || a === "--sector") {
      const v = value();
      if (v === undefined) return { error: `${a} needs a value` };
      if (a === "--mac") out.mac = v;
      else if (a === "--sector") out.sector = v;
      else {
        if (!classes.some((c) => c.name === v))
          return {
            error: `no Ship Class ${v}; the classes are ${classes.map((c) => c.name).join(", ")}`,
          };
        out.shipClass = v;
      }
    } else return { error: `unknown word ${a}` };
  }
  if (
    !out.align &&
    (out.dryRun || out.shipClass !== undefined || out.sector !== undefined)
  )
    return { error: "--class, --sector and --dry-run go with --align" };
  return out;
}

export interface FleetDoctorOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** How the fleet is reached; default: this machine's herdr-core. */
  reach?: FleetReach;
  /** Runs `fn` with a core client (src/sector.ts withClient); used when no reach is given. */
  withCore?: (fn: (client: HcClient) => Promise<number>) => Promise<number>;
}

/** `fleetctl doctor --fleet all [...]`; returns the exit code: 1 while any program differs from the Mac. */
export async function runFleetDoctor(
  args: string[],
  o: FleetDoctorOptions,
): Promise<number> {
  const parsed = parseFleetDoctorArgs(args);
  if ("error" in parsed) {
    o.err(`fleetctl doctor --fleet all: ${parsed.error}`);
    o.err(FLEET_DOCTOR_USAGE);
    return 1;
  }
  const go = async (reach: FleetReach): Promise<number> => {
    const report = await readVersions(reach, { mac: parsed.mac });
    if (parsed.mac !== undefined && report.mac === undefined) {
      o.err(
        `fleetctl doctor --fleet all: the Mac named, ${parsed.mac}, did not answer`,
      );
      return 1;
    }
    let steps: AlignStep[] = [];
    let after = report;
    if (parsed.align) {
      if (report.mac === undefined) {
        o.err(
          "fleetctl doctor --fleet all --align: no Mac answered, so there is no version to align to",
        );
        return 1;
      }
      steps = await alignVersions(reach, report, {
        shipClass: parsed.shipClass,
        sector: parsed.sector,
        dryRun: parsed.dryRun,
      });
      if (steps.some((s) => s.outcome === "aligned"))
        after = await readVersions(reach, { mac: report.mac });
    }
    const flagged = after.sectors.some((s) => s.drift.some(isFlagged));
    const failed = steps.some((s) => s.outcome === "failed");
    if (parsed.json)
      o.out(
        JSON.stringify(
          {
            ok: !flagged && !failed,
            mac: after.mac ?? null,
            sectors: after.sectors,
            ...(parsed.align ? { align: steps } : {}),
          },
          null,
          2,
        ),
      );
    else {
      if (parsed.align) {
        if (steps.length === 0)
          o.out("--align: nothing behind the Mac to upgrade");
        for (const st of steps) o.out(stepLine(st));
      }
      for (const l of reportLines(after)) o.out(l);
    }
    return flagged || failed ? 1 : 0;
  };
  if (o.reach !== undefined) return go(o.reach);
  if (o.withCore === undefined)
    throw new Error("runFleetDoctor needs reach or withCore");
  return o.withCore((client) => go(coreReach(client)));
}
