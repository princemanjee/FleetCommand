// Bug B41: after a landing, the `sectors: git pull --ff-only && bun run upgrade` after-step did not
// upgrade the Windows Sector rog. Over SSH (and through a herdr-core started before the install) a
// Windows session gets the PATH its server started with, so bun and fleetctl were not found; rog was
// not a paired Sector either, so the after-step never tried it and said nothing. These tests check
// that every remote Windows command loads the machine and user PATH from the registry first, that a
// missing program fails instead of passing, and that the after-step runs on every other machine
// and names one it could not run on.
// The same command on macOS and Windows: bun test test/b41-windows-path.test.ts

import { describe, expect, test } from "bun:test";
import { remoteShell } from "../src/fleet-sync.ts";
import { askVersion, findInstalledFleetctl } from "../src/fleets.ts";
import { createHcClient, HcRpcError } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { runOnOtherMachines } from "../src/land-sectors.ts";
import { installerCommand } from "../src/sector-add.ts";
import { fleetctlArgvs } from "../src/sector-checkout.ts";
import { remoteArgv } from "../src/verify-sectors.ts";
import {
  PATH_REFRESH,
  psFolder,
  psGuardedSteps,
  WINDOWS_INSTALL_CHECKOUT,
  windowsShellArgv,
  windowsStepsScript,
  windowsWhichScript,
} from "../src/windows-path.ts";

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");
const ROG_FLEETCTL = String.raw`D:\fleet-home\Programs\fleetctl\fleetctl.exe`;

describe("the registry PATH comes first in every remote Windows command", () => {
  test("the refresh reads the machine and the user PATH, keeping the session's own after them", () => {
    expect(PATH_REFRESH).toContain(
      "[Environment]::GetEnvironmentVariable('Path','Machine')",
    );
    expect(PATH_REFRESH).toContain(
      "[Environment]::GetEnvironmentVariable('Path','User')",
    );
    expect(PATH_REFRESH.indexOf("'User'")).toBeLessThan(
      PATH_REFRESH.lastIndexOf("$env:Path"),
    );
  });

  test("Windows PowerShell (on every Windows) runs it, the refresh before the script", () => {
    const argv = windowsShellArgv("bun --version");
    expect(argv[0]).toBe("powershell");
    const script = argv.at(-1) as string;
    expect(script.indexOf(PATH_REFRESH)).toBeGreaterThan(-1);
    expect(script.indexOf(PATH_REFRESH)).toBeLessThan(
      script.indexOf("bun --version"),
    );
  });

  test("the after-step and verify:sectors on a Windows Sector", () => {
    const { cmd, args } = remoteArgv(
      "rog",
      { machine: "rog", remotePath: "~/Code/FleetCommand", os: "windows" },
      ["git pull --ff-only && bun run upgrade"],
    );
    expect(cmd).toBe("hc");
    expect(args).toContain("powershell");
    expect(args).not.toContain("pwsh");
    const script = args.at(-1) as string;
    expect(script).toContain(PATH_REFRESH);
    // Windows PowerShell has no &&: the two run as two guarded steps.
    expect(script).not.toContain("&&");
    expect(script).toContain("git pull --ff-only; if (-not $?)");
    expect(script).toContain("bun run upgrade; if (-not $?)");
    expect(script).toContain(
      "Set-Location -LiteralPath (Join-Path $HOME 'Code/FleetCommand') -ErrorAction Stop",
    );
  });

  test("fleetctl sync on a Windows Sector", () => {
    const argv = remoteShell("Windows", "C:/x", ["bun run upgrade"]);
    expect(argv[0]).toBe("powershell");
    expect(argv.at(-1)).toContain(PATH_REFRESH);
  });

  test("sector add's installer bootstrap", () => {
    const { remote } = installerCommand("pc");
    const encoded = remote.at(-1) as string;
    const bootstrap = Buffer.from(encoded, "base64").toString("utf16le");
    expect(bootstrap).toContain(PATH_REFRESH);
    expect(bootstrap.indexOf(PATH_REFRESH)).toBeLessThan(
      bootstrap.indexOf("powershell.exe"),
    );
  });

  test("verify:sectors' last way to start fleetctl", () => {
    const last = fleetctlArgvs("rog", ["sector", "here", "--json"]).at(
      -1,
    ) as string[];
    expect(last).toContain("powershell");
    expect(last.at(-1)).toContain(PATH_REFRESH);
  });
});

describe("a failing or missing program stops the steps", () => {
  test("each step is guarded on $? and the exit code", () => {
    expect(psGuardedSteps(["a && b", "c"])).toBe(
      [
        "a; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }; if ($LASTEXITCODE) { exit $LASTEXITCODE }",
        "b; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }; if ($LASTEXITCODE) { exit $LASTEXITCODE }",
        "c; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }; if ($LASTEXITCODE) { exit $LASTEXITCODE }",
      ].join("; "),
    );
  });

  test("a folder that is not there fails before any step runs", () => {
    expect(windowsStepsScript("C:/none", ["x"])).toStartWith(
      "Set-Location -LiteralPath 'C:/none' -ErrorAction Stop; x;",
    );
    expect(psFolder("~")).toBe("$HOME");
    expect(psFolder(String.raw`~\Code\FleetCommand`)).toBe(
      String.raw`(Join-Path $HOME 'Code\FleetCommand')`,
    );
    expect(psFolder("it's")).toBe("'it''s'");
  });

  // Run for real where Windows PowerShell is: the old line passed with bun missing, the new one fails.
  test.skipIf(process.platform !== "win32")(
    "on Windows: a program not on PATH exits 1, a found one exits 0",
    () => {
      const run = (script: string) =>
        Bun.spawnSync(windowsShellArgv(script), {
          stdout: "pipe",
          stderr: "pipe",
        }).exitCode;
      expect(run(windowsStepsScript(".", ["no-such-program-b41"]))).toBe(1);
      expect(
        run(windowsStepsScript(".", ["git --version && git --version"])),
      ).toBe(0);
      expect(
        run(windowsStepsScript(".", ["git --version && no-such-program-b41"])),
      ).toBe(1);
    },
  );
});

interface FakeMachine {
  name: string;
  state?: string;
  target?: string;
  /** "Windows" or "macOS": what `sector here` says. */
  os: string;
  /** Its spacedocks. */
  docks?: { name: string; path: string }[];
  /** The bare name `fleetctl` starts (its core's PATH has it). */
  bare?: boolean;
  /** The exit code of the after-step command there. */
  code?: number;
}

/** A fake herdr-core: a Windows machine like rog starts no bare fleetctl and no pwsh. */
function core(machines: FakeMachine[]) {
  const execs: { on: string; argv: string[] }[] = [];
  const reply = (stdout: string, code = 0) => ({
    code,
    signal: null,
    ms: 1,
    stdout: b64(stdout),
    stderr: b64(""),
    timed_out: false,
    truncated: false,
  });
  const request = async (method: string, params?: unknown) => {
    const p = (params ?? {}) as Record<string, unknown>;
    if (method === "hello") return { generation: 1 };
    if (method === "machine.list")
      return {
        machines: machines.map((m) => ({
          host: m.name,
          id: m.name,
          name: m.name,
          state: m.state ?? "connected",
          target: m.target ?? `prince@${m.name}`,
        })),
      };
    if (method === "machine.exec") {
      const m = machines.find((x) => x.name === p.on) as FakeMachine;
      if (typeof p.line === "string") return reply("", 1);
      const argv = p.argv as string[];
      execs.push({ on: m.name, argv });
      const prog = argv[0] as string;
      const fleetctl =
        (m.bare === true && prog === "fleetctl") || prog === ROG_FLEETCTL;
      if (fleetctl) {
        if (argv[1] === "--version") return reply("0.7.3\n");
        if (argv[1] === "sector") return reply(JSON.stringify({ os: m.os }));
        if (argv[1] === "spacedock")
          return reply(JSON.stringify(m.docks ?? []));
      }
      if (prog === "powershell" && m.os === "Windows") {
        const script = argv.at(-1) as string;
        if (
          !script.startsWith("$ProgressPreference") ||
          !script.includes(PATH_REFRESH)
        )
          return reply("", 1);
        if (script.includes("Get-Command 'fleetctl'"))
          return reply(ROG_FLEETCTL);
        return reply("upgraded\n", m.code ?? 0);
      }
      if (prog === "zsh" && m.os === "macOS")
        return reply("upgraded\n", m.code ?? 0);
      throw new HcRpcError({
        code: -32000,
        message: `cannot start ${prog}: program not found`,
        data: { kind: "spawn_failed" },
      });
    }
    throw new Error(`unexpected ${method}`);
  };
  const session: HcSession = { request, close: () => {} };
  return { execs, client: createHcClient(session) };
}

describe("fleetctl on a Windows Sector whose core cannot start it by name", () => {
  test("it is found through the registry PATH (fleet ls, sector sync, --fleet)", async () => {
    const c = core([{ name: "rog", os: "Windows" }]);
    expect(await findInstalledFleetctl(c.client, "rog")).toBe(ROG_FLEETCTL);
    const lookup = c.execs.find((e) => e.argv[0] === "powershell");
    expect(lookup?.argv.at(-1)).toContain(windowsWhichScript("fleetctl"));
    expect(await askVersion(c.client, "rog", "fleetctl")).toEqual({
      version: "0.7.3",
      program: ROG_FLEETCTL,
    });
  });
});

describe("the sectors: after-step runs on every other machine", () => {
  const command = "git pull --ff-only && bun run upgrade";

  test("rog, not paired, is upgraded in the installer's checkout with the PATH loaded", async () => {
    const c = core([
      { name: "macstudio", os: "macOS", bare: true },
      { name: "rog", os: "Windows" },
    ]);
    const runs = await runOnOtherMachines(c.client, {
      command,
      dock: "FleetCommand",
      covered: ["macos", "macstudio"],
    });
    expect(runs).toEqual([{ sector: "rog", code: 0, output: "upgraded\n" }]);
    const ran = c.execs.filter(
      (e) => e.on === "rog" && (e.argv.at(-1) as string).includes("upgrade"),
    );
    expect(ran).toHaveLength(1);
    const script = ran[0]?.argv.at(-1) as string;
    expect(script).toContain(PATH_REFRESH);
    expect(script).toContain(
      `Set-Location -LiteralPath ${psFolder(WINDOWS_INSTALL_CHECKOUT)} -ErrorAction Stop`,
    );
    // The paired Mac was already run by the paired step: not again.
    expect(c.execs.some((e) => e.on === "macstudio")).toBe(false);
  });

  test("a spacedock of the repository is used where there is one", async () => {
    const c = core([
      {
        name: "rog",
        os: "Windows",
        docks: [{ name: "FleetCommand", path: "D:/src/FleetCommand" }],
      },
    ]);
    await runOnOtherMachines(c.client, {
      command,
      dock: "FleetCommand",
      covered: [],
    });
    const last = c.execs.at(-1)?.argv.at(-1) as string;
    expect(last).toContain("Set-Location -LiteralPath 'D:/src/FleetCommand'");
  });

  test("a failed upgrade comes back with its exit code", async () => {
    const c = core([{ name: "rog", os: "Windows", code: 1 }]);
    const runs = await runOnOtherMachines(c.client, {
      command,
      dock: "FleetCommand",
      covered: [],
    });
    expect(runs[0]).toMatchObject({ sector: "rog", code: 1 });
    expect(runs[0]?.skipped).toBeUndefined();
  });

  test("a machine it cannot run on is said, with why; loopback ones are left out", async () => {
    const c = core([
      { name: "laptop", os: "Windows", state: "unreachable" },
      { name: "other", os: "Windows" },
      { name: "fc-ubuntu", os: "Linux", target: "ssh://fleet@127.0.0.1:2221" },
    ]);
    const runs = await runOnOtherMachines(c.client, {
      command,
      dock: "SomeProject",
      covered: [],
    });
    expect(runs).toEqual([
      {
        sector: "laptop",
        code: 0,
        output: "sector is unreachable",
        skipped: true,
      },
      {
        sector: "other",
        code: 0,
        output: "no spacedock named SomeProject there",
        skipped: true,
      },
    ]);
  });
});
