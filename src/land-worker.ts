// What a landing's catch-up worker is doing, and what its branch still lacks (task P30.SS1.SH1.T46).
// On 25 Dec 2026 two DeskCam workers merged main, passed the check, pushed and then stood at their
// prompts without `fleetctl report done`; their landings waited until the First Mate wrote to them.
// The landing queue (src/land.ts) looks here: a worker at its prompt whose branch lacks nothing has
// finished, and one whose branch lacks something is told once what.
import { existsSync } from "node:fs";
import { runGitHidden } from "./git-run.ts";
import type { ConnectOptions } from "./herdr/transport.ts";
import type { Platform } from "./paths.ts";

/**
 * `prompt`: its turn is over and it waits at its prompt. `busy`: a turn, background work, a question of
 * its program's, or text somebody typed there. `unknown`: no such terminal, or no answer from the core.
 */
export type WorkerLook = "prompt" | "busy" | "unknown";

/** Between the two looks that must agree, so the moment between two steps is not taken for the end. */
const LOOK_AGAIN_MS = 2_000;

/** Look at the catch-up worker of `task` through this machine's herdr-core. Never throws. */
export async function lookAtWorker(
  root: string,
  task: string,
  connect: ConnectOptions = {},
): Promise<WorkerLook> {
  // Loaded here: these modules read this one's importer.
  const { createHcClient } = await import("./herdr/client.ts");
  const { connectHc } = await import("./herdr/transport.ts");
  const { createTerminalOps } = await import("./herdr/terminal.ts");
  const { readPaint } = await import("./herdr/paint.ts");
  const { agentState } = await import("./adapters.ts");
  const { commanderAmong } = await import("./inbox.ts");
  const { lookAtPrompt } = await import("./prompt-idle.ts");
  const { loadCharter } = await import("./charter.ts");
  const { LABEL_ROLE, LABEL_SPACEDOCK, LABEL_TASK, spacedockNameOf } =
    await import("./dispatch.ts");
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    const labels = {
      [LABEL_TASK]: task,
      [LABEL_SPACEDOCK]: spacedockNameOf(
        loadCharter(root).charter,
        root,
        process.platform as Platform,
      ),
      [LABEL_ROLE]: "commander",
    };
    session = await connectHc({ timeoutMs: 5_000, ...connect });
    const client = createHcClient(session);
    await client.hello();
    const ops = createTerminalOps(client);
    for (let look = 0; ; look++) {
      const { terminals } = await client.call("terminal.list", { labels });
      const worker = commanderAmong(terminals);
      if (worker === undefined) return "unknown";
      const state = agentState(worker);
      if (state === "exited" || state === "unknown") return "unknown";
      if (state !== "idle") return "busy";
      const { typed } = await lookAtPrompt(worker.address, {
        readScreen: async (address) => (await ops.read(address)).text,
        readPaint: (address) => readPaint(address, connect),
      });
      if (typed) return "busy";
      if (look > 0) return "prompt";
      await new Promise((r) => setTimeout(r, LOOK_AGAIN_MS));
    }
  } catch {
    return "unknown";
  } finally {
    session?.close();
  }
}

/** The folder `branch` is checked out in, or undefined. */
export function worktreeOf(root: string, branch: string): string | undefined {
  let folder = "";
  for (const l of runGitHidden(root, [
    "worktree",
    "list",
    "--porcelain",
  ]).out.split(/\r?\n/))
    if (l.startsWith("worktree ")) folder = l.slice("worktree ".length);
    else if (l === `branch refs/heads/${branch}` && existsSync(folder))
      return folder;
  return undefined;
}

const names = (files: string[]): string =>
  files.length <= 5
    ? files.join(", ")
    : `${files.slice(0, 5).join(", ")} and ${files.length - 5} more`;

/**
 * What `branch` still lacks before its landing can go on, in the words the worker is told; empty when
 * nothing: no conflict or uncommitted work in its isolated copy, `main` (a ref or commit) in it, and,
 * where `pushed` is asked for and there is an origin, its tip on origin.
 */
export function branchLacks(
  root: string,
  branch: string,
  main: string,
  mainName: string,
  pushed: boolean,
): string[] {
  const out: string[] = [];
  const list = (cwd: string, ...args: string[]): string[] => {
    const r = runGitHidden(cwd, args);
    if (r.code !== 0) throw new Error(`git ${args[0]}: ${r.err}`);
    return r.out.split(/\r?\n/).filter((l) => l !== "");
  };
  const folder = worktreeOf(root, branch);
  if (folder !== undefined) {
    const conflicts = list(folder, "diff", "--name-only", "--diff-filter=U");
    if (conflicts.length > 0)
      out.push(`still in conflict: ${names(conflicts)}`);
    else {
      const open = [
        ...list(folder, "diff", "--name-only", "HEAD"),
        ...list(folder, "ls-files", "--others", "--exclude-standard"),
      ];
      if (open.length > 0) out.push(`not committed: ${names(open)}`);
    }
  }
  const has = (ancestor: string, tip: string): boolean =>
    runGitHidden(root, ["merge-base", "--is-ancestor", ancestor, tip]).code ===
    0;
  const tip = `refs/heads/${branch}`;
  if (!has(main, tip)) out.push(`${mainName} is not merged into the branch`);
  if (
    pushed &&
    runGitHidden(root, ["remote", "get-url", "origin"]).code === 0 &&
    !has(tip, `refs/remotes/origin/${branch}`)
  )
    out.push("the branch is not pushed to origin");
  return out;
}
