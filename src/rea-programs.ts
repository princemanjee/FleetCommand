// The one table of outside programs REA can use (REA ticket 02). Doctor reads it, install reads
// it, and the later "New Assimilation" box reads it. Each entry is free or paid and says how to
// find the program on macOS, Windows and Linux. FleetCommand installs only the free ones and only
// through the machine's package manager (Homebrew, winget, pip). On Linux it runs no package
// manager at all: a missing free program is named as skipped, with how to get it; a paid program (Hopper, IDA, JEB) is named and nothing
// else: no code path here buys, subscribes to or installs one. No refusal layer (docs/adr/0001).
import type { Runner } from "./rea.ts";

export type ReaPlatform = "darwin" | "win32" | "linux";

/** One way to find a program: a command that exits 0 when the program is there. */
export interface Probe {
  cmd: string;
  args: string[];
}

/** How to install a free program with the machine's package manager; none = no package there. */
export interface PackageStep {
  manager: "brew" | "winget" | "pip";
  args: string[];
}

export interface ReaProgram {
  id: string;
  name: string;
  cost: "free" | "paid";
  detect: Record<ReaPlatform, Probe[]>;
  /** Free programs only. Steps run in order; a program with none on a platform is named, not installed. */
  install?: Record<ReaPlatform, PackageStep[] | string>;
  /** Plain words for where to get a paid program, or a free one with no package on a platform. */
  note?: string;
}

const pip: PackageStep = {
  manager: "pip",
  args: ["install", "--user", "frida-tools"],
};

export const REA_PROGRAMS: readonly ReaProgram[] = [
  {
    id: "ghidra",
    name: "Ghidra",
    cost: "free",
    detect: {
      darwin: [{ cmd: "ghidraRun", args: ["--help"] }],
      win32: [{ cmd: "ghidraRun", args: ["--help"] }],
      linux: [{ cmd: "ghidraRun", args: ["--help"] }],
    },
    install: {
      darwin: [
        { manager: "brew", args: ["install", "--cask", "temurin"] },
        { manager: "brew", args: ["install", "--cask", "ghidra"] },
      ],
      win32:
        "winget has no Ghidra package; get it from https://ghidra-sre.org and put ghidraRun on PATH",
      linux:
        "get it from https://ghidra-sre.org or your distribution's packages and put ghidraRun on PATH",
    },
  },
  {
    id: "jdk",
    name: "JDK (for Ghidra and JADX)",
    cost: "free",
    detect: {
      darwin: [{ cmd: "java", args: ["-version"] }],
      win32: [{ cmd: "java", args: ["-version"] }],
      linux: [{ cmd: "java", args: ["-version"] }],
    },
    install: {
      darwin: [{ manager: "brew", args: ["install", "--cask", "temurin"] }],
      win32: [
        {
          manager: "winget",
          args: [
            "install",
            "--id",
            "EclipseAdoptium.Temurin.21.JDK",
            "-e",
            "--source",
            "winget",
            "--accept-package-agreements",
            "--accept-source-agreements",
          ],
        },
      ],
      linux: "install JDK 21 or later with your distribution's packages",
    },
  },
  {
    id: "frida",
    name: "Frida",
    cost: "free",
    detect: {
      darwin: [{ cmd: "frida", args: ["--version"] }],
      win32: [{ cmd: "frida", args: ["--version"] }],
      linux: [{ cmd: "frida", args: ["--version"] }],
    },
    install: {
      darwin: [pip],
      win32: [pip],
      linux:
        "install it with pipx install frida-tools or your distribution's packages",
    },
  },
  {
    id: "jadx",
    name: "JADX",
    cost: "free",
    detect: {
      darwin: [{ cmd: "jadx", args: ["--version"] }],
      win32: [{ cmd: "jadx", args: ["--version"] }],
      linux: [{ cmd: "jadx", args: ["--version"] }],
    },
    install: {
      darwin: [{ manager: "brew", args: ["install", "jadx"] }],
      win32: [
        {
          manager: "winget",
          args: [
            "install",
            "--id",
            "Skylot.jadx",
            "-e",
            "--source",
            "winget",
            "--accept-package-agreements",
            "--accept-source-agreements",
          ],
        },
      ],
      linux:
        "get it from https://github.com/skylot/jadx/releases or your distribution's packages",
    },
  },
  {
    id: "hopper",
    name: "Hopper",
    cost: "paid",
    detect: {
      darwin: [{ cmd: "hopper", args: ["--version"] }],
      win32: [],
      linux: [{ cmd: "hopper", args: ["--version"] }],
    },
    note: "paid; FleetCommand never buys it",
  },
  {
    id: "ida",
    name: "IDA",
    cost: "paid",
    detect: {
      darwin: [{ cmd: "ida64", args: ["-h"] }],
      win32: [{ cmd: "ida64", args: ["-h"] }],
      linux: [{ cmd: "ida64", args: ["-h"] }],
    },
    note: "paid; FleetCommand never buys it",
  },
  {
    id: "jeb",
    name: "JEB",
    cost: "paid",
    detect: {
      darwin: [{ cmd: "jeb", args: ["--help"] }],
      win32: [{ cmd: "jeb", args: ["--help"] }],
      linux: [{ cmd: "jeb", args: ["--help"] }],
    },
    note: "paid; FleetCommand never buys it",
  },
];

export function reaPlatform(platform: string = process.platform): ReaPlatform {
  if (platform === "win32") return "win32";
  if (platform === "linux") return "linux";
  return "darwin";
}

export interface ProgramState {
  id: string;
  name: string;
  cost: "free" | "paid";
  present: boolean;
}

export function detectPrograms(
  run: Runner,
  platform: string = process.platform,
): ProgramState[] {
  const p = reaPlatform(platform);
  return REA_PROGRAMS.map((g) => ({
    id: g.id,
    name: g.name,
    cost: g.cost,
    present: g.detect[p].some((probe) => {
      const r = run(probe.cmd, probe.args);
      return r !== null && r.status === 0;
    }),
  }));
}

/** The doctor lines: one per program, present or missing, free or paid. */
export function programLines(states: ProgramState[]): string[] {
  return states.map(
    (s) =>
      `REA program ${s.name}: ${s.present ? "present" : "missing"} (${s.cost})`,
  );
}

export interface ProgramsInstall {
  /** Programs installed now, failed, already there, or skipped on purpose (Linux). */
  installed: string[];
  failed: string[];
  present: string[];
  skipped: string[];
  lines: string[];
}

/**
 * Install the missing FREE programs. A paid program is never touched. A failed one is named and
 * the rest still go; this never throws.
 */
export function installPrograms(
  run: Runner,
  platform: string = process.platform,
): ProgramsInstall {
  const p = reaPlatform(platform);
  const out: ProgramsInstall = {
    installed: [],
    failed: [],
    present: [],
    skipped: [],
    lines: [],
  };
  const states = detectPrograms(run, platform);
  for (const prog of REA_PROGRAMS) {
    if (prog.cost !== "free" || prog.install === undefined) continue;
    const st = states.find((s) => s.id === prog.id);
    if (st?.present === true) {
      out.present.push(prog.name);
      continue;
    }
    const how = prog.install[p];
    // Linux: no package manager runs (no brew, no pip); the program is named with how to get it.
    if (p === "linux" && typeof how === "string") {
      out.skipped.push(prog.name);
      out.lines.push(
        `REA program ${prog.name}: skipped on Linux, FleetCommand installs no analysis programs here (${how})`,
      );
      continue;
    }
    if (typeof how === "string") {
      out.failed.push(prog.name);
      out.lines.push(`REA program ${prog.name}: not installed (${how})`);
      continue;
    }
    let bad: string | undefined;
    for (const step of how) {
      const r = run(step.manager, step.args);
      if (r === null) {
        bad = `${step.manager} is not on this machine`;
        break;
      }
      if (r.status !== 0) {
        const why = r.stderr.split(/\r?\n/).filter(Boolean).slice(-1)[0];
        bad = `${step.manager} ${step.args.join(" ")} failed${why ? ` (${why})` : ""}`;
        break;
      }
    }
    if (bad === undefined) {
      out.installed.push(prog.name);
      out.lines.push(`REA program ${prog.name}: installed`);
    } else {
      out.failed.push(prog.name);
      out.lines.push(
        `REA program ${prog.name}: could not install, ${bad}. The rest of the install is done.`,
      );
    }
  }
  return out;
}
