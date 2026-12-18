// Task P17.SS3.SH1.T1: `fleetctl doctor --fleet all` reports each Ship Class program's version on every
// Sector, flags drift from the Mac, and `--align` upgrades a program behind the Mac to the Mac's version.
// A stand-in fleet answers the probes here; the real fleet is read by the command itself.
// Run: bun test test/fleet-versions.test.ts

import { describe, expect, test } from "bun:test";
import type { ShipClass } from "../src/adapters.ts";
import { main } from "../src/cli.ts";
import {
  alignCommand,
  alignVersions,
  compareVersions,
  coreReach,
  driftFrom,
  type FleetReach,
  parseFleetDoctorArgs,
  parseProbe,
  probeArgv,
  readVersions,
  reportLines,
  runFleetDoctor,
  shipPrograms,
  versionNumber,
} from "../src/fleet-versions.ts";
import type { HcClient } from "../src/herdr/client.ts";

/** A stand-in Sector: its system, and each program's path and first `--version` line. */
interface FakeSector {
  name: string;
  os: string;
  local?: boolean;
  via?: string;
  programs: Record<string, { path: string; raw: string }>;
  /** What an install command does to the programs; default: nothing. */
  install?: (
    command: string,
    s: FakeSector,
  ) => { code: number; stderr?: string };
}

function fakeFleet(
  sectors: FakeSector[],
  unreachable: { name: string; reason: string }[] = [],
) {
  const runs: { sector: string; argv: string[] }[] = [];
  const reach: FleetReach = {
    members: async () => ({
      members: sectors.map((s) => ({
        name: s.name,
        local: s.local === true,
        ...(s.via === undefined ? {} : { via: s.via }),
      })),
      unreachable,
    }),
    os: async (m) => {
      const s = sectors.find((x) => x.name === m.name);
      if (s === undefined) throw new Error("no such sector");
      return s.os;
    },
    run: async (m, argv) => {
      const s = sectors.find((x) => x.name === m.name) as FakeSector;
      runs.push({ sector: s.name, argv });
      const script = argv[argv.length - 1] as string;
      if (script.includes("V\\t") || script.includes("V`t")) {
        const asked =
          s.os === "Windows"
            ? [...script.matchAll(/'([a-z]+)'/g)].map((x) => x[1] as string)
            : (/for p in ([^;]+);/.exec(script)?.[1] ?? "").trim().split(" ");
        const lines = asked.map((p) => {
          const have = s.programs[p];
          return `V\t${p}\t${have?.path ?? ""}\t${have?.raw ?? ""}`;
        });
        return {
          code: 0,
          stdout: `${lines.join("\n")}\n`,
          stderr: "",
          timedOut: false,
        };
      }
      const r = s.install?.(script, s) ?? { code: 0 };
      return {
        code: r.code,
        stdout: "",
        stderr: r.stderr ?? "",
        timedOut: false,
      };
    },
  };
  return { reach, runs };
}

const MAC: FakeSector = {
  name: "macstudio",
  os: "macOS",
  programs: {
    claude: {
      path: "/opt/u/.local/bin/claude",
      raw: "2.1.352 (Claude Code)",
    },
    codex: { path: "/opt/homebrew/bin/codex", raw: "codex-cli 0.172.0" },
    agy: { path: "/opt/u/.local/bin/agy", raw: "1.6.0" },
    opencode: { path: "/opt/u/.npm-global/bin/opencode", raw: "1.19.6" },
    gemini: { path: "/usr/local/bin/gemini", raw: "0.70.0" },
  },
};

function pc(): FakeSector {
  return {
    name: "local",
    os: "Windows",
    local: true,
    programs: {
      claude: {
        path: "C:\\Users\\p\\.local\\bin\\claude.exe",
        raw: "2.1.352 (Claude Code)",
      },
      codex: {
        path: "C:\\Users\\p\\AppData\\Roaming\\npm\\codex.cmd",
        raw: "codex-cli 0.172.0",
      },
      agy: {
        path: "C:\\Users\\p\\AppData\\Local\\agy\\bin\\agy.exe",
        raw: "1.6.0",
      },
      opencode: {
        path: "C:\\Users\\p\\AppData\\Roaming\\npm\\opencode.cmd",
        raw: "1.19.4",
      },
      gemini: {
        path: "C:\\Users\\p\\AppData\\Roaming\\npm\\gemini.cmd",
        raw: "0.71.1",
      },
    },
    install(command, s) {
      const m = /npm install -g opencode-ai@([0-9.]+)/.exec(command);
      if (m === null) return { code: 1, stderr: `unexpected: ${command}` };
      s.programs.opencode = {
        path: s.programs.opencode?.path as string,
        raw: m[1] as string,
      };
      return { code: 0 };
    },
  };
}

describe("version numbers", () => {
  test("the number is taken out of each program's --version line", () => {
    expect(versionNumber("2.1.352 (Claude Code)")).toBe("2.1.352");
    expect(versionNumber("codex-cli 0.172.0")).toBe("0.172.0");
    expect(versionNumber("opencode v2.4.3")).toBe("2.4.3");
    expect(versionNumber("no number")).toBeUndefined();
  });

  test("versions compare part by part, as numbers", () => {
    expect(compareVersions("1.19.6", "2.4.3")).toBe(-1);
    expect(compareVersions("2.1.352", "2.1.334")).toBe(1);
    expect(compareVersions("1.6", "1.6.0")).toBe(0);
  });

  test("Claude Code and Perplexity share one program, asked once", () => {
    // A fixed list: the real one grows as Ship Classes are added (Pi, P18).
    const cls = (name: string, program: string) =>
      ({ name, program }) as unknown as ShipClass;
    const p = shipPrograms([
      cls("claude-code", "claude"),
      cls("codex", "codex"),
      cls("opencode", "opencode"),
      cls("perplexity", "claude"),
    ]);
    expect(p).toEqual([
      { program: "claude", classes: ["claude-code", "perplexity"] },
      { program: "codex", classes: ["codex"] },
      { program: "opencode", classes: ["opencode"] },
    ]);
  });
});

describe("the probe", () => {
  test("a POSIX Sector is asked in its login shell, with the install folders on PATH", () => {
    const argv = probeArgv("macOS", ["claude", "gemini"]);
    expect(argv.slice(0, 2)).toEqual(["zsh", "-lc"]);
    expect(argv[2]).toContain("/opt/homebrew/bin");
    expect(argv[2]).toContain("for p in claude gemini;");
    expect(probeArgv("Linux", ["claude"])[0]).toBe("sh");
  });

  test("a Windows Sector is asked in PowerShell with the registry PATH", () => {
    const argv = probeArgv("Windows", ["claude"]);
    expect(argv[0]).toBe("powershell");
    const script = argv[argv.length - 1] as string;
    expect(script).toContain("GetEnvironmentVariable('Path','User')");
    expect(script).toContain("@('claude')");
  });

  test("its answer is read into one entry per program; a missing one has no path", () => {
    const got = parseProbe(
      "V\tclaude\t/x/claude\t2.1.352 (Claude Code)\r\nV\tgemini\t\t\nnoise\n",
      [
        { program: "claude", classes: ["claude-code"] },
        { program: "gemini", classes: ["gemini"] },
        { program: "agy", classes: ["antigravity"] },
      ],
    );
    expect(got[0]).toEqual({
      program: "claude",
      classes: ["claude-code"],
      path: "/x/claude",
      raw: "2.1.352 (Claude Code)",
      version: "2.1.352",
    });
    expect(got[1]?.path).toBeUndefined();
    expect(got[2]?.path).toBeUndefined();
  });
});

describe("drift from the Mac", () => {
  test("behind, ahead, missing and unreadable are told apart; the same version is no drift", () => {
    const mac = parseProbe(
      "V\ta\t/a\t1.0.0\nV\tb\t/b\t1.0.0\nV\tc\t/c\t1.0.0\nV\td\t/d\t1.0.0\nV\te\t/e\t1.0.0\n",
      ["a", "b", "c", "d", "e"].map((program) => ({ program, classes: [] })),
    );
    const here = parseProbe(
      "V\ta\t/a\t0.9.0\nV\tb\t/b\t1.1.0\nV\td\t/d\tweird\nV\te\t/e\t1.0.0\n",
      ["a", "b", "c", "d", "e"].map((program) => ({ program, classes: [] })),
    );
    expect(driftFrom(mac, here)).toEqual([
      { program: "a", kind: "behind", here: "0.9.0", mac: "1.0.0" },
      { program: "b", kind: "ahead", here: "1.1.0", mac: "1.0.0" },
      { program: "c", kind: "missing", mac: "1.0.0" },
      { program: "d", kind: "unknown", mac: "1.0.0" },
    ]);
  });

  test("doctor --fleet all shows a table per Sector and flags drift from the Mac", async () => {
    const { reach } = fakeFleet(
      [
        pc(),
        MAC,
        { name: "fc-arch", os: "Linux", via: "macstudio", programs: {} },
      ],
      [{ name: "rog", reason: "sector is unreachable" }],
    );
    const report = await readVersions(reach);
    expect(report.mac).toBe("macstudio");
    const lines = reportLines(report);
    const text = lines.join("\n");
    expect(lines[0]).toBe(
      "agent program versions on every Sector, compared with the Mac (macstudio)",
    );
    expect(text).toContain("local (Windows)\n");
    expect(text).toContain("macstudio (macOS) — the Mac\n");
    expect(text).toContain("fc-arch (Linux, through macstudio)\n");
    expect(text).toContain("rog: not read: sector is unreachable");
    const row = (s: string) => lines.find((l) => l.includes(s)) ?? "";
    expect(row("opencode  1.19.4")).toContain("DRIFT: behind the Mac's 1.19.6");
    expect(row("gemini    0.71.1")).toContain(
      "DRIFT: ahead of the Mac's 0.70.0",
    );
    expect(row("claude-code, perplexity  claude    2.1.352")).not.toContain(
      "DRIFT",
    );
    expect(text).toContain("not installed     (the Mac has 0.70.0)");
    expect(lines[lines.length - 1]).toBe(
      "drift: 2 programs on 1 Sector differ from the Mac; fleetctl doctor --fleet all --align upgrades the 1 behind it",
    );
  });

  test("without a Mac nothing is called drift", async () => {
    const { reach } = fakeFleet([pc()]);
    const report = await readVersions(reach);
    expect(report.mac).toBeUndefined();
    expect(report.sectors[0]?.drift).toEqual([]);
    expect(reportLines(report)[0]).toContain("no Mac answered");
  });

  test("--mac names the reference Sector", async () => {
    const { reach } = fakeFleet([pc(), MAC]);
    const report = await readVersions(reach, { mac: "local" });
    expect(report.mac).toBe("local");
    expect(
      report.sectors.find((s) => s.name === "macstudio")?.drift,
    ).toContainEqual({
      program: "opencode",
      kind: "ahead",
      here: "1.19.6",
      mac: "1.19.4",
    });
  });
});

describe("--align", () => {
  test("each program's installer that takes a set version is picked by how it is installed", () => {
    expect(
      alignCommand(
        "opencode",
        "2.4.3",
        "C:\\Users\\p\\AppData\\Roaming\\npm\\opencode.cmd",
      ),
    ).toEqual({ command: "npm install -g opencode-ai@2.4.3" });
    expect(
      alignCommand("opencode", "2.4.3", "/opt/u/.opencode/bin/opencode"),
    ).toEqual({
      command: "opencode upgrade 2.4.3",
    });
    expect(
      alignCommand("claude", "2.1.352", "/opt/u/.local/bin/claude"),
    ).toEqual({
      command: "claude install 2.1.352",
    });
    expect(
      alignCommand(
        "claude",
        "2.1.352",
        "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js",
      ),
    ).toEqual({ command: "npm install -g @anthropic-ai/claude-code@2.1.352" });
    expect(
      alignCommand("gemini", "0.70.0", "/opt/u/.npm-global/bin/gemini"),
    ).toEqual({
      command: "npm install -g @google/gemini-cli@0.70.0",
    });
    expect(
      "reason" in alignCommand("codex", "0.172.0", "/opt/homebrew/bin/codex"),
    ).toBe(true);
    expect(
      "reason" in alignCommand("agy", "1.6.0", "/opt/u/.local/bin/agy"),
    ).toBe(true);
    // OpenCode 2 is not on npm, and moving to it removes OpenCode 1: never done by --align.
    const major = alignCommand(
      "opencode",
      "2.4.3",
      "C:\\Users\\p\\AppData\\Roaming\\npm\\opencode.cmd",
      "1.19.6",
    );
    expect(major).toEqual({
      reason:
        "OpenCode 2 is a new line that replaces OpenCode 1 (not on npm); move to it by hand with opencode upgrade --major",
    });
  });

  test("a drifted program is brought to the Mac's version and read again", async () => {
    const { reach, runs } = fakeFleet([pc(), MAC]);
    const report = await readVersions(reach);
    const steps = await alignVersions(reach, report);
    expect(steps).toEqual([
      {
        sector: "local",
        program: "opencode",
        from: "1.19.4",
        to: "1.19.6",
        command: "npm install -g opencode-ai@1.19.6",
        outcome: "aligned",
      },
    ]);
    const install = runs.find((r) =>
      (r.argv.at(-1) ?? "").includes("npm install"),
    );
    expect(install?.sector).toBe("local");
    expect(install?.argv[0]).toBe("powershell");
    // gemini is ahead of the Mac: never downgraded.
    expect(runs.some((r) => (r.argv.at(-1) ?? "").includes("gemini-cli"))).toBe(
      false,
    );
    const again = await readVersions(reach);
    expect(again.sectors.find((s) => s.name === "local")?.drift).toEqual([
      { program: "gemini", kind: "ahead", here: "0.71.1", mac: "0.70.0" },
    ]);
  });

  test("a failed npm install says npm's own reason", async () => {
    const s = pc();
    s.install = () => ({
      code: 1,
      stderr:
        "npm error code ETARGET\nnpm error notarget No matching version found for opencode-ai@1.19.6.\nnpm error A complete log of this run can be found in: x.log\n",
    });
    const { reach } = fakeFleet([s, MAC]);
    const steps = await alignVersions(reach, await readVersions(reach));
    expect(steps[0]?.detail).toBe(
      "exited 1: npm error code ETARGET | npm error notarget No matching version found for opencode-ai@1.19.6.",
    );
  });

  test("an install that does not change the version is a failure, not aligned", async () => {
    const s = pc();
    s.install = () => ({ code: 0 });
    const { reach } = fakeFleet([s, MAC]);
    const steps = await alignVersions(reach, await readVersions(reach));
    expect(steps[0]?.outcome).toBe("failed");
    expect(steps[0]?.detail).toBe(
      "the install ran, but opencode now answers 1.19.4",
    );
  });

  test("--dry-run runs nothing; --sector and --class narrow it", async () => {
    const rog: FakeSector = {
      name: "rog",
      os: "Windows",
      programs: {
        claude: {
          path: "C:\\Users\\r\\.local\\bin\\claude.exe",
          raw: "2.1.334",
        },
        opencode: {
          path: "C:\\Users\\r\\AppData\\Roaming\\npm\\opencode.cmd",
          raw: "1.19.0",
        },
      },
    };
    const { reach, runs } = fakeFleet([pc(), MAC, rog]);
    const report = await readVersions(reach);
    const before = runs.length;
    const planned = await alignVersions(reach, report, { dryRun: true });
    expect(runs.length).toBe(before);
    expect(planned.map((p) => `${p.sector} ${p.program} ${p.outcome}`)).toEqual(
      ["local opencode planned", "rog claude planned", "rog opencode planned"],
    );
    const one = await alignVersions(reach, report, {
      dryRun: true,
      sector: "rog",
      shipClass: "perplexity",
    });
    expect(one.map((p) => `${p.sector} ${p.program} ${p.command}`)).toEqual([
      "rog claude claude install 2.1.352",
    ]);
  });

  test("the command exits 1 while drift remains and prints each step", async () => {
    const { reach } = fakeFleet([pc(), MAC]);
    const out: string[] = [];
    const code = await runFleetDoctor(["--align", "--class", "opencode"], {
      out: (l) => out.push(l),
      err: (l) => out.push(`ERR ${l}`),
      reach,
    });
    expect(out[0]).toBe(
      "aligned local: opencode 1.19.4 -> 1.19.6 (npm install -g opencode-ai@1.19.6)",
    );
    // gemini is still ahead of the Mac.
    expect(code).toBe(1);
    const json: string[] = [];
    await runFleetDoctor(["--json"], {
      out: (l) => json.push(l),
      err: () => {},
      reach,
    });
    const parsed = JSON.parse(json.join("\n"));
    expect(parsed.mac).toBe("macstudio");
    expect(parsed.ok).toBe(false);
  });
});

describe("the command line", () => {
  test("words that go with --align need it; an unknown class is refused", () => {
    expect(parseFleetDoctorArgs(["--dry-run"])).toEqual({
      error: "--class, --sector and --dry-run go with --align",
    });
    expect(
      "error" in parseFleetDoctorArgs(["--align", "--class", "nope"]),
    ).toBe(true);
    expect(
      parseFleetDoctorArgs(["--align", "--sector", "rog", "--json"]),
    ).toEqual({
      json: true,
      align: true,
      dryRun: false,
      sector: "rog",
    });
  });

  test("fleetctl doctor --fleet all is the version check, not a fleet named all", () => {
    const err: string[] = [];
    const code = main(
      ["doctor", "--fleet", "all", "--bogus"],
      () => {},
      (l) => err.push(l),
    );
    expect(code).toBeInstanceOf(Promise);
    return (code as Promise<number>).then((c) => {
      expect(c).toBe(1);
      expect(err[0]).toBe("fleetctl doctor --fleet all: unknown word --bogus");
    });
  });
});

describe("the reach through herdr-core", () => {
  function fakeClient() {
    const calls: { on: unknown; argv: string[] }[] = [];
    const client = {
      call: async (method: string, p: { on: unknown; argv: string[] }) => {
        if (method !== "machine.exec") throw new Error(method);
        calls.push({ on: p.on, argv: p.argv });
        const out = p.argv.includes("--version")
          ? "0.10.3 (abc 2026-12-18)"
          : p.argv.includes("here")
            ? '{"os":"Linux"}'
            : "ok";
        return {
          code: 0,
          ms: 1,
          stdout: Buffer.from(out).toString("base64"),
          stderr: "",
          timed_out: false,
          truncated: false,
        };
      },
    } as unknown as HcClient;
    return { client, calls };
  }

  test("a member through another machine is run with that machine's fleetctl exec", async () => {
    const { client, calls } = fakeClient();
    const reach = coreReach(client, { env: {} });
    const m = { name: "fc-arch", local: false, via: "mac" };
    expect(await reach.os(m)).toBe("Linux");
    expect(calls.at(-1)).toEqual({
      on: "mac",
      argv: ["fleetctl", "--fleet", "fc-arch", "sector", "here", "--json"],
    });
    await reach.run(m, ["sh", "-lc", "true"], 90);
    expect(calls.at(-1)).toEqual({
      on: "mac",
      argv: [
        "fleetctl",
        "exec",
        "--on",
        "fc-arch",
        "--timeout",
        "90",
        "--",
        "sh",
        "-lc",
        "true",
      ],
    });
  });

  test("this machine is run on its own core, a direct Sector by name", async () => {
    const { client, calls } = fakeClient();
    const reach = coreReach(client, { env: {} });
    await reach.run({ name: "local", local: true }, ["x"], 30);
    expect(calls.at(-1)).toEqual({ on: null, argv: ["x"] });
    await reach.run({ name: "rog", local: false }, ["y"], 30);
    expect(calls.at(-1)).toEqual({ on: "rog", argv: ["y"] });
  });
});
