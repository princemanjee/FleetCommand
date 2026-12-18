// Task P17.SS2.SH1.T1: Disk guard preflight, min_free_disk_gb setting, and per-Sector free disk in doctor.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHIP_CLASSES } from "../src/adapters.ts";
import { alertFromRecord } from "../src/alerts.ts";
import { BERTH_PREFIX, listBerths } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import {
  BYTES_PER_GB,
  checkDiskGuard,
  DEFAULT_MIN_FREE_DISK_GB,
  DISK_BLOCKED_KEY,
  existingAncestor,
  parseDiskStatus,
  readDiskSpace,
  readMinFreeDiskGb,
  sectorDiskLine,
  volumeOf,
} from "../src/disk-guard.ts";
import {
  DISPATCH_FAILED_EVENT,
  DispatchError,
  dispatchTask,
} from "../src/dispatch.ts";
import { runDispatchCommand } from "../src/dispatch-cli.ts";
import { type EssentialsProbe, runDoctorCommand } from "../src/doctor.ts";
import { machineProbe } from "../src/doctor-essentials.ts";
import {
  defaultFleetSettings,
  readFleetSettings,
  thisSector,
  writeFleetSettings,
} from "../src/fleet-home.ts";
import type { HcClient } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { readLedger } from "../src/ledger.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";
import { runSectorCommand } from "../src/sector.ts";
import { memberBuildLines } from "../src/sector-builds.ts";
import { openItems } from "../src/status.ts";
import { wakeFromRecord } from "../src/wake-queue.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-disk-guard-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";
const SHIP = "P1.SS1.SH2";

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
async function sampleRepo(fleetHome: string): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir, { fleetHome });
  await importPlan(dir, JSON.stringify(PLAN), { home: base });
  return dir;
}

function makeFleetHome(minFreeGb?: number): string {
  const home = join(base, `home${n++}`);
  mkdirSync(home, { recursive: true });
  const settings = {
    ...defaultFleetSettings(),
    ...(minFreeGb === undefined ? {} : { min_free_disk_gb: minFreeGb }),
  };
  writeFleetSettings(home, settings);
  return home;
}

function fakeCore() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: test double for HcClient
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      if (method === "terminal.list")
        return { terminals: [], hidden_finished: 0, machines: [] };
      if (method === "terminal.run")
        return {
          address: "t1",
          name: params.name,
          cwd: params.cwd,
          labels: params.labels ?? {},
          state: "live",
          status: { state: "idle" },
        };
      if (method === "terminal.get")
        return {
          address: "t1",
          argv: [],
          cols: 200,
          created_ms: 0,
          cwd: "/work",
          labels: {},
          rows: 120,
          screen: "exact",
          state: "live",
          status: { state: "idle" },
        };
      if (method === "terminal.read") return { text: "" };
      if (method === "terminal.send") return { started: true, turn: 0 };
      throw new Error(`unexpected method ${method}`);
    }) as HcClient["call"],
  };
  return { client, calls };
}

function fakeSession(calls: string[]): HcSession {
  return {
    request: async (method: string) => {
      calls.push(method);
      if (method === "hello")
        return {
          generation: 1,
          core: {},
          features: [],
          methods: [],
        };
      if (method === "terminal.list")
        return { terminals: [], hidden_finished: 0, machines: [] };
      throw new Error(`unexpected RPC ${method}`);
    },
    close: () => {},
  } as unknown as HcSession;
}

describe("min_free_disk_gb setting", () => {
  test("defaults to 20 GB when unset and preserves valid values in settings.json", () => {
    const emptyHome = join(base, `unset${n++}`);
    mkdirSync(emptyHome);
    expect(readMinFreeDiskGb({ fleetHome: emptyHome })).toBe(
      DEFAULT_MIN_FREE_DISK_GB,
    );
    expect(DEFAULT_MIN_FREE_DISK_GB).toBe(20);

    const custom = makeFleetHome(35.5);
    expect(readMinFreeDiskGb({ fleetHome: custom })).toBe(35.5);
    expect(readFleetSettings(custom)?.min_free_disk_gb).toBe(35.5);

    const zero = makeFleetHome(0);
    expect(readMinFreeDiskGb({ fleetHome: zero })).toBe(0);

    const bad = join(base, `bad${n++}`);
    mkdirSync(bad);
    writeFileSync(
      join(bad, "settings.json"),
      JSON.stringify({ schema_version: 1, min_free_disk_gb: -5 }),
    );
    expect(readMinFreeDiskGb({ fleetHome: bad })).toBe(20);
  });
});

describe("cross-platform volume detection and free disk reading", () => {
  test("Windows drive letters and UNC shares", () => {
    expect(
      volumeOf("W:\\Code\\Github\\FleetCommand\\.fleet\\spacedock", {
        platform: "win32",
      }),
    ).toBe("W:\\");
    expect(
      volumeOf("c:\\Users\\owner\\repo", {
        platform: "win32",
      }),
    ).toBe("C:\\");
    expect(
      volumeOf("\\\\nas\\projects\\repo\\.fleet\\spacedock", {
        platform: "win32",
      }),
    ).toBe("\\\\nas\\projects");
  });

  test("macOS volumes and root mount", () => {
    expect(
      volumeOf("/Volumes/WorkDisk/repo/.fleet/spacedock", {
        platform: "darwin",
      }),
    ).toBe("/Volumes/WorkDisk");
    expect(
      volumeOf("/Users/dev/repo/.fleet/spacedock", {
        platform: "darwin",
        stat: () => ({ dev: 1 }),
      }),
    ).toBe("/");
  });

  test("Linux mount points via stat.dev boundary", () => {
    const devs = new Map<string, number>([
      ["/mnt/work/repo/.fleet/spacedock", 20],
      ["/mnt/work/repo/.fleet", 20],
      ["/mnt/work/repo", 20],
      ["/mnt/work", 20],
      ["/mnt", 1],
      ["/", 1],
    ]);
    expect(
      volumeOf("/mnt/work/repo/.fleet/spacedock", {
        platform: "linux",
        stat: (p) => {
          const d = devs.get(p);
          if (d === undefined) throw new Error("ENOENT");
          return { dev: d };
        },
      }),
    ).toBe("/mnt/work");
  });

  test("walks up to an existing ancestor when the Berth folder does not exist yet", () => {
    const existing = new Set(["/srv/repo"]);
    expect(
      existingAncestor("/srv/repo/.fleet/spacedock/cmd-T1", {
        platform: "linux",
        exists: (p) => existing.has(p),
      }),
    ).toBe("/srv/repo");
  });

  test("readDiskSpace computes GB from statfs on Windows, macOS and Linux, and handles errors", () => {
    const win = readDiskSpace("W:\\Code\\repo\\.fleet\\spacedock", {
      platform: "win32",
      exists: (p) => p === "W:\\Code\\repo",
      statfs: () => ({
        bsize: 4096,
        bavail: (15 * BYTES_PER_GB) / 4096,
        blocks: (500 * BYTES_PER_GB) / 4096,
      }),
    });
    expect(win).not.toBeNull();
    expect(win?.volume).toBe("W:\\");
    expect(win?.freeGb).toBe(15);
    expect(win?.totalGb).toBe(500);

    const mac = readDiskSpace("/Volumes/Work/repo/.fleet/spacedock", {
      platform: "darwin",
      exists: (p) => p === "/Volumes/Work/repo",
      statfs: () => ({
        bsize: 4096,
        bavail: (40 * BYTES_PER_GB) / 4096,
        blocks: (500 * BYTES_PER_GB) / 4096,
      }),
    });
    expect(mac?.volume).toBe("/Volumes/Work");
    expect(mac?.freeGb).toBe(40);

    const linux = readDiskSpace("/mnt/work/repo/.fleet/spacedock", {
      platform: "linux",
      exists: (p) => p === "/mnt/work/repo",
      stat: (p) => ({ dev: p.startsWith("/mnt/work") ? 9 : 1 }),
      statfs: () => ({
        bsize: 4096,
        bavail: (25 * BYTES_PER_GB) / 4096,
        blocks: (200 * BYTES_PER_GB) / 4096,
      }),
    });
    expect(linux?.volume).toBe("/mnt/work");
    expect(linux?.freeGb).toBe(25);

    const real = readDiskSpace(base);
    expect(real).not.toBeNull();
    expect(real?.freeBytes).toBeGreaterThan(0);
    expect(real?.volume.length).toBeGreaterThan(0);

    const failed = readDiskSpace("/unreadable", {
      platform: "linux",
      exists: () => true,
      statfs: () => {
        throw new Error("EACCES");
      },
    });
    expect(failed).toBeNull();
  });

  test("checkDiskGuard enforces exact floor boundary (19.9 GB refuses, 20.0 GB passes)", () => {
    const low = checkDiskGuard("/repo/.fleet/spacedock", TASK, {
      minFreeGb: 20,
      read: () => ({
        path: "/repo",
        volume: "/mnt/work",
        freeBytes: Math.floor(19.9 * BYTES_PER_GB),
        totalBytes: 100 * BYTES_PER_GB,
        freeGb: 19.9,
        totalGb: 100,
      }),
    });
    expect(low.ok).toBe(false);
    if (!low.ok) {
      expect(low.reason).toContain("disk /mnt/work");
      expect(low.reason).toContain("19.9 GB");
      expect(low.reason).toContain("20 GB");
      expect(low.blockedLine).toContain(TASK);
      expect(low.blockedLine).toContain("/mnt/work");
    }

    const ok = checkDiskGuard("/repo/.fleet/spacedock", TASK, {
      minFreeGb: 20,
      read: () => ({
        path: "/repo",
        volume: "/mnt/work",
        freeBytes: 20 * BYTES_PER_GB,
        totalBytes: 100 * BYTES_PER_GB,
        freeGb: 20,
        totalGb: 100,
      }),
    });
    expect(ok.ok).toBe(true);
  });
});

describe("dispatch preflight disk guard", () => {
  test("with min_free_disk_gb set above real free space, CLI dispatch refuses, creates no berth, and writes ship.dispatch_failed (stage disk) plus a blocked report naming the disk", async () => {
    const fleetHome = makeFleetHome(1_000_000);
    const repo = await sampleRepo(fleetHome);
    const prevFleetHome = process.env.FLEET_HOME;
    process.env.FLEET_HOME = fleetHome;
    try {
      const rpcCalls: string[] = [];
      const out: string[] = [];
      const err: string[] = [];
      const code = await runDispatchCommand(
        [TASK, "--repo", repo, "--class", "claude-code", "--no-window"],
        {
          out: (l) => out.push(l),
          err: (l) => err.push(l),
          home: base,
          connect: async () => fakeSession(rpcCalls),
          homePull: async () => ({ state: "skipped", line: "" }),
        },
      );
      expect(code).toBe(1);
      expect(out).toEqual([]);
      expect(err.join("\n")).toContain("fleetctl dispatch: disk:");
      expect(err.join("\n")).toContain("min_free_disk_gb");

      // Nothing was created: no terminal started and no berth made.
      expect(rpcCalls).not.toContain("terminal.run");
      expect(listBerths(repo)).toEqual([]);

      // Ledger records: ship.dispatch_failed (stage disk) and a blocked ship.report naming the disk.
      const records = readLedger(
        join(repo, ".fleet", "ledger", "events.jsonl"),
      ).records;
      const failed = records.find((r) => r.kind === DISPATCH_FAILED_EVENT);
      expect(failed).toBeDefined();
      expect(failed?.data?.stage).toBe("disk");
      expect(failed?.data?.task).toBe(TASK);
      expect(failed?.data?.ship).toBe(SHIP);
      expect(failed?.data?.min_free_disk_gb).toBe(1_000_000);
      expect(typeof failed?.data?.volume).toBe("string");

      const blocked = records.find(
        (r) => r.kind === REPORT_KIND && r.data?.state === "blocked",
      );
      expect(blocked).toBeDefined();
      expect(blocked?.actor).toBe(`${BERTH_PREFIX}${TASK}`);
      expect(blocked?.data?.key).toBe(DISK_BLOCKED_KEY);
      expect(blocked?.data?.status).toBe("open");
      expect(String(blocked?.data?.line)).toContain(
        `disk ${String(failed?.data?.volume)}`,
      );
      expect(String(blocked?.data?.line)).toContain("1000000 GB");

      // The blocked report integrates with status, wake queue and alerts.
      expect(openItems(records)).toHaveLength(1);
      expect(openItems(records)[0]?.key).toBe(DISK_BLOCKED_KEY);
      const wake = wakeFromRecord(
        "demo",
        blocked as NonNullable<typeof blocked>,
      );
      expect(wake?.state).toBe("blocked");
      expect(wake?.reason).toBe("terminal-verb");
      const alert = alertFromRecord(
        "demo",
        blocked as NonNullable<typeof blocked>,
      );
      expect(alert?.kind).toBe("blocked");
    } finally {
      if (prevFleetHome === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = prevFleetHome;
    }
  }, 30000);

  test("allows dispatch to proceed when free space meets the floor, and deduplicates repeated blocked reports", async () => {
    const fleetHome = makeFleetHome(20);
    const repo = await sampleRepo(fleetHome);
    const cls = SHIP_CLASSES[0] as (typeof SHIP_CLASSES)[number];

    // Two consecutive disk refusals keep a single open disk-guard blocker.
    for (let i = 0; i < 2; i++) {
      const { client } = fakeCore();
      let failed = false;
      try {
        await dispatchTask(
          client,
          { task: TASK, repo, kind: "build", shipClass: cls },
          {
            home: base,
            ledger: { home: base, mirrorDir: null },
            sitrep: async () => ({
              skipped: "test",
              quiet: true,
              starSector: null,
            }),
            disk: {
              fleetHome,
              read: () => ({
                path: repo,
                volume: "/Volumes/Work",
                freeBytes: 5 * BYTES_PER_GB,
                totalBytes: 100 * BYTES_PER_GB,
                freeGb: 5,
                totalGb: 100,
              }),
            },
          },
        );
      } catch (e) {
        failed = e instanceof DispatchError && e.kind === "disk";
      }
      expect(failed).toBe(true);
    }
    const records = readLedger(
      join(repo, ".fleet", "ledger", "events.jsonl"),
    ).records;
    expect(openItems(records)).toHaveLength(1);
    expect(openItems(records)[0]?.line).toContain("disk /Volumes/Work");

    // Once free space meets the 20 GB floor, dispatch proceeds past the disk guard.
    const { client, calls } = fakeCore();
    const res = await dispatchTask(
      client,
      { task: TASK, repo, kind: "build", shipClass: cls },
      {
        home: base,
        ledger: { home: base, mirrorDir: null },
        sitrep: async () => ({
          skipped: "test",
          quiet: true,
          starSector: null,
        }),
        disk: {
          fleetHome,
          read: () => ({
            path: repo,
            volume: "/Volumes/Work",
            freeBytes: 20 * BYTES_PER_GB,
            totalBytes: 100 * BYTES_PER_GB,
            freeGb: 20,
            totalGb: 100,
          }),
        },
      },
    );
    expect(res.task).toBe(TASK);
    expect(calls.some((c) => c.method === "terminal.run")).toBe(true);
  }, 30000);

  test("refuses under the default 20 GB floor on a Windows volume and emits --json error", async () => {
    const fleetHome = makeFleetHome(); // default 20 GB
    const repo = await sampleRepo(fleetHome);
    const { client, calls } = fakeCore();
    const cls = SHIP_CLASSES[0] as (typeof SHIP_CLASSES)[number];
    let caught: unknown;
    try {
      await dispatchTask(
        client,
        { task: TASK, repo, kind: "build", shipClass: cls },
        {
          home: base,
          ledger: { home: base, mirrorDir: null },
          sitrep: async () => ({
            skipped: "test",
            quiet: true,
            starSector: null,
          }),
          disk: {
            fleetHome,
            read: () => ({
              path: "W:\\Code\\Github\\demo",
              volume: "W:\\",
              freeBytes: 12 * BYTES_PER_GB,
              totalBytes: 500 * BYTES_PER_GB,
              freeGb: 12,
              totalGb: 500,
            }),
          },
        },
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(DispatchError);
    expect((caught as DispatchError).kind).toBe("disk");
    expect((caught as DispatchError).message).toContain("disk W:\\");
    expect((caught as DispatchError).message).toContain("12.0 GB");
    expect((caught as DispatchError).message).toContain("20 GB");
    expect(calls.some((c) => c.method === "terminal.run")).toBe(false);
    expect(listBerths(repo)).toEqual([]);

    const records = readLedger(
      join(repo, ".fleet", "ledger", "events.jsonl"),
    ).records;
    expect(records.map((r) => r.kind)).toEqual([
      DISPATCH_FAILED_EVENT,
      REPORT_KIND,
    ]);
    expect(records[0]?.data?.stage).toBe("disk");
    expect(records[0]?.data?.volume).toBe("W:\\");
    expect(records[1]?.data?.state).toBe("blocked");
    expect(String(records[1]?.data?.line)).toContain("disk W:\\");

    // CLI --json surfaces kind: "disk".
    const rpcCalls: string[] = [];
    const errs: string[] = [];
    const code = await runDispatchCommand(
      [TASK, "--repo", repo, "--class", "claude-code", "--no-window", "--json"],
      {
        out: () => {},
        err: (l) => errs.push(l),
        home: base,
        connect: async () => fakeSession(rpcCalls),
        homePull: async () => ({ state: "skipped", line: "" }),
        disk: {
          fleetHome,
          read: () => ({
            path: "W:\\Code\\Github\\demo",
            volume: "W:\\",
            freeBytes: 12 * BYTES_PER_GB,
            totalBytes: 500 * BYTES_PER_GB,
            freeGb: 12,
            totalGb: 500,
          }),
        },
      },
    );
    expect(code).toBe(1);
    const parsed = JSON.parse(errs[0] as string) as {
      error: { kind: string; message: string };
    };
    expect(parsed.error.kind).toBe("disk");
    expect(parsed.error.message).toContain("disk W:\\");
  }, 30000);
});

describe("doctor shows free disk per Sector with the floor", () => {
  function baseProbe(over: Partial<EssentialsProbe> = {}): EssentialsProbe {
    const found = new Set(["claude", "codex", "agy", "opencode", "gemini"]);
    return {
      core: async () => ({
        running: true,
        line: "herdr-core 1.2.3 (core): 0 live, 0 finished",
      }),
      hcProgram: () => "/bin/hc",
      herdrApp: () => "/apps/herdr-app",
      which: (p) =>
        found.has(p) || p === "fleetctl" ? `/bin/${p}` : undefined,
      version: (p) =>
        p === "git" ? "git version 2.47.1" : "0.1.0 (test build)",
      watcher: () => ({ pid: 42, started: "2026-12-01T00:00:00Z" }),
      ...over,
    };
  }

  test("sector here --json carries free disk and floor from the fleet home", async () => {
    const fleetHome = makeFleetHome(42);
    const out: string[] = [];
    const code = await runSectorCommand(["here", "--json"], {
      out: (l) => out.push(l),
      err: () => {},
      fleetHome,
    });
    expect(code).toBe(0);
    const body = JSON.parse(out[0] as string) as { disk?: unknown };
    const parsed = parseDiskStatus(body.disk);
    expect(parsed).toBeDefined();
    expect(parsed?.minGb).toBe(42);
    expect(parsed?.freeGb).toBeGreaterThan(0);
    expect(parsed?.volume.length).toBeGreaterThan(0);
  });

  test("machineProbe disk line reflects the raised floor and healthy floor on this Sector", async () => {
    const healthyHome = makeFleetHome(0);
    const repo = await sampleRepo(healthyHome);
    const sector = thisSector({ fleetHome: healthyHome });

    const healthyProbe = machineProbe({
      home: base,
      env: { ...process.env, FLEET_HOME: healthyHome },
      target: repo,
    });
    const okOut: string[] = [];
    const okCode = await runDoctorCommand([repo], {
      out: (l) => okOut.push(l),
      err: () => {},
      rea: () => null,
      essentials: baseProbe({ disk: healthyProbe.disk }),
    });
    expect(okCode).toBe(0);
    const okLine = okOut.find((l) => l.startsWith(`disk (${sector}):`));
    expect(okLine).toBeDefined();
    expect(okLine).toContain("ok,");
    expect(okLine).toContain("GB free on");
    expect(okLine).toContain("(floor 0 GB)");

    const highHome = makeFleetHome(1_000_000);
    const lowProbe = machineProbe({
      home: base,
      env: { ...process.env, FLEET_HOME: highHome },
      target: repo,
    });
    const lowOut: string[] = [];
    await runDoctorCommand([repo, "--json"], {
      out: (l) => lowOut.push(l),
      err: () => {},
      rea: () => null,
      essentials: baseProbe({ disk: lowProbe.disk }),
    });
    const report = JSON.parse(lowOut.join("\n")) as {
      essentials: { name: string; ok: boolean; line: string }[];
    };
    const diskEntry = report.essentials.find(
      (e) => e.name === `disk (${sector})`,
    );
    expect(diskEntry).toBeDefined();
    expect(diskEntry?.ok).toBe(false);
    expect(diskEntry?.line).toContain("low,");
    expect(diskEntry?.line).toContain("below 1000000 GB floor");
  }, 30000);

  test("doctor shows free disk per remote Sector alongside this Sector (Windows, macOS, Linux)", async () => {
    const repo = await sampleRepo(makeFleetHome(20));
    const client = {
      call: (async (method: string, params: Record<string, unknown>) => {
        if (method === "machine.list")
          return {
            machines: [
              {
                name: "windows",
                target: "owner@10.0.0.12",
                state: "connected",
              },
              {
                name: "linux-box",
                target: "fleet@10.0.0.50",
                state: "connected",
              },
            ],
          };
        if (method === "machine.exec") {
          const on = String(params.on);
          const argv = (params.argv ?? []) as string[];
          if (argv.includes("--version"))
            return {
              code: 0,
              ms: 1,
              stdout: Buffer.from("0.10.2 (abc1234 2026-12-18)\n").toString(
                "base64",
              ),
              stderr: "",
              timed_out: false,
              truncated: false,
            };
          const payload =
            on === "windows"
              ? {
                  name: "windows",
                  version: "0.10.2 (abc1234 2026-12-18)",
                  ui: "111",
                  disk: {
                    volume: "W:\\",
                    path: "W:\\Code\\Github",
                    freeGb: 412.5,
                    totalGb: 931.5,
                    minGb: 20,
                  },
                }
              : {
                  name: "linux-box",
                  version: "0.10.2 (abc1234 2026-12-18)",
                  ui: "111",
                  disk: {
                    volume: "/mnt/work",
                    path: "/mnt/work/repos",
                    freeGb: 8.4,
                    totalGb: 200,
                    minGb: 20,
                  },
                };
          return {
            code: 0,
            ms: 1,
            stdout: Buffer.from(JSON.stringify(payload)).toString("base64"),
            stderr: "",
            timed_out: false,
            truncated: false,
          };
        }
        throw new Error(`unexpected ${method}`);
      }) as HcClient["call"],
    };

    const memberLines = await memberBuildLines(
      client as unknown as HcClient,
      { version: "0.10.2 (abc1234 2026-12-18)", ui: "111" },
      {},
    );
    expect(memberLines).toContainEqual({
      name: "disk (windows)",
      ok: true,
      line: "disk (windows): ok, 412.5 GB free on W:\\ (floor 20 GB)",
    });
    expect(memberLines).toContainEqual({
      name: "disk (linux-box)",
      ok: false,
      line: "disk (linux-box): low, 8.4 GB free on /mnt/work (below 20 GB floor; dispatch refused)",
    });

    const out: string[] = [];
    const code = await runDoctorCommand([repo], {
      out: (l) => out.push(l),
      err: () => {},
      rea: () => null,
      essentials: baseProbe({
        disk: () =>
          sectorDiskLine("macos", {
            volume: "/",
            path: repo,
            freeGb: 136.9,
            totalGb: 926,
            minGb: 20,
          }),
        members: async () => memberLines,
      }),
    });
    expect(code).toBe(0);
    const text = out.join("\n");
    expect(text).toContain(
      "disk (macos): ok, 136.9 GB free on / (floor 20 GB)",
    );
    expect(text).toContain(
      "disk (windows): ok, 412.5 GB free on W:\\ (floor 20 GB)",
    );
    expect(text).toContain(
      "disk (linux-box): low, 8.4 GB free on /mnt/work (below 20 GB floor; dispatch refused)",
    );
  }, 30000);
});
