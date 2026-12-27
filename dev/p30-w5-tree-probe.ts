// Task P30.SS2.SH5.T5 (ticket W5): the review's tree, ended with this checkout's code on macOS or Linux.
//
// It starts its own programs only and writes no file: a program that starts a new one every 100 ms, each of
// which starts one more apart from itself (its own session) 100 ms later, and beside it a neighbour's tree of
// the same kind. The first tree is ended with `seeTree` and `endTree` (src/agent-tree.ts). Afterwards no
// program of the first tree may run, and the neighbour's must all still run. Each program carries a mark in
// its command line, so what is left is counted from the system's own list. Everything is ended at the end.
//
//   bun dev/p30-w5-tree-probe.ts [rounds]
//
// The stops that take long (task P30.SS2.SH5.T8), all at once, about 80 seconds:
//   bun dev/p30-w5-tree-probe.ts long
// Two private herdr-cores (their state in a temporary folder, removed at the end) stand for two machines; the
// first reaches the second as `far`. It needs `hc` on PATH. Cases: a stop held for 70 s on this machine and one
// on `far` (the tree stays held all that time and is then ended, the neighbour's goes on), a plain stop of a
// terminal on `far`, and a stop of one on `far` that is killed while it holds the tree: the core has ended the
// holding command's group by then, and the watcher there lets the tree go after its 60 s.
//
// On another machine, with nothing copied to it:
//   bun build dev/p30-w5-tree-probe.ts --target=bun --outfile <file>
//   ssh <machine> 'export W5_PROBE_CODE="$(cat)"; bun -e "$W5_PROBE_CODE"' < <file>
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  endTree,
  localTreeHost,
  REMOTE_HOLD,
  remoteTreeHost,
  seeTree,
  stopTerminal,
  stoppedClean,
  type TreeHost,
} from "../src/agent-tree.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { connectHc } from "../src/herdr/transport.ts";
import { type GateCore, startCore } from "./dev-gate.ts";

if (process.platform === "win32") {
  console.log(
    "this probe reads the system's list with ps; on Windows run: bun test test/agent-tree.test.ts",
  );
  process.exit(2);
}

// The stop that is ended half-way (see below) is this same program, started again with
// W5_PROBE_MODE=stopper: it holds the tree under W5_PROBE_ROOT still, says `held`, and stands.
if (process.env.W5_PROBE_MODE === "stopper") {
  const host = localTreeHost();
  host.end = async () => {
    console.log("held");
    await new Promise(() => {});
  };
  setInterval(() => {}, 1000);
  const seen = await seeTree(host, Number(process.env.W5_PROBE_ROOT));
  await endTree(host, seen ?? [], {});
}

// The same on another machine: it stops the terminal W5_PROBE_ROOT of `far` and stands once its tree is held.
if (process.env.W5_PROBE_MODE === "far-stopper") {
  const client = createHcClient(await connectHc({ timeoutMs: 60_000 }));
  const host = remoteTreeHost(client, "far", false);
  host.end = async () => {
    console.log("held");
    process.kill(process.pid, "SIGSTOP"); // no more word from it, as from a machine that is cut off
  };
  await stopTerminal(client, String(process.env.W5_PROBE_ROOT), {
    host: () => host,
  });
}

const long = process.argv[2] === "long";
const rounds = long
  ? 0
  : Number(process.argv[2] ?? process.env.W5_PROBE_ROUNDS ?? 3);
const stamp = `${process.pid}-${Date.now()}`;

/** The program text of a tree whose every program carries `mark` in its command line. */
function treeCode(mark: string, many = 40): string {
  const idle = `const M=${JSON.stringify(mark)};setInterval(()=>{},1000)`;
  const kid = `const M=${JSON.stringify(mark)};setTimeout(()=>{require("node:child_process").spawn(process.execPath,["-e",${JSON.stringify(idle)}],{stdio:"ignore",detached:true})},100);setInterval(()=>{},1000)`;
  return `const M=${JSON.stringify(mark)};const {spawn}=require("node:child_process");let n=0;const t=setInterval(()=>{if(++n>${many})return clearInterval(t);spawn(process.execPath,["-e",${JSON.stringify(kid)}],{stdio:"ignore"})},100)`;
}
/** The numbers of the running programs that carry `mark`. */
function marked(mark: string): number[] {
  const r = spawnSync("ps", ["-axo", "pid=,stat=,command="], {
    encoding: "utf8",
  });
  const out: number[] = [];
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (m === null || (m[2] as string).startsWith("Z")) continue;
    if ((m[3] as string).includes(mark)) out.push(Number(m[1]));
  }
  return out;
}
const endAll = (mark: string) => {
  for (let i = 0; i < 5; i++) {
    const left = marked(mark);
    if (left.length === 0) return;
    for (const pid of left)
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // gone
      }
  }
};
const start = (mark: string) =>
  // Like a terminal's program, it leads its own group and session.
  spawn(process.execPath, ["-e", treeCode(mark)], {
    stdio: "ignore",
    detached: true,
  });

/** How many of these are held still (`T`). */
function heldOf(pids: number[]): number {
  if (pids.length === 0) return 0;
  const r = spawnSync("ps", ["-o", "stat=", "-p", pids.join(",")], {
    encoding: "utf8",
  });
  return (r.stdout ?? "").split("\n").filter((s) => s.trim().startsWith("T"))
    .length;
}

let bad = 0;
let cases = 0;
const say = (o: Record<string, unknown> & { ok: boolean }) => {
  cases++;
  if (!o.ok) bad++;
  console.log(JSON.stringify({ os: process.platform, ...o }));
};

/** The cases of a stop that takes long, on this machine and through two private cores. */
async function longCases(): Promise<void> {
  const HELD_MS = 70_000;
  const root = mkdtempSync("/tmp/t8-");
  const hc = Bun.which("hc");
  if (hc === null) throw new Error("no hc on PATH");
  const cores: GateCore[] = [];
  const neighbour = `w5probe-by-${stamp}`;
  const run = (core: GateCore, ...args: string[]): string => {
    const r = spawnSync(hc, args, { env: core.env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`hc ${args[0]}: ${r.stderr}`);
    return r.stdout;
  };
  const marks: string[] = [];
  try {
    const near = startCore(hc, join(root, "near"));
    cores.push(near);
    const far = startCore(hc, join(root, "far"));
    cores.push(far);
    const via = join(root, "via.sh");
    writeFileSync(
      via,
      `#!/bin/sh\nunset HC_SOCKET HC_TERMINAL_SOCKET\nexport XDG_STATE_HOME='${far.env.XDG_STATE_HOME}' HC_SESSION='${far.env.HC_SESSION}'\nexec sh -c "$1"\n`,
    );
    run(
      near,
      ...["machine", "add", "--name", "far", "--via", `sh '${via}'`],
      ...["--session", String(far.env.HC_SESSION), "--json"],
    );
    const session = await connectHc({ env: near.env, timeoutMs: 60_000 });
    const real = createHcClient(session);
    // The numbers of the watchers started on `far`, as the holding commands print them.
    const watchers: number[] = [];
    const client = {
      call: (async (method: never, params: { argv?: string[] }) => {
        const r = await real.call(method, params as never);
        if (params.argv?.[2] === REMOTE_HOLD)
          for (const l of Buffer.from(
            (r as { stdout: string }).stdout,
            "base64",
          )
            .toString("utf8")
            .split("\n"))
            if (l !== "") watchers.push(Number.parseInt(l, 10));
        return r;
      }) as HcClient["call"],
    };
    const watching = () =>
      watchers.filter((pid) => {
        const r = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {
          encoding: "utf8",
        });
        return /^[^Z\s]/.test((r.stdout ?? "").trim());
      }).length;
    const mark = (name: string) => {
      const m = `w5probe-${name}-${stamp}`;
      marks.push(m);
      return m;
    };
    /** A terminal on `far` whose program is such a tree. */
    const terminal = (m: string): string =>
      JSON.parse(
        run(
          near,
          ...["run", "--bg", "--json", "--no-parent", "--on", "far", "--"],
          ...[process.execPath, "-e", treeCode(m, 6)],
        ),
      ).address;
    /** Make the host's first telling take `HELD_MS`; what was held 66 s after the holding. */
    const slow = (host: TreeHost, m: string) => {
      const seen = { held: 0, of: 0 };
      const end = host.end;
      let first = true;
      host.end = async (...a) => {
        if (first) {
          first = false;
          await sleep(HELD_MS - 4000);
          const all = marked(m);
          seen.of = all.length;
          seen.held = heldOf(all);
          await sleep(4000);
        }
        return end(...a);
      };
      return seen;
    };

    spawn(process.execPath, ["-e", treeCode(neighbour, 6)], {
      stdio: "ignore",
      detached: true,
    });
    const [here, there, plain, cut] = [
      mark("here"),
      mark("there"),
      mark("plain"),
      mark("cut"),
    ];
    const top = spawn(process.execPath, ["-e", treeCode(here, 6)], {
      stdio: "ignore",
      detached: true,
    });
    const at = [terminal(there), terminal(plain), terminal(cut)] as const;
    await sleep(2500);
    const by = marked(neighbour);
    const nearby = () => {
      const now = new Set(marked(neighbour));
      return by.length > 0 && by.every((p) => now.has(p)) && heldOf(by) === 0;
    };

    const held70 = async () => {
      const host = localTreeHost();
      const seen = slow(host, here);
      const tree = (await seeTree(host, top.pid as number)) ?? [];
      const r = await endTree(host, tree, { graceMs: 500 });
      await sleep(1000);
      const still = marked(here).length;
      say({
        case: "this machine, held for 70 s",
        noted: tree.length,
        heldAfter66s: `${seen.held} of ${seen.of}`,
        stillRunning: still,
        neighbourUntouched: nearby(),
        ok:
          seen.of > 0 &&
          seen.held === seen.of &&
          r.looked &&
          r.left.length === 0 &&
          still === 0 &&
          nearby(),
      });
    };
    const far70 = async () => {
      const host = remoteTreeHost(client, "far", false);
      const seen = slow(host, there);
      const r = await stopTerminal(client, at[0], {
        host: () => host,
        end: { graceMs: 500 },
      });
      await sleep(1000);
      const still = marked(there).length;
      // Under a terminal its own program is not held in the first telling: it is ended by the core.
      say({
        case: "far, held for 70 s",
        heldAfter66s: `${seen.held} of ${seen.of}`,
        clean: stoppedClean(r),
        stillRunning: still,
        neighbourUntouched: nearby(),
        ok:
          seen.of > 1 &&
          seen.held === seen.of - 1 &&
          stoppedClean(r) &&
          still === 0 &&
          nearby(),
      });
    };
    const farPlain = async () => {
      const before = marked(plain).length;
      const from = Date.now();
      const r = await stopTerminal(client, at[1]);
      const took = Date.now() - from;
      await sleep(1000);
      const still = marked(plain).length;
      say({
        case: "far, a plain stop",
        running: before,
        clean: stoppedClean(r),
        stillRunning: still,
        neighbourUntouched: nearby(),
        ms: took,
        ok: before > 1 && stoppedClean(r) && still === 0 && nearby(),
      });
    };
    const farCut = async () => {
      const stopper = spawn(process.execPath, [Bun.main], {
        stdio: ["ignore", "pipe", "inherit"],
        env: {
          ...near.env,
          W5_PROBE_MODE: "far-stopper",
          W5_PROBE_ROOT: at[2],
        },
      });
      let said = "";
      stopper.stdout?.on("data", (d) => {
        said += String(d);
      });
      for (let i = 0; i < 200 && !said.includes("held"); i++) await sleep(100);
      const from = Date.now();
      stopper.kill("SIGKILL");
      await sleep(3000);
      const all = marked(cut);
      const held = heldOf(all);
      let after = held;
      while (after > 0 && Date.now() - from < 80_000) {
        await sleep(500);
        after = heldOf(all);
      }
      const took = Date.now() - from;
      const alive = marked(cut).length;
      say({
        case: "far, the stop is killed while it holds the tree",
        heldAfter3s: `${held} of ${all.length}`,
        stillHeldAtTheEnd: after,
        letGoAfterMs: took,
        running: alive,
        ok:
          held > 0 &&
          held === all.length - 1 &&
          after === 0 &&
          took > 50_000 &&
          alive === all.length,
      });
    };
    await Promise.all([held70(), far70(), farPlain(), farCut()]);
    await sleep(1500);
    say({
      case: "the watchers on far",
      started: watchers.length,
      stillRunning: watching(),
      ok: watchers.length > 0 && watching() === 0,
    });
    session.close();
  } finally {
    for (const m of [...marks, neighbour]) endAll(m);
    for (const c of cores.reverse()) c.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

const other = `w5probe-other-${stamp}`;
if (!long) start(other);
try {
  if (long) await longCases();
  for (let round = 0; round < rounds; round++)
    for (const grace of [500, 0]) {
      const mark = `w5probe-mine-${stamp}-${round}-${grace}`;
      const top = start(mark);
      await sleep(900);
      const host = localTreeHost();
      const seen = (await seeTree(host, top.pid as number)) ?? [];
      const othersBefore = marked(other).length;
      const from = Date.now();
      const r = await endTree(host, seen, { graceMs: grace });
      const took = Date.now() - from;
      await sleep(1500);
      const survivors = marked(mark);
      const othersAfter = marked(other).length;
      const ok =
        r.looked &&
        r.left.length === 0 &&
        survivors.length === 0 &&
        othersAfter >= othersBefore;
      if (!ok) bad++;
      cases++;
      console.log(
        JSON.stringify({
          os: process.platform,
          round,
          grace,
          noted: seen.length,
          ended: r.ended.length,
          saidLeft: r.left.length,
          stillRunning: survivors.length,
          neighbourBefore: othersBefore,
          neighbourAfter: othersAfter,
          ms: took,
          ok,
        }),
      );
      endAll(mark);
    }
  // A stop that is killed between holding the tree still and ending it: the programs must be
  // let go again, by what the stop set to watch over them.
  if (!long) {
    const mark = `w5probe-half-${stamp}`;
    const top = start(mark);
    await sleep(900);
    const held = () => {
      const pids = marked(mark);
      if (pids.length === 0) return 0;
      const r = spawnSync("ps", ["-o", "stat=", "-p", pids.join(",")], {
        encoding: "utf8",
      });
      return (r.stdout ?? "")
        .split("\n")
        .filter((s) => s.trim().startsWith("T")).length;
    };
    // The same program again: from its file, or from its text when it was piped in.
    const code = process.env.W5_PROBE_CODE;
    const stopper = spawn(
      process.execPath,
      code === undefined ? [Bun.main] : ["-e", code],
      {
        stdio: ["ignore", "pipe", "ignore"],
        env: {
          ...process.env,
          W5_PROBE_MODE: "stopper",
          W5_PROBE_ROOT: String(top.pid),
        },
      },
    );
    let said = "";
    stopper.stdout?.on("data", (d) => {
      said += String(d);
    });
    for (let i = 0; i < 100 && !said.includes("held"); i++) await sleep(100);
    const heldStill = held();
    stopper.kill("SIGKILL");
    let after = heldStill;
    const from = Date.now();
    while (Date.now() - from < 5000) {
      after = held();
      if (after === 0) break;
      await sleep(100);
    }
    const alive = marked(mark).length;
    const ok =
      said.includes("held") && heldStill > 0 && after === 0 && alive > 0;
    if (!ok) bad++;
    cases++;
    console.log(
      JSON.stringify({
        os: process.platform,
        case: "the stop is killed half-way",
        heldStillWhenKilled: heldStill,
        stillHeldAfter: after,
        letGoAfterMs: Date.now() - from,
        running: alive,
        ok,
      }),
    );
    endAll(mark);
  }
} finally {
  endAll(other);
  await sleep(300);
  console.log(
    `left of this probe's programs at the end: ${marked(`w5probe-`).filter((p) => marked(stamp).includes(p)).length}`,
  );
}
console.log(bad === 0 ? "PASS" : `FAIL: ${bad} of ${cases} cases`);
process.exit(bad === 0 ? 0 : 1);
