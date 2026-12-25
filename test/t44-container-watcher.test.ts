// Task P30.SS1.SH1.T44: a watcher that ended in a Linux container was gone for over 2 minutes. A container has no systemd
// session, so the keeper (containers/linux/fleet-install.sh) starts the watcher there, and it did so once per round of its
// 120 s loop, after the install and the live store join. Now it looks every 30 s, beside that loop, as the timers of the
// other systems do, and a watcher stopped by hand stays stopped.
import { afterAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = resolve(import.meta.dir, "..");
const keeper = join(root, "containers", "linux", "fleet-install.sh");
const IMAGE = "fleetcommand/linux-debian:latest";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t44-keeper-")));
const running: ChildProcess[] = [];
const containers: string[] = [];
afterAll(() => {
  for (const c of running)
    try {
      process.kill(-(c.pid as number), "SIGKILL");
    } catch {
      // ended already
    }
  for (const name of containers) spawnSync("docker", ["rm", "-f", name]);
  rmSync(base, { recursive: true, force: true });
});

async function until(what: string, ms: number, ok: () => boolean) {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error(`not within ${ms} ms: ${what}`);
    await sleep(100);
  }
  return Date.now() - t0;
}

// A stand-in fleetctl: the watcher "runs" while the file `up` is there. The store join takes a minute.
const STAND_IN = `#!/bin/sh
case "$*" in
  "watch status")
    if [ -e "$HOME/up" ]; then echo "running pid 1 since now"; exit 0; fi
    if [ -e "$HOME/stopped" ]; then echo "not running: stopped by hand at noon; it stays stopped"; exit 1; fi
    echo "not running"; exit 1 ;;
  "watch --background") echo start >>"$HOME/starts"; touch "$HOME/up" ;;
  livestore*) sleep 60 ;;
esac
`;

describe.skipIf(process.platform === "win32")("the keeper", () => {
  test("starts an ended watcher while its own round is still busy, and leaves one stopped by hand", async () => {
    const home = join(base, "home");
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    const program = join(home, ".local", "bin", "fleetctl");
    writeFileSync(program, STAND_IN);
    chmodSync(program, 0o755);
    const starts = () =>
      existsSync(join(home, "starts"))
        ? readFileSync(join(home, "starts"), "utf8").trim().split("\n").length
        : 0;
    running.push(
      spawn("sh", [keeper, "--watch", "120"], {
        detached: true,
        stdio: "ignore",
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: home,
          FLEET_SOURCE_REPO: join(base, "none"),
          FLEET_SLOTS_DIR: join(base, "slots"),
          FLEET_WATCHER_EVERY: "1",
        },
      }),
    );
    await until("the first start", 10_000, () => starts() === 1);
    await sleep(2_500);
    expect(starts()).toBe(1); // one that runs is left alone
    rmSync(join(home, "up"));
    await until("the start after its end", 10_000, () => starts() === 2);
    writeFileSync(join(home, "stopped"), "");
    rmSync(join(home, "up"));
    await sleep(3_500);
    expect(starts()).toBe(2);
    rmSync(join(home, "stopped"));
    await until("the start after the stop is lifted", 10_000, () => {
      return starts() === 3;
    });
  }, 60_000);
});

const hasImage =
  process.platform !== "win32" &&
  spawnSync("docker", ["image", "inspect", IMAGE], { timeout: 10_000 })
    .status === 0;

describe.skipIf(!hasImage)("in a throwaway container", () => {
  test("a killed watcher is back within a minute", async () => {
    const program = join(base, "fleetctl");
    const arch = process.arch === "x64" ? "x64" : "arm64";
    const built = spawnSync(
      process.execPath,
      [
        "build",
        "--compile",
        `--target=bun-linux-${arch}`,
        join(root, "src", "cli.ts"),
        "--outfile",
        program,
      ],
      { cwd: root, encoding: "utf8" },
    );
    expect(built.stderr + built.stdout).toContain("compile");
    expect(built.status).toBe(0);
    const name = `fc-t44-keeper-${process.pid}`;
    containers.push(name);
    const made = spawnSync(
      "docker",
      [
        ...["create", "--name", name, "--network", "none", "-u", "fleet"],
        ...["-e", "HOME=/home/fleet", "-e", "FLEET_HOME=/home/fleet/fh"],
        ...["-e", "FLEET_LIVESTORE=off"],
        ...["--entrypoint", "/bin/sh", IMAGE, "-c"],
        "mkdir -p ~/.local/bin ~/fh && cp /fleetctl ~/.local/bin/fleetctl && exec /bin/sh /keeper --watch 120",
      ],
      { encoding: "utf8" },
    );
    expect(made.stderr).toBe("");
    for (const args of [
      ["cp", keeper, `${name}:/keeper`],
      ["cp", program, `${name}:/fleetctl`],
      ["start", name],
    ])
      expect(spawnSync("docker", args).status).toBe(0);
    const inside = (...argv: string[]) =>
      spawnSync("docker", ["exec", name, ...argv], { encoding: "utf8" }).stdout;
    // The watcher is the process its own lock names, with exactly this command line: a search through the process
    // list for "fleetctl watch" would find the searching shell too.
    const watcher = (): number | undefined => {
      try {
        const lock = inside("cat", "/home/fleet/fh/watcher/watch.pid");
        const { pid } = JSON.parse(lock) as { pid: number };
        const argv = inside("cat", `/proc/${pid}/cmdline`).split("\0");
        return argv[0]?.endsWith("/fleetctl") && argv[1] === "watch"
          ? pid
          : undefined;
      } catch {
        return undefined;
      }
    };
    await until("the first watcher", 40_000, () => watcher() !== undefined);
    const first = watcher() as number;
    inside("kill", "-9", String(first));
    const back = await until("a new watcher", 60_000, () => {
      const now = watcher();
      return now !== undefined && now !== first;
    });
    console.log(`back after ${(back / 1000).toFixed(1)} s`);
    const ends = inside("cat", "/home/fleet/fh/watcher/ends.jsonl");
    expect(JSON.parse(ends.trim().split("\n")[0] as string)).toMatchObject({
      pid: first,
      by: "the next watcher",
    });
  }, 180_000);
});
