// Step 5, part 3, of `fleetctl project deregister` (spec part 4.7, the owner's answer to Q8): into git,
// or not. Called by src/project-archive.ts once the archive is written. A repository GitHub calls
// private: the archive is committed on main and pushed. Else (public, no answer, no GitHub origin) it
// stays out of git, is copied to the other machines that hold the project, and one question goes to the
// Decisions page. The run goes on; `settleArchiveAnswer` does what the owner's answer says.
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { defaultBase } from "./berth.ts";
import { hasOrigin, pushBranches } from "./berth-push.ts";
import {
  listSpacedocks,
  registryKey,
  type SpacedockRecord,
} from "./fleet-home.ts";
import { onThisMachine, sectorSide } from "./fleet-sync.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import { runGitFree, runGitHidden } from "./git-run.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { holdTask } from "./hold.ts";
import { appendEvent } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { emptyPlan } from "./plan-command.ts";
import {
  findItem,
  nextId,
  type Plan,
  type PlanItem,
  readPlan,
  stampStatus,
  standingShip,
  updatePlan,
} from "./plan-store.ts";
import { fromPortable } from "./portable-path.ts";
import { type OtherSide, shareArchive } from "./private-share.ts";
import { readProjectMarks } from "./project-marks.ts";
import { goOn, type ProjectRun, save } from "./project-runs.ts";
import {
  ARCHIVE_DIR,
  allowArchivePush,
  githubSlug,
  keepOutOfGit,
  repoVisibility,
  type Visibility,
} from "./repo-visibility.ts";
import { execOnSector, listSectors } from "./sector.ts";

/** The start of the `source` of this module's decisions. */
export const ARCHIVE_QUESTION = "archive-publish:";
const KEEP = "Keep it out of git";
const PUSH = "Commit and push it";
const TASK_TITLE = "Archive of chats";
/** The step of the de-register run that publishes; a go-on runs it again while a push is owed. */
const STEP = "Archiving the chats";
const HERE_ONLY = "this approval is kept on this machine only";

export interface OtherMachine {
  name: string;
  side: OtherSide;
}

export interface PublishDeps {
  /**
   * Hands `use` the other machines that hold the project and returns `name (why)` for each that could
   * not be asked. The fleet's own link by default.
   */
  others?: (
    project: string,
    root: string,
    use: (machines: OtherMachine[]) => Promise<void>,
  ) => Promise<string[] | undefined | void>;
}

const why = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).split(/\r?\n/)[0] ?? "";

/** The other machines over herdr-core; `use` runs while the link is open. */
async function overTheLink(
  project: string,
  root: string,
  use: (machines: OtherMachine[]) => Promise<void>,
): Promise<string[]> {
  const missed: string[] = [];
  let session: Awaited<ReturnType<typeof connectHc>>;
  try {
    session = await connectHc({ timeoutMs: 5000 });
  } catch (e) {
    return [`the other machines (${why(e)})`];
  }
  try {
    const client = createHcClient(session);
    await client.hello();
    const found: OtherMachine[] = [];
    for (const m of (await listSectors(client)).machines) {
      if (m.temporary === true || onThisMachine(m.target)) continue;
      if (m.state !== "connected") {
        missed.push(`${m.name} (${m.state})`);
        continue;
      }
      try {
        const program = await fleetctlOn(
          client,
          m.name,
          remoteProgram(process.env),
        );
        const ask = async (...args: string[]) => {
          const r = await execOnSector(client, [program, ...args, "--json"], {
            on: m.name,
            timeout: 120,
          });
          if (r.code !== 0)
            throw new Error(`fleetctl ${args.join(" ")} did not answer`);
          return JSON.parse(Buffer.from(r.stdout).toString("utf8"));
        };
        const list = (await ask("spacedock", "ls")) as SpacedockRecord[];
        const there = list.find(
          (s) =>
            s.exists &&
            s.name === project &&
            s.path.split(/[\\/]/).filter(Boolean).pop() === basename(root),
        );
        if (there === undefined) continue;
        found.push({
          name: m.name,
          side: sectorSide(client, {
            name: m.name,
            target: m.target,
            os: ((await ask("sector", "here")) as { os: string }).os,
            path: there.path,
          }),
        });
      } catch (e) {
        missed.push(`${m.name} (${why(e)})`);
      }
    }
    await use(found);
  } catch (e) {
    missed.push(`the other machines (${why(e)})`);
  } finally {
    session.close();
  }
  return missed;
}

/** Commit the dated folder on main and push it. Safe to run twice. */
async function commitAndPush(root: string, date: string): Promise<string> {
  if (runGitHidden(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).code)
    return `not committed: this repository has no commit yet; the archive stays in ${ARCHIVE_DIR}/${date}, out of git`;
  const main = defaultBase(root).replace(/^origin\//, "");
  const head = runGitHidden(root, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "HEAD",
  ]);
  if (head.out !== main)
    throw new Error(
      `${root} does not have ${main} checked out; the archive was not committed`,
    );
  const folder = `${ARCHIVE_DIR}/${date}`;
  const git = async (...args: string[]) => {
    const r = await runGitFree(root, args, 120_000);
    if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.err.trim()}`);
    return r.out;
  };
  // The folder's own ignore file keeps it out until here.
  await git("add", "--force", "--", folder);
  if ((await git("status", "--porcelain", "--", folder)) !== "")
    await git(
      "commit",
      "--quiet",
      "-m",
      `Archive of chats, ${date}`,
      "--",
      folder,
    );
  if (!(await hasOrigin(root)))
    return `committed on ${main}; there is no origin to push to`;
  const pushed = await pushBranches(root, [main]);
  if ("error" in pushed)
    throw new Error(`the archive was not pushed: ${pushed.error}`);
  return `committed on ${main} and pushed`;
}

/** The team chat and each agent's conversation. */
function chatsIn(archive: string): number {
  const sessions = join(archive, "sessions");
  const conversations = existsSync(sessions)
    ? (readdirSync(sessions, { recursive: true }) as string[]).filter((f) =>
        f.endsWith(".jsonl"),
      ).length
    : 0;
  return 1 + conversations;
}

/** The question, in the words of spec 4.7. */
function question(
  root: string,
  project: string,
  v: Visibility,
  chats: number,
): string {
  const url = runGitHidden(root, ["remote", "get-url", "origin"]);
  const slug = url.code === 0 ? githubSlug(url.out) : undefined;
  const name = slug ?? "(it has no GitHub origin)";
  const state = v === "public" ? "is PUBLIC" : "could not be confirmed private";
  return `De-registering ${project}. Its repository ${name} ${state}. The archive holds ${chats} chat${chats === 1 ? "" : "s"} and the retrospective. Secret-shaped text is replaced, but private words that are not secrets stay: names, plans, prices, what you said to your agents. If it is pushed, anyone can read them, and a push to a public repository cannot be taken back. 1. ${KEEP} (recommended): it stays in the project's folder on your machines. 2. ${PUSH}: the chats become public.`;
}

/** The unfinished Mission the question hangs on, made when there is none. */
function originMission(root: string): Promise<string> {
  return updatePlan(root, {}, (stored) => {
    const current: Plan = stored ?? emptyPlan(basename(root));
    const had = current.items.find(
      (i) =>
        i.level === "task" && i.title === TASK_TITLE && i.status !== "done",
    );
    if (had !== undefined) return { plan: undefined, result: had.id };
    const now = new Date().toISOString();
    const made: PlanItem[] = [];
    const ship = standingShip(
      current,
      made,
      now,
      "Owner decisions",
      "Questions only the owner answers.",
    );
    const items = [...current.items, ...made];
    const task: PlanItem = {
      id: nextId({ ...current, items }, "task", ship),
      level: "task",
      parent: ship,
      title: TASK_TITLE,
      status: "blocked",
      blocked_reason: "Waits on the owner's decision.",
      desc: "Whether the archive of a de-registered project's chats goes into git.",
      created: now,
      ref: Math.max(0, ...items.map((i) => i.ref ?? 0)) + 1,
      after: [],
      priority: "normal",
    };
    return {
      plan: { ...current, items: [...items, task] },
      result: task.id,
    };
  });
}

const findHold = (root: string, id: string): PlanItem["hold"] => {
  const plan = readPlan(root);
  return plan === undefined ? undefined : findItem(plan, id).hold;
};

/** Holds the question once per run; returns the decision's id. */
async function ask(
  root: string,
  run: ProjectRun,
  date: string,
  v: Visibility,
): Promise<string> {
  const source = `${ARCHIVE_QUESTION}${date}:${run.id}`;
  const asked = (p: Plan | undefined) =>
    p?.items.find((i) => i.hold?.source === source);
  const had = asked(readPlan(root));
  if (had !== undefined) return had.id;
  const held = await holdTask(root, {
    origin: await originMission(root),
    prompt: question(
      root,
      run.project,
      v,
      chatsIn(join(root, ARCHIVE_DIR, date)),
    ),
    options: [
      {
        text: KEEP,
        recommended: true,
        reason: "It stays in the project's folder on your machines.",
      },
      { text: PUSH, recommended: false, reason: "The chats become public." },
    ],
    reasons:
      "Keeping it out of git can be changed later; a public push cannot be taken back.",
    levels: { category: "outside" },
    source,
    reuse: asked,
  });
  return held.id;
}

/** Only the owner's own "push" counts; no other level's does. */
const ownerSaidPush = (hold: PlanItem["hold"]): boolean =>
  hold?.answer?.option === PUSH && hold.answer.by === "fleet-admiral";

/** On the run: the later steps hold no push back, and a go-on tries an owed one again. */
function noteOnRun(run: ProjectRun, owed: string | undefined): void {
  run.input.publicPush = true;
  if (owed === undefined) return;
  const steps = Array.isArray(run.input.retrySteps)
    ? run.input.retrySteps.map(String)
    : [];
  run.input.retrySteps = [...new Set([...steps, STEP])];
}

/** Commit and push what the owner allowed; a failure is told as owed, never thrown. */
async function pushAllowed(
  root: string,
  date: string,
): Promise<{ line: string; owed?: string }> {
  allowArchivePush(root, date);
  let line: string;
  try {
    line = await commitAndPush(root, date);
    if (line.startsWith("committed")) return { line: `${line}; ${HERE_ONLY}` };
  } catch (e) {
    line = why(e);
  }
  return {
    line: `the owner answered push; the push is still owed: ${line}; ${HERE_ONLY}`,
    owed: line,
  };
}

/**
 * Write the owner's answer on the recorded run, without running a step of it. A run that is going
 * holds its own copy of the record and would write over this: false then, as when it is not here.
 */
async function noteOnRecord(
  id: string,
  line: string,
  owed: string | undefined,
): Promise<boolean> {
  const noted = new Error("noted");
  try {
    await goOn(id, (run) => {
      noteOnRun(run, owed);
      const step = run.steps.find((s) => s.name === STEP);
      if (owed !== undefined && step !== undefined)
        step.result = `${step.result ?? ""}; ${line}`;
      save(run);
      // Thrown so that the run is let go before any step: answering never goes on with it.
      throw noted;
    });
  } catch (e) {
    return e === noted;
  }
  return false;
}

/** Into git, or not, for the archive the run has just written. Returns the words for the step's line. */
export async function publishArchive(
  run: ProjectRun,
  deps: PublishDeps = {},
): Promise<string> {
  const root = run.projectPath;
  if (root === null) throw new Error(`${run.project} has no folder`);
  const date = run.createdAt.slice(0, 10);
  // Asked of GitHub at this moment, never a kept answer.
  const v = repoVisibility(root, { fresh: true });
  if (v === "private") return commitAndPush(root, date);

  // The question is written into the plan, which must not show in git either.
  keepOutOfGit(root, { untrack: false });
  const copied: string[] = [];
  const missed = await (deps.others ?? overTheLink)(
    run.project,
    root,
    async (machines) => {
      for (const m of machines) {
        await shareArchive(root, `${ARCHIVE_DIR}/${date}`, m.side);
        copied.push(m.name);
      }
    },
  );
  const id = await ask(root, run, date, v);
  if (ownerSaidPush(findHold(root, id))) {
    const pushed = await pushAllowed(root, date);
    noteOnRun(run, pushed.owed);
    return pushed.line;
  }
  const parts = [`kept out of git; asked on the Decisions page (${id})`];
  if (copied.length > 0) parts.push(`copied to ${copied.join(", ")}`);
  if (missed && missed.length > 0)
    parts.push(`not copied to ${missed.join(", ")}`);
  return parts.join("; ");
}

/**
 * Do what an answered archive question says. Undefined when `id` is no such question or is not answered.
 * Only the owner's own "push" commits and pushes.
 */
export async function settleArchiveAnswer(
  root: string,
  id: string,
): Promise<string | undefined> {
  const hold = findHold(root, id);
  if (!hold?.source?.startsWith(ARCHIVE_QUESTION) || hold.answer === undefined)
    return undefined;
  const [date = "", runId = ""] = hold.source
    .slice(ARCHIVE_QUESTION.length)
    .split(":");
  const push = ownerSaidPush(hold);
  let line = "The archive of chats stays out of git.";
  if (push) {
    const pushed = await pushAllowed(root, date);
    line = `The archive of chats of ${date}: ${pushed.line}.`;
    const noted = await noteOnRecord(runId, pushed.line, pushed.owed);
    if (pushed.owed !== undefined)
      line += noted
        ? ` It is tried again when the run goes on: fleetctl project go-on ${runId}`
        : ` The run could not note it; push by hand: git push origin ${defaultBase(root).replace(/^origin\//, "")}`;
    else if (!noted) line += " The run could not note the answer.";
  }
  // Only the owner accepts a Mission as done: this one goes back to the backlog, where nothing starts it.
  await updatePlan(root, {}, (current) => ({
    plan: current && {
      ...current,
      items: current.items.map((i) =>
        i.id === hold.origin && i.status !== "done"
          ? stampStatus(i, "backlog", new Date().toISOString())
          : i,
      ),
    },
    result: undefined,
  }));
  if (push)
    await appendEvent(root, {
      kind: "message.say",
      data: { from: "first-mate", text: line },
    });
  return line;
}

/**
 * The folders of de-registered projects: they are on no list, and their archive question must still be
 * found (`bearings` lists only that question for them).
 */
export function deregisteredFolders(
  fleetHome: string,
): { name: string; path: string }[] {
  const platform = process.platform as Platform;
  const key = (path: string) => registryKey(path, { platform });
  const listed = new Set(listSpacedocks({ fleetHome }).map((s) => key(s.path)));
  return readProjectMarks(fleetHome)
    .filter((m) => m.removed && m.deregistered === true)
    .map((m) => ({ name: m.name, path: fromPortable(m.path, { fleetHome }) }))
    .filter((d) => existsSync(d.path) && !listed.has(key(d.path)));
}
