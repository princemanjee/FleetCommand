// A whole-app check's result made on another machine (task P30.SS2.SH1.T5, decision D1). Agents work on one machine and
// merges run on another, so a result travels the way a proof does (src/proof-record.ts): the Task's `detail` on the
// plan says which machine has it, and the machine that lands goes and asks.
//
//   * The machine that made the run reads its own record against its own ledger (`fleetctl window result`, which only
//     reads) and gives the record as it is on its disk, with its hash.
//   * The machine that lands compares that hash, the hash on the plan and the full commit, brings each picture and
//     compares its hash too, and only then keeps the record beside its own with a ledger entry of its own. The gate
//     (src/window-proof.ts) then judges it like any other, with the known faults as this machine reads them.
//   * A machine that is away, not in the fleet, or too slow is named in the refusal. It never passes and never hangs.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fetchBase } from "./berth.ts";
import { getFleetHome, thisSector } from "./fleet-home.ts";
import { appendEvent } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { pullFromHome } from "./plan-home.ts";
import { noteItem, readPlan } from "./plan-store.ts";
import { pullFile } from "./sector-transfer.ts";
import { openFleet, type ServicesFleet } from "./services-fleet.ts";
import {
  type CheckRecord,
  checkRecordOf,
  parseResult,
  type RecordInput,
  readRuns,
  recordRun,
  resultsDir,
  sha256Of,
  summary,
  WINDOW_CHECK_EVENT,
} from "./window-check-result.ts";
import {
  type GateResult,
  TASK_BRANCH_PREFIX,
  WindowProofError,
  windowGate,
} from "./window-proof.ts";

/** How the other machines are reached, and how long bringing one result may take in all. Tests put a stand-in here. */
export const otherMachines = {
  open: (fleetHome: string): Promise<ServicesFleet> => openFleet(fleetHome),
  limitMs: 3 * 60_000,
};
/** One call to the other machine. */
const CALL_MS = 60_000;
const BRANCH_FETCH_MS = 60_000;
/** Pictures brought at the same time: a machine runs at most 16 programs for others at once. */
const AT_ONCE = 6;

export interface FetchOptions {
  platform?: Platform;
  home?: string;
  env?: Record<string, string | undefined>;
}

// ---------------------------------------------------------------------------
// The machine that made the run

/** How long the fleet may take to say what it calls this machine. */
const NAME_MS = 20_000;

/**
 * The fleet's name of this machine, the one another machine reaches it by. The name in its own settings is another
 * one (`macos`, or `windows` on every Windows machine), and serves only when no fleet answers.
 */
async function nameInFleet(o: FetchOptions): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const asked = otherMachines
    .open(getFleetHome(o))
    .then((f) => {
      f.close();
      return f.here;
    })
    .catch(() => undefined);
  const late = new Promise<undefined>((done) => {
    timer = setTimeout(() => done(undefined), NAME_MS);
  });
  const name = await Promise.race([asked, late]);
  clearTimeout(timer);
  return name ?? thisSector(o);
}

/** `recordRun` under the fleet's name of this machine: what the whole-app check itself calls. */
export const recordCheck = async (
  input: RecordInput,
  run: () => Promise<number>,
  o: FetchOptions = {},
): ReturnType<typeof recordRun> =>
  recordRun(input, run, {
    platform: o.platform,
    home: o.home,
    machine: await nameInFleet(o),
  });

export const RESULT_USAGE =
  "Usage: fleetctl window result <commit> --root <path>   (the whole-app check's results on a commit that this machine recorded itself, as JSON; reads only)";

interface Given {
  commit: string;
  /** The folder of the records and pictures on that machine. */
  dir: string;
  runs: { name: string; sha256: string; text: string }[];
  /** The runs there that do not count, and why. */
  no: string[];
}

/** `fleetctl window result <commit> --root <path>`: what this machine's own ledger vouches for. */
export function runWindowResult(
  args: string[],
  io: { out: (line: string) => void; err: (line: string) => void },
  o: FetchOptions = {},
): number {
  const [commit = "", flag, root] = args;
  if (
    args.length !== 3 ||
    flag !== "--root" ||
    root === undefined ||
    !/^[0-9a-f]{40,64}$/.test(commit)
  ) {
    io.err(RESULT_USAGE);
    return 1;
  }
  const runs = readRuns(root, commit, o);
  const given: Given = {
    commit,
    dir: resultsDir(root, commit),
    runs: runs.flatMap((r) =>
      "result" in r
        ? [{ name: r.name, sha256: sha256Of(r.text), text: r.text }]
        : [],
    ),
    no: runs.flatMap((r) => ("no" in r ? [r.no] : [])),
  };
  io.out(JSON.stringify(given));
  return 0;
}

// ---------------------------------------------------------------------------
// The machine that lands

/** A plain name of one of our own files, so that what another machine says can write nowhere else. */
const RUN_NAME = /^[\w-]+\.json$/;
const PICTURE_NAME = /^[\w-]+\/[\w@-][\w.@-]*$/;

async function bring(
  fleet: ServicesFleet,
  root: string,
  task: string,
  record: CheckRecord,
  o: FetchOptions,
  over: () => boolean,
): Promise<void> {
  const { machine, commit } = record;
  // Made here after all: what the gate said of this machine's own runs stands.
  if (fleet.here === machine) return;
  const at = fleet.machines.find((m) => m.name === machine && !m.here);
  if (at === undefined)
    throw new Error(
      fleet.machines.some((m) => !m.here)
        ? "it is not a machine this one knows in the fleet"
        : "this machine reaches no other one now (its terminal core is not running, or it is alone in its fleet)",
    );
  if (at.away !== undefined) throw new Error(at.away);
  const ask = async (args: string[]): Promise<string> => {
    const r = await fleet.fleetctl(machine, args, { timeoutMs: CALL_MS });
    if (r.code !== 0)
      throw new Error(
        r.code === 124
          ? "it did not answer in time"
          : `its fleetctl did not give it (${(r.err || r.out).trim().split(/\r?\n/)[0] || `exit ${r.code}`})`,
      );
    return r.out.trim();
  };
  let given: Given;
  try {
    given = JSON.parse(
      await ask(["window", "result", commit, "--root", record.root]),
    ) as Given;
    if (!Array.isArray(given.runs)) throw new SyntaxError("no runs");
  } catch (e) {
    if (e instanceof SyntaxError)
      throw new Error("its answer could not be read");
    throw e;
  }
  if (!given.runs.some((r) => r.sha256 === record.sha256))
    throw new Error(
      `it has no such result that it recorded itself${given.no?.length ? ` (${given.no[0]})` : ""}`,
    );
  const have = new Set(
    readRuns(root, commit, o).flatMap((r) =>
      "result" in r ? [sha256Of(r.text)] : [],
    ),
  );
  const dir = resultsDir(root, commit);
  for (const run of given.runs) {
    if (have.has(run.sha256)) continue;
    const result = parseResult(run.text);
    if (
      result === undefined ||
      sha256Of(run.text) !== run.sha256 ||
      result.commit !== commit ||
      result.state !== "finished" ||
      !RUN_NAME.test(run.name)
    )
      throw new Error("what it gave is not the result its own hash is of");
    const pictures = result.rows.flatMap((r) => (r.picture ? [r.picture] : []));
    if (pictures.some((p) => !PICTURE_NAME.test(p.file)))
      throw new Error("what it gave names a picture outside its own folder");
    const left = [...pictures];
    const worker = async () => {
      for (let p = left.shift(); p !== undefined; p = left.shift()) {
        if (over()) return;
        const { file, sha256, bytes } = p;
        // The whole file's hash is compared before it takes its place.
        await pullFile(
          {
            info: async () => ({ size: bytes, sha256 }),
            piece: async (offset, length) =>
              Buffer.from(
                await ask([
                  "sector",
                  "send",
                  "piece",
                  "--path",
                  `${given.dir}/${file}`,
                  "--offset",
                  String(offset),
                  "--length",
                  String(length),
                ]),
                "base64",
              ),
          },
          join(dir, file),
          { retries: 2 },
        );
      }
    };
    mkdirSync(dir, { recursive: true });
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    if (over()) return;
    // The record last: without it the pictures are nothing.
    const file = join(dir, run.name);
    writeFileSync(`${file}.tmp`, run.text);
    renameSync(`${file}.tmp`, file);
    await appendEvent(
      root,
      {
        kind: WINDOW_CHECK_EVENT,
        actor: "fleetctl",
        data: {
          task,
          commit,
          machine: result.machine,
          from: machine,
          file,
          sha256: run.sha256,
          pages: result.rows.length,
        },
      },
      o,
    );
    try {
      await noteItem(
        root,
        task,
        `Whole-app check made on ${machine}, brought to ${fleet.here} and compared: ${summary(result)}. Result: ${file}. Pictures: ${file.replace(/\.json$/, "")}`,
        "system",
        o,
      );
    } catch {
      // The result stands without the note.
    }
  }
}

/** Bring the result `record` names here; why it could not be brought, or undefined. Never throws, never hangs. */
async function brought(
  root: string,
  task: string,
  record: CheckRecord,
  o: FetchOptions,
): Promise<string | undefined> {
  let fleet: ServicesFleet | undefined;
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = (async () => {
    const f = await otherMachines.open(getFleetHome(o));
    fleet = f;
    // Opened after the time was up: nobody waits for it any more.
    if (over) return f.close();
    await bring(f, root, task, record, o, () => over);
  })();
  // What fails after the time was up has nobody to tell.
  work.catch(() => {});
  try {
    await Promise.race([
      work,
      new Promise((_, no) => {
        timer = setTimeout(
          () => no(new Error("it did not answer in time")),
          otherMachines.limitMs,
        );
      }),
    ]);
    return undefined;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  } finally {
    over = true;
    clearTimeout(timer);
    fleet?.close();
  }
}

/**
 * The landing gate, with a result that another machine has brought here first when the gate would refuse without it.
 * Every way to land asks this one; what only looks (the pages, the standing order) asks `windowGate` and waits on no
 * other machine. Throws as `windowGate` does.
 */
export async function windowGateAnywhere(
  root: string,
  task: string,
  o: FetchOptions = {},
): Promise<GateResult> {
  const popts = { platform: o.platform, home: o.home };
  const g = windowGate(root, task, popts);
  if (g.state !== "refused") return g;
  const recordNow = () => {
    try {
      return checkRecordOf(
        readPlan(root, popts)?.items.find((i) => i.id === task),
      );
    } catch {
      return undefined;
    }
  };
  // The plan home's plan: another machine's record is on the Task there.
  try {
    await pullFromHome(root, { env: o.env ?? process.env });
  } catch {
    // What is known here stands.
  }
  const record = recordNow();
  if (record === undefined) return g;
  // That result is here already, and the gate has judged it.
  if (
    record.commit === g.head &&
    readRuns(root, g.head, popts).some(
      (r) => "result" in r && sha256Of(r.text) === record.sha256,
    )
  )
    return g;
  let now = g;
  if (record.commit !== now.head) {
    // The branch may have moved on origin since it was read here.
    fetchBase(root, `${TASK_BRANCH_PREFIX}${task}`, BRANCH_FETCH_MS);
    const again = windowGate(root, task, popts);
    if (again.state !== "refused" || record.commit !== again.head) return again;
    now = again;
  }
  const why = await brought(root, task, record, popts);
  if (why === undefined) return windowGate(root, task, popts);
  return {
    ...now,
    message: `${now.message}. The result on ${record.machine} could not be brought here: ${why}. Start ${record.machine} and try again, or run the check here`,
  };
}

/** `landingGate` (src/window-proof.ts) for a merge or the queue: the refusal, or undefined when the change may land. */
export async function landingGateAnywhere(
  root: string,
  task: string,
  o: FetchOptions = {},
): Promise<Extract<GateResult, { state: "refused" }> | undefined> {
  try {
    const g = await windowGateAnywhere(root, task, o);
    return g.state === "refused" ? g : undefined;
  } catch (e) {
    if (e instanceof WindowProofError && e.message.startsWith("the branch "))
      return undefined;
    throw e;
  }
}
