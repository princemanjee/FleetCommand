// Task P10.SS1.SH1.T116: everything on the Mac comes back by itself after a reboot.
//   - FleetView reads the fleet listing again as soon as a machine comes back, and a slow listing waits at most
//     3 minutes (not 10 times its length), so the containers behind the Mac show online once they are up;
//   - `fleetctl services check` asks every service of mac-services.json whether it answers;
//   - `fleetctl services ensure` starts only what does not answer, not again within two minutes, and restarts
//     Docker Desktop when its engine has been silent for the limit while the app runs;
//   - the launch agents keep what they start (AbandonProcessGroup) and run every minute;
//   - the watcher posts what is down after the login, then only what is down twice running, and what is back.
// No real program runs: every probe goes through a stand-in runner.
import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";
import { commission } from "../src/commission.ts";
import { defaultFleetSettings, writeFleetSettings } from "../src/fleet-home.ts";
import {
  type Answer,
  agentPlist,
  DOCKER_RESTART_AFTER_MS,
  ensureService,
  installAgents,
  probe,
  type Runner,
  readServices,
  type ServiceDef,
  START_EVERY_MS,
  watchLines,
} from "../src/mac-services.ts";
import { inbox } from "../src/mailbox.ts";
import { postToOwner, runServicesCommand } from "../src/services-cli.ts";
import { servicesPass } from "../src/watcher.ts";

/** A fleet home whose machine is the Mac (this list is the Mac's), on any system the tests run on. */
const tmp = () => {
  const home = mkdtempSync(join(tmpdir(), "t116-"));
  writeFleetSettings(home, {
    ...defaultFleetSettings("darwin"),
    sector: "macos",
  });
  return home;
};
/** A runner answering by the program's first words; records every call. */
function fake(answers: Record<string, { code?: number; stdout?: string }>) {
  const calls: string[][] = [];
  const run: Runner = (argv) => {
    calls.push(argv);
    const key = Object.keys(answers).find((k) => argv.join(" ").startsWith(k));
    const a = key === undefined ? { code: 1 } : answers[key];
    return { code: a?.code ?? 0, stdout: a?.stdout ?? "" };
  };
  return { run, calls };
}

describe("FleetView shows the containers online once they are back", () => {
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
  const load = (): Promise<any> =>
    import(
      pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", "lib.js"))
        .href
    );
  it("a machine that was not connected and now is counts as back; the first read and a steady one do not", async () => {
    const lib = await load();
    const before = { "": { ok: true }, mac: { ok: false }, pc: { ok: true } };
    const after = { "": { ok: true }, mac: { ok: true }, pc: { ok: true } };
    expect(lib.machinesBack(before, after)).toEqual(["mac"]);
    expect(lib.machinesBack(undefined, after)).toEqual([]);
    expect(lib.machinesBack(after, after)).toEqual([]);
  });
  it("a slow fleet listing waits at most SLOW_WAIT_MAX before the next, not ten times its length", async () => {
    const lib = await load();
    // `screen fleet` hit its 120 s limit while the containers were unreachable: 1200 s before, now 180 s.
    expect(lib.nextRefreshAt({ startAt: 0, dur: 120_000 }, 30_000)).toBe(
      lib.SLOW_WAIT_MAX,
    );
    expect(lib.SLOW_WAIT_MAX).toBe(180_000);
    expect(lib.nextRefreshAt({ startAt: 0, dur: 5_000 }, 30_000)).toBe(50_000);
  });
  it("the live read marks the fleet listing due when a machine comes back", () => {
    const src = readFileSync(
      join(import.meta.dir, "..", "mods", "fleet-view", "lib.js"),
      "utf8",
    );
    expect(src).toContain(
      "if (machinesBack(FM.sync, sync).length) fleetDue();",
    );
  });
});

describe("services check: does each service answer", () => {
  const def = (probe: ServiceDef["probe"]): ServiceDef => ({
    name: "x",
    what: "x",
    probe,
  });
  it("http: the status must be one of codes; no answer is down; resolve asks the given address", () => {
    const { run, calls } = fake({ curl: { stdout: "200" } });
    expect(
      probe(
        def({
          http: "https://site.example/",
          resolve: "127.0.0.1",
          codes: [200],
        }),
        run,
      ).ok,
    ).toBe(true);
    expect(calls[0]).toContain("--resolve");
    expect(calls[0]).toContain("site.example:443:127.0.0.1");
    expect(
      probe(
        def({ http: "http://h/", codes: [200] }),
        fake({ curl: { stdout: "404" } }).run,
      ).ok,
    ).toBe(false);
    expect(
      probe(def({ http: "http://h/" }), fake({ curl: { stdout: "404" } }).run)
        .ok,
    ).toBe(true);
    expect(
      probe(
        def({ http: "http://h/" }),
        fake({ curl: { stdout: "000", code: 7 } }).run,
      ),
    ).toMatchObject({ ok: false, saw: "no answer" });
  });
  it("docker: running and not unhealthy; a one-shot step is up when it exited 0", () => {
    const d = (out: string) => fake({ "docker inspect": { stdout: out } }).run;
    expect(probe(def({ docker: "c" }), d("running 0 healthy")).ok).toBe(true);
    expect(probe(def({ docker: "c" }), d("running 0 unhealthy")).ok).toBe(
      false,
    );
    expect(probe(def({ docker: "c" }), d("exited 137 ")).saw).toBe(
      "exited 137",
    );
    expect(probe(def({ docker: "c", oneshot: true }), d("exited 0 ")).ok).toBe(
      true,
    );
    expect(probe(def({ docker: "c", oneshot: true }), d("exited 1 ")).ok).toBe(
      false,
    );
  });
  it("engine, machine and pid file", () => {
    expect(
      probe(
        def({ engine: true }),
        fake({ "docker info": { stdout: "29.9.3\n" } }).run,
      ).ok,
    ).toBe(true);
    expect(probe(def({ engine: true }), fake({}).run).ok).toBe(false);
    const ls = JSON.stringify({
      machines: [
        { name: "fc-arch", state: "unreachable" },
        { name: "fc-rocky", state: "connected" },
      ],
    });
    expect(
      probe(
        def({ machine: "fc-arch" }),
        fake({ "hc machine ls": { stdout: ls } }).run,
      ),
    ).toMatchObject({ ok: false, saw: "herdr-core: unreachable" });
    expect(
      probe(
        def({ machine: "fc-rocky" }),
        fake({ "hc machine ls": { stdout: ls } }).run,
      ).ok,
    ).toBe(true);
    const home = tmp();
    writeFileSync(
      join(home, "mac-services.json"),
      JSON.stringify({
        services: [
          {
            name: "w",
            what: "w",
            probe: { pidfile: "<fleet home>/watch.pid" },
          },
        ],
      }),
    );
    writeFileSync(join(home, "watch.pid"), JSON.stringify({ pid: 4242 }));
    const f = readServices(home);
    const k = fake({ "kill -0 4242": {} });
    expect(probe(f?.services[0] as ServiceDef, k.run)).toMatchObject({
      ok: true,
      saw: "running, pid 4242",
    });
  });
  it("the example file lists every service of the runbook, and each has a probe", () => {
    const home = tmp();
    writeFileSync(
      join(home, "mac-services.json"),
      readFileSync(
        join(import.meta.dir, "..", "examples", "mac-services.json"),
      ),
    );
    const f = readServices(home);
    const names = f?.services.map((s) => s.name) ?? [];
    for (const n of [
      "docker-desktop",
      "omlx",
      "gambit-lobby",
      "apexnull-lobby",
      "omniroute",
      "hindsight",
      "guacamole",
      "guacd-drive",
      "apex-supabase",
      "gambit-supabase",
      "fc-ubuntu-x64",
    ])
      expect(names).toContain(n);
    const doc = readFileSync(
      join(import.meta.dir, "..", "docs", "development.md"),
      "utf8",
    );
    // The page is public, so the owner's own projects' services stand there under made-up names (P24.SS3.SH1.T6).
    for (const n of names)
      expect(doc).toContain(
        `\`${n.replace(/^gambit-/, "shop-").replace(/^apex(null)?-/, "notes-")}\``,
      );
  });
  it("the command lists each service, exits 1 when one does not answer, and --json gives the answers", async () => {
    const home = tmp();
    writeFileSync(
      join(home, "mac-services.json"),
      JSON.stringify({
        services: [
          { name: "a", what: "a", probe: { http: "http://a/" } },
          { name: "b", what: "b", probe: { engine: true } },
        ],
      }),
    );
    const out: string[] = [];
    const code = await runServicesCommand(["check"], {
      out: (l) => out.push(l),
      err: () => {},
      fleetHome: home,
      run: fake({ curl: { stdout: "200" } }).run,
    });
    expect(code).toBe(1);
    expect(out[0]).toMatch(/^up {4}a/);
    expect(out[1]).toMatch(/^DOWN {2}b/);
    expect(out.at(-1)).toBe("1 of 2 services do not answer");
    const js: string[] = [];
    await runServicesCommand(["check", "--json"], {
      out: (l) => js.push(l),
      err: () => {},
      fleetHome: home,
      run: fake({ curl: { stdout: "200" }, "docker info": { stdout: "1" } })
        .run,
    });
    expect(
      JSON.parse(js[0] as string).services.every((a: Answer) => a.ok),
    ).toBe(true);
  });
});

describe("services ensure: start only what does not answer", () => {
  const lobby: ServiceDef = {
    name: "lobby",
    what: "l",
    probe: { http: "http://l/", codes: [200] },
    start: ["/bin/sh", "~/start.sh"],
  };
  it("an answering service is not started; a silent one is, once in START_EVERY_MS", () => {
    const home = tmp();
    const started: string[][] = [];
    const start = (a: string[]) => (started.push(a), 0);
    expect(
      ensureService(lobby, home, {
        run: fake({ curl: { stdout: "200" } }).run,
        start,
      }),
    ).toContain("answers");
    expect(started).toEqual([]);
    const down = fake({ curl: { stdout: "000" } }).run;
    let now = 1_000_000;
    expect(
      ensureService(lobby, home, { run: down, start, now: () => now }),
    ).toContain("started it");
    now += 30_000;
    expect(
      ensureService(lobby, home, { run: down, start, now: () => now }),
    ).toContain("waiting");
    now += START_EVERY_MS;
    ensureService(lobby, home, { run: down, start, now: () => now });
    expect(started.length).toBe(2);
  });
  it("Docker Desktop: opened when its app is not running; restarted only after the limit with the app running", () => {
    const home = tmp();
    const dd: ServiceDef = {
      name: "docker-desktop",
      what: "d",
      probe: { engine: true },
    };
    const started: string[][] = [];
    const start = (a: string[]) => (started.push(a), 0);
    let now = 5_000_000;
    // The app is not running: open it (in the background, no window brought forward).
    expect(
      ensureService(dd, home, { run: fake({}).run, start, now: () => now }),
    ).toContain("opened it");
    expect(started[0]).toEqual(["open", "-g", "-a", "Docker"]);
    // The app runs, the engine is silent: wait while it starts (it took over 4 minutes on 17 Dec).
    const appUp = fake({ "pgrep -x com.docker.backend": {} });
    now += 4 * 60_000;
    expect(
      ensureService(dd, home, { run: appUp.run, start, now: () => now }),
    ).toContain("waiting up to 8 min");
    expect(started.length).toBe(1);
    // Past the limit: quit and open again.
    now += DOCKER_RESTART_AFTER_MS;
    let quitAsked = false;
    const run: Runner = (argv) => {
      if (argv[0] === "osascript") quitAsked = true;
      if (argv[0] === "pgrep") return { code: quitAsked ? 1 : 0, stdout: "" };
      return { code: 1, stdout: "" };
    };
    expect(
      ensureService(dd, home, { run, start, now: () => now, sleep: () => {} }),
    ).toContain("quit and opened it again");
    expect(started.length).toBe(2);
    // The engine answers again: back.
    expect(
      ensureService(dd, home, {
        run: fake({ "docker info": { stdout: "29" } }).run,
        start,
        now: () => now,
      }),
    ).toContain("back");
  });
});

describe("services install: one launch agent per started service", () => {
  it("runs ensure at login and every minute, and keeps what it starts when ensure exits", () => {
    const p = agentPlist("gambit-lobby", "~/.local/bin/fleetctl", "/h");
    expect(p).toContain("<string>local.fleetcommand.svc.gambit-lobby</string>");
    expect(p).toContain("<string>ensure</string>");
    expect(p).toContain("<key>RunAtLoad</key><true/>");
    expect(p).toContain("<key>StartInterval</key><integer>60</integer>");
    // start_lobby.sh leaves the lobby running in the background: without this launchd kills it with the job.
    expect(p).toContain("<key>AbandonProcessGroup</key><true/>");
    expect(p).toContain("/h/.local/bin:/opt/homebrew/bin");
  });
  it("writes and loads an agent for each service with a start command, and Docker Desktop's", () => {
    const h = tmp();
    const { run, calls } = fake({ launchctl: {} });
    const out: string[] = [];
    const code = installAgents(
      {
        services: [
          {
            name: "omlx",
            what: "o",
            probe: { http: "http://o/" },
            start: ["omlx", "start"],
          },
          { name: "docker-desktop", what: "d", probe: { engine: true } },
          { name: "hindsight", what: "h", probe: { http: "http://h/" } },
        ],
      },
      { run, home: h, uid: 501, out: (l) => out.push(l) },
    );
    expect(code).toBe(0);
    expect(out).toEqual([
      "loaded local.fleetcommand.svc.omlx",
      "loaded local.fleetcommand.svc.docker-desktop",
    ]);
    expect(calls.filter((c) => c[1] === "bootstrap").length).toBe(2);
    expect(
      readFileSync(
        join(h, "Library", "LaunchAgents", "local.fleetcommand.svc.omlx.plist"),
        "utf8",
      ),
    ).toContain("<string>omlx</string>");
  });
});

describe("the watcher posts what is down after the login, then changes", () => {
  const ans = (down: string[]): Answer[] =>
    ["a", "b", "c"].map((n) => ({
      name: n,
      ok: !down.includes(n),
      saw: down.includes(n) ? "no answer" : "HTTP 200",
    }));
  it("after the login every down service; later only one down twice running, and one back", () => {
    const mem = { down: {}, first: false };
    expect(watchLines(mem, ans(["b"]))).toEqual([
      "After the Mac's login, 1 service does not answer: b (no answer). Check: fleetctl services check",
    ]);
    expect(watchLines(mem, ans(["b", "c"]))).toEqual([]); // c once: not yet
    expect(watchLines(mem, ans(["b", "c"]))).toEqual([
      "On the Mac, down: c (no answer). Check: fleetctl services check",
    ]);
    expect(watchLines(mem, ans([]))).toEqual(["On the Mac, back: b, c"]);
    expect(watchLines(mem, ans(["a"]))).toEqual([]);
    expect(watchLines(mem, ans([]))).toEqual([]); // a was down once only: no "back"
  });
  it("nothing is posted after a login where everything answers", () => {
    expect(watchLines({ down: {}, first: false }, ans([]))).toEqual([]);
  });
  it("servicesPass posts each line to the owner in the team chat of the named spacedock", async () => {
    const home = tmp();
    writeFileSync(
      join(home, "mac-services.json"),
      JSON.stringify({
        chat: "Nowhere",
        services: [{ name: "a", what: "a", probe: { engine: true } }],
      }),
    );
    const logs: string[] = [];
    const lines = await servicesPass(
      home,
      { down: {}, first: false },
      (l) => logs.push(l),
      async () => [{ name: "a", ok: false, saw: "no answer" }],
    );
    expect(lines.length).toBe(1);
    expect(logs).toContain(
      "services: no spacedock named Nowhere on this machine: not posted",
    );
  });
  it("postToOwner writes the line to the owner (ty) from the watcher in that spacedock's team chat", async () => {
    const base = realpathSync(tmp());
    const repo = join(base, "FleetCommand");
    mkdirSync(repo);
    spawnSync("git", ["init", "-q"], { cwd: repo });
    const fleetHome = join(base, "fleet-home");
    commission(repo, { fleetHome });
    const why = await postToOwner(
      { chat: "FleetCommand", services: [] },
      "On the Mac, down: omlx (no answer)",
      fleetHome,
      { mirrorDir: null },
    );
    expect(why).toBeUndefined();
    const got = inbox(repo, "ty", { mirrorDir: null });
    expect(got.map((m) => [m.from, m.text])).toEqual([
      ["watcher", "On the Mac, down: omlx (no answer)"],
    ]);
  });
});
