// Task P30.SS2.SH5.T5 (ticket W5): the review's tree, ended with this checkout's code on macOS or Linux.
//
// It starts its own programs only and writes no file: a program that starts a new one every 100 ms, each of
// which starts one more apart from itself (its own session) 100 ms later, and beside it a neighbour's tree of
// the same kind. The first tree is ended with `seeTree` and `endTree` (src/agent-tree.ts). Afterwards no
// program of the first tree may run, and the neighbour's must all still run. Each program carries a mark in
// its command line, so what is left is counted from the system's own list. Everything is ended at the end.
//
//   bun dev/p30-w5-tree-probe.ts [rounds]
// On another machine, with nothing copied to it:
//   bun build dev/p30-w5-tree-probe.ts --target=bun --outfile <file>
//   ssh <machine> 'export W5_PROBE_CODE="$(cat)"; bun -e "$W5_PROBE_CODE"' < <file>
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { endTree, localTreeHost, seeTree } from "../src/agent-tree.ts";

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

const rounds = Number(process.argv[2] ?? process.env.W5_PROBE_ROUNDS ?? 3);
const stamp = `${process.pid}-${Date.now()}`;

/** The program text of a tree whose every program carries `mark` in its command line. */
function treeCode(mark: string): string {
  const idle = `const M=${JSON.stringify(mark)};setInterval(()=>{},1000)`;
  const kid = `const M=${JSON.stringify(mark)};setTimeout(()=>{require("node:child_process").spawn(process.execPath,["-e",${JSON.stringify(idle)}],{stdio:"ignore",detached:true})},100);setInterval(()=>{},1000)`;
  return `const M=${JSON.stringify(mark)};const {spawn}=require("node:child_process");let n=0;const t=setInterval(()=>{if(++n>40)return clearInterval(t);spawn(process.execPath,["-e",${JSON.stringify(kid)}],{stdio:"ignore"})},100)`;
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

let bad = 0;
const other = `w5probe-other-${stamp}`;
start(other);
try {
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
  {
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
console.log(bad === 0 ? "PASS" : `FAIL: ${bad} of ${rounds * 2 + 1} cases`);
process.exit(bad === 0 ? 0 : 1);
