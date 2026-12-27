// Whether a real process a test saw is still running (task P30.SS2.SH4.T7). Its number alone does not say it: Windows gives
// the number of an ended process to another program soon, and three tests failed on a loaded PC because of that. So a test
// notes the process while it runs, by its number and its start time, and asks later for that one only.
import { processStarted } from "../src/check-procs.ts";

export interface Noted {
  pid: number;
  started: string;
}

/** Notes a process that runs now. Throws when none has this number: a test that noted nothing would pass on nothing. */
export function noteProcess(pid: number): Noted {
  const started = processStarted(pid);
  if (started === undefined)
    throw new Error(`no process ${pid} is running, so it cannot be noted`);
  return { pid, started };
}

/** Whether the noted process itself still runs, not another program with its number. */
export const stillRuns = (p: Noted): boolean =>
  processStarted(p.pid) === p.started;

/** The JavaScript of a stand-in program that adds itself to `file`, one JSON line, as it starts. Read it with `notedIn`. */
export const noteSelf = (file: string): string => {
  const src = JSON.stringify(
    new URL("../src/check-procs.ts", import.meta.url).href,
  );
  return `require("node:fs").appendFileSync(${JSON.stringify(file)}, JSON.stringify({ pid: process.pid, started: require(require("node:url").fileURLToPath(${src})).processStarted(process.pid) }) + "\\n");`;
};

/** The processes noted in such a file, whole lines only. */
export function notedIn(text: string): Noted[] {
  return text
    .split("\n")
    .slice(0, -1)
    .map((l) => JSON.parse(l) as Noted);
}
