// `fleetctl plan ...` and `fleetctl task ...` (plan task P2.SS3.SH2.T1): the command line over
// the plan store. `plan` works on every level; `task` is the same verbs on tasks only.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentCaller, leadCaller, refuseAgent } from "./agent-guard.ts";
import {
  type BackfillRow,
  backfillPlan,
  suggestableTemplates,
  suggestionLine,
  suggestTemplate,
  writeBackfillMarker,
} from "./agent-suggest.ts";
import { CLASS_MODELS } from "./agent-templates.ts";
import { BERTH_PREFIX, BerthError, listBerths } from "./berth.ts";
import { ClashError, passClash, taskFiles, withFilesLine } from "./clashes.ts";
import type { DirectorAnswer } from "./director-now.ts";
import { listSpacedocks, repoName, thisSector } from "./fleet-home.ts";
import { closeNotNeeded } from "./hold.ts";
import { type InboxCore, InboxError, sendInbox } from "./inbox.ts";
import {
  autoLandOn,
  enqueueLanding,
  type LandDeps,
  landElsewhereAt,
  mergeLineClash,
  runLandQueue,
} from "./land.ts";
import { LedgerError } from "./ledger.ts";
import { ADMIRAL, MailboxError, say } from "./mailbox.ts";
import {
  isAbsolutePath,
  joinPath,
  normalizePath,
  type Platform,
} from "./paths.ts";
import {
  runPlanDetail,
  runPlanMine,
  withTokenDetail,
} from "./plan-detail-cli.ts";
import { planState, setNeedsPlan, startRefusal } from "./plan-gate.ts";
import {
  type HomePullResult,
  planFromText,
  pullFromHome,
} from "./plan-home.ts";
import {
  readPlanFrom,
  runHomeSync,
  runPlanHomeEverywhere,
} from "./plan-home-cli.ts";
import type { PlanConflict } from "./plan-merge.ts";
import { countedPriority, type Place } from "./plan-order.ts";
import {
  planHolder,
  type RightsIo,
  refuseOthersItem,
  refuseWholePlan,
} from "./plan-rights.ts";
import {
  acknowledgedConflicts,
  clearedConflicts,
  finishUnmergedPlan,
  runMergeDriver,
  sharingOn,
  swapShared,
} from "./plan-share.ts";
import {
  ADHOC_TITLE,
  acceptItem,
  activateItems,
  addItem,
  article,
  assignItem,
  authorizeItems,
  checkTitle,
  childrenOf,
  closeItemsUnderDone,
  findItem,
  findPlanRoot,
  foldIntoPlan,
  type ItemChanges,
  importPlan,
  isAuthorized,
  LEVELS,
  type Level,
  lentPlanLine,
  listItems,
  moveItem,
  noteItem,
  openHoldsFor,
  type Plan,
  PlanError,
  type PlanItem,
  type PlanRoot,
  PRIORITIES,
  type Priority,
  placeItem,
  planConflicts,
  prepareTask,
  readPlan,
  rejectItem,
  removeItem,
  requirePlan,
  requireTaskItem,
  rolledStatus,
  STATUSES,
  type Status,
  type StatusVerb,
  serializePlan,
  setItem,
  setLandsWith,
  settleStatuses,
  statusWords,
  syncPlan,
  updatePlan,
  withdrawTask,
} from "./plan-store.ts";
import { tellFirstMateOfUnreadable } from "./plan-unreadable.ts";
import { CLOSED_EXCEPTIONS, closedNext } from "./planet-closed.ts";
import { ownerSpeaker } from "./proof-source.ts";
import { ensureReaProject } from "./rea-project.ts";
import { resolveSpacedock } from "./report.ts";
import { parseSkillNames, SkillError } from "./skills.ts";
import { waitingWords } from "./stuck.ts";
import type { SplitOptions } from "./task-split.ts";
import { addRefusal } from "./try-it-steps.ts";
import { computeHealth, monitorSpacedock } from "./vice-admiral.ts";

export interface PlanCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Where relative paths and the default repository are taken from. */
  cwd?: string;
  platform?: Platform;
  home?: string;
  /** The environment the default author is read from (`FLEET_AGENT`); default the process's own. */
  env?: Record<string, string | undefined>;
  /**
   * The `fleet.role` label of the Herdr terminal this command runs in (`commander`, `fighter`,
   * `captain`...), or undefined outside an agent's terminal. Default: asks herdr-core about
   * HC_TERMINAL_ID. Tests pass a stand-in.
   */
  callerRole?: () => Promise<string | undefined>;
  /** How `task note` and `task comments` reach herdr-core to see whether the Task's agent runs; tests pass a stand-in. */
  core?: () => Promise<InboxCore>;
  /** The labels of the terminal this command runs in (src/plan-rights.ts). Tests pass a stand-in. */
  callerLabels?: RightsIo["callerLabels"];
  /** `task delegate` starts the agent through the dispatch command; tests pass its stand-ins. */
  dispatch?: (args: string[]) => Promise<{ code: number; err: string[] }>;
  /** `plan home <sector>` sets the home on every other machine this way (task P10.SS1.SH1.T92); tests pass a stand-in. */
  planHomeSpread?: (value: string | undefined) => Promise<string[]>;
  /**
   * The landing queue's steps for `task accept` (task P2.SS1.SH1.T57); `false` never lands. Default:
   * the real steps, unless FLEETCTL_NO_AUTOLAND=1 (the test preload sets it). Tests pass stand-ins.
   */
  land?: LandDeps | false;
  /** `task accept`: the commit whose proof was looked at just now. */
  acceptedCommit?: string;
  /** `task accept`: what its proof shows, when that is not of the usual kind; said in the accept's line. */
  acceptedKind?: string;
  /**
   * Merges the project's plan with the plan home's before the command reads it (task P10.SS1.SH1.T97). Default:
   * pullFromHome (src/plan-home.ts), off in tests. Tests pass a stand-in.
   */
  homePull?: (root: string) => Promise<HomePullResult>;
  /**
   * The repositories `plan backfill-agents` goes over when no --root is given (task P23.SS1.SH1.T7).
   * Default: every registered spacedock on this machine that exists. Tests pass a stand-in.
   */
  spacedocks?: () => string[];
  /** `task authorize --now` asks the supervisor's Director for a pass this way; default src/director-now.ts. Tests. */
  directorNow?: (root: string) => Promise<DirectorAnswer>;
  /** Where `task split` looks for the conversation of the agent at work; tests. */
  split?: Pick<SplitOptions, "fork" | "checkOn">;
  /** What `plan swap` reads the new plan from; default: this process's standard input. */
  readStdin?: () => Uint8Array;
}

/** Plan verbs that never read the home's plan first: they sync, set the home, or start a plan. */
const NO_HOME_PULL = [
  "sync",
  "home",
  "merge-driver",
  "swap",
  "init",
  "import",
  "fold",
];

/** Whether a command only reads the plan: all a plain worktree may do with the main repository's (T87). */
function onlyReads(verb: string, p: Parsed): boolean {
  if (verb === "health") return p.flags.get("record") !== true;
  if (verb === "conflicts")
    return !p.flags.has("clear") && !p.flags.has("acknowledge");
  return ["list", "show", "next", "detail", "export", "comments"].includes(
    verb,
  );
}

/** The verbs that change the item they name; accept, reject and authorize are no agent's at all (src/agent-guard.ts). */
const CHANGES_ITEM = [
  "set",
  "move",
  "start",
  "done",
  "block",
  "note",
  "assign",
  "delegate",
  "handoff",
  "prepare",
  "rm",
  "tickets",
];

/** What a command does to the whole plan, or undefined when it does not change it as a whole. */
function changesWholePlan(verb: string, p: Parsed): string | undefined {
  if (p.flags.get("dry-run") === true) return undefined;
  switch (verb) {
    case "import":
      return "imports a plan";
    case "fold":
      return "folds another plan in";
    case "needs-plan":
      return "says whether a project needs a plan";
    case "settle":
      return "settles every status";
    case "regroup":
      return "moves items to other Planets";
    case "close-items":
      return "closes the work items of every done Task";
    case "backfill-agents":
      return "names the agent template of every open Task";
    case "mine":
      return p.flags.has("task") ? undefined : "fills in every Task's detail";
    case "conflicts":
      return onlyReads(verb, p) ? undefined : "clears the plan's conflicts";
    case "home":
      return p.positional.length > 0 || p.flags.get("clear") === true
        ? "sets the plan home"
        : undefined;
    default:
      return undefined;
  }
}

/** Refuse an agent's change to what it does not hold in the chain of command (task P28.SS2.SH1.T3). */
async function refuseBeyondOwn(
  verb: string,
  p: Parsed,
  root: string,
  so: { platform: Platform; home?: string },
  o: PlanCommandOptions,
): Promise<void> {
  const whole = changesWholePlan(verb, p);
  if (whole !== undefined) return refuseWholePlan(whole, root, o);
  const id = CHANGES_ITEM.includes(verb)
    ? p.positional[0]
    : verb === "mine" && p.flags.get("dry-run") !== true
      ? str(p, "task")
      : undefined;
  if (id === undefined) return;
  const plan = readPlan(root, so);
  // Only the owner or the supervisor sets a Task done; an agent still closes its Task's work items.
  if (
    (verb === "done" || (verb === "set" && str(p, "status") === "done")) &&
    plan?.items.some((i) => i.id === id && i.level === "task")
  )
    await refuseAgent("sets a Task done", o);
  await refuseOthersItem(plan, root, id, o);
  // The layer above prepares a Task; its own agent does not write its own orders (task P28.SS4.SH1.T1).
  if (
    verb === "prepare" &&
    (await planHolder(o))?.item?.toLowerCase() === id.toLowerCase()
  )
    throw new PlanError(
      `refused: the agent of ${id} runs this, and ${id} is prepared from above: by the Captain of its Ship, a level above that, the First Mate or the owner`,
    );
}

/**
 * Only the owner or the supervisor accepts or rejects work. An agent runs in its isolated copy
 * (a linked worktree) and in a terminal labelled with its role; where either cannot be told,
 * the command refuses rather than guesses.
 */
export async function assertNotAgent(
  action: "accept" | "reject" | "add loops" | "start workflows",
  cwd: string,
  platform: Platform,
  o: PlanCommandOptions,
): Promise<void> {
  const verb =
    action === "accept"
      ? "accepts work"
      : action === "reject"
        ? "rejects work"
        : action === "add loops"
          ? "adds loops"
          : "starts, resumes or stops workflows";
  try {
    resolveSpacedock(cwd, platform, o.home);
  } catch (e) {
    throw new PlanError(
      `cannot tell whether this is an agent's isolated copy (${(e as Error).message}); only the owner or the supervisor ${verb}, so run it from the repository itself`,
    );
  }
  const caller = { ...o, cwd, platform };
  // Accepting is how work is finished, so its refusal names what an agent does instead.
  if (action === "accept") return refuseAgent(verb, caller);
  const agent = await agentCaller(caller);
  if (agent !== undefined)
    throw new PlanError(
      `${agent.why}, and only the owner or the supervisor ${verb}; run it from ${agent.from}`,
    );
}

/**
 * `[land] auto = true`: the accepted Task lands at once, through the spacedock's landing queue
 * (merge, done, teardown, push, the charter's after steps). The acceptance stands whatever the
 * landing does; what stopped it is said, and `fleetctl land status` keeps showing it.
 */
async function landAccepted(
  root: string,
  id: string,
  so: { platform: Platform; home?: string },
  o: PlanCommandOptions,
): Promise<void> {
  const deps = o.land === false || o.land === undefined ? {} : o.land;
  const opts = { ...so, ...deps, log: (l: string) => o.out(`landing: ${l}`) };
  // One machine lands for a spacedock (bug B36): elsewhere the acceptance stands and nothing queues.
  const away = landElsewhereAt(root, opts);
  if (away !== undefined) {
    o.out(
      `landing: ${id} is not queued here: ${away}; hand its branch to that machine to land, or land it there with fleetctl land retry`,
    );
    return;
  }
  try {
    await enqueueLanding(root, id, { ...opts, clashChecked: true });
    const r = await runLandQueue(root, opts);
    if (r.busy)
      o.out(
        `landing: queued ${id}; another landing is running in this spacedock and lands it next`,
      );
    for (const t of r.landed) o.out(`landed ${t}`);
    for (const x of r.passed)
      o.out(`landing: ${x.task} is not landed here: ${x.reason}`);
    for (const c of r.catchingUp)
      o.out(
        `landing: ${c.task} waits for its catch-up worker (${c.reason.split(/\r?\n/)[0]}); it lands when the worker reports done`,
      );
    for (const s of r.stuck)
      o.err(
        `landing: ${s.task} stopped at ${s.step}: ${s.reason}; fleetctl land status shows it, fleetctl land retry ${s.task} runs it again`,
      );
  } catch (e) {
    o.err(
      `landing: ${id} was accepted but not landed: ${(e as Error).message}; fleetctl land retry ${id} runs it again`,
    );
  }
}

type Group = "plan" | "task";

const VALUE_FLAGS: Record<string, string[]> = {
  add: [
    "level",
    "parent",
    "id",
    "title",
    "desc",
    "status",
    "ref",
    "after",
    "priority",
    "assignee",
    "skills",
    "agent",
    "kind",
    "program",
    "feature",
    "machine",
    "files",
    "exception",
  ],
  set: [
    "title",
    "desc",
    "status",
    "ref",
    "after",
    "priority",
    "assignee",
    "skills",
    "agent",
    "machine",
    "no-items",
    "files",
    "closed",
  ],
  move: ["above", "below"],
  regroup: ["file"],
  next: [],
  list: ["level", "status", "parent"],
  show: [],
  start: [],
  done: [],
  block: ["reason"],
  note: ["by", "text", "at", "input"],
  comments: [],
  authorize: [],
  activate: [],
  withdraw: [],
  split: ["file"],
  accept: ["despite-clash", "retro-override"],
  reject: [],
  assign: ["for"],
  delegate: ["agent", "class", "model"],
  prepare: ["agent", "model"],
  handoff: ["to", "note", "by", "input"],
  "lands-with": [],
  rm: [],
  import: [],
  export: [],
  health: [],
  init: ["title", "project"],
  sync: ["delay"],
  conflicts: ["clear", "acknowledge"],
  "merge-driver": [],
  swap: ["expect", "from"],
  home: [],
  fold: ["from"],
  detail: [],
  mine: ["task", "ledger", "transcripts"],
  "close-items": [],
  settle: [],
  "backfill-agents": [],
  "needs-plan": ["why"],
  tickets: ["file", "nothing"],
};
/** Options that may be given more than once. */
const LIST_FLAGS: Record<string, string[]> = {
  prepare: ["target", "read", "try"],
};
const BOOL_FLAGS: Record<string, string[]> = {
  add: ["adhoc"],
  import: ["replace"],
  health: ["json", "record"],
  move: ["top", "bottom"],
  regroup: ["json"],
  next: ["json"],
  list: ["json"],
  init: [],
  assign: ["clear"],
  "lands-with": ["clear"],
  note: ["no-send"],
  comments: ["json", "counts"],
  sync: ["json", "home"],
  conflicts: ["json", "all"],
  home: ["clear", "json", "here"],
  fold: ["json"],
  detail: ["json"],
  mine: ["json", "dry-run"],
  "close-items": ["json", "dry-run"],
  settle: ["json", "dry-run"],
  "backfill-agents": ["json", "dry-run"],
  "needs-plan": ["off"],
  authorize: ["off", "now"],
  split: ["json", "check", "no-wait"],
};

export const PLAN_USAGE = [
  "Usage: fleetctl plan import <file> [--replace]",
  "       fleetctl plan init [--title <text>] [--project <name>]",
  "       fleetctl plan export [file]",
  "       fleetctl plan add --level <epic|feature|sprint|task|item> --title <text> [--parent <id>] [--id <id>] [--desc <text>] [--status <s>] [--ref <n>] [--after <ids>] [--priority <p>] [--assignee <agent>] [--skills <names>] [--agent <template>] [--machine <sector>] [--files <list>] [--exception <crash|lost-message|owner-approval>]",
  "       fleetctl plan list|ls [--level <l>] [--status <s>] [--parent <id>] [--json]",
  "       fleetctl plan show|start|done <id>   |   fleetctl plan block <id> [--reason <text>]",
  "         (a reason the Director checks each pass: decision <id> | after <task> | login <machine> <class> | machine <name> | owner <key>, each with optional ': <words>'; with none, an open decision or a dependency not done is recorded)",
  "       fleetctl plan set <id> [--title <t>] [--desc <t>] [--status <s>] [--ref <n>] [--after <ids>] [--priority <p|none>] [--assignee <agent>] [--skills <names|none>] [--agent <template|none>] [--machine <sector|none>] [--no-items <why>] [--files <list>] [--closed <next planet|none>]",
  "         (--closed, Planets only, closes it for new Tasks and names the next Planet they go to; none opens it again; a crash, a lost message or an approval given in the owner's name still goes in, with task add --exception, by the owner or the supervisor only)",
  "         (--files is the files and folders a Task will change, with commas between, or none: the Files: line of its description; the Director starts no Task without it, and no Task starts while an unmerged one changes the same files)",
  "         (title, desc and priority on every level: epic, feature, sprint, task, item; --priority is urgent, high, normal or low, and none takes it off, so the item shows its parent's)",
  "         (--no-items says why a Task needs no work item, which a new project's build Task must have or say; '' takes it off)",
  "       fleetctl plan move <id> (--above <sibling id> | --below <sibling id> | --top | --bottom)   (its place among the items under the same parent, or among the epics; the id never changes; plan list, plan next and the Director follow it)",
  "       fleetctl plan regroup --file <json> [--json]   (new Planets, Space Stations and Ships, and many items put under another parent, in one save or none of it; every moved item keeps its id)",
  '         (the file: {"new": [{"key": "a", "level": "epic|feature|sprint", "title": "<t>", "parent": "<id or key>"}], "moves": [{"id": "<id>", "to": "<id or key>", "was": {"parent": "<id>", "status": "<s>"}, "place": {"above|below": "<id>"} or {"top|bottom": true}}]}; was is how the item stood when the file was made: one that changed since is refused, and so is a move into a closed Planet)',
  "       fleetctl plan next [--json]   (the ready Tasks in the order the Director starts them: the most urgent of the Task's own priority and its Ship's, Space Station's and Planet's, then your order; then the ready Tasks still in backlog, which it does not start)",
  "       fleetctl plan needs-plan (--why <text> | --off)   (mark a project that has accepted work as one whose build Tasks wait for an approved spec and a real breakdown, or take the mark off)",
  "       fleetctl plan rm <id>   (an item nothing else depends on; a task with a berth stays)",
  "       fleetctl task note <id> <line> [--by <agent>] [--no-send] [--at <time>] [--input <owner input id>]   (a comment on the Task's card; with --by admiral, the owner's own, it also goes to the Task's running agent through its inbox, unless --no-send; an agent, the First Mate and the Orchestrator sign as themselves, also without --by, and never as the owner; without --by and with no agent known it is refused; --input: the owner input that holds these words, which FleetView gives; --text <line> or -- before the line for words that start with dashes; --at, an ISO time, makes sending it again write it once)",
  "       fleetctl task comments (<id> | --counts) [--json]   (the card's comments, oldest first: notes, the agent's reports, dispatches, acceptances and rejections, with the receipts of the owner's; --counts: how many each Task has)",
  "       fleetctl task accept <id> <your words> [--despite-clash <why>]   (the owner or the supervisor accepts the work; never from an agent's isolated copy or terminal; refused until its retro is there and every defect in it has a fix or a follow-up, unless --retro-override <why>; refused while its branch clashes with main or a Task ahead of it in the merge line, unless a reason to go on is given, which the ledger keeps)",
  "       fleetctl task reject <id> <your words>   (the owner or the supervisor rejects the work; puts the words in the agent's inbox and returns the task to working; never from an agent's isolated copy or terminal)",
  "       fleetctl task authorize <id> [--now | --off]   (the owner's word that work may start: a Task, the Task of a work item, or every open Task in a Ship, Space Station or Planet; the Director starts it as soon as every gate allows, also with start = false; --now also puts it before everything else authorized, asks the Director for a pass at once and says for each Task whether it started or what it waits for, and passes over no limit, clash or dependency; --off takes it back while no agent has started; never from an agent's isolated copy or terminal)",
  "       fleetctl task activate <id>   (puts a Backlog Task, or every Backlog Task in a Ship, Space Station or Planet, in To do, where the Director starts it in its turn; never from an agent's isolated copy or terminal)",
  '       fleetctl task withdraw <id> "<why>"   (close a Task that is not wanted: nothing is merged, its branch stays, and its open questions are closed; never from an agent\'s isolated copy or terminal)',
  "       fleetctl task split <id> --file <json> [--no-wait] [--json]   (a Task becomes two or more right after it, in one save or none of it; it is closed as split, or stays open when its branch or isolated copy holds work; the agent at work on it keeps the one marked \"stays\", and each other one gets an agent on a copy of its conversation, at once, or with --no-wait at the Director's next look, within a minute; only the owner's: never an agent's, the First Mate's or the Orchestrator's)",
  "       fleetctl task split <id> --check [--json]   (changes nothing: whether an agent is at work on it, and what the new agents would start from)",
  '         (the file: {"was": {"title", "desc", "status", "prepared": "<its prepared time, when it is prepared>"}, "tickets": [{"title": "<t>", "desc": "<t>", "steps": [1, "<new step>"], "files": ["<file or folder>"], "targets": ["<id>"], "after_previous": true}], "not_needed": {"steps": [2], "targets": ["<id>"]}, "close_questions": true}; a number is one of its try-it steps by its place, from 1; every step and every open Target goes to one ticket or to not_needed; was is how it stood when the file was made: a Task that changed since is refused)',
  "       fleetctl task lands-with <id> (<carrier> | --clear)   (the Task's work is built in another Task's branch and lands with it: once the carrier is merged and done, this Task closes by itself, in words that name the carrier and the merge; an open question, the owner's sign-off, a block or unfinished work of its own keeps it open; a circle or a missing Task is refused; never from an agent's isolated copy or terminal)",
  "       fleetctl task assign <id> (--for <agent> | --clear)",
  "       fleetctl task delegate <id> [--agent <card>] [--class <c>] [--model <m>]   (assign, dispatch and add the system note 'Dispatched to <agent>'; a Task that is already running is refused with its agent named)",
  '       fleetctl task prepare <id> --agent <template> [--model <m>] [--target "<text>"]... [--read <path>]... --try "<step>"...   (what its agent is built from, its work items, what it reads first and the steps that show it works; for its Captain or a level above, never its own agent. The Director starts by itself only prepared Tasks. Preparing it again replaces all but the work items, which are only added to)',
  "       fleetctl task handoff <id> --to <agent> [--note <text>] [--by <agent>] [--input <owner input id>]",
  "       fleetctl task add --kind rea --program <program> --feature <feature> [--machine <machine>] [--root <project>] <title...>   (a REA task, screen name Assimilation; with no --root and no --parent it goes into the standing REA project, made on first use)",
  "       fleetctl task add --adhoc --desc <message> [--title <text>]   (the same as fleetctl ask with the message: its Intake Task, in a Space Station of its own under the Ad hoc Planet; the title is the message's first line unless given)",
  '       fleetctl plan tickets <intake task> (--file <json> | --nothing "<why>")   (what the grill of an ask leads to: the tickets as Tasks of build Ships, at most 5 Space Stations for a new goal and one for a small ask, in backlog until the owner\'s go, which is fleetctl task authorize; or why there is nothing to build. The file: {"stations":[{"title","ships":[{"title","tickets":[{"title","desc","files","try":[...],"after":[<number of an earlier ticket>],"priority","items":[...]}]}]}]})',
  "       fleetctl task add|list|show|set|start|done|block|rm ...   (the same verbs, tasks only; task add takes --parent but no --level, and without --parent puts the task in the default sprint, making the plan if there is none)",
  "       fleetctl plan health [--json] [--record]   (readiness, gate state and drift of every Planet, Space Station and Ship; --record writes the changes to the ledger)",
  "       fleetctl plan sync [--json]   (take in a pulled plan now and share this one: .fleet-plan/v2/plan.json, committed and pushed with the decisions)",
  "       fleetctl plan home [<sector> | --clear] [--here] [--json]   (the machine that holds every project's one plan; another machine's plan changes go there; setting it sets it on every connected machine unless --here)",
  "       fleetctl plan sync --home [--json]   (merge this machine's copy of the plan with the plan home's now; the first time, fold it in)",
  "       fleetctl plan fold [<file>] --from <machine> [--json]   (on the plan home: fold another machine's copy of this project's plan, or a plan file, into the one plan; joins and moves are listed in plan conflicts; running it again changes nothing)",
  "       fleetctl plan detail <id> [--json]   (what the plans page's detail view shows for a task or work item: machine, agent, inference tool, models, tools, worktree, times, tests, tokens, each with where it came from)",
  "       fleetctl plan mine [--task <id>] [--ledger <file[@machine],...>] [--transcripts <dir[@machine],...>] [--dry-run] [--json]   (fill the missing detail of work done before recording began from the ledger and the agents' chat transcripts; a recorded value is never replaced)",
  "       fleetctl plan close-items [--dry-run] [--json]   (one shot, safe to run again: every open work item under a done Task is set done; a Task set done closes its work items itself)",
  "       fleetctl plan conflicts [--json] [--all] [--clear <n,n,...|all>] [--acknowledge <n,n,...|all|joins>]   (what merging two machines' plans settled by rule, for the First Mate; --clear removes the ones dealt with; --acknowledge keeps them but hides them and leaves them out of the count, `joins` being every duplicate and renumbered one; --all lists the acknowledged too)",
  "       fleetctl plan settle [--dry-run] [--json]   (one shot, safe to run again: every Epic, Feature and Sprint is set to the status its Tasks give it; a plan write that changes a Task does the same for what is above it)",
  "       fleetctl plan backfill-agents [--dry-run] [--json]   (one shot: every open Task of every plan on this machine, or of --root's only, gets an agent template, the suggestion from its title, description and skills where it names none; prints each choice; after it, dispatch refuses a Task with no template)",
  "       fleetctl plan merge-driver <base> <ours> <theirs>   (git runs it to merge two copies of .fleet-plan/v2/plan.json, or of the copy for older builds)",
  "       fleetctl plan swap --expect <sha256|none> [--from <name>]   (another machine's sync runs it here: the plan on standard input, or in the file it sent to .fleet/ledger, is written over .fleet-plan/v2/plan.json only when that file is still the copy named, under the plan's lock; prints written or changed)",
  "       every command also takes --root <path> (default: the current folder's repository)",
];

interface Parsed {
  flags: Map<string, string | true>;
  positional: string[];
  /** Every value of each option that may be given more than once. */
  lists: Map<string, string[]>;
}

function parseArgs(verb: string, rest: string[]): Parsed {
  const many = LIST_FLAGS[verb] ?? [];
  const values = [...(VALUE_FLAGS[verb] ?? []), ...many, "root"];
  const lists = new Map<string, string[]>();
  const bools = BOOL_FLAGS[verb] ?? [];
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    // After `--` every word is text, whatever it starts with.
    if (a === "--") {
      positional.push(...rest.slice(i + 1));
      break;
    }
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.slice(2, eq === -1 ? undefined : eq);
    if (bools.includes(name)) {
      if (eq !== -1) throw new PlanError(`--${name} takes no value`);
      flags.set(name, true);
    } else if (values.includes(name)) {
      let value: string;
      if (eq !== -1) value = a.slice(eq + 1);
      else {
        const next = rest[i + 1];
        if (next === undefined) throw new PlanError(`--${name} needs a value`);
        value = next;
        i++;
      }
      if (many.includes(name)) {
        lists.set(name, [...(lists.get(name) ?? []), value]);
        continue;
      }
      if (flags.has(name)) throw new PlanError(`--${name} given twice`);
      flags.set(name, value);
    } else if (verb === "note" && /\s/.test(a)) {
      // A comment that starts with dashes: no option holds a space.
      positional.push(a);
    } else throw new PlanError(`unknown option --${name} for ${verb}`);
  }
  return { flags, positional, lists };
}

function str(p: Parsed, name: string): string | undefined {
  const v = p.flags.get(name);
  return typeof v === "string" ? v : undefined;
}

function pick<T extends string>(
  p: Parsed,
  name: string,
  list: readonly T[],
): T | undefined {
  const v = str(p, name);
  if (v === undefined) return undefined;
  if (!(list as readonly string[]).includes(v))
    throw new PlanError(
      `--${name}: expected one of ${list.map((s) => `"${s}"`).join(", ")}, got "${v}"`,
    );
  return v as T;
}

function int(p: Parsed, name: string): number | undefined {
  const v = str(p, name);
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v))
    throw new PlanError(`--${name}: expected a whole number, got "${v}"`);
  return Number(v);
}

/** `--assignee <agent>`; `none` takes the assignee off (set). The name is checked like an agent's. */
function assigneeOf(p: Parsed): string | undefined {
  const v = str(p, "assignee");
  if (v === undefined) return undefined;
  if (v === "none") return "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v))
    throw new PlanError(`--assignee: not an agent name: "${v}"`);
  return v;
}

/** `--agent <template>`: the agent template a dispatch builds the Commander from; with `set`, `none` takes it off. */
function agentOf(p: Parsed, forSet = false): string | undefined {
  const v = str(p, "agent");
  if (v === undefined) return undefined;
  if (forSet && v === "none") return "";
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(v))
    throw new PlanError(`--agent: not an agent template slug: "${v}"`);
  return v;
}

/** `--skills a,b`: comma-separated skill names; with `set`, `none` or empty clears them. */
function skillsOf(p: Parsed, forSet = false): string[] | undefined {
  const v = str(p, "skills");
  if (v === undefined) return undefined;
  try {
    return parseSkillNames(v, { allowNone: forSet });
  } catch (e) {
    if (e instanceof SkillError) throw new PlanError(`--skills: ${e.message}`);
    throw e;
  }
}

/**
 * `--machine <sector>`: the machine a task or work item is assigned to (task P10.SS1.SH1.T83); with `set`,
 * `none` takes it off.
 */
function machineOf(p: Parsed, forSet = false): string | undefined {
  const v = str(p, "machine");
  if (v === undefined) return undefined;
  if (forSet && v === "none") return "";
  if (v.trim() === "" || /[\r\n]/.test(v))
    throw new PlanError("--machine must be one non-empty line");
  return v.trim();
}

/** The kind, program, feature and machine of `task add --kind rea`; undefined for an ordinary task. */
function reaInput(
  p: Parsed,
  group: Group,
):
  | { kind: "rea"; program: string; feature: string; machine?: string }
  | undefined {
  const kind = str(p, "kind");
  const program = str(p, "program");
  const feature = str(p, "feature");
  const machine = str(p, "machine");
  if (kind === undefined) {
    if (program !== undefined || feature !== undefined)
      throw new PlanError("--program and --feature need --kind rea");
    return undefined;
  }
  if (group !== "task") throw new PlanError("--kind belongs to task add");
  if (kind !== "rea")
    throw new PlanError(`--kind: expected "rea", got "${kind}"`);
  for (const [name, v] of [
    ["program", program],
    ["feature", feature],
    ["machine", machine],
  ] as const)
    if (v !== undefined && (v.trim() === "" || /[\r\n]/.test(v)))
      throw new PlanError(`--${name} must be one non-empty line`);
  if (program === undefined)
    throw new PlanError("a REA task needs --program (the program to study)");
  if (feature === undefined)
    throw new PlanError(
      "a REA task needs --feature (the feature to understand)",
    );
  return { kind: "rea", program, feature, machine };
}

function ids(p: Parsed, name: string): string[] | undefined {
  const v = str(p, name);
  if (v === undefined) return undefined;
  return v
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

function expectPositional(p: Parsed, verb: string, n: number): void {
  if (p.positional.length !== n)
    throw new PlanError(
      n === 0
        ? `${verb} takes no arguments`
        : `${verb} needs ${n === 1 ? "one argument" : `${n} arguments`}`,
    );
}

function pad(rows: string[][]): string[] {
  const widths: number[] = [];
  for (const r of rows)
    r.forEach((c, i) => {
      widths[i] = Math.max(widths[i] ?? 0, c.length);
    });
  return rows.map((r) =>
    r
      .map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] ?? 0)))
      .join("  "),
  );
}

/** The priority an item counts with, as `plan next` has it, with the item it comes from and its own when that differs. */
function priorityLine(plan: Plan, item: PlanItem): string {
  const p = countedPriority(plan, item);
  if (p.from === item.id) return `priority: ${p.priority}`;
  if (p.from === undefined) return `priority: ${p.priority} (none set)`;
  return `priority: ${p.priority} (from ${p.from}${item.priority === undefined ? "" : `; its own is ${item.priority}`})`;
}

/**
 * The ready Tasks in the order the Director picks them (`plan next`): first those it starts, then those still in
 * backlog, which wait for someone to set them todo. `why` says what else stops a start.
 */
async function nextTasks(root: string, plan: Plan) {
  const { byPriority, readyForDirector } = await import("./director.ts");
  // As if every backlog Task were set todo: the same rules say which of them could start.
  const open: Plan = {
    ...plan,
    items: plan.items.map((i) =>
      i.level === "task" && i.status === "backlog"
        ? { ...i, status: "todo" }
        : i,
    ),
  };
  const rows = byPriority(
    readyForDirector(
      open,
      "",
      root,
      () => false,
      () => undefined,
    ),
  ).map((t) => {
    const item = findItem(plan, t.id);
    const why = startRefusal(root, plan, item, { kind: "build" });
    return {
      id: t.id,
      title: t.title,
      status: item.status,
      priority: t.priority,
      from: countedPriority(plan, item).from ?? null,
      starts:
        (item.status === "todo" || t.authorized === true) && why === undefined,
      ...(why === undefined ? {} : { why }),
      ...(t.authorized === true ? { authorized: true } : {}),
    };
  });
  // What the owner authorized goes first, a backlog Task too (task P30.SS1.SH1.T109).
  return [
    ...rows.filter((r) => r.authorized),
    ...rows.filter((r) => !r.authorized && r.status === "todo"),
    ...rows.filter((r) => !r.authorized && r.status !== "todo"),
  ];
}

function showItem(item: PlanItem, plan: Plan, children: number): string[] {
  const lines = [
    `id: ${item.id}`,
    `level: ${item.level} (${plan.labels[item.level]})`,
    `parent: ${item.parent ?? "none"}`,
    `title: ${item.title}`,
    `status: ${statusWords(item.status)}`,
    priorityLine(plan, item),
  ];
  if (item.level === "task") {
    if (item.kind !== undefined) lines.push(`kind: ${item.kind}`);
    if (item.program !== undefined) lines.push(`program: ${item.program}`);
    if (item.feature !== undefined) lines.push(`feature: ${item.feature}`);
    if (item.machine !== undefined) lines.push(`machine: ${item.machine}`);
    lines.push(`ref: ${item.ref}`);
    if (item.assignee !== undefined) lines.push(`assignee: ${item.assignee}`);
    if (item.skills && item.skills.length > 0)
      lines.push(`skills: ${item.skills.join(", ")}`);
    if (item.agent !== undefined) lines.push(`agent: ${item.agent}`);
    lines.push(
      `after: ${item.after && item.after.length > 0 ? item.after.join(", ") : "none"}`,
    );
    if (item.lands_with !== undefined)
      lines.push(`lands with: ${item.lands_with}`);
  }
  if (item.verification !== undefined) {
    lines.push(
      `verification: windows=${item.verification.windows ?? "none"}, macos=${item.verification.macos ?? "none"}`,
    );
  }
  const next = closedNext(item);
  if (next !== undefined)
    lines.push(`closed for new Tasks: they go to ${next}`);
  lines.push(`children: ${children}`);
  lines.push(`desc: ${item.desc}`);
  if (item.authorized !== undefined && isAuthorized(item))
    lines.push(
      `authorized: ${item.authorized.at}${
        item.authorized.waits !== undefined &&
        ["backlog", "todo", "blocked"].includes(item.status)
          ? ` (${waitingWords(item, Date.now())})`
          : ""
      }`,
    );
  if (item.go !== undefined && item.go.off !== true)
    lines.push(`start work: pressed ${item.go.at}; a Task added here has it`);
  if (item.withdrawn !== undefined)
    lines.push(`withdrawn: ${item.withdrawn.at}: ${item.withdrawn.why}`);
  if (item.prepared !== undefined) {
    const { at, model, read, try: steps } = item.prepared;
    lines.push(
      `prepared: ${at}${model === undefined ? "" : ` (model ${model})`}`,
    );
    for (const r of read ?? []) lines.push(`read first: ${r}`);
    for (const s of steps) lines.push(`try: ${s}`);
  }
  if (item.accepted !== undefined)
    lines.push(`accepted: ${item.accepted.at} "${item.accepted.words}"`);
  for (const n of item.notes ?? [])
    lines.push(`note: ${n.ts} ${n.by}: ${n.text}`);
  return lines;
}

/** The plan `plan init` makes for repo `name`, and `task add` when there is none yet. */
export function emptyPlan(
  name: string,
  title?: string,
  project?: string,
): Plan {
  return {
    title: title ?? `${name} plan`,
    project: project ?? name,
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [],
  };
}

/** Who writes a note or hands a task over: `--by`, else `FLEET_AGENT`, else the agent whose copy this is, else the Fleet Admiral. */
function author(p: Parsed, o: PlanCommandOptions, berth?: string): string {
  const env = ((o.env ?? process.env).FLEET_AGENT ?? "").trim();
  return str(p, "by") ?? (env !== "" ? env : (berth ?? ADMIRAL));
}

/**
 * Who writes a note. An agent (told by its isolated copy, its terminal's role or its dispatch, src/agent-guard.ts)
 * signs only as itself: as `cmd-<task>`, given or not, and any other name is refused. One with no copy and no Task (a
 * Captain) gives its name, which may not be a reserved one or another Task's agent. The First Mate and the Orchestrator
 * sign as such. A note (not a hand-over) with no `--by` and no agent known is refused: over ssh it was signed as the
 * owner (task P32.SS1.SH2.T25). The owner signs in his own terminal, and in FleetView: its window may still carry the id of the terminal
 * that started it, so it names the owner input (`--input`) that holds the words.
 */
async function noteAuthor(
  verb: string,
  p: Parsed,
  o: PlanCommandOptions,
  cwd: string,
  words: string,
  berth?: string,
): Promise<string> {
  const { commentKind, reservedName } = await import("./task-comments.ts");
  const given = str(p, "by");
  const input = str(p, "input");
  if (
    berth === undefined &&
    input !== undefined &&
    given !== undefined &&
    commentKind(given) === "owner"
  ) {
    const { inputsHere } = await import("./owner-inputs.ts");
    // Another machine's project has no folder here; the inputs are this machine's all the same.
    const root = str(p, "root") ?? cwd;
    const kept = inputsHere({ ...o, root }).find((x) => x.id === input);
    const text = kept?.text.trim() ?? "";
    if (text !== "" && words.includes(text)) return given;
  }
  const io = {
    cwd,
    platform: o.platform,
    home: o.home,
    env: o.env,
    callerRole: o.callerRole,
    callerLabels: o.callerLabels,
  };
  const agent = await agentCaller(io);
  if (agent === undefined) {
    const lead = await leadCaller(io);
    if (lead === undefined) {
      const by = author(p, o, berth);
      if (verb === "note" && given === undefined && reservedName(by))
        throw new PlanError(
          "refused: no agent is known to be writing this note, and it is never signed as the owner by default; say who writes it with --by <name>",
        );
      return by;
    }
    if (lead === "unknown") {
      if (given !== undefined && commentKind(given) === "agent") return given;
      throw new PlanError(
        "refused: herdr-core does not answer, so it cannot be told whose terminal this is, and only the owner signs as the owner; give your own name with --by <name>, or try again",
      );
    }
    if (given === undefined || given.trim().toLowerCase() === lead) return lead;
    if (reservedName(given))
      throw new PlanError(
        `refused: this runs in the ${lead === "first-mate" ? "First Mate" : "Orchestrator"}'s terminal, which signs with its own name; leave --by out or give --by ${lead}`,
      );
    return given;
  }
  const env = o.env ?? process.env;
  const task = (env.FLEET_COMMANDER_TASK ?? "").trim();
  const own = berth ?? (task !== "" ? BERTH_PREFIX + task : undefined);
  if (own !== undefined) {
    if (given === undefined || given.trim().toLowerCase() === own.toLowerCase())
      return own;
    throw new PlanError(
      `refused: ${agent.why}, and an agent signs only as itself; leave --by out or give --by ${own}`,
    );
  }
  const by = (given ?? env.FLEET_AGENT ?? "").trim();
  if (reservedName(by) || by.toLowerCase().startsWith(BERTH_PREFIX))
    throw new PlanError(
      `refused: ${agent.why}, and an agent signs only as itself; give your own name with --by <agent>, or run this in your own copy`,
    );
  return by;
}

/** The words a note or a hand-over is written with, from its command line. */
const noteWords = (verb: string, p: Parsed): string =>
  (verb === "handoff" ? str(p, "note") : str(p, "text")) ??
  p.positional[1] ??
  "";

/** `rest` without the options in `names`, each with its value; words after `--` stay as they are. */
function withoutOptions(verb: string, rest: string[], names: string[]) {
  const values = [...(VALUE_FLAGS[verb] ?? []), "root"];
  const out: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--") return [...out, ...rest.slice(i)];
    const eq = a.indexOf("=");
    const name = a.startsWith("--")
      ? a.slice(2, eq === -1 ? undefined : eq)
      : "";
    const words =
      values.includes(name) && eq === -1 ? rest.slice(i, i + 2) : [a];
    i += words.length - 1;
    if (!names.includes(name)) out.push(...words);
  }
  return out;
}

/**
 * The words of a command for another machine (`--fleet`): a note or a hand-over is signed here, where the terminal it
 * is written in is known (task P21.SS2.SH1.T2). `--input` is told here and left out. Any other command is unchanged.
 */
export async function signedNoteArgs(
  args: string[],
  o: PlanCommandOptions,
): Promise<string[]> {
  const [group, verb, ...rest] = args;
  if (
    (group !== "task" && group !== "plan") ||
    (verb !== "note" && verb !== "handoff")
  )
    return args;
  let p: Parsed;
  try {
    p = parseArgs(verb, rest);
  } catch {
    return args; // the machine it goes to says what is wrong
  }
  const cwd = o.cwd ?? process.cwd();
  const platform = o.platform ?? (process.platform as Platform);
  const { berth } = berthOf(cwd, platform, o.home);
  const by = await noteAuthor(verb, p, o, cwd, noteWords(verb, p), berth);
  // A note the owner did not sign by name stays so: it is on the card and goes to no agent.
  const named = str(p, "by") !== undefined || by !== ADMIRAL;
  return [
    group,
    verb,
    ...(named ? ["--by", by] : []),
    ...withoutOptions(verb, rest, ["by", "input"]),
  ];
}

/** The spacedock `dir` belongs to and, inside an agent's isolated copy, that copy's name (`cmd-<task>`). */
function berthOf(
  dir: string,
  platform: Platform,
  home?: string,
): { root?: string; berth?: string } {
  try {
    const r = resolveSpacedock(dir, platform, home);
    return r.berth?.startsWith(BERTH_PREFIX) === true
      ? { root: r.root, berth: r.berth }
      : {};
  } catch {
    return {};
  }
}

const isIsoTime = (s: string): boolean => {
  const t = Date.parse(s);
  return !Number.isNaN(t) && new Date(t).toISOString() === s;
};

function requireTask(item: PlanItem, group: Group): void {
  if (group === "task" && item.level !== "task")
    throw new PlanError(
      `${item.id} is ${article(item.level)} ${item.level}, not a task`,
    );
}

/** Every registered spacedock on this machine whose folder exists. */
function defaultSpacedocks(): string[] {
  return listSpacedocks()
    .filter((s) => s.exists)
    .map((s) => s.path);
}

/** The repository whose plan a command run in `start` may change; a plain worktree is only lent one. */
function writablePlanRoot(
  start: string,
  o: { platform: Platform; home: string | undefined },
): string {
  const r = findPlanRoot(start, o);
  if (r.plain !== undefined)
    throw new PlanError(
      `${r.plain} is a worktree with no plan of its own, and only reads the plan of ${r.root}; to change that plan pass --root ${r.root}, or run fleetctl commission here for a plan of its own`,
    );
  return r.root;
}

/**
 * `fleetctl plan backfill-agents` (task P23.SS1.SH1.T7): every open Task of each plan gets an agent
 * template, its own when it names one, otherwise the suggestion. Prints each choice. A real run
 * records it beside each plan it covered, and from then on dispatch refuses a Task there with no
 * template. A folder with no plan is skipped (an error only when named with --root).
 */
async function runBackfillAgents(
  roots: readonly string[],
  f: { dryRun: boolean; json: boolean; explicit: boolean },
  so: { platform: Platform; home: string | undefined },
  o: PlanCommandOptions,
): Promise<number> {
  const plans: {
    root: string;
    rows?: BackfillRow[];
    skipped?: string;
    error?: string;
  }[] = [];
  for (const root of roots) {
    try {
      const pulled = await (
        o.homePull ?? ((r) => pullFromHome(r, { env: o.env ?? process.env }))
      )(root);
      if (pulled.state === "timed-out" || pulled.state === "failed")
        o.err(`fleetctl plan: ${pulled.line}`);
      const read = readPlan(root, so);
      if (read === undefined) {
        if (f.explicit) throw new PlanError("no plan in this repository yet");
        plans.push({ root, skipped: "no plan" });
        continue;
      }
      const templates = suggestableTemplates({ repoRoot: root, ...so });
      // A dry run only reads: the plan write path shares the plan even when nothing changed.
      if (f.dryRun) {
        plans.push({ root, rows: backfillPlan(read, templates).rows });
        continue;
      }
      const rows = await updatePlan(root, so, (cur) => {
        if (cur === undefined)
          throw new PlanError("no plan in this repository yet");
        const r = backfillPlan(cur, templates);
        return { plan: r.plan, result: r.rows };
      });
      writeBackfillMarker(
        root,
        {
          at: new Date().toISOString(),
          set: rows.filter((r) => r.state === "set").length,
          kept: rows.filter((r) => r.state === "kept").length,
        },
        so,
      );
      plans.push({ root, rows });
    } catch (e) {
      plans.push({ root, error: (e as Error).message });
    }
  }
  const failed = plans.some((p) => p.error !== undefined);
  if (f.json) {
    o.out(JSON.stringify({ dryRun: f.dryRun, plans }, null, 2));
    return failed ? 1 : 0;
  }
  let set = 0;
  let kept = 0;
  for (const p of plans) {
    if (p.error !== undefined) {
      o.err(`fleetctl plan: ${p.root}: ${p.error}`);
      continue;
    }
    if (p.skipped !== undefined) {
      o.out(`${p.root}: skipped (${p.skipped})`);
      continue;
    }
    const rows = p.rows ?? [];
    o.out(`${p.root}: ${rows.length} open Task${rows.length === 1 ? "" : "s"}`);
    for (const l of pad(
      rows.map((r) => [
        `  ${r.id}`,
        r.slug ?? "none",
        r.state === "none"
          ? `(left open: a ${r.kind} Task, and no one template fits it; name one with fleetctl plan set ${r.id} --agent <slug>)`
          : r.state === "kept"
            ? "(already set)"
            : `(${f.dryRun ? "would set" : "set"}${r.words.length ? `; matched ${r.words.join(", ")}` : "; nothing matched"})`,
        r.title,
      ]),
    ))
      o.out(l);
    set += rows.filter((r) => r.state === "set").length;
    kept += rows.filter((r) => r.state === "kept").length;
  }
  o.out(
    `${f.dryRun ? "would set" : "set"} ${set} Task${set === 1 ? "" : "s"}, ${kept} already named a template${f.dryRun ? "; nothing changed (dry run)" : "; dispatch now refuses a Task with no template in these plans"}`,
  );
  return failed ? 1 : 0;
}

/** How each Task inside `id` that is not done stands. */
function standingLines(
  root: string,
  id: string,
  so: { platform: Platform; home?: string },
): string[] {
  const plan = requirePlan(root, so);
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  const inside = (i: PlanItem): boolean =>
    i.id === id ||
    (i.parent !== null &&
      byId.has(i.parent) &&
      inside(byId.get(i.parent) as PlanItem));
  return plan.items
    .filter((i) => i.level === "task" && i.status !== "done" && inside(i))
    .map((i) => {
      const stands =
        i.status === "doing"
          ? "working"
          : i.status === "review"
            ? "waits for review"
            : isAuthorized(i)
              ? waitingWords(i, Date.now())
              : "not authorized";
      return `${i.id} "${i.title}": ${stands}`;
    });
}

/**
 * Start work NOW (task P33.SS1.SH2.T2), and a split with an agent at work (T3): one Director pass on the supervisor's
 * machine at once, and one line for each of `tasks`. The press stands whatever comes of the asking: the Director looks again within a minute.
 */
async function startNow(
  root: string,
  tasks: readonly string[],
  so: { platform: Platform; home?: string },
  o: PlanCommandOptions,
  place = "first in line: ",
): Promise<{ id: string; started: boolean; line: string }[]> {
  let answer: DirectorAnswer;
  try {
    const { askDirectorNow } = await import("./director-now.ts");
    answer = await (o.directorNow ?? ((r) => askDirectorNow(r)))(root);
  } catch (e) {
    answer = { words: [], problem: (e as Error).message };
  }
  const plan = requirePlan(root, so);
  const lines = tasks.map((id) => {
    const item = findItem(plan, id);
    const said = answer.words.find((w) => w.id === id);
    const line =
      said?.state === "started"
        ? `started ${said.words}`
        : said?.state === "starting"
          ? `its start is under way ${said.words}`
          : `${place}waits for ${said?.words ?? "the Director, which has not started it yet"}`;
    const started = said !== undefined && said.state !== "waits";
    return { id, started, line: `${id} "${item.title}": ${line}` };
  });
  if (answer.problem !== undefined)
    o.err(
      `fleetctl task: no word from the Director: ${answer.problem}. The press stands, and the Director looks at its Tasks each minute`,
    );
  return lines;
}

/** Run one `plan` or `task` command; returns the exit code. */
export async function runPlanCommand(
  group: Group,
  args: string[],
  o: PlanCommandOptions,
): Promise<number> {
  const name = `fleetctl ${group}`;
  const verb =
    args[0] === "ls" ? "list" : args[0] === "remove" ? "rm" : args[0];
  // note, assign, handoff, accept and reject are about a task's owner and comments: `task` only.
  const TASK_ONLY = [
    "note",
    "comments",
    "assign",
    "delegate",
    "handoff",
    "lands-with",
    "prepare",
    "authorize",
    "activate",
    "withdraw",
    "split",
    "accept",
    "reject",
  ];
  const allowed =
    group === "plan"
      ? Object.keys(VALUE_FLAGS).filter((v) => !TASK_ONLY.includes(v))
      : Object.keys(VALUE_FLAGS).filter(
          (v) =>
            ![
              "import",
              "export",
              "move",
              "regroup",
              "next",
              "health",
              "init",
              "sync",
              "conflicts",
              "merge-driver",
              "swap",
              "home",
              "fold",
              "mine",
              "close-items",
              "settle",
              "backfill-agents",
              "tickets",
            ].includes(v),
        );
  if (verb === undefined || !allowed.includes(verb)) {
    for (const l of PLAN_USAGE) o.err(l);
    return 1;
  }
  let unreadableRoot: string | undefined;
  try {
    const p = parseArgs(verb, args.slice(1));
    if (verb === "merge-driver") {
      // git runs it in the checkout with the three copies of .fleet-plan/v2/plan.json (task P8.SS1.SH1.T90).
      expectPositional(p, verb, 3);
      const [b, ours, theirs] = p.positional as [string, string, string];
      const r = runMergeDriver(b, ours, theirs);
      // Never stdout: git merge-tree passes it on ahead of the merged tree's id (task P30.SS1.SH1.T28).
      o.err(r.line);
      return r.code;
    }
    // The plan home is a fleet setting, not a project's (tasks P10.SS1.SH1.T91 and T92): it is read and set from any
    // folder. FleetView's `screen fleet` asks for it from the app's folder, which is no repository; it got null, so
    // each machine's pages showed its own copies. Setting it also sets it on every other machine (T92) unless --here.
    if (verb === "home") {
      const sets = changesWholePlan(verb, p);
      if (sets !== undefined) await refuseWholePlan(sets, undefined, o);
      return await runPlanHomeEverywhere(
        p.positional,
        {
          clear: p.flags.get("clear") === true,
          json: p.flags.get("json") === true,
          here: p.flags.get("here") === true,
        },
        {
          out: o.out,
          err: o.err,
          env: o.env,
          ...(o.planHomeSpread === undefined
            ? {}
            : { spread: o.planHomeSpread }),
        },
      );
    }
    const platform = o.platform ?? (process.platform as Platform);
    const pathOpts = { platform, home: o.home };
    const cwd = o.cwd ?? ".";
    // Every plan on this machine, so it needs no repository folder (task P23.SS1.SH1.T7).
    if (verb === "backfill-agents") {
      expectPositional(p, verb, 0);
      const rootArg = str(p, "root");
      const roots =
        rootArg !== undefined
          ? [writablePlanRoot(rootArg, pathOpts)]
          : (o.spacedocks ?? defaultSpacedocks)();
      const names = changesWholePlan(verb, p);
      if (names !== undefined)
        await refuseWholePlan(
          names,
          rootArg === undefined ? undefined : roots[0],
          o,
        );
      return await runBackfillAgents(
        roots,
        {
          dryRun: p.flags.get("dry-run") === true,
          json: p.flags.get("json") === true,
          explicit: rootArg !== undefined,
        },
        { platform, home: o.home },
        o,
      );
    }
    // A REA task with no project (no --root, no --parent) goes into the standing REA project,
    // made on first use, wherever the command runs.
    const reaHome =
      verb === "add" &&
      str(p, "kind") === "rea" &&
      str(p, "root") === undefined &&
      str(p, "parent") === undefined;
    // In an agent's isolated copy: the repository it belongs to (task P30.SS1.SH1.T87).
    const from: PlanRoot = reaHome
      ? { root: ensureReaProject({ platform, home: o.home }) }
      : onlyReads(verb, p)
        ? findPlanRoot(str(p, "root") ?? cwd, pathOpts)
        : { root: writablePlanRoot(str(p, "root") ?? cwd, pathOpts) };
    const { root } = from;
    const lent = lentPlanLine(from);
    if (lent !== undefined) o.err(`fleetctl ${group}: ${lent}`);
    const so = { platform, home: o.home };
    unreadableRoot = normalizePath(root, pathOpts);
    // Not the plan home: read the home's plan, not a copy that may lag it (task P10.SS1.SH1.T97).
    if (!NO_HOME_PULL.includes(verb)) {
      const pulled = await (
        o.homePull ?? ((r) => pullFromHome(r, { env: o.env ?? process.env }))
      )(root);
      if (pulled.state === "timed-out" || pulled.state === "failed")
        o.err(`fleetctl ${group}: ${pulled.line}`);
    }
    await refuseBeyondOwn(verb, p, root, so, o);
    const resolve = (file: string): string =>
      isAbsolutePath(file, { ...pathOpts, home: o.home ?? "~" })
        ? normalizePath(file, pathOpts)
        : joinPath(pathOpts, normalizePath(cwd, pathOpts), file);

    switch (verb) {
      case "init": {
        expectPositional(p, verb, 0);
        if (readPlan(root, so) !== undefined) {
          o.out("already initialized");
          return 0;
        }
        const fresh = emptyPlan(
          repoName(root, platform),
          str(p, "title"),
          str(p, "project"),
        );
        await updatePlan(root, so, (cur) => ({
          plan: cur ?? fresh,
          result: null,
        }));
        o.out("initialized plan");
        return 0;
      }
      case "detail": {
        expectPositional(p, verb, 1);
        return runPlanDetail(
          root,
          p.positional[0] as string,
          p.flags.get("json") === true,
          so,
          { out: o.out },
        );
      }
      case "close-items": {
        expectPositional(p, verb, 0);
        const dry = p.flags.get("dry-run") === true;
        const closed = await updatePlan(root, so, (cur) => {
          if (cur === undefined)
            throw new PlanError("no plan in this repository yet");
          const r = closeItemsUnderDone(cur, new Date().toISOString());
          return {
            plan: r.closed.length && !dry ? r.plan : undefined,
            result: r.closed,
          };
        });
        if (p.flags.get("json") === true)
          o.out(JSON.stringify({ dryRun: dry, closed }));
        else
          o.out(
            `${dry ? "would close" : "closed"} ${closed.length} work item${closed.length === 1 ? "" : "s"} under done Tasks${closed.length ? `: ${closed.slice(0, 20).join(", ")}${closed.length > 20 ? ", …" : ""}` : ""}`,
          );
        return 0;
      }
      case "settle": {
        expectPositional(p, verb, 0);
        const dry = p.flags.get("dry-run") === true;
        const changed = await updatePlan(root, so, (cur) => {
          if (cur === undefined)
            throw new PlanError("no plan in this repository yet");
          const r = settleStatuses(cur);
          return {
            plan: r.changed.length && !dry ? r.plan : undefined,
            result: r.changed,
          };
        });
        if (p.flags.get("json") === true)
          o.out(JSON.stringify({ dryRun: dry, changed }));
        else
          o.out(
            `${dry ? "would set" : "set"} ${changed.length} Epic, Feature or Sprint status${changed.length === 1 ? "" : "es"} to what the Tasks give${changed.length ? `: ${changed.slice(0, 20).join(", ")}${changed.length > 20 ? ", …" : ""}` : ""}`,
          );
        return 0;
      }
      case "mine": {
        expectPositional(p, verb, 0);
        return await runPlanMine(
          root,
          {
            task: str(p, "task"),
            ledger: str(p, "ledger"),
            transcripts: str(p, "transcripts"),
            dryRun: p.flags.get("dry-run") === true,
            json: p.flags.get("json") === true,
          },
          so,
          { out: o.out },
        );
      }
      case "fold": {
        if (p.positional.length > 1)
          throw new PlanError(
            "Usage: fleetctl plan fold [<file>] --from <machine>",
          );
        const from = str(p, "from");
        if (from === undefined || from.trim() === "")
          throw new PlanError(
            "fold needs --from <machine> (the machine whose plan is folded in)",
          );
        // With no file, the plan is read from that machine's copy of this project (one shot, safe to run again).
        const text =
          p.positional[0] === undefined
            ? await readPlanFrom(root, from.trim(), {
                out: o.out,
                err: o.err,
                env: o.env,
              }).catch((e: Error) => {
                throw new PlanError(e.message);
              })
            : readFileSync(resolve(p.positional[0] as string), "utf8");
        const r = await foldIntoPlan(root, planFromText(text), from.trim(), {
          ...so,
          machine: thisSector(),
        });
        if (p.flags.get("json") === true)
          o.out(
            JSON.stringify({
              items: r.plan.items.length,
              joined: r.joined,
              moved: r.moved,
              kept: r.kept,
            }),
          );
        else {
          o.out(
            `folded ${from}'s plan: ${r.joined.length} items were already here, ${r.kept.length} added under their own id, ${r.moved.length} added under a new id; ${r.plan.items.length} items now`,
          );
          for (const m of r.moved) o.out(`  moved ${m.from} -> ${m.to}`);
        }
        return 0;
      }
      case "sync": {
        if (p.flags.get("home") === true) {
          expectPositional(p, verb, 0);
          const d = int(p, "delay");
          return runHomeSync(
            root,
            {
              json: p.flags.get("json") === true,
              ...(d === undefined ? {} : { delay: d }),
            },
            { out: o.out, err: o.err, env: o.env },
          );
        }
        expectPositional(p, verb, 0);
        const fixed = await finishUnmergedPlan(root);
        if (fixed !== undefined) o.out(fixed);
        const r = await syncPlan(root, so);
        const open = r.conflicts.filter((c) => c.acknowledged !== true).length;
        if (p.flags.get("json") === true)
          o.out(
            JSON.stringify({
              items: r.plan?.items.length ?? 0,
              conflicts: open,
              shared: sharingOn(root),
            }),
          );
        else
          o.out(
            r.plan === undefined
              ? "no plan here yet"
              : `${sharingOn(root) ? "shared" : "not shared"}: ${r.plan.items.length} items, ${open} conflict${open === 1 ? "" : "s"} listed`,
          );
        return 0;
      }
      case "swap": {
        // Run by another machine's sync over the link (task P30.SS1.SH1.T76); its answer is the one line on stdout.
        expectPositional(p, verb, 0);
        const expect = str(p, "expect") ?? "";
        if (!/^(none|[0-9a-f]{64})$/.test(expect))
          throw new PlanError(
            "--expect takes the sha256 of the plan to write over, or none",
          );
        // A plan larger than one command's input was sent as a file; only such a file of this ledger is read.
        const from = str(p, "from");
        if (
          from !== undefined &&
          !/^plan\.sent-[0-9a-f-]{36}\.json$/.test(from)
        )
          throw new PlanError(
            "--from takes the name of a plan another machine sent here (plan.sent-<id>.json)",
          );
        const text = Buffer.from(
          from !== undefined
            ? readFileSync(join(root, ".fleet", "ledger", from))
            : (o.readStdin ?? (() => new Uint8Array(readFileSync(0))))(),
        ).toString("utf8");
        o.out(`plan-swap: ${await swapShared(root, expect, text)}`);
        return 0;
      }
      case "conflicts": {
        expectPositional(p, verb, 0);
        const clear = str(p, "clear");
        const ack = str(p, "acknowledge");
        if (clear !== undefined && ack !== undefined)
          throw new PlanError(
            "--clear and --acknowledge are two things; give one",
          );
        const showAll = p.flags.get("all") === true;
        let list: PlanConflict[];
        if (ack !== undefined) {
          const which: number[] | "all" | "joins" =
            ack === "all" || ack === "joins"
              ? ack
              : ack.split(",").map((n) => {
                  const v = Number(n.trim());
                  if (!Number.isInteger(v) || v < 1)
                    throw new PlanError(
                      `--acknowledge takes conflict numbers (1, 2, ...), all or joins, not ${n}`,
                    );
                  return v;
                });
          const before = planConflicts(root, so).filter(
            (c) => c.acknowledged !== true,
          ).length;
          list = (
            await syncPlan(root, so, (c) => acknowledgedConflicts(c, which))
          ).conflicts;
          o.out(
            `acknowledged ${before - list.filter((c) => c.acknowledged !== true).length}`,
          );
        } else if (clear === undefined) list = planConflicts(root, so);
        else {
          const which: number[] | "all" =
            clear === "all"
              ? "all"
              : clear.split(",").map((n) => {
                  const v = Number(n.trim());
                  if (!Number.isInteger(v) || v < 1)
                    throw new PlanError(
                      `--clear takes conflict numbers (1, 2, ...) or all, not ${n}`,
                    );
                  return v;
                });
          const before = planConflicts(root, so).length;
          list = (await syncPlan(root, so, (c) => clearedConflicts(c, which)))
            .conflicts;
          o.out(`cleared ${before - list.length}`);
        }
        if (p.flags.get("json") === true) {
          o.out(
            JSON.stringify(
              showAll ? list : list.filter((c) => c.acknowledged !== true),
              null,
              1,
            ),
          );
          return 0;
        }
        if (clear !== undefined || ack !== undefined) return 0;
        // Numbers stay those of the whole list, so --clear and --acknowledge name the same record either way.
        const shown = list
          .map((c, i) => ({ c, n: i + 1 }))
          .filter((x) => showAll || x.c.acknowledged !== true);
        const hidden = list.length - shown.length;
        if (shown.length === 0)
          o.out(
            hidden > 0
              ? `no conflicts (${hidden} acknowledged; --all lists them)`
              : "no conflicts",
          );
        for (const { c, n } of shown)
          o.out(
            `${n}. [${c.kind}${c.acknowledged === true ? ", acknowledged" : ""}] ${c.line} (${c.on}, ${c.at})`,
          );
        if (shown.length > 0 && hidden > 0)
          o.out(`(${hidden} acknowledged, not listed; --all lists them)`);
        return 0;
      }
      case "import": {
        expectPositional(p, verb, 1);
        const file = resolve(p.positional[0] as string);
        let text: string;
        try {
          text = readFileSync(file, "utf8");
        } catch (e) {
          throw new PlanError(`cannot read ${file}: ${(e as Error).message}`);
        }
        const r = await importPlan(root, text, {
          ...so,
          replace: p.flags.get("replace") === true,
        });
        o.out(`imported ${r.items} items`);
        return 0;
      }
      case "export": {
        if (p.positional.length > 1)
          throw new PlanError("export takes at most one file");
        const text = serializePlan(requirePlan(root, so));
        const dest = p.positional[0];
        if (dest === undefined) o.out(text.replace(/\n$/, ""));
        else {
          const file = resolve(dest);
          writeFileSync(file, text);
          o.out(`exported to ${file}`);
        }
        return 0;
      }
      case "needs-plan": {
        expectPositional(p, verb, 0);
        const why = str(p, "why");
        const off = p.flags.get("off") === true;
        if ((why === undefined) === !off)
          throw new PlanError("needs-plan needs --why <text> or --off");
        await setNeedsPlan(root, why ?? null, so);
        o.out(`plan: ${planState(root, requirePlan(root, so)).line}`);
        return 0;
      }
      case "health": {
        expectPositional(p, verb, 0);
        requirePlan(root, so);
        if (p.flags.get("record") === true) await monitorSpacedock(root, so);
        const health = computeHealth(root, so);
        if (p.flags.get("json") === true)
          o.out(JSON.stringify(health, null, 2));
        else
          for (const l of pad(
            health.items.map((i) => [
              i.id,
              i.rank,
              i.ready ? "ready" : "not ready",
              i.title,
            ]),
          ))
            o.out(l);
        return 0;
      }
      case "list": {
        expectPositional(p, verb, 0);
        const plan = requirePlan(root, so);
        const level = group === "task" ? "task" : pick(p, "level", LEVELS);
        if (group === "task" && str(p, "level") !== undefined)
          throw new PlanError("task list takes no --level");
        const parent = str(p, "parent");
        if (parent !== undefined) findItem(plan, parent);
        const rows = listItems(plan, {
          level,
          status: pick(p, "status", STATUSES),
          parent,
        });
        if (p.flags.get("json") === true) {
          // The FleetView plan page's read: each row's number of comments too, so the page needs no program of its own
          // for the counts (task P21.SS2.SH1.T2). Only a Task has comments; the others say 0.
          const { commentCounts } = await import("./task-comments.ts");
          const counts = commentCounts(root, plan.items, so);
          const withCounts = withTokenDetail(rows, root, so).map((r) => ({
            ...r,
            comments: counts[r.id] ?? 0,
          }));
          o.out(JSON.stringify(withCounts, null, 2));
          return 0;
        }
        for (const l of pad(
          rows.map((i) => [
            i.id,
            i.level,
            statusWords(i.status),
            i.kind === "rea" ? `${i.title} [REA]` : i.title,
          ]),
        ))
          o.out(l);
        return 0;
      }
      case "move": {
        expectPositional(p, verb, 1);
        const id = p.positional[0] as string;
        const above = str(p, "above");
        const below = str(p, "below");
        const places: Place[] = [
          ...(above === undefined ? [] : [{ above }]),
          ...(below === undefined ? [] : [{ below }]),
          ...(p.flags.get("top") === true ? [{ top: true as const }] : []),
          ...(p.flags.get("bottom") === true
            ? [{ bottom: true as const }]
            : []),
        ];
        const place = places[0];
        if (place === undefined || places.length > 1)
          throw new PlanError(
            "move needs one of --above <sibling id>, --below <sibling id>, --top or --bottom",
          );
        const r = await placeItem(root, id, place, so);
        const at = r.siblings.findIndex((i) => i.id === id);
        const where = `${at + 1} of ${r.siblings.length}`;
        o.out(
          r.changed
            ? `moved ${id}: ${where}`
            : `no change: ${id} is already ${where}`,
        );
        return 0;
      }
      case "regroup": {
        expectPositional(p, verb, 0);
        // Only when the owner asks for it, as `task split`: no agent splits or regroups by itself.
        await refuseAgent("moves items to other Planets", {
          ...o,
          cwd,
          platform,
        });
        const file = str(p, "file");
        if (file === undefined)
          throw new PlanError("regroup needs --file <json>");
        let text: string;
        try {
          // "-": sent by a window on another machine (carryValueFile, src/fleets.ts).
          text =
            file === "-"
              ? Buffer.from(
                  (o.readStdin ?? (() => new Uint8Array(readFileSync(0))))(),
                ).toString("utf8")
              : readFileSync(resolve(file), "utf8");
        } catch (e) {
          throw new PlanError(`cannot read ${file}: ${(e as Error).message}`);
        }
        const { countWords, regroupPlan } = await import("./plan-regroup.ts");
        const r = await regroupPlan(root, text, { ...so, core: o.core });
        for (const w of r.warnings) o.err(`${name} ${verb}: warning: ${w}`);
        if (p.flags.get("json") === true) {
          o.out(JSON.stringify(r, null, 2));
          return 0;
        }
        for (const x of r.made) o.out(`made ${x.id} (${x.title})`);
        for (const x of r.moved) o.out(`moved ${x.id}: ${x.from} -> ${x.to}`);
        for (const id of r.placed) o.out(`moved ${id} among the same items`);
        const all = r.made.length + r.moved.length + r.placed.length;
        o.out(
          all === 0
            ? "no change: everything stands there already"
            : `saved: ${countWords(r.moved)} moved, ${countWords(r.made)} made`,
        );
        return 0;
      }
      case "next": {
        expectPositional(p, verb, 0);
        const rows = await nextTasks(root, requirePlan(root, so));
        if (p.flags.get("json") === true) {
          o.out(JSON.stringify(rows, null, 2));
          return 0;
        }
        if (rows.length === 0) o.out("no Task is ready");
        for (const l of pad(
          rows.map((r, n) => [
            `${n + 1}.`,
            r.id,
            r.priority,
            r.status,
            `${r.title}${r.from !== null && r.from !== r.id ? ` (${r.priority} from ${r.from})` : ""}${r.why === undefined ? "" : ` [waits: ${r.why}]`}`,
          ]),
        ))
          o.out(l);
        if (rows.some((r) => !r.authorized && r.status !== "todo"))
          o.out(
            "The Director starts Tasks in todo only; set a backlog Task todo with fleetctl plan set <id> --status todo.",
          );
        return 0;
      }
      case "show": {
        expectPositional(p, verb, 1);
        const plan = requirePlan(root, so);
        const item = findItem(plan, p.positional[0] as string);
        requireTask(item, group);
        for (const l of showItem(
          { ...item, status: rolledStatus(plan, item) },
          plan,
          childrenOf(plan, item.id).length,
        ))
          o.out(l);
        return 0;
      }
      case "add": {
        // `task add --adhoc`: what an older FleetView runs for an agent started without a Task (D20). It is an ask
        // like any other (D32, task P29.SS1.SH1.T1): the whole message gets an Intake Task under the Ad hoc Planet.
        const adhoc = p.flags.get("adhoc") === true;
        if (adhoc) {
          if (group !== "task")
            throw new PlanError("--adhoc is for fleetctl task add");
          if (str(p, "parent") !== undefined)
            throw new PlanError(
              "--adhoc puts the task under the Ad hoc Planet; leave out --parent",
            );
          const ask = str(p, "desc") ?? "";
          if (ask.trim() === "")
            throw new PlanError("--adhoc needs --desc: the message");
          const title =
            str(p, "title") ??
            (p.positional.length > 0 ? p.positional.join(" ") : undefined);
          const priority = pick(p, "priority", PRIORITIES);
          const assignee = assigneeOf(p);
          const { recordAsk } = await import("./ask.ts");
          const made = await recordAsk(
            root,
            {
              ask,
              place: { standing: ADHOC_TITLE },
              ...(title === undefined ? {} : { title }),
              ...(priority === undefined ? {} : { priority }),
              ...(assignee === undefined ? {} : { assignee }),
            },
            { ...so, project: repoName(root, platform), err: o.err },
          );
          o.out(`added ${made.task}`);
          return 0;
        }
        // The title is --title, or the words after the options.
        const title =
          str(p, "title") ??
          (p.positional.length > 0 ? p.positional.join(" ") : undefined);
        if (title === undefined || title.trim() === "")
          throw new PlanError("add needs --title");
        checkTitle(title);
        let level: Level | undefined;
        if (group === "task") {
          if (str(p, "level") !== undefined)
            throw new PlanError("task add takes no --level");
          level = "task";
        } else {
          level = pick(p, "level", LEVELS);
          if (level === undefined) throw new PlanError("add needs --level");
        }
        const exception = pick(p, "exception", CLOSED_EXCEPTIONS);
        if (exception !== undefined)
          await refuseAgent("puts a Task in a closed Planet with --exception", {
            ...o,
            platform,
          });
        const rea = reaInput(p, group);
        // A Task with no --agent gets the suggested template recorded (task P23.SS1.SH1.T7); the
        // First Mate confirms or changes it with plan set --agent.
        const named = agentOf(p);
        const suggestion =
          level === "task" && named === undefined
            ? suggestTemplate(suggestableTemplates({ repoRoot: root, ...so }), {
                title,
                desc: str(p, "desc"),
                skills: skillsOf(p),
              })
            : undefined;
        const desc =
          str(p, "files") === undefined
            ? str(p, "desc")
            : withFilesLine(str(p, "desc") ?? "", str(p, "files") ?? "");
        if (level === "task") {
          const why = addRefusal(desc ?? "");
          if (why !== undefined) throw new PlanError(why);
        }
        const item = await addItem(
          root,
          {
            ...rea,
            level,
            title,
            parent: str(p, "parent"),
            id: str(p, "id"),
            desc,
            tryChecked: level === "task",
            status: pick(p, "status", STATUSES),
            ref: int(p, "ref"),
            after: ids(p, "after"),
            priority: pick(p, "priority", PRIORITIES),
            assignee: assigneeOf(p),
            skills: skillsOf(p),
            agent: named ?? suggestion?.slug,
            machine: machineOf(p),
            exception,
          },
          // `task add` needs no plan or sprint made first: the plan is made if there is none,
          // and a task without --parent goes into the default sprint.
          group === "task"
            ? {
                ...so,
                strictId: true,
                newPlan: emptyPlan(repoName(root, platform)),
                defaultSprint: true,
              }
            : { ...so, strictId: true },
        );
        // The id stays the last line: FleetView reads it from there.
        if (suggestion !== undefined)
          o.out(suggestionLine(suggestion, item.id));
        o.out(`added ${item.id}`);
        return 0;
      }
      case "tickets": {
        expectPositional(p, verb, 1);
        const file = str(p, "file");
        const nothing = str(p, "nothing");
        if ((file === undefined) === (nothing === undefined))
          throw new PlanError(
            'tickets needs one of --file <json> and --nothing "<why>"',
          );
        let tickets = "";
        if (file !== undefined)
          try {
            tickets = readFileSync(resolve(file), "utf8");
          } catch (e) {
            throw new PlanError(`cannot read ${file}: ${(e as Error).message}`);
          }
        const { addAskTickets } = await import("./ask.ts");
        const lines = await addAskTickets(
          root,
          p.positional[0] as string,
          nothing === undefined ? { tickets } : { nothing },
          { ...so, project: repoName(root, platform), err: o.err },
        );
        for (const l of lines) o.out(l);
        return 0;
      }
      case "set": {
        expectPositional(p, verb, 1);
        const id = p.positional[0] as string;
        const files = str(p, "files");
        const changes: ItemChanges = {
          title: str(p, "title"),
          desc:
            files === undefined
              ? str(p, "desc")
              : withFilesLine(
                  str(p, "desc") ?? findItem(requirePlan(root, so), id).desc,
                  files,
                ),
          status: pick(p, "status", STATUSES) as Status | undefined,
          ref: int(p, "ref"),
          after: ids(p, "after"),
          priority:
            str(p, "priority") === "none"
              ? ""
              : (pick(p, "priority", PRIORITIES) as Priority | undefined),
          assignee: assigneeOf(p),
          skills: skillsOf(p, true),
          agent: agentOf(p, true),
          machine: machineOf(p, true),
          noItems: str(p, "no-items"),
          closed: str(p, "closed") === "none" ? "" : str(p, "closed"),
        };
        if (changes.title !== undefined && changes.title.trim() === "")
          throw new PlanError("--title cannot be empty");
        if (Object.values(changes).every((v) => v === undefined))
          throw new PlanError("set needs at least one option to change");
        if (group === "task")
          requireTask(findItem(requirePlan(root, so), id), group);
        const r = await setItem(root, id, changes, {
          ...so,
          byHand:
            changes.status === "blocked" &&
            (await agentCaller(o)) === undefined,
        });
        o.out(
          r.changed.length === 0
            ? `no change: ${id}`
            : `updated ${id}: ${r.changed.join(", ")}`,
        );
        return 0;
      }
      case "accept": {
        if (p.positional.length < 2)
          throw new PlanError("Usage: fleetctl task accept <id> <your words>");
        await assertNotAgent("accept", cwd, platform, o);
        const id = p.positional[0] as string;
        const words = p.positional.slice(1).join(" ");
        requireTask(findItem(requirePlan(root, so), id), "task");
        // The retro first (task P29.SS3.SH1.T2): every finished agent is looked back on before its work is taken.
        const { retroRefusal } = await import("./retro-record.ts");
        const unready = retroRefusal(requirePlan(root, so), id);
        if (unready !== undefined) {
          const why = str(p, "retro-override")?.trim();
          if (why === undefined || why === "")
            throw new PlanError(
              [
                `not accepted: ${unready.join("\n")}`,
                `or pass it with --retro-override "<why>"`,
              ].join("\n"),
            );
          const { passOverRetro } = await import("./retro.ts");
          await passOverRetro(root, id, why, unready, so);
          o.out(`warning: ${unready[0]}; accepted all the same: "${why}"`);
        }
        // Asked before the words are recorded, so a refused Task stays in review (task P30.SS1.SH1.T92).
        const clash = await mergeLineClash(root, id, {
          ...so,
          ...(o.land === false ? {} : o.land),
        });
        if (clash !== undefined)
          o.out(
            await passClash(
              root,
              id,
              "task accept",
              clash,
              str(p, "despite-clash"),
              so,
            ),
          );
        const item = await acceptItem(root, id, words, {
          ...so,
          acceptedCommit: o.acceptedCommit,
        });
        const { recordVerdict, TASK_ACCEPTED } = await import(
          "./task-comments.ts"
        );
        await recordVerdict(
          root,
          TASK_ACCEPTED,
          {
            task: id,
            words: item.accepted?.words ?? words,
            at: item.accepted?.at,
          },
          so,
        );
        o.out(
          `accepted ${id}: "${item.accepted?.words}"${o.acceptedKind === undefined ? "" : ` (${o.acceptedKind})`}`,
        );
        if (
          o.land !== false &&
          (o.land !== undefined ||
            (o.env ?? process.env).FLEETCTL_NO_AUTOLAND !== "1") &&
          autoLandOn(root, so)
        )
          await landAccepted(root, id, so, o);
        return 0;
      }
      case "reject": {
        if (p.positional.length < 2)
          throw new PlanError("Usage: fleetctl task reject <id> <your words>");
        await assertNotAgent("reject", cwd, platform, o);
        const id = p.positional[0] as string;
        const words = p.positional.slice(1).join(" ").trim();
        if (words === "")
          throw new PlanError("say in your own words what is wrong");
        const plan = requirePlan(root, so);
        requireTaskItem(plan, id);
        try {
          await sendInbox(root, id, words, so);
        } catch (e) {
          if (e instanceof InboxError) throw new PlanError(e.message);
          throw e;
        }
        await rejectItem(root, id, so);
        const { recordVerdict, TASK_REJECTED } = await import(
          "./task-comments.ts"
        );
        await recordVerdict(root, TASK_REJECTED, { task: id, words }, so);
        // A rejected Task's words are a correction: they become a proposed lesson (P15.SS3.SH1.T1).
        try {
          const { proposeFromRejection } = await import(
            "./lesson-corrections.ts"
          );
          await proposeFromRejection(root, id, words, so);
        } catch {
          // the rejection stands without the proposal
        }
        o.out(`rejected ${id}: "${words}"`);
        return 0;
      }
      case "authorize": {
        expectPositional(p, verb, 1);
        await refuseAgent("authorizes work to start", { ...o, cwd, platform });
        const id = p.positional[0] as string;
        const off = p.flags.get("off") === true;
        const first = p.flags.get("now") === true;
        if (off && first)
          throw new PlanError("authorize takes --now or --off, not both");
        const { tasks, of } = await authorizeItems(root, id, !off, {
          ...so,
          first,
        });
        const n = `${tasks.length} Task${tasks.length === 1 ? "" : "s"}`;
        // A work item stands for its Task: the answer names that Task.
        const its = of && `${of.id} "${of.title}", the Task of ${id}`;
        if (its && tasks.length > 0)
          o.out(off ? `taken back for ${its}` : `authorized ${its}, to start`);
        else if (tasks.length === 0)
          o.out(
            `no change: ${its ?? id} is ${off ? "not" : "already"} authorized`,
          );
        else if (off) o.out(`taken back for ${n}: ${tasks.join(", ")}`);
        else o.out(`authorized ${n} to start: ${tasks.join(", ")}`);
        // A second press changes nothing: it says what each Task waits for (task P30.SS2.SH1.T18).
        if (!off && tasks.length === 0)
          for (const line of standingLines(root, of?.id ?? id, so)) o.out(line);
        if (first && tasks.length > 0)
          for (const s of await startNow(root, tasks, so, o)) o.out(s.line);
        return 0;
      }
      case "activate": {
        expectPositional(p, verb, 1);
        await refuseAgent("puts work in To do", { ...o, cwd, platform });
        const id = p.positional[0] as string;
        const tasks = await activateItems(root, id, so);
        const top = findItem(requirePlan(root, so), id);
        o.out(
          tasks.length > 0
            ? `${tasks.length} Task${tasks.length === 1 ? "" : "s"} went to To do: ${tasks.join(", ")}`
            : top.level === "task"
              ? `no change: ${id} is already in To do`
              : `no change: ${id} has no Task in Backlog`,
        );
        return 0;
      }
      case "withdraw": {
        expectPositional(p, verb, 2);
        await refuseAgent("withdraws a Task", { ...o, cwd, platform });
        const [id, why] = p.positional as [string, string];
        const before = requireTaskItem(requirePlan(root, so), id);
        if (before.withdrawn !== undefined) {
          o.out(`no change: ${id} is already withdrawn`);
          return 0;
        }
        // Refused before any question is closed.
        if (why.trim() === "")
          throw new PlanError("withdraw needs the reason, in plain words");
        if (before.status === "done" || before.hold !== undefined)
          await withdrawTask(root, id, why, so);
        const questions = openHoldsFor(requirePlan(root, so), id);
        for (const q of questions)
          await closeNotNeeded(
            root,
            q.id,
            `${id} is withdrawn: ${why.trim()}`,
            so,
          );
        const { followers } = await withdrawTask(root, id, why, so);
        o.out(`withdrawn ${id}: nothing is merged, and its branch stays`);
        if (questions.length > 0)
          o.out(
            `closed its questions: ${questions.map((q) => q.id).join(", ")}`,
          );
        if (followers.length > 0)
          o.out(
            `these came after it and no longer wait for it: ${followers.join(", ")}`,
          );
        if (before.status === "doing" || before.status === "review")
          o.out(
            `its agent may still run: fleetctl teardown ${id} ends it and keeps the branch`,
          );
        return 0;
      }
      case "split": {
        expectPositional(p, verb, 1);
        const io = { ...o, cwd, platform };
        await refuseAgent("splits a Task", io);
        // Never on a supervisor's own account either (the owner, 31 Dec 2026: "but only if i ask it to split").
        const lead = await leadCaller(io);
        if (lead !== undefined && lead !== "unknown")
          throw new PlanError(
            `refused: this runs in the terminal of the ${lead}, and only the owner splits a Task: with Split in its menu, or with this command in a terminal of their own`,
          );
        const splitOpts = { ...so, core: o.core, ...o.split };
        if (p.flags.get("check") === true) {
          const { checkSplit } = await import("./task-split.ts");
          const c = await checkSplit(
            root,
            p.positional[0] as string,
            splitOpts,
          );
          if (p.flags.get("json") === true) o.out(JSON.stringify(c, null, 2));
          else if (c.agent === null) o.out(`no agent is working on ${c.id}`);
          else
            for (const l of [
              `an agent is working on ${c.id} (${c.agent.address}): it keeps one of the tickets, and each other one gets an agent`,
              ...c.agent.says,
            ])
              o.out(l);
          return 0;
        }
        const file = str(p, "file");
        if (file === undefined)
          throw new PlanError("split needs --file <json>");
        let text: string;
        try {
          // "-": sent by a window on another machine (carryValueFile, src/fleets.ts).
          text =
            file === "-"
              ? Buffer.from(
                  (o.readStdin ?? (() => new Uint8Array(readFileSync(0))))(),
                ).toString("utf8")
              : readFileSync(resolve(file), "utf8");
        } catch (e) {
          throw new PlanError(`cannot read ${file}: ${(e as Error).message}`);
        }
        const { splitLines, splitTask } = await import("./task-split.ts");
        const id = p.positional[0] as string;
        const r = await splitTask(root, id, text, splitOpts);
        for (const w of r.warnings) o.err(`${name} ${verb}: warning: ${w}`);
        const json = p.flags.get("json") === true;
        if (!json) for (const l of splitLines(r)) o.out(l);
        // --no-wait: the dialog's, which closes at the save. The pieces are authorized, so the Director starts them at its next look.
        const starts =
          r.agent === undefined || p.flags.get("no-wait") === true
            ? []
            : await startNow(
                root,
                r.made.map((m) => m.id),
                so,
                o,
                "",
              );
        if (json) o.out(JSON.stringify({ ...r, starts }, null, 2));
        else for (const s of starts) o.out(s.line);
        return 0;
      }
      case "note": {
        const words = str(p, "text");
        expectPositional(p, verb, words === undefined ? 2 : 1);
        const id = p.positional[0] as string;
        const at = str(p, "at");
        if (at !== undefined && !isIsoTime(at))
          throw new PlanError(
            `--at: expected a time like 2026-12-25T10:00:00.000Z, got "${at}"`,
          );
        const { berth } = berthOf(cwd, platform, o.home);
        const line = noteWords(verb, p);
        const { item, note } = await noteItem(
          root,
          id,
          line,
          // A proof window's words are never recorded as the owner's.
          ownerSpeaker(
            await noteAuthor(verb, p, o, cwd, line, berth),
            root,
            o.env,
          ),
          at === undefined ? so : { ...so, once: at },
        );
        const { recordSigned } = await import("./task-comments.ts");
        await recordSigned(root, id, note, so);
        // The owner's own comment, which names him, reaches the Task's agent. A note with no --by (an agent's) only
        // stands on the card.
        let sent: string | undefined;
        if (str(p, "by") !== undefined && p.flags.get("no-send") !== true) {
          const { deliverComment } = await import("./task-comments.ts");
          sent = await deliverComment(root, item, note, {
            ...so,
            ...(o.core === undefined ? {} : { core: o.core }),
          });
        }
        o.out("ok");
        if (sent !== undefined) o.out(sent);
        return 0;
      }
      case "comments": {
        if (p.flags.get("counts") === true) {
          expectPositional(p, verb, 0);
          const { commentCounts } = await import("./task-comments.ts");
          const n = commentCounts(root, requirePlan(root, so).items, so);
          if (p.flags.get("json") === true) o.out(JSON.stringify(n));
          else for (const [id, c] of Object.entries(n)) o.out(`${id}  ${c}`);
          return 0;
        }
        expectPositional(p, verb, 1);
        const item = findItem(requirePlan(root, so), p.positional[0] as string);
        requireTask(item, group);
        const { commentLine, markStuck, taskComments } = await import(
          "./task-comments.ts"
        );
        const list = await markStuck(root, item, taskComments(root, item, so), {
          ...so,
          ...(o.core === undefined ? {} : { core: o.core }),
        });
        if (p.flags.get("json") === true) o.out(JSON.stringify(list, null, 1));
        else if (list.length === 0) o.out("no comments");
        else for (const c of list) o.out(commentLine(c));
        return 0;
      }
      case "assign": {
        expectPositional(p, verb, 1);
        const agent = str(p, "for");
        const clear = p.flags.get("clear") === true;
        if ((agent === undefined) === !clear)
          throw new PlanError("assign needs --for <agent> or --clear");
        await assignItem(root, p.positional[0] as string, agent ?? null, so);
        o.out("ok");
        return 0;
      }
      case "lands-with": {
        const clear = p.flags.get("clear") === true;
        expectPositional(p, verb, clear ? 1 : 2);
        // A Task tied to one that is done closes: that is an accept, and no agent's.
        await refuseAgent("says which Task carries another", {
          ...o,
          cwd,
          platform,
        });
        const [id, carrier] = p.positional as [string, string | undefined];
        const r = await setLandsWith(root, id, carrier ?? null, so);
        o.out(
          clear
            ? r.changed
              ? `${id} lands with no other Task now`
              : `no change: ${id} lands with no other Task`
            : r.changed
              ? `${id} lands with ${carrier}: it closes by itself once ${carrier} is merged and done`
              : `no change: ${id} lands with ${carrier} already`,
        );
        return 0;
      }
      case "delegate": {
        expectPositional(p, verb, 1);
        const id = p.positional[0] as string;
        const item = findItem(requirePlan(root, so), id);
        requireTask(item, group);
        const card = str(p, "agent");
        const cls = str(p, "class");
        const model = str(p, "model");
        // The name the card shows: the template's slug, else the Ship Class.
        const who = card ?? cls;
        if (who === undefined)
          throw new PlanError("delegate needs --agent <card> or --class <c>");
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(who))
          throw new PlanError(`not an agent name: "${who}"`);
        const dargs = [id, "--root", root];
        if (card !== undefined) dargs.push("--agent", card);
        if (cls !== undefined) dargs.push("--class", cls);
        if (model !== undefined) dargs.push("--model", model);
        const run =
          o.dispatch ??
          (async (a: string[]) => {
            const { runDispatchCommand } = await import("./dispatch-cli.ts");
            const err: string[] = [];
            const code = await runDispatchCommand(a, {
              out: () => {},
              err: (l) => err.push(l),
              ...(o.home === undefined ? {} : { home: o.home }),
            });
            return { code, err };
          });
        const { code, err: errs } = await run(dargs);
        if (code !== 0) {
          const text = errs.join("; ");
          if (text.includes("already_dispatched"))
            throw new PlanError(
              `${id} is already running${item.assignee !== undefined ? ` with ${item.assignee}` : ""}: ${text.replace(/^fleetctl dispatch: already_dispatched: /, "")}`,
            );
          throw new PlanError(text.replace(/^fleetctl dispatch: /, ""));
        }
        await assignItem(root, id, who, so);
        await noteItem(root, id, `Dispatched to ${who}`, "system", so);
        o.out(`delegated ${id} to ${who}`);
        return 0;
      }
      case "prepare": {
        expectPositional(p, verb, 1);
        const id = p.positional[0] as string;
        const slug = agentOf(p);
        if (slug === undefined)
          throw new PlanError("prepare needs --agent <template>");
        const { startsAsScout } = await import("./dispatch-template.ts");
        const fits = suggestableTemplates({ repoRoot: root, ...so });
        const template = fits.find((t) => t.slug === slug);
        if (template === undefined)
          throw new PlanError(
            `no agent template "${slug}" that a Task can start with; use one of ${fits.map((t) => t.slug).join(", ")}`,
          );
        const model = str(p, "model");
        if (
          model !== undefined &&
          CLASS_MODELS[template.class]?.test(model) !== true
        )
          throw new PlanError(
            `${template.class}, which ${slug} runs on, has no model "${model}"`,
          );
        // Held to the rule of `task add` before anything is written; prepareTask says what else is wrong.
        const steps = [
          ...new Set((p.lists.get("try") ?? []).map((s) => s.trim())),
        ].filter((s) => s !== "");
        const refused = addRefusal({ desc: "", prepared: { try: steps } }, id);
        if (refused !== undefined) throw new PlanError(refused);
        const { item, added } = await prepareTask(
          root,
          id,
          {
            tryChecked: true,
            agent: slug,
            ...(model === undefined ? {} : { model }),
            targets: p.lists.get("target") ?? [],
            read: p.lists.get("read") ?? [],
            try: p.lists.get("try") ?? [],
          },
          so,
        );
        o.out(
          `prepared ${id} for ${slug}${added.length === 0 ? "" : `, with ${added.join(", ")}`}`,
        );
        // Without it the Director still leaves the Task (task P30.SS1.SH1.T92).
        if (taskFiles(item.desc) === undefined && !startsAsScout(root, item))
          o.out(
            `it still has no file list, which the Director needs: fleetctl plan set ${id} --files "<file or folder>, ..."`,
          );
        return 0;
      }
      case "handoff": {
        expectPositional(p, verb, 1);
        const id = p.positional[0] as string;
        const to = str(p, "to");
        if (to === undefined) throw new PlanError("handoff needs --to <agent>");
        const by = await noteAuthor(
          verb,
          p,
          o,
          cwd,
          noteWords(verb, p),
          berthOf(cwd, platform, o.home).berth,
        );
        const r = await assignItem(root, id, to, so);
        const words = str(p, "note");
        const text =
          `Task ${id} (${r.item.title}) is handed over to you` +
          (r.from !== null && r.from !== to ? ` from ${r.from}` : "") +
          (words !== undefined && words.trim() !== "" ? `: ${words}` : ".");
        // The steering message to the new owner, and the same line kept on the task.
        try {
          await say(root, by, to, text.replace(/[\r\n]+/g, " "), {
            ...so,
            task: id,
          });
        } catch (e) {
          if (e instanceof MailboxError)
            throw new PlanError(
              `${id} is assigned to ${to}, but the message was not sent: ${e.message}`,
            );
          throw e;
        }
        const { note } = await noteItem(
          root,
          id,
          `Handed over to ${to}${words !== undefined && words.trim() !== "" ? `: ${words}` : ""}`,
          by,
          so,
        );
        const { recordSigned } = await import("./task-comments.ts");
        await recordSigned(root, id, note, so);
        o.out(`handed over ${id} to ${to}`);
        return 0;
      }
      case "rm": {
        expectPositional(p, verb, 1);
        const id = p.positional[0] as string;
        const item = findItem(requirePlan(root, so), id);
        requireTask(item, group);
        // A berth is the task's work in progress; the task stays while it has one.
        if (item.level === "task") {
          let berths: ReturnType<typeof listBerths> = [];
          try {
            berths = listBerths(root, pathOpts);
          } catch (e) {
            if (!(e instanceof BerthError)) throw e;
          }
          const berth = berths.find(
            (b) => b.task.toLowerCase() === id.toLowerCase(),
          );
          if (berth !== undefined)
            throw new PlanError(
              `${id} has a berth (${berth.path}); land or tear it down first (fleetctl teardown ${id})`,
            );
        }
        await removeItem(root, id, so);
        o.out(`removed ${id}`);
        return 0;
      }
      default: {
        expectPositional(p, verb, 1);
        const id = p.positional[0] as string;
        if (group === "task")
          requireTask(findItem(requirePlan(root, so), id), group);
        const r = await moveItem(root, id, verb as StatusVerb, {
          ...so,
          reason: verb === "block" ? str(p, "reason") : undefined,
          byHand: verb === "block" && (await agentCaller(o)) === undefined,
        });
        o.out(
          r.changed
            ? `${id}: ${r.from} -> ${r.item.status}`
            : `no change: ${id} is already ${r.item.status}`,
        );
        // P8.SS1.SH1.T52: a blocked task is a decision for the Fleet Admiral; its options are asked for now,
        // in the background, so the Decisions page has them (or the fixed fallback) when it is opened.
        if (verb === "block" && r.changed && r.item.level === "task") {
          const { suggestInBackground } = await import("./hold.ts");
          suggestInBackground(root, id);
        }
        return 0;
      }
    }
  } catch (e) {
    if (e instanceof LedgerError) {
      o.err(`${name} ${verb}: ${e.message}`);
      return 1;
    }
    if (e instanceof MailboxError || e instanceof ClashError) {
      o.err(`${name} ${verb}: ${e.message}`);
      return 1;
    }
    if (e instanceof PlanError) {
      o.err(`${name} ${verb}: ${e.message}`);
      for (const problem of e.problems) o.err(`${name} ${verb}: ${problem}`);
      return 1;
    }
    throw e;
  } finally {
    // A copy of the plan that could not be read and was left alone (task P30.SS1.SH1.T73): said here and to the
    // First Mate, once.
    if (unreadableRoot !== undefined)
      for (const line of await tellFirstMateOfUnreadable(unreadableRoot))
        o.err(`${name}: ${line}`);
  }
}
