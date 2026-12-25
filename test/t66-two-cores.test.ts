// Task P30.SS1.SH1.T66, live: a wake of one machine reaches the First Mate of another between two real herdr-cores.
// Both cores are private (test/private-core.ts) and run on this computer, each with its own throwaway fleet home; the
// "mac" core reaches the "pc" core with `hc machine add --via`, as it would over ssh. The commands are the installed
// ones: `fleetctl wake deliver` on the mac, `fleetctl wake hook` on the pc. Skipped where there is no `hc`, and on
// Windows, whose `--via` takes no shell script.
// The two share this computer's host name, so what one machine takes back from the other is left to
// test/t66-wake-once.test.ts, where each has its own.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  enqueueWake,
  listHanded,
  pendingCount,
  wakeQueuePaths,
} from "../src/wake-queue.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(120_000);
const hc = findHc();
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t66c-")));
const cores: PrivateCore[] = [];
afterAll(() => {
  for (const c of cores) c.stop();
  rmSync(base, { recursive: true, force: true });
});

const quote = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;

function script(name: string, lines: string[]): string {
  const file = join(base, name);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${lines.join("\n")}\n`);
  chmodSync(file, 0o755);
  return file;
}

test.skipIf(hc === undefined || process.platform === "win32")(
  "a done on the mac core reaches the First Mate on the pc core once, also after the pc was away",
  async () => {
    const program = hc as string;
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const home = { pc: join(base, "pc"), mac: join(base, "mac") };
    for (const h of Object.values(home)) mkdirSync(h, { recursive: true });
    // Each machine's fleetctl carries its own fleet home. A core that was restarted runs programs without the
    // variables it was given here, and then a plain fleetctl would write into the real fleet home.
    const fleetctlOf = (name: "pc" | "mac") =>
      script(`bin-${name}/fleetctl`, [
        `export FLEET_HOME=${quote(home[name])}`,
        `exec ${quote(process.execPath)} ${quote(cli)} "$@"`,
      ]);
    const onPc = fleetctlOf("pc");
    const onMac = fleetctlOf("mac");
    const pc = startPrivateCore(program, { FLEET_HOME: home.pc });
    cores.push(pc);
    const mac = startPrivateCore(program, {
      FLEET_HOME: home.mac,
      FLEETCTL_REMOTE_PROGRAM: onPc,
    });
    cores.push(mac);
    const run = (core: PrivateCore, argv: string[], input = "") => {
      const r = spawnSync(argv[0] as string, argv.slice(1), {
        env: core.env as NodeJS.ProcessEnv,
        encoding: "utf8",
        input,
        timeout: 60_000,
      });
      return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
    };

    const mate = run(pc, [
      program,
      "run",
      "--bg",
      "--label",
      "fleet.role=first-mate",
      "cat",
    ]);
    expect(mate).toMatchObject({ code: 0 });

    const via = script("via", [
      "unset HC_SOCKET HC_TERMINAL_SOCKET HC_TERMINAL_ID HC_SCOPE",
      `export HC_SESSION=${quote(pc.session)} XDG_STATE_HOME=${quote(pc.stateRoot)} FLEET_HOME=${quote(home.pc)}`,
      'exec sh -c "$1"',
    ]);
    const add = run(mac, [
      program,
      "machine",
      "add",
      "--via",
      via,
      "--name",
      "pc",
      "--session",
      pc.session,
    ]);
    expect(add).toMatchObject({ code: 0 });

    const macWakes = wakeQueuePaths(home.mac);
    const pcWakes = wakeQueuePaths(home.pc);
    const wake = (id: string) =>
      enqueueWake(macWakes, {
        id,
        ts: new Date().toISOString(),
        spacedock: "dock",
        actor: "cmd-P1.SS1.SH1.T1",
        state: "done",
        line: `built ${id}`,
        reason: "report",
        kind: "ship.report",
      });
    const deliver = () => run(mac, [onMac, "wake", "deliver"]);
    const until = async (want: string) => {
      let r = deliver();
      for (let i = 0; i < 20 && !r.out.includes(want); i++) {
        await sleep(500);
        r = deliver();
      }
      expect(`${r.out} ${r.err}`).toContain(want);
    };
    const hook = () => run(pc, [onPc, "wake", "hook"], "{}").out;

    // The First Mate is at work (a `cat` is never idle): the wake is handed over all the same.
    wake("one");
    await until("handed to the First Mate's machine: 1");
    expect(pendingCount(macWakes)).toBe(0);
    expect(pendingCount(pcWakes)).toBe(1);
    expect(hook()).toContain("built one");
    expect(hook()).toBe("");
    deliver();
    expect(listHanded(macWakes)).toEqual([]);
    expect(hook()).toBe("");

    // The pc's core is away: kept here. Back: told once.
    run(pc, [program, "server", "stop"]);
    wake("two");
    await sleep(500);
    deliver();
    expect(pendingCount(macWakes)).toBe(1);
    expect(run(pc, [program, "server", "start"]).code).toBe(0);
    const again = run(pc, [
      program,
      "run",
      "--bg",
      "--label",
      "fleet.role=first-mate",
      "cat",
    ]);
    expect(again).toMatchObject({ code: 0 });
    await until("handed to the First Mate's machine: 1");
    expect(hook()).toContain("built two");
    expect(hook()).toBe("");
  },
);
