// Test the services move functionality (task P27.SS1.SH1.T2).
import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./herdr-mod-mock.ts";
import { defaultFleetSettings, writeFleetSettings } from "../src/fleet-home.ts";
import {
  type Runner,
  readServices,
  type ServiceDef,
  servicesPath,
} from "../src/mac-services.ts";
import { hostedHere, hostOf, listRows, recordCheck } from "../src/services.ts";
import { moveService } from "../src/services-move.ts";

const root = join(import.meta.dir, "..");

/** A fleet home for the machine `sector`, with the plan home named when given. */
function makeFleetHome(sector: string, planHome?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "fleetctl-move-test-"));
  writeFleetSettings(dir, {
    ...defaultFleetSettings(),
    name: sector,
    ...(planHome ? { plan_home_sector: planHome } : {}),
  });
  const e = join(dir, "services.json");
  writeFileSync(
    e,
    JSON.stringify({
      chat: "FleetCommand",
      services: [
        {
          name: "omniroute",
          what: "OmniRoute on port 20128",
          probe: { http: "https://127.0.0.1:20128/api/health", codes: [200] },
          keeper: "local.omniroute.server (KeepAlive)",
          host: "macos",
          may_run_on: ["macos", "pc"], // Allow moving to pc
        },
        {
          name: "fleet-watcher",
          what: "the fleet watcher (fleetctl watch)",
          probe: { pidfile: "<fleet home>/watcher/watch.pid" },
          keeper: "com.fleetcommand.watcher (every 5 min: watch --ensure)",
          host: "every",
          may_run_on: ["every"],
        },
        {
          name: "live-store",
          what: "the live store FleetView reads (epic P26)",
          probe: { docker: "fc-live-store" },
          keeper: "docker restart unless-stopped",
          host: "macos",
          may_run_on: ["macos"],
          locked: "ADR 0012 (D6): the live store runs on the Mac in Docker",
          planned: "epic P26 has not built it yet",
        },
      ],
    }),
  );
  return dir;
}

describe("services move", () => {
  it("refuses locked services", async () => {
    const fleetHome = makeFleetHome("macos");
    const out: string[] = [];
    const err: string[] = [];
    const run = (argv: string[], _timeoutMs: number) => ({
      code: 0,
      stdout: "",
    });

    const success = await moveService("live-store", "pc", {
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      fleetHome,
      run,
    });

    expect(success).toBe(false);
    expect(err[0]).toContain("locked");
  });

  it("refuses moves to non-may_run_on hosts", async () => {
    const fleetHome = makeFleetHome("macos");
    const out: string[] = [];
    const err: string[] = [];
    const run = (argv: string[], _timeoutMs: number) => ({
      code: 0,
      stdout: "",
    });

    const success = await moveService(
      "omniroute",
      "ubuntu", // Not in may_run_on
      {
        out: (s) => out.push(s),
        err: (s) => err.push(s),
        fleetHome,
        run,
      },
    );

    expect(success).toBe(false);
    expect(err[0]).toContain("not in may_run_on");
  });

  it("dry-run lists steps", async () => {
    const fleetHome = makeFleetHome("macos");
    const out: string[] = [];
    const err: string[] = [];
    const run = (argv: string[], _timeoutMs: number) => ({
      code: 0,
      stdout: "",
    });

    const success = await moveService("omniroute", "pc", {
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      fleetHome,
      run,
      dryRun: true,
    });

    expect(success).toBe(true);
    expect(out[0]).toContain("Dry-run");
  });

  it("moves successfully", async () => {
    const fleetHome = makeFleetHome("macos");
    const out: string[] = [];
    const err: string[] = [];
    const run = (argv: string[], _timeoutMs: number) => ({
      code: 0,
      stdout: "",
    });

    const success = await moveService("omniroute", "pc", {
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      fleetHome,
      run,
    });

    expect(success).toBe(true);
  });
});
