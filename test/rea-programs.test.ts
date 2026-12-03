// REA ticket 02: analysis programs. Fake programs and a fake package manager on PATH stand in
// for the real ones; nothing is installed and nothing is bought.
import { afterAll, describe, expect, it } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDoctorCommand } from "../src/doctor.ts";
import { makeReaHooks, makeRunner } from "../src/rea.ts";
import {
  REA_PROGRAMS,
  detectPrograms,
  installPrograms,
} from "../src/rea-programs.ts";

const win = process.platform === "win32";
const base = mkdtempSync(join(tmpdir(), "fleetctl-reaprog-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
// The table these tests drive: Windows on Windows, else the Mac one (a Linux box runs the Mac
// cases too, as the fakes are plain sh scripts). The Linux table has its own cases below.
const plat = win ? "win32" : "darwin";
// The package manager that table uses.
const manager = win ? "winget" : "brew";

interface Fake {
  present?: string[];
  pkgFails?: boolean;
  noManager?: boolean;
  noPip?: boolean;
}

/** Fake programs by name. Package installs are logged; with `pkgFails` they exit 1. */
function fake(opts: Fake): { env: Record<string, string>; log: string } {
  const dir = join(base, `f${n++}`);
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "calls.log");
  const prog = (name: string, lines: string[]): void => {
    if (win)
      writeFileSync(
        join(dir, `${name}.cmd`),
        `@echo off\r\n${lines.join("\r\n")}\r\n`,
      );
    else {
      writeFileSync(join(dir, name), `#!/bin/sh\n${lines.join("\n")}\n`);
      chmodSync(join(dir, name), 0o755);
    }
  };
  for (const name of opts.present ?? []) prog(name, ["exit 0"]);
  const fails = opts.pkgFails === true;
  const logged = (who: string): string[] =>
    win
      ? [
          `echo ${who} %* >> "${log}"`,
          fails ? "echo boom 1>&2" : "rem ok",
          `exit /b ${fails ? 1 : 0}`,
        ]
      : [
          `echo "${who} $*" >> "${log}"`,
          fails ? "echo boom >&2" : ": ok",
          `exit ${fails ? 1 : 0}`,
        ];
  if (opts.noManager !== true) prog(manager, logged(manager));
  if (opts.noPip !== true) prog("pip", logged("pip"));
  const sys = win
    ? `${process.env.SystemRoot ?? "C:\\Windows"}\\System32`
    : "/usr/bin:/bin";
  return { env: { PATH: `${dir}${win ? ";" : ":"}${sys}` }, log };
}

const callsOf = (log: string): string => {
  try {
    return readFileSync(log, "utf8");
  } catch {
    return "";
  }
};

describe("the program table", () => {
  it("marks each program free or paid, and names Hopper, IDA and JEB as paid", () => {
    const paid = REA_PROGRAMS.filter((p) => p.cost === "paid").map(
      (p) => p.name,
    );
    expect(paid).toEqual(["Hopper", "IDA", "JEB"]);
    const free = REA_PROGRAMS.filter((p) => p.cost === "free").map(
      (p) => p.name,
    );
    expect(free).toContain("Ghidra");
    expect(free).toContain("Frida");
    expect(free).toContain("JADX");
  });

  it("gives a paid program no install step at all", () => {
    for (const p of REA_PROGRAMS.filter((x) => x.cost === "paid"))
      expect(p.install).toBeUndefined();
  });
});

describe("detection", () => {
  it("finds a fake program on PATH and calls the rest missing", () => {
    const { env } = fake({ present: ["frida", "ida64"] });
    const s = detectPrograms(makeRunner(env));
    const by = (id: string) => s.find((x) => x.id === id)?.present;
    expect(by("frida")).toBe(true);
    expect(by("ida")).toBe(true);
    expect(by("jadx")).toBe(false);
    expect(by("ghidra")).toBe(false);
  });
});

describe("installing the free programs", () => {
  it("installs missing free ones through the package manager and never touches a paid one", () => {
    const { env, log } = fake({});
    const r = installPrograms(makeRunner(env), plat);
    const calls = callsOf(log).toLowerCase();
    expect(calls).toContain("jadx");
    expect(calls).toContain("frida-tools");
    expect(r.installed).toContain("JADX");
    for (const w of ["hopper", "ida64", "jeb"]) expect(calls).not.toContain(w);
  });

  it("does not reinstall a program that is present", () => {
    const { env, log } = fake({
      present: ["jadx", "frida", "java", "ghidraRun"],
    });
    const r = installPrograms(makeRunner(env), plat);
    expect(callsOf(log)).toBe("");
    expect(r.present).toContain("JADX");
  });

  it("names a failed one and still finishes", () => {
    const { env } = fake({ pkgFails: true });
    const r = installPrograms(makeRunner(env), plat);
    expect(r.failed).toContain("JADX");
    expect(r.lines.join("\n")).toContain("could not install");
    expect(r.lines.join("\n")).toContain("rest of the install is done");
  });

  it("names a missing package manager", () => {
    const { env } = fake({ noManager: true, noPip: true });
    const r = installPrograms(makeRunner(env), plat);
    expect(r.lines.join("\n")).toContain("is not on this machine");
  });
});

describe("doctor lists every program", () => {
  const doctor = (args: string[], env: Record<string, string>) => {
    const out: string[] = [];
    runDoctorCommand(args, {
      out: (l) => out.push(l),
      err: () => {},
      home: base,
      rea: makeRunner(env),
    });
    return out.join("\n");
  };

  it("says present or missing and free or paid, in text", () => {
    const { env } = fake({ present: ["frida"] });
    const t = doctor([base, "--rea"], env);
    expect(t).toContain("REA program Frida: present (free)");
    expect(t).toContain("REA program JADX: missing (free)");
    expect(t).toContain("REA program Hopper: missing (paid)");
    expect(t).toContain("REA program JEB: missing (paid)");
  });

  it("carries the same in --json", () => {
    const { env } = fake({ present: ["frida"] });
    const j = JSON.parse(doctor([base, "--json"], env));
    type P = { id: string };
    expect(j.rea.programs.find((p: P) => p.id === "frida")).toMatchObject({
      present: true,
      cost: "free",
    });
    expect(j.rea.programs.find((p: P) => p.id === "ida")).toMatchObject({
      present: false,
      cost: "paid",
    });
  });
});

describe("the REA install hook", () => {
  it("installs the programs even when REA itself cannot be installed", () => {
    const { env, log } = fake({});
    const r = makeReaHooks(makeRunner(env), plat).install();
    expect(r.state).toBe("failed");
    expect(callsOf(log).toLowerCase()).toContain("jadx");
    expect(r.lines.join("\n")).toContain("REA program JADX: installed");
  });
});

// G13 (Linux parity): on Linux, install runs no brew and no pip; each missing free program is
// named as skipped, with how to get it, and nothing counts as failed. Runs on any host but
// Windows, as the fakes are sh scripts.
describe.skipIf(win)("installing on Linux", () => {
  it("runs no package manager and names each missing free program as skipped", () => {
    const { env, log } = fake({});
    const r = installPrograms(makeRunner(env), "linux");
    expect(callsOf(log)).toBe("");
    expect(r.installed).toEqual([]);
    expect(r.failed).toEqual([]);
    expect(r.skipped).toEqual([
      "Ghidra",
      "JDK (for Ghidra and JADX)",
      "Frida",
      "JADX",
    ]);
    const text = r.lines.join("\n");
    expect(text).not.toContain("brew");
    expect(text).not.toContain("not on this machine");
    expect(text).toContain("REA program Frida: skipped on Linux");
    expect(text).toContain("pipx install frida-tools");
  });

  it("finds present programs with the same probes and skips nothing for them", () => {
    const { env, log } = fake({
      present: ["jadx", "frida", "java", "ghidraRun"],
    });
    const r = installPrograms(makeRunner(env), "linux");
    expect(callsOf(log)).toBe("");
    expect(r.skipped).toEqual([]);
    expect(r.present).toContain("JADX");
    expect(r.lines).toEqual([]);
  });

  it("the install hook carries the skipped lines and calls no brew or pip", () => {
    const { env, log } = fake({});
    const r = makeReaHooks(makeRunner(env), "linux").install();
    expect(callsOf(log)).toBe("");
    expect(r.programs?.skipped).toContain("JADX");
    expect(r.lines.join("\n")).not.toContain("brew");
  });

  it("detects programs on Linux, paid ones included", () => {
    const { env } = fake({ present: ["frida", "hopper"] });
    const s = detectPrograms(makeRunner(env), "linux");
    const by = (id: string) => s.find((x) => x.id === id)?.present;
    expect(by("frida")).toBe(true);
    expect(by("hopper")).toBe(true);
    expect(by("jadx")).toBe(false);
  });
});
