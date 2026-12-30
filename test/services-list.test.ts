// The fleet-wide services list (task P27.SS1.SH1.T1): a host per service, locks, `services list`, `services migrate`,
// and each machine checking only what it hosts. No real program runs: every probe goes through a stand-in runner.
import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./herdr-mod-mock.ts";
import { defaultFleetSettings, writeFleetSettings } from "../src/fleet-home.ts";
import {
  hostProblem,
  type Runner,
  readServices,
  type ServiceDef,
  servicesPath,
} from "../src/mac-services.ts";
import { hostedHere, hostOf, listRows, recordCheck } from "../src/services.ts";
import { runServicesCommand } from "../src/services-cli.ts";
import { migrate } from "../src/services-migrate.ts";
import { servicesPass } from "../src/watcher.ts";

const root = join(import.meta.dir, "..");

/** A fleet home for the machine `sector`, with the plan home named when given. */
function home(sector: string, planHome?: string): string {
  const h = mkdtempSync(join(tmpdir(), "p27t1-"));
  writeFleetSettings(h, {
    ...defaultFleetSettings("darwin"),
    sector,
    ...(planHome ? { plan_home_sector: planHome } : {}),
  });
  return h;
}
function withExample(h: string): string {
  writeFileSync(
    servicesPath(h),
    readFileSync(join(root, "examples", "services.json")),
  );
  return h;
}
/** A runner that answers everything and records every program asked. */
function recorder() {
  const calls: string[][] = [];
  const run: Runner = (argv) => {
    calls.push(argv);
    return { code: 0, stdout: argv[0] === "curl" ? "200" : "ok" };
  };
  return { calls, run };
}
const svc = (o: Partial<ServiceDef>): ServiceDef => ({
  name: "x",
  what: "x",
  probe: { http: "http://x/" },
  ...o,
});

describe("the example services.json", () => {
  it("gives every service a host, ties oMLX and the live store to the Mac, and puts the watcher on every machine", () => {
    const f = readServices(withExample(home("macos")));
    const rows = f?.services ?? [];
    expect(rows.length).toBeGreaterThan(20);
    for (const s of rows) {
      expect(s.host !== undefined || s.host_setting !== undefined).toBe(true);
    }
    const by = (n: string) => rows.find((s) => s.name === n) as ServiceDef;
    expect(by("omlx")).toMatchObject({
      host: "macos",
      locked: expect.any(String),
    });
    // The owner chooses where a container runs (task P27.SS1.SH2.T1): the Mac is the default, no lock.
    expect(by("hindsight")).toMatchObject({ host: "macos" });
    expect(by("hindsight").locked).toBeUndefined();
    expect(by("live-store")).toMatchObject({
      host: "macos",
      locked: expect.stringContaining("ADR 0012"),
    });
    expect(by("fleet-watcher")).toMatchObject({ host: "every" });
    expect(by("omniroute").locked).toBeUndefined();
  });
  it("has the plan home row's host come from the plan_home_sector setting, with no copy of it", () => {
    const raw = readFileSync(join(root, "examples", "services.json"), "utf8");
    const row = (JSON.parse(raw) as { services: ServiceDef[] }).services.find(
      (s) => s.name === "plan-home",
    ) as ServiceDef;
    expect(row.host).toBeUndefined();
    expect(row.host_setting).toBe("plan_home_sector");
    const h = withExample(home("macos", "windows"));
    const f = readServices(h)?.services.find(
      (s) => s.name === "plan-home",
    ) as ServiceDef;
    expect(hostOf(f, h)).toBe("windows");
    // The owner moves the plan home with `fleetctl plan home`: the row follows, nothing else is edited.
    writeFleetSettings(h, {
      ...defaultFleetSettings("darwin"),
      sector: "macos",
      plan_home_sector: "rog",
    });
    expect(hostOf(f, h)).toBe("rog");
    expect(
      listRows(readServices(h) as never, h).find((r) => r.name === "plan-home")
        ?.host,
    ).toBe("rog");
  });
});

describe("locks", () => {
  it("refuses a locked service whose host is outside may_run_on, naming the rule", () => {
    const h = home("macos");
    writeFileSync(
      servicesPath(h),
      JSON.stringify({
        services: [
          svc({
            name: "store",
            host: "windows",
            may_run_on: ["macos"],
            locked: "ADR 0012: the live store runs on the Mac",
          }),
        ],
      }),
    );
    expect(() => readServices(h)).toThrow(
      /ADR 0012: the live store runs on the Mac/,
    );
    expect(() => readServices(h)).toThrow(/outside may_run_on/);
  });
  it("accepts a locked service on a Sector it may run on, and an unlocked one anywhere", () => {
    expect(
      hostProblem(svc({ host: "macos", may_run_on: ["macos"], locked: "r" })),
    ).toBeUndefined();
    expect(
      hostProblem(svc({ host: "windows", may_run_on: ["macos"] })),
    ).toBeUndefined();
  });
  it("refuses a lock with no rule, and a host named twice", () => {
    expect(hostProblem(svc({ host: "macos", locked: " " }))).toContain("rule");
    expect(
      hostProblem(svc({ host: "macos", host_setting: "plan_home_sector" })),
    ).toContain("twice");
  });
});

describe("migrate", () => {
  it("writes services.json from mac-services.json, and a second run changes nothing", () => {
    const h = home("macos");
    writeFileSync(
      join(h, "mac-services.json"),
      readFileSync(join(root, "examples", "mac-services.json")),
    );
    const first = migrate(h);
    expect(first.wrote).toBe(true);
    const text = readFileSync(servicesPath(h), "utf8");
    const second = migrate(h);
    expect(second.wrote).toBe(false);
    expect(readFileSync(servicesPath(h), "utf8")).toBe(text);
    expect(text).toBe(
      readFileSync(join(root, "examples", "services.json"), "utf8"),
    );
  });
  it("keeps the old list as the Mac's list until it is migrated", () => {
    const h = home("macos");
    writeFileSync(
      join(h, "mac-services.json"),
      JSON.stringify({ services: [svc({ name: "old" })] }),
    );
    const f = readServices(h);
    expect(f?.services.map((s) => s.name)).toEqual(["old"]);
    expect(hostOf(f?.services[0] as ServiceDef, h)).toBe("macos");
  });
  it("is run through the command, twice, with the same file", async () => {
    const h = home("macos");
    writeFileSync(
      join(h, "mac-services.json"),
      readFileSync(join(root, "examples", "mac-services.json")),
    );
    const out: string[] = [];
    const o = { out: (l: string) => out.push(l), err: () => {}, fleetHome: h };
    expect(await runServicesCommand(["migrate"], o)).toBe(0);
    const a = readFileSync(servicesPath(h), "utf8");
    expect(await runServicesCommand(["migrate"], o)).toBe(0);
    expect(readFileSync(servicesPath(h), "utf8")).toBe(a);
  });
  it("refuses to carry on over a services.json that breaks a lock", async () => {
    const h = home("macos");
    writeFileSync(
      servicesPath(h),
      JSON.stringify({
        services: [
          svc({ host: "windows", may_run_on: ["macos"], locked: "R" }),
        ],
      }),
    );
    const err: string[] = [];
    expect(
      await runServicesCommand(["migrate"], {
        out: () => {},
        err: (l) => err.push(l),
        fleetHome: h,
      }),
    ).toBe(1);
    expect(err.join("\n")).toContain("R");
  });
});

describe("check, ensure and install from services.json", () => {
  it("check probes this machine's services and records them", async () => {
    const h = withExample(home("macos"));
    const r = recorder();
    const out: string[] = [];
    await runServicesCommand(["check", "--json"], {
      out: (l) => out.push(l),
      err: () => {},
      fleetHome: h,
      run: r.run,
    });
    const names = (
      JSON.parse(out[0] as string) as { services: { name: string }[] }
    ).services.map((s) => s.name);
    expect(names).toContain("omniroute");
    expect(names).toContain("fleet-watcher");
    expect(r.calls.some((c) => c[0] === "curl")).toBe(true);
  });
  it("ensure starts a hosted service and install writes only the hosted agents", async () => {
    const h = withExample(home("macos"));
    const r = recorder();
    const out: string[] = [];
    const o = {
      out: (l: string) => out.push(l),
      err: (l: string) => out.push(`ERR ${l}`),
      fleetHome: h,
      run: r.run,
    };
    expect(await runServicesCommand(["ensure", "omlx"], o)).toBe(0);
    expect(out.join("\n")).toContain("omlx: answers");
    out.length = 0;
    expect(await runServicesCommand(["install", "--dry-run"], o)).toBe(0);
    expect(out.join("\n")).toContain("local.fleetcommand.svc.omlx.plist");
  });
});

describe("each machine checks only the services it hosts", () => {
  it("the PC's check never probes the Mac's services", async () => {
    const h = withExample(home("windows"));
    const r = recorder();
    const out: string[] = [];
    await runServicesCommand(["check", "--json"], {
      out: (l) => out.push(l),
      err: () => {},
      fleetHome: h,
      run: r.run,
    });
    const names = (
      JSON.parse(out[0] as string) as { services: { name: string }[] }
    ).services.map((s) => s.name);
    expect(names).toEqual(["fleet-watcher"]);
    expect(
      r.calls.filter((c) =>
        ["curl", "docker", "hc", "launchctl"].includes(c[0] as string),
      ),
    ).toEqual([]);
  });
  it("the PC's watcher pass asks for its own services only, and nothing for a machine that hosts none", async () => {
    const h = withExample(home("windows"));
    const asked: number[] = [];
    const lines = await servicesPass(
      h,
      { down: {}, first: false },
      undefined,
      async () => {
        asked.push(1);
        return [{ name: "fleet-watcher", ok: true, saw: "running" }];
      },
    );
    expect(asked).toHaveLength(1);
    expect(lines).toEqual([]);
    const lone = home("linux-box");
    writeFileSync(
      servicesPath(lone),
      JSON.stringify({ services: [svc({ host: "macos" })] }),
    );
    let called = false;
    await servicesPass(
      lone,
      { down: {}, first: false },
      undefined,
      async () => {
        called = true;
        return [];
      },
    );
    expect(called).toBe(false);
  });
  it("hostedHere: every runs everywhere, a Sector's service only there", () => {
    const h = home("windows");
    expect(hostedHere(svc({ host: "every", may_run_on: ["every"] }), h)).toBe(
      true,
    );
    expect(hostedHere(svc({ host: "windows" }), h)).toBe(true);
    expect(hostedHere(svc({ host: "macos" }), h)).toBe(false);
  });
});

describe("fleetctl services list", () => {
  it("shows every service with its host, state and keeper, on the Mac", async () => {
    const h = withExample(home("macos", "windows"));
    mkdirSync(join(h, "watcher"), { recursive: true });
    writeFileSync(
      join(h, "watcher", "watch.pid"),
      JSON.stringify({ pid: 4242 }),
    );
    const r = recorder();
    await runServicesCommand(["check", "--json"], {
      out: () => {},
      err: () => {},
      fleetHome: h,
      run: r.run,
    });
    const out: string[] = [];
    expect(
      await runServicesCommand(["list", "--json"], {
        out: (l) => out.push(l),
        err: () => {},
        fleetHome: h,
        run: r.run,
      }),
    ).toBe(0);
    const j = JSON.parse(out[0] as string) as {
      this_host: string;
      services: ReturnType<typeof listRows>;
    };
    const example = (
      JSON.parse(
        readFileSync(join(root, "examples", "services.json"), "utf8"),
      ) as {
        services: { name: string }[];
      }
    ).services.map((s) => s.name);
    expect(j.services.map((s) => s.name)).toEqual(example);
    const row = (n: string) => j.services.find((s) => s.name === n);
    expect(row("omniroute")).toMatchObject({ host: "macos", state: "up" });
    expect(row("omniroute")?.keeper).toContain("local.omniroute.server");
    expect(row("fleet-watcher")).toMatchObject({ host: "every", state: "up" });
    expect(row("plan-home")).toMatchObject({ host: "windows" });
    expect(row("live-store")).toMatchObject({
      locked: expect.any(String),
      movable: false,
    });
    expect(row("docker-desktop")).toMatchObject({
      locked: null,
      movable: false,
    });
  });
  it("on the PC the Mac's rows carry the Mac's last check, and nothing is probed", async () => {
    const mac = withExample(home("macos"));
    const pc = withExample(home("windows"));
    // The Mac's last check, as the Mac's watcher wrote it, copied beside the PC's list.
    const r0 = recorder();
    await runServicesCommand(["check", "--json"], {
      out: () => {},
      err: () => {},
      fleetHome: mac,
      run: (a, t) => {
        const x = r0.run(a, t);
        return a[1] === "info" ? { code: 1, stdout: "" } : x;
      },
    });
    mkdirSync(join(pc, "services", "checks"), { recursive: true });
    writeFileSync(
      join(pc, "services", "checks", "macos.json"),
      readFileSync(join(mac, "services", "checks", "macos.json")),
    );
    const r = recorder();
    const out: string[] = [];
    await runServicesCommand(["list", "--json"], {
      out: (l) => out.push(l),
      err: () => {},
      fleetHome: pc,
      run: r.run,
    });
    expect(r.calls).toEqual([]);
    const j = JSON.parse(out[0] as string) as {
      this_host: string;
      services: ReturnType<typeof listRows>;
    };
    expect(j.this_host).toBe("windows");
    const row = (n: string) => j.services.find((s) => s.name === n);
    expect(row("omniroute")).toMatchObject({ host: "macos", state: "up" });
    expect(row("docker-desktop")).toMatchObject({
      host: "macos",
      state: "down",
    });
    expect(row("omniroute")?.checked_at).toBeTruthy();
    // The PC has no check of its own yet: its watcher row says so, not "up".
    expect(row("fleet-watcher")?.state).toBe("unknown");
  });
  it("says a host has not been checked, rather than guessing, and prints a table", async () => {
    const h = withExample(home("windows"));
    const out: string[] = [];
    await runServicesCommand(["list"], {
      out: (l) => out.push(l),
      err: () => {},
      fleetHome: h,
    });
    expect(out[0]).toContain("SERVICE");
    expect(out.join("\n")).toContain("no check from macos yet");
    expect(out.at(-1)).toMatch(
      /\d+ services: 0 up, 0 down, 0 planned, \d+ not checked yet/,
    );
  });
  it("recordCheck writes the machine's own file", () => {
    const h = home("windows");
    recordCheck(h, [{ name: "a", ok: true, saw: "x" }]);
    expect(
      JSON.parse(
        readFileSync(join(h, "services", "checks", "windows.json"), "utf8"),
      ),
    ).toMatchObject({ host: "windows", answers: [{ name: "a" }] });
  });
  it("names the machine that owes the check by its own name, seen from this machine and from another", () => {
    const probe = { engine: true };
    const file = {
      machines: {
        "sample-mac": { host: "different-mac-host", sector: "macos" },
        "sample-pc": { host: "different-pc-host", sector: "windows" },
      },
      services: [
        { name: "omniroute", what: "router", host: "macos", probe },
        { name: "pc-tool", what: "tool", host: "windows", probe },
        { name: "fleet-watcher", what: "watcher", host: "every", probe },
      ],
    };
    const fromMac = listRows(file, home("macos"));
    expect(fromMac.find((r) => r.name === "omniroute")?.saw).toBe(
      "no check from sample-mac yet",
    );
    expect(fromMac.find((r) => r.name === "pc-tool")?.saw).toBe(
      "no check from sample-pc yet",
    );
    expect(fromMac.find((r) => r.name === "fleet-watcher")?.saw).toBe(
      "no check from sample-mac yet",
    );

    const fromPc = listRows(file, home("windows"));
    expect(fromPc.find((r) => r.name === "omniroute")?.saw).toBe(
      "no check from sample-mac yet",
    );
    expect(fromPc.find((r) => r.name === "pc-tool")?.saw).toBe(
      "no check from sample-pc yet",
    );
    expect(fromPc.find((r) => r.name === "fleet-watcher")?.saw).toBe(
      "no check from sample-pc yet",
    );
  });
});
