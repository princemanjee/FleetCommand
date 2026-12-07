// P1.SS2.SH1.T12: a Windows machine of the terminal core has no `sh`, so the Mac's Machines page showed the PC
// "Offline · Unknown OS" with "`herdr.exec`: cannot start sh: program not found" while its core was connected.
// When the sh probe fails, that machine's own `fleetctl stats --json` (asked with --fleet) is read, and that
// machine is asked so from then on. No PowerShell in the mod.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;

// `fleetctl --fleet prince-desktop stats --json` from the Mac, 27 Nov.
const PC_STATS = {
  host: "PRINCE-Desktop",
  platform: "win32",
  release: "10.0.26300",
  arch: "x64",
  uptimeSeconds: 123544,
  cpu: { model: "AMD Ryzen 7 9800X3D", cores: 16, usagePercent: 14.5 },
  memory: {
    totalBytes: 33454301184,
    freeBytes: 9253224448,
    usedBytes: 24201076736,
    usedPercent: 72.3,
  },
  disk: {
    path: "C:\\Users\\princ",
    totalBytes: 2047354073088,
    freeBytes: 347302907904,
    usedBytes: 1700051165184,
    usedPercent: 83,
  },
};
const NO_SH = "`herdr.exec`: cannot start sh: program not found";

describe("machine stats of a Windows machine of the core (P1.SS2.SH1.T12)", () => {
  let st: Mod;
  beforeAll(async () => {
    resetSharedStore();
    st = await import(pathToFileURL(joinPath(p, dir, "status.js")).href);
  });

  it("reads fleetctl's stats in the shape the Machines page shows", () => {
    expect(st.fleetStats(PC_STATS)).toEqual({
      ok: true,
      cpu: 14.5,
      rx: null,
      tx: null,
      ram: 72.3,
      memTotal: 33454301184,
      memUsed: 24201076736,
      disk: 83,
      diskTotal: 2047354073088,
      diskUsed: 1700051165184,
      os: "Windows 10.0.26300",
      cores: 16,
      uptime: 123544,
    });
    expect(st.fleetStats(null).ok).toBe(false);
  });

  it("asks fleetctl when sh cannot start there, and from then on asks that machine so", async () => {
    const calls: string[] = [];
    const run = async (cmd: string, _a: string[], o: { on: string }) => {
      calls.push(`${o.on} ${cmd}`);
      throw new Error(NO_SH);
    };
    const read = async (name: string) => {
      calls.push(`${name} fleetctl stats`);
      return { ok: true, json: PC_STATS };
    };
    const r = await st.coreStats(run, read, "pc-a");
    expect(r).toMatchObject({ ok: true, cores: 16, os: "Windows 10.0.26300" });
    await st.coreStats(run, read, "pc-a");
    expect(calls).toEqual([
      "pc-a sh",
      "pc-a fleetctl stats",
      "pc-a fleetctl stats",
    ]);
  });

  it("a Mac or Linux machine stays on sh; when both fail, the sh error is shown", async () => {
    const calls: string[] = [];
    const ok = async (cmd: string) => {
      calls.push(cmd);
      const stdout =
        "MemTotal: 100 kB\nMemAvailable: 50 kB\ndisk 100 20 80\ncores 8";
      return { code: 0, stdout, stderr: "" };
    };
    const read = async () => {
      calls.push("fleetctl");
      return { ok: false, err: "no fleet" };
    };
    expect((await st.coreStats(ok, read, "mac-a")).cores).toBe(8);
    expect(calls).toEqual(["sh"]);
    const no = async () => {
      throw new Error(NO_SH);
    };
    expect(await st.coreStats(no, read, "gone-a")).toEqual({
      ok: false,
      err: NO_SH,
    });
  });

  // The probe's real output through Git for Windows' sh on the ROG, 7 Dec (P2.SS1.SH1.T72).
  const MSYS = `cpu 31985681 0 33904619 900526024
cpu 31986009 0 33904994 900542571
MemTotal:       32814364 kB
disk Files/Git 969200964 189325024
os MINGW64_NT-10.0-26200 3.6.5-22c95533.x86_64
cores 16
up 177725
`;
  // The same ROG through Git's usr/bin/sh without its PATH: exit 0 and no numbers at all.
  const BARE = "os\ncores 1\nup\n";

  it.each([
    ["rog-msys", MSYS],
    ["rog-bare", BARE],
  ])(
    "reads fleetctl when sh answers with bogus numbers (%s)",
    async (name, stdout) => {
      const calls: string[] = [];
      const run = async () => {
        calls.push("sh");
        return { code: 0, stdout, stderr: "" };
      };
      const read = async () => {
        calls.push("fleetctl");
        return { ok: true, json: PC_STATS };
      };
      const r = await st.coreStats(run, read, name);
      expect(r).toMatchObject({ ok: true, ram: 72.3, disk: 83 });
      await st.coreStats(run, read, name);
      expect(calls).toEqual(["sh", "fleetctl", "fleetctl"]);
    },
  );

  it("the probe fallback starts no PowerShell", async () => {
    const src = await Bun.file(joinPath(p, dir, "status.js")).text();
    expect(src).not.toMatch(/powershell/i);
    expect(src).toContain('hp(["stats"], { fleet: name, json: true }');
  });
});
