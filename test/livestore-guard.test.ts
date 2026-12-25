// Task P30.SS1.SH1.T54: the Mac's watcher starts the live store's container again, tells its outage once, and leaves one
// stopped with `fleetctl livestore down` alone. The first part has a stand-in Docker and clock. The last test is the real
// thing on a throwaway store (own Compose project, container, volume and ports), off by default, about a minute:
//   FLEET_LIVESTORE_TEST_DOCKER=1 bun test test/livestore-guard.test.ts
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaultRun,
  type LiveStoreCommandOptions,
  runLiveStoreCommand,
} from "../src/live-store-cli.ts";
import {
  CONTAINER_NAME,
  GUARD_EVERY_MS,
  guardLiveStore,
  type RunDocker,
  storeStopped,
} from "../src/livestore-guard.ts";
import { storeDir } from "../src/livestore-users.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

const T0 = Date.parse("2026-12-25T10:00:00Z");
const NEVER = "0001-01-01T00:00:00Z";
const S = 1000;
const MIN = 60 * S;

/** A fleet home that has run `livestore up`, a Docker with one container, and a clock moved by hand. */
function rig({ up = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), "ls-guard-"));
  homes.push(home);
  if (up) {
    mkdirSync(storeDir(home), { recursive: true });
    writeFileSync(join(storeDir(home), "docker-compose.yml"), "");
  }
  const calls: string[] = [];
  const w = {
    home,
    now: T0,
    calls,
    docker: "up" as "up" | "away",
    /** What `docker start` answers with; empty: it starts. */
    refuses: "",
    box: {
      Status: "running",
      StartedAt: new Date(T0 - 60 * MIN).toISOString(),
      FinishedAt: NEVER,
    } as { Status: string; StartedAt: string; FinishedAt: string } | undefined,
    end(at?: number): void {
      if (w.box === undefined) throw new Error("no container");
      w.box.Status = "exited";
      w.box.FinishedAt = new Date(at ?? w.now).toISOString();
    },
    start(): void {
      if (w.box === undefined) throw new Error("no container");
      w.box.Status = "running";
      w.box.StartedAt = new Date(w.now).toISOString();
    },
    async look(after = GUARD_EVERY_MS): Promise<void> {
      w.now += after;
      await guardLiveStore({
        fleetHome: home,
        wakes: wakeQueuePaths(home),
        docker: run,
        now: () => w.now,
      });
    },
    starts: (): number => calls.filter((c) => c.startsWith("start ")).length,
    told: (): string[] => listPending(wakeQueuePaths(home)).map((x) => x.line),
  };
  const run: RunDocker = async (args) => {
    calls.push(args.join(" "));
    const bad = (stderr: string) => ({ code: 1, stdout: "", stderr });
    if (w.docker === "away") return bad("Cannot connect to the Docker daemon");
    if (w.box === undefined)
      return bad(`Error response from daemon: No such container: ${args[1]}`);
    if (args[0] === "start") {
      if (w.refuses !== "") return bad(w.refuses);
      w.start();
      return { code: 0, stdout: "", stderr: "" };
    }
    const state = { ...w.box, Running: w.box.Status === "running" };
    return { code: 0, stdout: JSON.stringify(state), stderr: "" };
  };
  return w;
}

const cli = (home: string, over: Partial<LiveStoreCommandOptions> = {}) => ({
  out: () => {},
  err: () => {},
  platform: "darwin" as const,
  secrets: { fleetHome: home, platform: "darwin" as const },
  run: () => ({ code: 0, stdout: "", stderr: "" }),
  tailscaleIp: () => "127.0.0.1",
  ...over,
});

test("a container that ends is started within a minute and told once, with its length", async () => {
  const w = rig();
  await w.look();
  w.end(w.now + 1 * S);
  const ended = w.now + 1 * S;
  await w.look();
  expect(w.starts()).toBe(0); // one look can fall in the middle of an `up`
  await w.look();
  expect(w.starts()).toBe(1);
  expect(w.calls).toContain(`start ${CONTAINER_NAME}`);
  expect(w.now - ended).toBeLessThan(MIN);
  expect(w.told()).toEqual([]); // not before it stays up
  for (let i = 0; i < 5; i++) await w.look();
  expect(w.told()).toHaveLength(1);
  expect(w.told()[0]).toContain("back after 29 s away");
  expect(w.told()[0]).toContain("The watcher started");
  expect(w.starts()).toBe(1);
});

test("the outage of 25 Dec: Docker away, then back without the store; the length counts from when Docker went", async () => {
  const w = rig();
  await w.look();
  w.docker = "away";
  for (let i = 0; i < 8; i++) await w.look(); // 2 min
  w.docker = "up";
  w.end(); // Docker writes the end only now
  for (let i = 0; i < 4; i++) await w.look();
  expect(w.starts()).toBe(1);
  expect(w.told()).toHaveLength(1);
  expect(w.told()[0]).toContain("back after 2 min away");
});

test("an outage Docker itself ends is told too; a restart of seconds and a Docker that only did not answer are not", async () => {
  const w = rig();
  await w.look();
  w.end(w.now);
  w.now += 3 * S;
  w.start();
  await w.look();
  await w.look();
  w.docker = "away";
  for (let i = 0; i < 8; i++) await w.look();
  w.docker = "up"; // the container ran on
  await w.look();
  expect(w.told()).toEqual([]);

  w.docker = "away";
  for (let i = 0; i < 8; i++) await w.look();
  w.docker = "up";
  w.end();
  w.start();
  await w.look();
  await w.look();
  expect(w.starts()).toBe(0);
  expect(w.told()).toHaveLength(1);
  expect(w.told()[0]).toContain("not by the watcher");
});

test("one that does not start is tried again each look, told once as stuck, then once as back", async () => {
  const w = rig();
  await w.look();
  w.end();
  w.refuses = "cannot assign requested address";
  for (let i = 0; i < 40; i++) await w.look(); // 10 min
  expect(w.starts()).toBeGreaterThan(30);
  expect(w.told()).toHaveLength(1);
  expect(w.told()[0]).toContain("cannot assign requested address");
  w.refuses = "";
  for (let i = 0; i < 4; i++) await w.look();
  expect(w.told()).toHaveLength(2);
  expect(w.told().join("\n")).toContain("back after 10 min away");
});

test("livestore down is kept, over any number of looks, until livestore up", async () => {
  const w = rig();
  await w.look();
  // the mark is there before Docker is asked to stop it
  let marked = false;
  const run = (_c: string, args: string[]) => {
    if (args.includes("down")) marked = storeStopped(w.home);
    return { code: 0, stdout: "", stderr: "" };
  };
  expect(await runLiveStoreCommand(["down"], cli(w.home, { run }))).toBe(0);
  expect(marked).toBe(true);
  w.end(); // stopped, and still there to be started
  for (let i = 0; i < 40; i++) await w.look();
  expect(w.starts()).toBe(0);
  expect(await runLiveStoreCommand(["up"], cli(w.home))).toBe(0);
  w.start();
  await w.look();
  await w.look();
  expect(w.told()).toEqual([]); // a stop on purpose is no outage
  w.end();
  await w.look();
  await w.look();
  expect(w.starts()).toBe(1); // looked after again
});

test("a down that failed leaves the store looked after", async () => {
  const w = rig();
  const run = (_c: string, args: string[]) => ({
    code: args.includes("down") ? 1 : 0,
    stdout: "",
    stderr: "",
  });
  expect(await runLiveStoreCommand(["down"], cli(w.home, { run }))).toBe(1);
  expect(storeStopped(w.home)).toBe(false);
});

test("a container that was taken away is not started, and a home that never ran `up` asks Docker nothing", async () => {
  const gone = rig();
  gone.box = undefined;
  for (let i = 0; i < 4; i++) await gone.look();
  expect(gone.starts()).toBe(0);
  expect(gone.told()).toEqual([]);
  const other = rig({ up: false });
  await other.look();
  expect(other.calls).toEqual([]);
});

const real =
  process.platform === "darwin" &&
  process.env.FLEET_LIVESTORE_TEST_DOCKER === "1";

test.skipIf(!real)(
  "a real store: a reload keeps its restart rule, a killed one is back within a minute, a stopped one stays stopped",
  async () => {
    const home = mkdtempSync(join(tmpdir(), "ls-guard-real-"));
    homes.push(home);
    const port = 20000 + Math.floor(Math.random() * 20000);
    const name = `fc-t54-store-${port}`;
    const file = join(home, "throwaway.yml");
    const docker = (...args: string[]) => {
      const r = spawnSync("docker", args, { encoding: "utf8" });
      return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() };
    };
    const state = () =>
      docker("inspect", "-f", "{{.State.Status}} {{.RestartCount}}", name).text;
    // `fleetctl livestore up|down` as shipped, on a copy of its compose file with this test's names and ports. No call
    // goes through with the store's own.
    const run: LiveStoreCommandOptions["run"] = (cmd, args, env) => {
      if (args[0] !== "compose") {
        const own = args.map((a) => (a === CONTAINER_NAME ? name : a));
        return defaultRun(cmd, own, env);
      }
      const text = readFileSync(args[2] as string, "utf8")
        .replaceAll("fleet-live-store", name)
        .replace(/^ {6}- "\$\{LIVESTORE_TS_IP.*\n/gm, "")
        .replace("127.0.0.1:4222:", `127.0.0.1:${port}:`)
        .replace("127.0.0.1:8080:", `127.0.0.1:${port + 1}:`)
        .replace("127.0.0.1:8222:", `127.0.0.1:${port + 2}:`);
      writeFileSync(file, text);
      return defaultRun(
        cmd,
        ["compose", "-p", name, "-f", file, ...args.slice(3)],
        env,
      );
    };
    const until = async (what: string, ms: number, ok: () => boolean) => {
      const t0 = Date.now();
      while (!ok()) {
        if (Date.now() - t0 > ms) throw new Error(`not in ${ms} ms: ${what}`);
        await Bun.sleep(250);
      }
      return Date.now() - t0;
    };
    const told = () =>
      listPending(wakeQueuePaths(home)).filter((x) =>
        x.reason?.startsWith("livestore-"),
      );
    let stop = new AbortController();
    let watcher: Promise<unknown> | undefined;
    const watch = (liveStoreMs?: number) => {
      stop = new AbortController();
      watcher = runWatcher({
        fleetHome: home,
        connect: null,
        liveStoreContainer: name,
        liveStoreMs,
        signal: stop.signal,
      });
    };
    try {
      const o = cli(home, { run });
      expect(await runLiveStoreCommand(["up"], o)).toBe(0);
      expect(state()).toBe("running 0");

      // The cause: the reload a join does must leave Docker's own restart rule standing.
      const hash = `$2a$10$${"a".repeat(53)}`;
      const grant = ["grant", "pc", "--feed-hash", hash, "--window-hash", hash];
      await Bun.sleep(1000);
      expect(await runLiveStoreCommand(grant, o)).toBe(0);
      await until("the reload", 5000, () =>
        docker("logs", name).text.includes("Reloaded"),
      );
      docker("exec", name, "kill", "-INT", "1");
      await until("Docker's restart", 10_000, () => state() === "running 1");

      watch();
      await Bun.sleep(GUARD_EVERY_MS + 2000); // it has seen it running
      expect(docker("kill", name).code).toBe(0);
      expect(state()).toStartWith("exited"); // Docker leaves it, as on 25 Dec
      const back = await until("back", MIN, () => state().startsWith("run"));
      console.log(`killed: running again after ${Math.round(back / 1000)} s`);
      await until("the notice", 2 * GUARD_EVERY_MS, () => told().length > 0);
      console.log(told()[0]?.line);

      // `down`, with a Docker that only stops it: the container is there to be started, and is not.
      const stopOnly: LiveStoreCommandOptions["run"] = (cmd, args, env) =>
        args.includes("down")
          ? defaultRun(cmd, ["stop", name])
          : (run as NonNullable<typeof run>)(cmd, args, env);
      expect(
        await runLiveStoreCommand(["down"], cli(home, { run: stopOnly })),
      ).toBe(0);
      stop.abort();
      await watcher;
      watch(500); // many looks in a few seconds
      await Bun.sleep(8000);
      expect(state()).toStartWith("exited");
      expect(told()).toHaveLength(1);
      // and as shipped: the container is taken away and does not come back
      expect(await runLiveStoreCommand(["down"], o)).toBe(0);
      expect(state()).toContain("such object");
    } finally {
      stop.abort();
      await watcher;
      docker("rm", "-f", name);
      docker("network", "rm", `${name}_default`);
      docker("volume", "rm", `${name}_live-store-data`);
    }
  },
  180_000,
);
