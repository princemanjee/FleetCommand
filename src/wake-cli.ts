// `fleetctl wake` (plan task 50): the command line over src/wake-queue.ts.
import { runAgentHook } from "./agent-hook.ts";
import { readHookInput } from "./chat-answer.ts";
import { getFleetHome } from "./fleet-home.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { ensureFirstMateHooks } from "./hq.ts";
import { lessonsWakeBlock, resetLessonsSent } from "./lesson-wake.ts";
import { taskIsDone } from "./stale.ts";
import {
  deliverWakes,
  finishClaimed,
  giveBackClaims,
  listPending,
  pendingCount,
  releaseClaimed,
  STEP_EVENTS,
  stepHookOutput,
  stopHookOutput,
  type WakeEntry,
  wakeQueuePaths,
  withdrawWakes,
} from "./wake-queue.ts";
import {
  type AskMessage,
  answerWakeAsk,
  answerWakeHand,
  answerWakeStands,
  answerWakeTold,
  createWakeGate,
  type HandMessage,
  type Offer,
  type ToldMessage,
} from "./wake-told.ts";

export const WAKE_USAGE = `Usage: fleetctl wake ls [--json]
       fleetctl wake hook
       fleetctl wake deliver
       fleetctl wake compact
       fleetctl wake typed
       fleetctl wake hand | ask | told | stands
  ls     the wakes queued and not yet delivered
  hook     the Claude Code Stop hook: writes the First Mate's answer to each chat line to the chat's
           ledger (read from the transcript), then prints {"decision":"block","reason":...} with the
           queued wakes, or nothing. Set it as a Stop hook command in the First Mate's settings.
           As a PostToolUse and PostToolUseFailure hook it adds the queued wakes to the step's result.
  deliver  one delivery pass to the First Mate's terminal (label fleet.role=first-mate)
  compact  forget which lessons the First Mate was given, so its next wake carries the full set.
           Set it as a SessionStart hook in the First Mate's settings (a new session or a compaction).
  typed    the UserPromptSubmit hook in the First Mate's settings: what the Fleet Admiral types in its terminal
           is kept and put in the chat at once
  hand     used between machines: another machine's watcher puts its wakes (JSON on standard input) in the queue
           here, each id once, and gets a receipt
  ask      used between machines: another machine's watcher asks which of its wakes (JSON on standard input)
           the First Mate on this machine still has to be told
  told     used between machines: which of those it sent (JSON on standard input)
  stands   used between machines: which of the things this machine told are still open here`;

/**
 * The hook after each step of the First Mate's (task P30.SS2.SH5.T2). It runs after every tool call, so with nothing
 * queued it reads one folder and is done, and it never fails: what goes wrong leaves the wakes to the Stop hook. The
 * lessons are left to the Stop hook too, since reading them may wait for a server.
 */
async function runStepHook(
  event: string,
  subagent: boolean,
  home: string,
  o: { out: (l: string) => void; err: (l: string) => void },
): Promise<void> {
  const paths = wakeQueuePaths(home);
  // A subagent's step: the First Mate itself would never see the text.
  if (subagent || pendingCount(paths) === 0) return;
  let claimed: WakeEntry[] = [];
  try {
    const asked = await createWakeGate(undefined, {
      log: o.err,
      quick: true,
    }).ask(listPending(paths));
    try {
      const drop = new Set(asked.drop.map((e) => e.id));
      if (drop.size > 0) withdrawWakes(paths, (e) => drop.has(e.id));
      const step = stepHookOutput(paths, event, asked.tell, (d, t) =>
        taskIsDone(d, t),
      );
      claimed = step.claimed;
      if (step.text !== "") o.out(step.text);
      finishClaimed(paths, claimed);
    } catch (e) {
      releaseClaimed(paths, claimed);
      claimed = [];
      throw e;
    } finally {
      await asked.settle(claimed);
    }
  } catch (e) {
    o.err(
      `wakes left for the end of the turn: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/** The hook input as an object; empty when it is none. */
function hookFields(input: string): Record<string, unknown> {
  try {
    const j: unknown = JSON.parse(input);
    return j !== null && typeof j === "object"
      ? (j as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** A First Mate's folder made by an older fleetctl gets the hooks it lacks from its first prompt or stop after the upgrade. */
function addMissingHooks(
  input: Record<string, unknown>,
  err: (l: string) => void,
): void {
  const dir = process.env.CLAUDE_PROJECT_DIR ?? input.cwd;
  if (typeof dir !== "string" || dir === "") return;
  try {
    ensureFirstMateHooks(dir);
  } catch (e) {
    err(
      `the First Mate's hooks: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

export async function runWakeCommand(
  args: string[],
  o: {
    out: (l: string) => void;
    err: (l: string) => void;
    /** The hook input (tests); by default Claude Code's, read from stdin. */
    stdin?: () => Promise<string>;
  },
): Promise<number> {
  const home = getFleetHome();
  const paths = wakeQueuePaths(home);
  const sub = args[0];
  if (sub === "compact" && args.length === 1) {
    // Claude Code passes the hook input on stdin; it is not needed. Nothing is printed, so nothing is added
    // to the First Mate's context here: the full set comes with its next wake.
    resetLessonsSent(home);
    return 0;
  }
  if (sub === "typed" && args.length === 1) {
    try {
      const input = await (o.stdin ?? readHookInput)();
      addMissingHooks(hookFields(input), o.err);
      await runAgentHook(input, {
        home,
        who: "first-mate",
        err: o.err,
      });
    } catch (e) {
      o.err(`line not kept: ${e instanceof Error ? e.message : String(e)}`);
    }
    return 0;
  }
  if (
    sub === "ls" &&
    (args.length === 1 || (args.length === 2 && args[1] === "--json"))
  ) {
    const list = listPending(paths);
    if (args[1] === "--json") o.out(JSON.stringify(list, null, 2));
    else if (list.length === 0) o.out("no wakes queued");
    else
      for (const e of list)
        o.out(`${e.ts}  ${e.state}  ${e.spacedock}  ${e.line}`);
    return 0;
  }
  if (sub === "hook" && args.length === 1) {
    // Claude Code passes the hook input on stdin: its transcript is where the First Mate's answer to a chat line is
    // read, and that answer is written to the chat's ledger before anything else (task P10.SS1.SH1.T164). A problem
    // there never stops the wakes; it is said on stderr, which Claude Code shows only in its debug log.
    try {
      const input = await (o.stdin ?? readHookInput)();
      const fields = hookFields(input);
      const event = String(fields.hook_event_name ?? "");
      if (STEP_EVENTS.includes(event)) {
        await runStepHook(event, fields.agent_id !== undefined, home, o);
        return 0;
      }
      addMissingHooks(fields, o.err);
      await runAgentHook(input, {
        home,
        who: "first-mate",
        err: o.err,
      });
    } catch (e) {
      o.err(
        `chat answer not kept: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    giveBackClaims(paths);
    // The lessons are read only when a wake is queued: an empty stop costs no Hindsight call.
    const block =
      pendingCount(paths) === 0
        ? { text: "", commit: () => {} }
        : await lessonsWakeBlock();
    const asked = await createWakeGate(undefined, { log: o.err }).ask(
      listPending(paths),
    );
    const drop = new Set(asked.drop.map((e) => e.id));
    if (drop.size > 0) withdrawWakes(paths, (e) => drop.has(e.id));
    const tell = new Set(asked.tell.map((e) => e.id));
    const text = stopHookOutput(
      paths,
      (d, t) => taskIsDone(d, t),
      block.text,
      (e) => tell.has(e.id),
    );
    if (text !== "") o.out(text);
    // Until it is printed the claim stands, so a hook that is ended before that gives its wakes back.
    finishClaimed(paths, asked.tell);
    if (text !== "") block.commit();
    // One the watcher took in between is still queued or on its way: it is not this hook's to mark as told.
    const sent: WakeEntry[] = text === "" ? [] : asked.tell;
    await asked.settle(sent);
    return 0;
  }
  if (
    (sub === "hand" || sub === "ask" || sub === "told" || sub === "stands") &&
    args.length === 1
  ) {
    try {
      const input = JSON.parse(await (o.stdin ?? readHookInput)());
      if (sub === "hand")
        o.out(JSON.stringify(answerWakeHand(input as HandMessage)));
      else if (sub === "ask")
        o.out(JSON.stringify(await answerWakeAsk(input as AskMessage)));
      else if (sub === "stands")
        o.out(JSON.stringify(answerWakeStands(input as Offer[])));
      else await answerWakeTold(input as ToldMessage);
      return 0;
    } catch (e) {
      o.err(
        `fleetctl wake ${sub}: ${e instanceof Error ? e.message : String(e)}`,
      );
      return 1;
    }
  }
  if (sub === "deliver" && args.length === 1) {
    let session: Awaited<ReturnType<typeof connectHc>> | undefined;
    try {
      session = await connectHc();
      const client = createHcClient(session);
      await client.hello();
      const r = await deliverWakes(client, paths, {
        closed: (d, t) => taskIsDone(d, t),
        lessons: () => lessonsWakeBlock(),
        gate: createWakeGate(client, { log: o.err }),
      });
      o.out(
        "delivered" in r
          ? `delivered ${r.delivered}`
          : "handed" in r
            ? `handed to the First Mate's machine: ${r.handed}`
            : `held: ${r.held}`,
      );
      return 0;
    } catch (e) {
      o.err(
        `fleetctl wake deliver: ${e instanceof Error ? e.message : String(e)}`,
      );
      return 1;
    } finally {
      session?.close();
    }
  }
  o.err(WAKE_USAGE);
  return 2;
}
