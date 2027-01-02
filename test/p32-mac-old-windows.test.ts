// Task P32.SS1.SH2.T68: hidden Mac windows that older code started from the installed app are closed by the next run,
// once their own run has ended. A person's window is never closed; one that cannot be told apart is named. No window is
// opened here: `open`, `ps` and the processes are stand-ins.
import { describe, expect, spyOn, test } from "bun:test";
import type { spawnSync } from "node:child_process";
import { openProofWindow, WINDOW_MARK } from "../dev/proof-window.ts";

const APP = "/x/Herdr.app/Contents/MacOS/Herdr";
/** Process ids of runs that have ended, and of one that is running. */
const ENDED = 900001;
const RUNNING = process.ppid;
const UUID = "0f8fad5b-d9cb-469f-a165-70867728950e";

/** What a hidden window's environment held before the mark named the run: the script's own name and a random id. */
const old = (name: string) =>
  `HOME=/x HERDR_APP_HOME=/t/app ${WINDOW_MARK}=${name}-${UUID}`;

/** Opens and closes a made-up window among these processes; which were ended, and what was said. */
function among(processes: { pid: number; env: string }[]) {
  const run = (cmd: string, args: string[]) => {
    const p = processes.find((x) => String(x.pid) === args.at(-1));
    const stdout =
      cmd !== "ps"
        ? ""
        : args.includes("-axo")
          ? processes.map((x) => `${x.pid} ${APP}`).join("\n")
          : p
            ? `${APP} ${p.env}`
            : "";
    return { status: 0, stdout, stderr: "" };
  };
  const ended: number[] = [];
  const kill = process.kill;
  process.kill = ((pid: number, signal?: string | number) => {
    if (pid === RUNNING) return true;
    if (pid === ENDED || ended.includes(pid))
      throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    if (signal !== 0) ended.push(pid);
    return true;
  }) as typeof process.kill;
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    openProofWindow({
      app: APP,
      env: {},
      name: "t68",
      platform: "darwin",
      spawnSync: run as unknown as typeof spawnSync,
      helper: { file: "/x/helper.dylib", isIn: () => true },
      appCopy: (b) => b,
    }).close();
    return { ended, said: said.mock.calls.flat().join("\n") };
  } finally {
    said.mockRestore();
    process.kill = kill;
  }
}

describe("hidden Mac windows older code started from the installed app", () => {
  test("a leftover of the old kind is closed; a person's window stays", () => {
    const { ended, said } = among([
      { pid: 71, env: old(`fc-wc-${ENDED}`) },
      // A counter beside the run's process id.
      { pid: 72, env: old(`fc-proof-t91-${ENDED}-2`) },
      // A person's own window: no mark, no home of its own.
      { pid: 73, env: "HOME=/Users/x" },
    ]);
    expect(ended).toEqual([71, 72]);
    expect(said).toBe("");
  });

  test("a leftover whose mark names an ended run is closed", () => {
    expect(among([{ pid: 74, env: old(`run-${ENDED}-wc`) }]).ended).toEqual([
      74,
    ]);
  });

  test("a window of a run that is still running stays", () => {
    const { ended } = among([
      { pid: 75, env: old(`fc-wc-${RUNNING}`) },
      { pid: 76, env: old(`run-${RUNNING}-wc`) },
      { pid: 77, env: old(`fc-proof-p30t1-${RUNNING}-${ENDED}`) },
    ]);
    expect(ended).toEqual([]);
  });

  test("one that cannot be told apart stays, and its process id is said", () => {
    const { ended, said } = among([
      // A mark that names no process.
      { pid: 8101, env: old("wc") },
      // Older still: a home of its own and no mark.
      { pid: 8102, env: "HOME=/x HERDR_APP_HOME=/t/app" },
      // Its environment cannot be read.
      { pid: 8103, env: "" },
    ]);
    expect(ended).toEqual([]);
    for (const pid of [8101, 8102, 8103]) expect(said).toContain(String(pid));
  });
});
