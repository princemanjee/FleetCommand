// `fleetctl board [--json] [--root <path>]` (plan task 109): the tactical board of one spacedock.
// It reads the plan, the ledger and the git branches (the Vice Admiral monitors) and, when a core is
// running, the labels and status of its terminals to mark the Targets Fighters hold. It never
// starts a core: with none running every Target that is not done shows as open. Standard library only.

import { createHcClient } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  type HcSession,
} from "./herdr/transport.ts";
import { findRepoRoot, PlanError } from "./plan-store.ts";
import {
  type BoardTerminal,
  buildBoard,
  listBoardTerminals,
  renderBoard,
} from "./tactical-board.ts";

export const BOARD_USAGE = "Usage: fleetctl board [--json] [--root <path>]";

export interface BoardCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  home?: string;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
}

/** Run `fleetctl board`; returns the exit code. */
export async function runBoardCommand(
  args: string[],
  o: BoardCommandOptions,
): Promise<number> {
  let json = false;
  let root: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") json = true;
    else if (a === "--root") {
      root = args[++i];
      if (root === undefined) {
        o.err(BOARD_USAGE);
        return 1;
      }
    } else if (a.startsWith("--root=")) root = a.slice(7);
    else {
      o.err(BOARD_USAGE);
      return 1;
    }
  }
  let terminals: BoardTerminal[] = [];
  let session: HcSession | undefined;
  try {
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    terminals = await listBoardTerminals(client);
  } catch {
    // No core, or one that does not answer: the board is drawn without Target locks.
  } finally {
    session?.close();
  }
  try {
    const repo = findRepoRoot(root ?? o.cwd ?? ".", { home: o.home });
    const board = buildBoard(repo, { terminals, home: o.home });
    if (json) o.out(JSON.stringify(board, null, 2));
    else for (const l of renderBoard(board)) o.out(l);
    return 0;
  } catch (e) {
    if (e instanceof PlanError) {
      o.err(`fleetctl board: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
