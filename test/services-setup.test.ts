// Choosing the machines for a service and setting it up there (task P27.SS1.SH2.T1): the one list of the fleet,
// the reasons a machine cannot run a service, the steps, and what is put back when one fails. The machines here are made up (mac, pc, laptop) and no real program runs.
import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ContainerDef,
  containerProblem,
  RULE_DOCKER,
  type ServiceDef,
  type ServicesFile,
  servicesPath,
} from "../src/mac-services.ts";
import { hostOf, listRows, readCheck } from "../src/services.ts";
import { runServicesCommand } from "../src/services-cli.ts";
import { type Facts, readFacts, whyNot } from "../src/services-facts.ts";
import { syncList } from "../src/services-fleet.ts";
import {
  type Change,
  planChange,
  runSteps,
  type SetupContext,
} from "../src/services-setup.ts";
import {
  mergeLists,
  packet,
  readList,
  stamped,
  takePacket,
  withFleetNames,
  writeList,
} from "../src/services-store.ts";
import { FakeFleet } from "./services-made-up-fleet.ts";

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
    expect(row(f, "open-webui").read_from).toEqual({
      containers: ["open-webui1"],
    });
    // No store was ever used here: the list must not say that one is down.
    expect(row(f, "live-store")).toBeUndefined();
    mkdirSync(join(h, "live-store"));
    expect(row(readList(h), "live-store")).toMatchObject({
      probe: { docker: "fleet-live-store" },
      locked: expect.stringContaining("fleetctl livestore backup"),
    });
  });

  it("an older list learns how each service moves; what someone wrote themselves stays", () => {
    const h = home();
    const s = (name: string, o: object) => ({
      name,
      what: "w",
      probe: { http: "http://x" },
      primary: "mac",
      ...o,
    });
    writeFileSync(
      servicesPath(h),
      JSON.stringify({
        services: [
          s("apex-supabase", {
            fixed:
              "several containers that share one database, made by their own project's compose file: they cannot be moved one by one",
          }),
          s("open-webui", { container: { name: "open-webui1", image: "a:b" } }),
          s("hindsight", { container: { name: "mine", image: "mine:1" } }),
          s("omniroute", { start: ["my-own", "start"] }),
          s("guacd", { fixed: "I want it here" }),
          s("omlx", {
            may_run_on: ["mac"],
            locked: "rule pack section 7: local models run on the Mac first",
          }),
        ],
      }),
    );
    const f = readList(h);
    expect(row(f, "apex-supabase").fixed).toBeUndefined();
    expect(row(f, "apex-supabase").read_from?.compose).toEqual([
      "apex-supabase",
    ]);
    expect(row(f, "open-webui").container).toBeUndefined();
    expect(row(f, "hindsight")).toMatchObject({ container: { name: "mine" } });
    expect(row(f, "hindsight").read_from).toBeUndefined();
    expect(row(f, "omniroute").requires).toBeUndefined();
    expect(row(f, "guacd").with).toBeUndefined();
    expect(row(f, "omlx").locked).toContain("the owner changes that rule");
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

// ------------------------------------------------------------ the check

const facts = (o: Partial<Facts> = {}): Facts => ({
  host: "pc-host",
  sector: "windows",
  os: "Windows",
  free_memory_mb: 8000,
  free_disk_mb: 50_000,
  docker: { installed: true, running: true, os: "linux", memory_mb: 16_000 },
  containers: [],
  programs: {},
  ports: {},
  secrets: {},
  ...o,
});

describe("why a machine cannot run a service", () => {
  it("can, when all is there", () => {
    expect(whyNot(web(), "pc", facts())).toBeUndefined();
  });
  it("says what to do about Docker", () => {
    const docker = (installed: boolean, running: boolean, os = "linux") =>
      whyNot(web(), "pc", facts({ docker: { installed, running, os } }));
    expect(docker(false, false)).toBe(
      "Docker is not installed there; install Docker Desktop there",
    );
    expect(docker(true, false)).toContain("not running; start Docker Desktop");
    expect(docker(true, true, "windows")).toContain("Linux containers");
  });
  it("names the memory, the disk space, the port and the secret that is lacking", () => {
    const big = web({ needs: { memory_mb: 4096, disk_mb: 20_480 } });
    expect(whyNot(big, "pc", facts({ free_memory_mb: 3584 }))).toBe(
      "too little memory: it needs 4.0 GB and 3.5 GB is free there",
    );
    expect(whyNot(big, "pc", facts({ free_disk_mb: 10_240 }))).toBe(
      "too little disk space: it needs 20.0 GB and 10.0 GB is free there",
    );
    expect(whyNot(web(), "pc", facts({ ports: { "8099": true } }))).toContain(
      "port 8099 is used",
    );
    const c = { ...web().container, secrets: { KEY: "web-key" } };
    expect(whyNot(web({ container: c as never }), "pc", facts())).toContain(
      "fleetctl secret pull web-key",
    );
  });
  it("says that a machine is away, in the words it was given", () => {
    expect(whyNot(web(), "pc", { away: "it is away; turn it on" })).toBe(
      "it is away; turn it on",
    );
  });
  it("gives a lock's own reason, and a missing program's", () => {
    const locked = web({ locked: "a rule", may_run_on: ["mac"] });
    expect(whyNot(locked, "pc", facts())).toBe("a rule");
    const { container: _c, ...rest } = web({ start: ["models"] });
    expect(whyNot(rest, "pc", facts({ os: "macOS" }))).toContain(
      "the program models is not there",
    );
    const { start: _s, ...none } = rest;
    expect(whyNot(none, "pc", facts())).toContain("does not say how");
  });
  it("leaves a container alone that FleetCommand did not make", () => {
    const theirs = {
      name: "web",
      state: "running",
      image: "nginx:alpine",
      service: "",
      definition: "",
    };
    expect(whyNot(web(), "pc", facts({ containers: [theirs] }))).toContain(
      "did not make",
    );
    // Its own old one, stopped by an earlier move, may be used again.
    expect(
      whyNot(
        web(),
        "pc",
        facts({ containers: [{ ...theirs, state: "exited" }] }),
      ),
    ).toBeUndefined();
  });
  it("is asked of this machine itself: a real answer, with no Docker started", async () => {
    const f = await readFacts(
      {
        containers: ["web"],
        programs: ["no-such-program-x"],
        ports: [1],
        secrets: ["no-such-secret"],
        paths: [],
        env: [],
      },
      home(),
      async () => ({ code: 1, out: "", err: "" }),
    );
    expect(f.docker.running).toBe(false);
    expect(f.free_memory_mb).toBeGreaterThan(0);
    expect(f.programs).toEqual({ "no-such-program-x": false });
    expect(f.secrets).toEqual({ "no-such-secret": false });
  });
});

// ------------------------------------------------------------ setting up

/** A fleet of mac, pc and laptop whose mac runs `web`. */
async function fleetWith(def: ServiceDef = web()) {
  const fleet = new FakeFleet("mac", "pc", "laptop");
  const mac = fleet.at("mac");
  writeList(mac.home, { services: [stamped(def, "mac")] });
  if (def.container && def.host) {
    mac.images.add(def.container.image);
    mac.boxes.set(def.container.name, {
      running: true,
      image: def.container.image,
      labels: {},
      restart: "always",
      env: [],
      volumes: (def.container.volumes ?? []).map((v) => v.name),
    });
    for (const v of def.container.volumes ?? [])
      mac.volumes.set(v.name, { "a.txt": "one" });
  }
  await syncList(mac.home, fleet);
  const c = {
    fleetHome: mac.home,
    fleet,
    sleep: async () => {},
    probeWithinMs: 0,
  };
  return { fleet, mac, pc: fleet.at("pc"), laptop: fleet.at("laptop"), c };
}
const hosts = (f: FakeFleet) =>
  [...f.all.values()].map((m) => {
    const s = row(readList(m.home), "web");
    return s && [s.host ?? null, s.backup ?? null];
  });
const go = async (c: SetupContext, change: Change) => {
  const plan = await planChange(c, "web", change);
  expect(plan.refused).toBeUndefined();
  return runSteps(plan.steps);
};

describe("setting a service up on another machine", () => {
  it("shows the steps first and changes nothing by it", async () => {
    const { c, fleet, pc } = await fleetWith();
    fleet.calls.length = 0;
    const plan = await planChange(c, "web", { primary: "pc" });
    expect(plan.steps.map((s) => s.text)).toEqual([
      "Look again whether pc can run it",
      "Get its image on pc (nginx:alpine)",
      "Make its container on pc",
      "Start it on pc",
      "Wait until it answers on pc",
      "Tell every machine: web runs on pc, without a backup",
      "Stop the old one on mac",
    ]);
    expect(fleet.calls.filter((x) => !x.includes(" facts "))).toEqual([]);
    expect(pc.boxes.size).toBe(0);
  });

  it("the new one answers and every machine knows it before the old one is stopped", async () => {
    const { c, fleet, mac, pc } = await fleetWith();
    fleet.calls.length = 0;
    const r = await go(c, { primary: "pc" });
    expect(r.ok).toBe(true);
    expect(pc.boxes.get("web")).toMatchObject({
      running: true,
      restart: "unless-stopped",
    });
    // The old one stays, stopped, and does not come back with Docker.
    expect(mac.boxes.get("web")).toMatchObject({
      running: false,
      restart: "no",
    });
    expect(hosts(fleet)).toEqual([
      ["pc", null],
      ["pc", null],
      ["pc", null],
    ]);
    const at = (w: string) => fleet.calls.findIndex((x) => x.includes(w));
    expect(at("pc: fleetctl services probe")).toBeLessThan(
      at("laptop: fleetctl services merge"),
    );
    expect(at("laptop: fleetctl services merge")).toBeLessThan(
      at("mac: docker stop"),
    );
  });

  it("the answer it gave is the new machine's check: every machine's list says up at once", async () => {
    const { c, fleet, mac, pc } = await fleetWith();
    const old = "2026-01-01T00:00:00.000Z";
    const other = { name: "other", ok: false, saw: "no answer" };
    takePacket(mac.home, {
      checks: [
        {
          host: "pc",
          at: old,
          answers: [other, { name: "web", ok: false, saw: "gone" }],
        },
      ],
    });
    expect((await go(c, { primary: "pc" })).ok).toBe(true);
    for (const m of fleet.all.values()) {
      const f = readList(m.home) as ServicesFile;
      const web = listRows(f, m.home).find((r) => r.name === "web");
      expect(web).toMatchObject({ host: "pc", state: "up", saw: "HTTP 200" });
      expect(Date.now() - Date.parse(web?.checked_at ?? "")).toBeLessThan(
        60_000,
      );
    }
    // What was not asked now keeps the time it was seen.
    expect(readCheck(pc.home, "pc")?.answers[0]).toEqual({ ...other, at: old });
  });

  it("goes back to the machine it came from", async () => {
    const { c, mac, pc } = await fleetWith();
    expect((await go(c, { primary: "pc" })).ok).toBe(true);
    expect((await go(c, { primary: "mac" })).ok).toBe(true);
    expect(mac.boxes.get("web")?.running).toBe(true);
    expect(pc.boxes.get("web")?.running).toBe(false);
  });

  it("sets up a service that is nowhere yet", async () => {
    const { host: _h, ...unset } = web();
    const { c, fleet, pc } = await fleetWith({ ...unset, primary: null });
    expect((await go(c, { primary: "pc" })).ok).toBe(true);
    expect(pc.boxes.get("web")?.running).toBe(true);
    expect(hosts(fleet)[2]).toEqual(["pc", null]);
  });

  it("makes the backup's container ready and does not start it", async () => {
    const { c, fleet, laptop, mac } = await fleetWith();
    const r = await go(c, { backup: "laptop" });
    expect(r.ok).toBe(true);
    expect(laptop.boxes.get("web")).toMatchObject({
      running: false,
      restart: "no",
    });
    expect(mac.boxes.get("web")?.running).toBe(true);
    expect(hosts(fleet)[1]).toEqual(["mac", "laptop"]);
  });

  it("the old primary can be the backup of the new one", async () => {
    const { c, fleet, mac } = await fleetWith();
    const plan = await planChange(c, "web", { primary: "pc", backup: "mac" });
    expect(plan.notes.join()).toContain("stays there, stopped");
    expect((await runSteps(plan.steps)).ok).toBe(true);
    expect(mac.boxes.get("web")?.running).toBe(false);
    expect(hosts(fleet)[0]).toEqual(["pc", "mac"]);
  });

  it("every step that fails puts everything back and says why", async () => {
    const words: [string, string][] = [
      ["pc: docker pull", "Get its image"],
      ["laptop: docker create", "Make its container on laptop"],
      ["pc: docker create", "Make its container on pc"],
      ["pc: docker update", "Start it on pc"],
      ["pc: docker start", "Start it on pc"],
      ["pc: fleetctl services probe", "Wait until it answers"],
      ["pc: fleetctl services merge", "Tell every machine"],
      ["mac: docker update", "Stop the old one"],
      ["mac: docker stop", "Stop the old one"],
    ];
    for (const [fails, step] of words) {
      const { c, fleet, mac, pc, laptop } = await fleetWith();
      const plan = await planChange(c, "web", {
        primary: "pc",
        backup: "laptop",
      });
      fleet.fail = { words: fails };
      const r = await runSteps(plan.steps);
      expect([fails, r.ok]).toEqual([fails, false]);
      expect(r.why).toContain(step);
      expect(r.why).toContain("made to fail");
      expect(r.why).toContain("Everything is as it was before");
      expect(mac.boxes.get("web")).toMatchObject({
        running: true,
        restart: "always",
      });
      expect([...pc.boxes.keys(), ...laptop.boxes.keys()]).toEqual([]);
      expect(hosts(fleet)).toEqual([
        ["mac", null],
        ["mac", null],
        ["mac", null],
      ]);
      expect(fleet.calls.join("\n")).not.toMatch(/volume (rm|prune)|rm -v/);
    }
  });

  it("says what could not be put back", async () => {
    const { c, fleet, pc } = await fleetWith();
    pc.answers = false;
    fleet.fail = { words: "pc: docker rm", always: true };
    const r = await go(c, { primary: "pc" });
    expect(r.why).toContain("did not answer");
    expect(r.why).toContain("Not everything could be put back: Make its");
  });

  it("refuses with the reason: a machine that cannot, one that is away, one that is both", async () => {
    const { c, pc, mac, laptop } = await fleetWith();
    const why = async (change: Change) =>
      (await planChange(c, "web", change)).refused;
    pc.docker = { ...pc.docker, installed: false, running: false };
    laptop.away = "it is away (unreachable); turn it on and connect it";
    expect(await why({ primary: "pc" })).toBe(
      "pc cannot run web: Docker is not installed there; install Docker Desktop there",
    );
    expect(await why({ backup: "laptop" })).toContain("it is away");
    expect(await why({ primary: "moon" })).toContain("no machine called moon");
    expect(await why({ backup: "mac" })).toContain("both its primary and its");
    pc.docker = { ...pc.docker, installed: true, running: true };
    mac.away = "it is away";
    expect(await why({ primary: "pc" })).toContain("could not be stopped");
  });

  it("keeps an older container of ours beside the new one when the definition changed", async () => {
    const { c, pc } = await fleetWith();
    pc.boxes.set("web", {
      running: false,
      image: "nginx:1",
      labels: { "fleet.service": "web", "fleet.definition": "older" },
      restart: "no",
      env: [],
      volumes: [],
    });
    pc.answers = false;
    expect((await go(c, { primary: "pc" })).ok).toBe(false);
    expect([...pc.boxes].map(([n, b]) => [n, b.image])).toEqual([
      ["web", "nginx:1"],
    ]);
    pc.answers = true;
    expect((await go(c, { primary: "pc" })).ok).toBe(true);
    expect([...pc.boxes.keys()].sort()).toEqual([
      "web",
      expect.stringMatching(/^web-old-\d+$/),
    ]);
  });

  it("a secret is named to Docker and never written", async () => {
    const def = web();
    const { c, fleet, pc } = await fleetWith({
      ...def,
      container: {
        ...(def.container as ContainerDef),
        env: { MODE: "plain" },
        secrets: { API_KEY: "web-key" },
      },
    });
    pc.secrets.add("web-key");
    const plan = await planChange(c, "web", { primary: "pc" });
    expect((await runSteps(plan.steps)).ok).toBe(true);
    const made = fleet.calls.find((x) => x.includes("docker create")) ?? "";
    expect(made).toContain("fleetctl run --secret web-key=API_KEY -- docker");
    expect(pc.boxes.get("web")?.env).toEqual(["MODE=plain", "API_KEY"]);
  });
});

describe("fleetctl services set, progress, choices and add", () => {
  const cli = async (
    t: Awaited<ReturnType<typeof fleetWith>>,
    ...args: string[]
  ) => {
    const out: string[] = [];
    const code = await runServicesCommand(args, {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      ...t.c,
    });
    return { code, text: out.join("\n") };
  };

  it("choices names every machine for every service, with the reason", async () => {
    const t = await fleetWith();
    t.pc.docker = { ...t.pc.docker, running: false };
    const v = JSON.parse((await cli(t, "choices", "--json")).text);
    expect(v.machines.map((m: { name: string }) => m.name)).toEqual([
      "mac",
      "pc",
      "laptop",
    ]);
    expect(v.services[0].choices).toEqual([
      { machine: "mac", ok: true, why: "" },
      {
        machine: "pc",
        ok: false,
        why: expect.stringContaining("start Docker"),
      },
      { machine: "laptop", ok: true, why: "" },
    ]);
  });

  it("--dry-run prints the steps, set does them and progress says how it went", async () => {
    const t = await fleetWith();
    const dry = await cli(t, "set", "web", "--primary", "pc", "--dry-run");
    expect(dry.text).toContain("7. Stop the old one on mac");
    expect(t.pc.boxes.size).toBe(0);
    expect((await cli(t, "progress", "web", "--json")).text).toBe("null");
    const did = await cli(t, "set", "web", "--primary", "pc");
    expect(did).toMatchObject({ code: 0 });
    expect(did.text).toContain("web runs on pc");
    const p = JSON.parse((await cli(t, "progress", "web", "--json")).text);
    expect(p).toMatchObject({ state: "done", primary: "pc" });
    expect(p.steps).toHaveLength(7);
    expect((await cli(t, "set", "web", "--primary", "pc")).text).toContain(
      "nothing to change",
    );
  });

  it("move takes the same way for a container, and a failed one exits 1 with the reason", async () => {
    const t = await fleetWith();
    t.pc.answers = false;
    const r = await cli(t, "move", "web", "--to", "pc");
    expect(r.code).toBe(1);
    expect(r.text).toContain("did not answer");
    const p = JSON.parse((await cli(t, "progress", "web", "--json")).text);
    expect(p.state).toBe("failed");
    expect(p.steps.map((s: { state: string }) => s.state)).toEqual([
      "done",
      "done",
      "undone",
      "undone",
      "failed",
      "waiting",
      "waiting",
    ]);
  });

  it("a set-up whose program ended in the middle is said to have failed", async () => {
    const t = await fleetWith();
    const dir = join(t.mac.home, "services", "setup");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "web.json"),
      JSON.stringify({
        state: "running",
        pid: 2 ** 30,
        steps: [{ text: "Stop the old one on mac", state: "done", result: "" }],
        why: "",
      }),
    );
    const p = JSON.parse((await cli(t, "progress", "web", "--json")).text);
    expect(p.why).toContain("The old one is stopped on mac");
    expect(p).toMatchObject({
      state: "failed",
      why: expect.stringContaining("ended in the middle"),
    });
  });

  it("add puts a new service into every machine's list, set up nowhere", async () => {
    const t = await fleetWith();
    const f = join(t.mac.home, "new.json");
    const { host: _h, ...def } = web({ name: "api" });
    writeFileSync(f, JSON.stringify(def));
    expect((await cli(t, "add", f)).code).toBe(0);
    expect(row(readList(t.laptop.home), "api").primary).toBeNull();
    // Added again, changed: its machines stay as they were chosen.
    await cli(t, "set", "api", "--primary", "pc");
    writeFileSync(f, JSON.stringify({ ...def, what: "new words" }));
    await cli(t, "add", f);
    expect(row(readList(t.laptop.home), "api")).toMatchObject({
      what: "new words",
      host: "pc",
    });
  });
});
