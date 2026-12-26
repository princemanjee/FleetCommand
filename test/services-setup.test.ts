// Choosing the machines for a service and setting it up there (task P27.SS1.SH2.T1): the one list of the fleet. The
// machines here are made up (mac, pc, laptop) and no real program runs.
import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  containerProblem,
  RULE_DOCKER,
  type ServiceDef,
  type ServicesFile,
  servicesPath,
} from "../src/mac-services.ts";
import { hostOf } from "../src/services.ts";
import {
  mergeLists,
  packet,
  readList,
  stamped,
  takePacket,
  withFleetNames,
  writeList,
} from "../src/services-store.ts";

const home = () => mkdtempSync(join(tmpdir(), "svc-setup-"));
const web = (o: Partial<ServiceDef> = {}): ServiceDef => ({
  name: "web",
  what: "a page",
  probe: { http: "http://127.0.0.1:8099/" },
  host: "mac",
  container: { name: "web", image: "nginx:alpine", ports: ["8099:80"] },
  ...o,
});
const row = (f: ServicesFile | undefined, name: string) =>
  f?.services.find((s) => s.name === name) as ServiceDef;
const saved = (h: string) =>
  JSON.parse(readFileSync(servicesPath(h), "utf8")) as {
    services: Record<string, unknown>[];
  };

describe("the one list", () => {
  it("reads an old list: host is the primary, and the Docker lock is no lock any more", () => {
    const h = home();
    writeFileSync(
      servicesPath(h),
      JSON.stringify({
        services: [
          {
            ...web(),
            host: "macos",
            may_run_on: ["macos"],
            locked: RULE_DOCKER,
          },
          {
            name: "models",
            what: "m",
            probe: { http: "http://x" },
            host: "macos",
            may_run_on: ["macos"],
            locked: "local models run on the Mac first",
          },
        ],
      }),
    );
    const f = readList(h);
    expect(hostOf(row(f, "web"), h)).toBe("macos");
    expect(row(f, "web").locked).toBeUndefined();
    expect(row(f, "web").may_run_on).toBeUndefined();
    expect(row(f, "models").locked).toContain("local models");
    writeList(h, f as ServicesFile);
    expect(saved(h).services[0]).toMatchObject({
      primary: "macos",
      backup: null,
    });
    expect(saved(h).services[0]).not.toHaveProperty("host");
  });

  it("reads the Mac's oldest list as the fleet's, with the live store in it", () => {
    const h = home();
    writeFileSync(
      join(h, "mac-services.json"),
      JSON.stringify({
        services: [
          { name: "open-webui", what: "w", probe: { http: "http://x" } },
        ],
      }),
    );
    const f = readList(h);
    expect(hostOf(row(f, "open-webui"), h)).toBe("macos");
    expect(row(f, "open-webui").container?.image).toContain("open-webui");
    // No store was ever used here: the list must not say that one is down.
    expect(row(f, "live-store")).toBeUndefined();
    mkdirSync(join(h, "live-store"));
    expect(row(readList(h), "live-store")).toMatchObject({
      probe: { docker: "fleet-live-store" },
      locked: expect.stringContaining("P27.SS1.SH2.T2"),
    });
  });

  it("the live store marked `planned` in a list of before is the real one", () => {
    const h = home();
    writeFileSync(
      servicesPath(h),
      JSON.stringify({
        services: [
          {
            name: "live-store",
            what: "x",
            probe: { docker: "old" },
            host: "macos",
            planned: "not built",
          },
        ],
      }),
    );
    expect(row(readList(h), "live-store")).toMatchObject({
      probe: { docker: "fleet-live-store" },
    });
    expect(row(readList(h), "live-store").planned).toBeUndefined();
  });

  it("keeps a service that is set up nowhere, and its backup", () => {
    const h = home();
    const { host: _none, ...unset } = web();
    writeList(h, {
      services: [
        { ...unset, primary: null },
        web({ name: "two", backup: "pc" }),
      ],
    });
    const f = readList(h);
    expect(hostOf(row(f, "web"), h)).toBeUndefined();
    expect(row(f, "two").backup).toBe("pc");
  });

  it("refuses a list whose primary is its own backup, and a container it cannot make", () => {
    const h = home();
    expect(() => writeList(h, { services: [web({ backup: "mac" })] })).toThrow(
      /both mac/,
    );
    const c = { name: "web", image: "nginx" };
    const why = (o: object) =>
      containerProblem(web({ container: { ...c, ...o } }));
    expect(why({})).toBeUndefined();
    expect(why({ image: "--privileged" })).toContain("image");
    expect(why({ ports: ["80"] })).toContain('port "80"');
    expect(why({ volumes: [{ name: "v", path: "data" }] })).toContain("volume");
    expect(why({ secrets: { "A B": "x" } })).toContain("setting name");
  });
});

describe("two copies of the list", () => {
  const base: ServicesFile = {
    services: [web(), web({ name: "api" })].map((s) => stamped(s, "mac")),
  };
  const change = (f: ServicesFile, name: string, by: string, now: number) => ({
    ...f,
    services: f.services.map((s) =>
      s.name === name ? stamped({ ...s, host: by }, by, s.changed, now) : s,
    ),
  });

  it("two machines that changed two services while apart keep both changes", () => {
    const onPc = change(base, "web", "pc", 1);
    const onLaptop = change(base, "api", "laptop", 2);
    for (const both of [mergeLists(onPc, onLaptop), mergeLists(onLaptop, onPc)])
      expect(both.services.map((s) => [s.name, s.host])).toEqual([
        ["web", "pc"],
        ["api", "laptop"],
      ]);
  });

  it("the higher number wins, whatever the clocks say; the time breaks a tie only", () => {
    const twice = change(change(base, "web", "laptop", 5), "web", "laptop", 6);
    const onceButLater = change(base, "web", "pc", 9_999_999_999_999);
    expect(row(mergeLists(onceButLater, twice), "web").host).toBe("laptop");
    const tie = change(base, "web", "laptop", 5);
    expect(row(mergeLists(tie, onceButLater), "web").host).toBe("pc");
    expect(row(mergeLists(onceButLater, tie), "web").host).toBe("pc");
  });

  it("a machine takes in the other's copy with its checks, and a newer check stays", () => {
    const mac = home();
    const pc = home();
    writeList(mac, base);
    const check = (at: string, ok: boolean) => ({
      host: "mac",
      at,
      answers: [{ name: "web", ok, saw: "x" }],
    });
    expect(
      takePacket(pc, {
        list: packet(mac)?.list,
        checks: [check("2026-12-26T10:00:00Z", true)],
      }),
    ).toBe(true);
    expect(row(readList(pc), "api").host).toBe("mac");
    takePacket(pc, { checks: [check("2026-12-26T09:00:00Z", false)] });
    expect(packet(pc)?.checks[0]?.answers[0]?.ok).toBe(true);
    expect(takePacket(pc, packet(mac))).toBe(false);
  });

  it("an old Sector name becomes the fleet's name, but not one two machines share", () => {
    const f = withFleetNames({
      machines: {
        mac: { host: "studio", sector: "macos" },
        pc: { host: "desk", sector: "windows" },
        laptop: { host: "lap", sector: "windows" },
      },
      services: [web({ host: "macos" }), web({ name: "b", host: "windows" })],
    });
    expect(f.services.map((s) => s.host)).toEqual(["mac", "windows"]);
  });
});
