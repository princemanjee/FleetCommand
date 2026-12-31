// `fleetctl director` (task P10.SS1.SH1.T165): see what the Director would start now, run one pass
// by hand, or run this machine's real login checks and free memory reading (what another machine's Director asks for).
// The watcher runs the pass on its own every minute. Standard library only.

import {
  checkLoginsHere,
  createDirectorRuntime,
  type DirectorDeps,
  fleetctlOnMachine,
  freeGbHere,
  passLines,
  questionHolder,
  runDirectorPass,
} from "./director.ts";
import {
  answerQuestion,
  DirectorQuestionError,
  readQuestions,
} from "./director-handoff.ts";
import { OVERRIDE_USAGE, runOverride } from "./director-override-cli.ts";
import {
  runDirectorRoute,
  runDirectorSet,
  runDirectorShow,
} from "./director-set-cli.ts";
import { workerOps } from "./director-workers.ts";
import { getFleetHome, spacedockMirrorDir } from "./fleet-home.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { appendEvent } from "./ledger.ts";
import {
  LOCAL_REQUEST_TIMEOUT_MS,
  localSlots,
  type Measured,
  measureServer,
  readCapacity,
  writeCapacity,
} from "./local-capacity.ts";

export const DIRECTOR_USAGE =
  "Usage: fleetctl director plan [--json] | director pass [--json] | director now [--project <name>] [--json] | director login-check [--json] | director memory [--json] | director measure --machine <name> --on <server>=<model> [--on ...] [--chars <n>] [--json] | director questions [--all] [--json] | director answer <id> <words> | director set cap|machine|order|primary|wait ... | director show [--json] | director override <target> <n|none> --until <time> --why <text> | director override --list | director override --end <n> | director route on <route>";

export interface DirectorCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  fleetHome?: string;
  /** Overrides for tests; default: the real core, checks and dispatch. */
  deps?: Partial<DirectorDeps>;
}

export async function coreList(): Promise<
  Awaited<ReturnType<DirectorDeps["list"]>>
> {
  const session = await connectHc({ timeoutMs: 10_000 });
  try {
    const client = createHcClient(session);
    await client.hello();
    const r = await client.call("terminal.list", { all: true });
    return { terminals: r.terminals, machines: r.machines ?? [] };
  } finally {
    session.close();
  }
}

/**
 * `director measure --machine <name> --on <server>=<model> [--on ...] [--chars <n>] [--json]`
 * (task P10.SS1.SH1.T178): time one 64k-sized request against each local server and keep the
 * answer, which the Director reads as the most local workers that machine may run.
 */
async function runMeasure(
  rest: string[],
  o: DirectorCommandOptions,
): Promise<number> {
  let machine: string | undefined;
  let chars: number | undefined;
  let json = false;
  const targets: { server: string; model: string }[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--json") json = true;
    else if (a === "--machine") machine = rest[++i];
    else if (a === "--chars") chars = Number(rest[++i]);
    else if (a === "--on") {
      const v = rest[++i] ?? "";
      const eq = v.lastIndexOf("=");
      if (eq <= 0 || eq === v.length - 1) {
        o.err(
          `fleetctl director measure: --on wants <server>=<model>, not "${v}"`,
        );
        return 1;
      }
      targets.push({ server: v.slice(0, eq), model: v.slice(eq + 1) });
    } else {
      o.err(`fleetctl director measure: unknown option ${a}`);
      return 1;
    }
  }
  if (machine === undefined || targets.length === 0) {
    o.err(DIRECTOR_USAGE);
    return 1;
  }
  const done: Measured[] = [];
  for (const t of targets) {
    const r = await measureServer(t, {
      ...(chars === undefined ? {} : { promptChars: chars }),
    });
    if (r === null) {
      o.err(
        `${t.server} (${t.model}): no answer to the test request; not counted`,
      );
      continue;
    }
    done.push(r);
    o.out(`${t.server} (${t.model}): ${(r.latencyMs / 1000).toFixed(1)} s`);
  }
  if (done.length === 0) return 1;
  const home = o.fleetHome ?? getFleetHome();
  const file = readCapacity(home);
  writeCapacity(
    home,
    { ...(file?.machines ?? {}), [machine]: done },
    new Date().toISOString(),
  );
  const slots = localSlots(done);
  if (json) o.out(JSON.stringify({ machine, measured: done, slots }));
  else
    o.out(
      `${machine}: its servers can answer ${slots} local worker${slots === 1 ? "" : "s"} within ${LOCAL_REQUEST_TIMEOUT_MS / 1000} s; the Director starts no more`,
    );
  return 0;
}

/** `director questions [--all] [--json]`: what the Director holds for the Orchestrator (task P28.SS1.SH1.T2). */
function runQuestions(rest: string[], o: DirectorCommandOptions): number {
  const extra = rest.find((a) => a !== "--json" && a !== "--all");
  if (extra !== undefined) {
    o.err(`fleetctl director questions: unknown option ${extra}`);
    return 1;
  }
  const all = readQuestions(o.fleetHome ?? getFleetHome());
  const shown = rest.includes("--all")
    ? all
    : all.filter((q) => q.state !== "closed");
  if (rest.includes("--json")) {
    o.out(JSON.stringify(shown, null, 2));
    return 0;
  }
  if (shown.length === 0) o.out("the Director holds no question");
  for (const q of shown) {
    o.out(
      `${q.id} [${q.state}] held for the Orchestrator since ${q.asked}: ${q.prompt}`,
    );
    if (q.told !== undefined)
      o.out(
        `  told to ${q.told.machine}'s First Mate at ${q.told.at} (inbox ${q.told.inbox} ${q.told.num})`,
      );
    else if (q.state === "open")
      o.out(
        "  not told yet: no First Mate was in reach; the next pass tries again",
      );
    if (q.answer !== undefined)
      o.out(
        `  answered by ${q.answer.by} at ${q.answer.at}: ${q.answer.words}`,
      );
    if (q.closed !== undefined)
      o.out(`  closed at ${q.closed.at}: ${q.closed.why}`);
    if (q.state === "open")
      o.out(`  answer: fleetctl director answer ${q.id} "<words>"`);
  }
  return 0;
}

/**
 * `director answer <id> <words>`: the Orchestrator's answer to one of the Director's questions. An id names the
 * machine whose Director asked (`DQ-mac-3`); on another machine the answer is taken there (task P28.SS1.SH1.T3).
 * `--here`, first, is how it is run there: a question that machine does not hold is refused, not passed on again.
 */
async function runAnswer(
  rest: string[],
  o: DirectorCommandOptions,
): Promise<number> {
  const here = rest[0] === "--here";
  const [id, ...words] = here ? rest.slice(1) : rest;
  if (id === undefined || words.length === 0) {
    o.err('Usage: fleetctl director answer <id> "<words>"');
    return 1;
  }
  const fleetHome = o.fleetHome ?? getFleetHome();
  const asker = here ? undefined : questionHolder(id, fleetHome, o.deps?.self);
  if (asker !== undefined) {
    const r = await (o.deps?.fleetctlOn ?? fleetctlOnMachine)(asker, [
      "director",
      "answer",
      "--here",
      id,
      words.join(" "),
    ]);
    const said = r.out.trim();
    if (r.code === 0) {
      o.out(said);
      return 0;
    }
    o.err(
      r.code === null
        ? `fleetctl director answer: ${asker} did not answer in time, so it is not known whether ${id} has the answer; run it again`
        : said || `fleetctl director answer: ${asker} ended with ${r.code}`,
    );
    return 1;
  }
  try {
    const q = await answerQuestion(fleetHome, id, words.join(" "), {
      note: async (root, kind, data) => {
        try {
          await appendEvent(
            root,
            { kind, actor: "orchestrator", data },
            { mirrorDir: spacedockMirrorDir(root, { fleetHome }) },
          );
        } catch {
          // a project whose ledger is gone keeps the answer in the fleet home alone
        }
      },
    });
    o.out(
      `${q.id} answered; it stays until no Task waits on its cause (${q.cause})`,
    );
    return 0;
  } catch (e) {
    if (!(e instanceof DirectorQuestionError)) throw e;
    o.err(`fleetctl director answer: ${e.message}`);
    return 1;
  }
}

/**
 * `director now [--project <name>] [--json]` (task P33.SS1.SH2.T2): one pass at once, by this machine's watcher when one
 * runs, and what it did with each authorized Task. `task authorize --now` on another machine runs it here and names the
 * project it pressed in, whose plan is read from the plan home first.
 */
async function runNow(
  rest: string[],
  o: DirectorCommandOptions,
): Promise<number> {
  const json = rest.includes("--json");
  const [flag, project, ...more] = rest.filter((a) => a !== "--json");
  if (
    flag !== undefined &&
    (flag !== "--project" || project === undefined || more.length > 0)
  ) {
    o.err(DIRECTOR_USAGE);
    return 1;
  }
  const { askHere, takePress } = await import("./director-now.ts");
  try {
    const fleetHome = o.fleetHome ?? getFleetHome();
    if (project !== undefined) await takePress(project, fleetHome);
    const { words, problem } = await askHere({ fleetHome });
    if (json) {
      // `words` first: the asking machine finds the answer by it.
      o.out(JSON.stringify({ words, problem }));
      return 0;
    }
    for (const w of words)
      o.out(
        `${w.id} (${w.spacedock}): ${w.state === "waits" ? "waits for" : w.state} ${w.words}`,
      );
    if (problem !== undefined) {
      o.err(`fleetctl director now: ${problem}`);
      return 1;
    }
    if (words.length === 0) o.out("no authorized Task waits");
    return 0;
  } catch (e) {
    o.err(
      `fleetctl director now: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }
}

export async function runDirectorCommand(
  args: string[],
  o: DirectorCommandOptions,
): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "measure") return runMeasure(rest, o);
  if (sub === "override") {
    if (rest.length === 0) {
      o.err(OVERRIDE_USAGE);
      return 1;
    }
    return runOverride(rest, {
      out: o.out,
      err: o.err,
      ...(o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome }),
    });
  }
  if (sub === "set") return runDirectorSet(rest, o);
  if (sub === "show") return runDirectorShow(rest, o);
  if (sub === "route") return runDirectorRoute(rest, o);
  if (sub === "questions") return runQuestions(rest, o);
  if (sub === "answer") return runAnswer(rest, o);
  if (sub === "now") return runNow(rest, o);
  const json = rest.includes("--json");
  const unknown = rest.find((a) => a !== "--json");
  if (unknown !== undefined) {
    o.err(`fleetctl director: unknown option ${unknown}`);
    o.err(DIRECTOR_USAGE);
    return 1;
  }
  if (sub === "login-check") {
    const logins = await (o.deps?.checkHere ?? (() => checkLoginsHere()))();
    if (json) o.out(JSON.stringify({ logins }));
    else
      for (const [cls, r] of Object.entries(logins))
        o.out(
          `${cls}: ${r.signedIn ? "signed in" : "signed out"} (${r.detail})`,
        );
    return 0;
  }
  if (sub === "memory") {
    const gb = await (o.deps?.freeGb ?? (() => freeGbHere()))();
    if (json) o.out(JSON.stringify({ freeGb: gb ?? null }));
    else
      o.out(
        gb === undefined
          ? "free memory: not known"
          : `free memory: ${gb.toFixed(1)} GB`,
      );
    return 0;
  }
  if (sub !== "plan" && sub !== "pass") {
    o.err(DIRECTOR_USAGE);
    return 1;
  }
  const dryRun = sub === "plan";
  try {
    const r = await runDirectorPass(
      createDirectorRuntime(),
      {
        fleetHome: o.fleetHome ?? getFleetHome(),
        list: coreList,
        // The real read and close only where the real core is used; a stand-in list gets none.
        ...(o.deps?.list === undefined ? workerOps() : {}),
        awaitLogins: true,
        ...o.deps,
      },
      { dryRun },
    );
    if (json) o.out(JSON.stringify(r, null, 2));
    else for (const l of passLines(r, dryRun)) o.out(l);
    return 0;
  } catch (e) {
    o.err(`fleetctl director: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
