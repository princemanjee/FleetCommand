// `fleetctl services move` (task P27.SS1.SH1.T2).
import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./herdr-mod-mock.ts";
import { defaultFleetSettings, writeFleetSettings } from "../src/fleet-home.ts";
import { ledgerPath } from "../src/ledger.ts";
import { type ExecOn, moveService } from "../src/services-move.ts";

const list = {
  chat: "FleetCommand",
  services: [
    {
      name: "omniroute",
      what: "OmniRoute",
      probe: { http: "https://127.0.0.1:20128/api/health", codes: [200] },
      keeper: "local.omniroute.server (KeepAlive)",
      start: ["true"],
      host: "macos",
      may_run_on: ["macos", "pc"],
    },
    {
      name: "live-store",
      what: "the live store",
      probe: { docker: "fc-live-store" },
      host: "macos",
      may_run_on: ["macos"],
      locked: "ADR 0012 (D6): the live store runs on the Mac in Docker",
    },
  ],
};

function setup() {
  const fleetHome = mkdtempSync(join(tmpdir(), "fleetctl-move-"));
  writeFleetSettings(fleetHome, { ...defaultFleetSettings(), name: "macos" });
  writeFileSync(join(fleetHome, "services.json"), JSON.stringify(list));
  const ledgerRoot = mkdtempSync(join(tmpdir(), "fleetctl-move-repo-"));
  mkdirSync(join(ledgerRoot, ".fleet"));
  const out: string[] = [];
  const err: string[] = [];
  const calls: string[] = [];
  const base = {
    fleetHome,
    ledgerRoot,
    who: "tester",
    out: (s: string) => out.push(s),
    err: (s: string) => err.push(s),
    sleep: async () => {},
  };
  return { base, out, err, calls, fleetHome, ledgerRoot };
}

const records = (root: string) =>
  readFileSync(ledgerPath(root), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

describe("services move", () => {
  it("refuses a locked service and names its rule", async () => {
    const t = setup();
    const ok = await moveService("live-store", "pc", { ...t.base });
    expect(ok).toBe(false);
    expect(t.err.join("\n")).toContain("ADR 0012");
  });

  it("refuses a target outside may_run_on", async () => {
    const t = setup();
    const ok = await moveService("omniroute", "ubuntu", { ...t.base });
    expect(ok).toBe(false);
    expect(t.err.join("\n")).toContain("may_run_on");
  });

  it("--dry-run lists the steps and changes nothing", async () => {
    const t = setup();
    const exec: ExecOn = async (h, a) => {
      t.calls.push(`${h} ${a.join(" ")}`);
      return { code: 0, stdout: "" };
    };
    const before = readFileSync(join(t.fleetHome, "services.json"), "utf8");
    const ok = await moveService("omniroute", "pc", {
      ...t.base,
      exec,
      dryRun: true,
    });
    expect(ok).toBe(true);
    expect(t.calls).toEqual([]);
    expect(t.out.length).toBeGreaterThanOrEqual(7);
    expect(readFileSync(join(t.fleetHome, "services.json"), "utf8")).toBe(
      before,
    );
  });

  it("moves, records the host and writes a ledger record", async () => {
    const t = setup();
    const exec: ExecOn = async (h, a) => {
      t.calls.push(`${h}: ${a.slice(2).join(" ")}`);
      return { code: 0, stdout: "answers" };
    };
    const ok = await moveService("omniroute", "pc", { ...t.base, exec });
    expect(ok).toBe(true);
    expect(t.calls).toEqual([
      "macos: stop omniroute",
      "pc: start omniroute",
      "pc: probe omniroute",
    ]);
    const svc = JSON.parse(
      readFileSync(join(t.fleetHome, "services.json"), "utf8"),
    );
    expect(svc.services[0].host).toBe("pc");
    const rec = records(t.ledgerRoot).at(-1);
    expect(rec.kind).toBe("service.move");
    expect(rec.data).toMatchObject({
      from: "macos",
      to: "pc",
      who: "tester",
      moved: true,
      probe: "answers",
    });
  });

  it("rolls back when the new host never answers", async () => {
    const t = setup();
    const exec: ExecOn = async (h, a) => {
      const verb = a[2];
      t.calls.push(`${h}: ${verb}`);
      return verb === "probe"
        ? { code: 1, stdout: "no answer" }
        : { code: 0, stdout: "" };
    };
    const ok = await moveService("omniroute", "pc", {
      ...t.base,
      exec,
      probeWithinMs: 0,
    });
    expect(ok).toBe(false);
    expect(t.calls.at(-1)).toBe("macos: start");
    expect(t.calls).toContain("pc: stop");
    expect(t.err.join("\n")).toContain("did not answer on pc");
    const svc = JSON.parse(
      readFileSync(join(t.fleetHome, "services.json"), "utf8"),
    );
    expect(svc.services[0].host).toBe("macos");
    const rec = records(t.ledgerRoot).at(-1);
    expect(rec.data).toMatchObject({
      from: "macos",
      to: "pc",
      who: "tester",
      moved: false,
    });
  });
});
