// `fleetctl clashes [--root DIR] [--json]` (task P30.SS1.SH1.T92): every open task branch compared with the default
// branch and with each other, and the merge order in which the fewest must be brought up to date. It only reads.
import {
  bestOrder,
  compareBranches,
  fewFiles,
  openBranches,
} from "./clashes.ts";
import type { Platform } from "./paths.ts";
import { requirePlan } from "./plan-store.ts";
import { resolveSpacedock } from "./report.ts";

export const CLASHES_USAGE = "Usage: fleetctl clashes [--root DIR] [--json]";

export interface ClashesCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
}

/** Run `fleetctl clashes ...`; returns the exit code. */
export async function runClashesCommand(
  args: string[],
  o: ClashesCommandOptions,
): Promise<number> {
  let folder = ".";
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") json = true;
    else if (a === "--root" && args[i + 1] !== undefined)
      folder = args[++i] as string;
    else if (a.startsWith("--root=")) folder = a.slice("--root=".length);
    else {
      o.err(`unknown option ${a}`);
      o.err(CLASHES_USAGE);
      return 1;
    }
  }
  try {
    const platform = process.platform as Platform;
    // An agent's isolated copy asks about its repository, whose plan is the one that counts.
    const { root } = resolveSpacedock(folder, platform, o.home);
    const plan = requirePlan(root, { platform, home: o.home });
    const open = await openBranches(root);
    const rows = plan.items.filter(
      (i) =>
        i.level === "task" && i.status !== "done" && open.branches.has(i.id),
    );
    const { main, pairs, problems } = await compareBranches(
      root,
      open.main,
      rows.map((i) => [i.id, open.branches.get(i.id) as string]),
    );
    const order = bestOrder(
      rows.map((i) => i.id),
      new Set(main.keys()),
      pairs,
    );
    if (json) {
      o.out(
        JSON.stringify(
          {
            main: open.main,
            branches: rows.map((i) => ({
              task: i.id,
              status: i.status,
              tip: open.branches.get(i.id),
              main: main.get(i.id) ?? [],
            })),
            pairs,
            order,
            problems,
          },
          null,
          2,
        ),
      );
      return 0;
    }
    const { name } = open.main;
    if (rows.length === 0) {
      o.out(`no open task branch has work that ${name} lacks`);
      return 0;
    }
    o.out(
      `${rows.length} open task branch${rows.length === 1 ? "" : "es"}; ${main.size} clash with ${name}, ${pairs.length} pair${pairs.length === 1 ? "" : "s"} clash`,
    );
    o.out("");
    o.out(`Clashes with ${name}:`);
    if (main.size === 0) o.out("  none");
    for (const [task, files] of main) o.out(`  ${task}: ${fewFiles(files)}`);
    o.out("");
    o.out("Clashes with each other:");
    if (pairs.length === 0) o.out("  none");
    for (const p of pairs) o.out(`  ${p.a} x ${p.b}: ${fewFiles(p.files)}`);
    for (const p of problems)
      o.out(`  ${p.a} x ${p.b}: git cannot compare them: ${p.why}`);
    o.out("");
    o.out("Merge order with the fewest clashes:");
    const status = new Map(rows.map((i) => [i.id, i.status]));
    for (const [n, s] of order.entries()) {
      const wait = [
        ...(s.main ? [`bring it up to date with ${name} first`] : []),
        ...(s.after.length > 0
          ? [`bring it up to date after ${s.after.join(", ")}`]
          : []),
      ];
      o.out(
        `  ${n + 1}. ${s.task} (${status.get(s.task)}): ${wait.join("; ") || "merges as it is"}`,
      );
    }
    return 0;
  } catch (e) {
    o.err(`fleetctl clashes: ${(e as Error).message}`);
    return 1;
  }
}
