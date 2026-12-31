// What a Task's branch holds beyond its Task (task P32.SS1.SH2.T7): files outside the `Files:` line of its
// description, and other Tasks' branches merged into it. A done report warns with the list; nothing is refused.
// An order to merge a branch, recorded with `fleetctl report order`, allows that branch and the files it brought.
// It is kept on the Task in the plan, which travels to every machine (task P32.SS1.SH2.T13).
// Standard library only.
import { BERTH_BRANCH_PREFIX, BERTH_PREFIX } from "./berth.ts";
import { fewFiles, sameFiles, taskFiles } from "./clashes.ts";
import { runGitHidden } from "./git-run.ts";
import {
  appendEvent,
  type LedgerOptions,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { defaultBranchName, ownChangedFileNames } from "./merged-proof.ts";
import type { RightsIo } from "./plan-rights.ts";
import { findItem, type PlanItem, readPlan, updatePlan } from "./plan-store.ts";
import { resolveSpacedock } from "./report.ts";

export const ORDER_KIND = "branch.order";
export const SCOPE_KIND = "branch.scope";
/** `detail` of a Task: its orders, each `<other Task> <the order>`. */
const ORDERS_KEY = "branch_orders";

const ordersOf = (item: PlanItem): string[] =>
  [item.detail?.[ORDERS_KEY] ?? []].flat().map(String);

/** Another Task's branch found in this one: the newest of its commits that this branch holds. */
export interface MergedBranch {
  task: string;
  commit: string;
}

function lines(top: string, args: string[]): string[] {
  const r = runGitHidden(top, args, 60_000, { GIT_TERMINAL_PROMPT: "0" });
  return r.code === 0 ? r.out.split("\n").filter((l) => l !== "") : [];
}

/** The other Tasks' branches that the branch of `task`, checked out at `top`, took in and `base` does not hold. */
export function mergedBranches(
  top: string,
  task: string,
  base: string,
): MergedBranch[] {
  const own = new Set(lines(top, ["rev-list", "HEAD", "--not", base]));
  const found = new Map<string, string>();
  if (own.size === 0) return [];
  const refs = lines(top, [
    "for-each-ref",
    "--format=%(refname)",
    `refs/heads/${BERTH_BRANCH_PREFIX}`,
    `refs/remotes/origin/${BERTH_BRANCH_PREFIX}`,
  ]);
  const nameOf = (ref: string) =>
    ref.slice(ref.indexOf(BERTH_BRANCH_PREFIX) + BERTH_BRANCH_PREFIX.length);
  const tasks = new Set([task, ...refs.map(nameOf)]);
  const named = new RegExp(`${BERTH_BRANCH_PREFIX}([^'\\s]+)'?$`);
  /** The Task a commit says it is: `<task>: ...`, or a merge `into` its branch. */
  const saysWhose = (subject: string): string | undefined => {
    const start = subject.slice(0, subject.indexOf(":"));
    if (tasks.has(start)) return start;
    return subject.startsWith("Merge ") && subject.includes(" into ")
      ? named.exec(subject)?.[1]
      : undefined;
  };
  for (const ref of refs) {
    const other = nameOf(ref);
    if (other === task || found.has(other)) continue;
    // Its first parents alone: what it merged from this branch is not its own.
    const theirs = lines(top, [
      "log",
      "--first-parent",
      "--format=%H %s",
      ref,
      "--not",
      base,
    ]);
    for (const l of theirs) {
      const commit = l.slice(0, l.indexOf(" "));
      const subject = l.slice(l.indexOf(" ") + 1);
      // Branches that started from one another share a line: a commit that names another Task is that Task's.
      if ((saysWhose(subject) ?? other) !== other) continue;
      if (own.has(commit)) {
        found.set(other, commit);
        break;
      }
    }
  }
  // A branch that has since been deleted is still named by the merge commit that took it in.
  const taken = new RegExp(`${BERTH_BRANCH_PREFIX}([^'\\s]+)'?(?= into |$)`);
  for (const l of lines(top, [
    "log",
    "--merges",
    "--format=%P%x09%s",
    "HEAD",
    "--not",
    base,
  ])) {
    const [parents = "", subject = ""] = l.split("\t");
    const other = taken.exec(subject)?.[1];
    const second = parents.split(" ")[1];
    if (other === undefined || other === task || found.has(other)) continue;
    if (second !== undefined && own.has(second)) found.set(other, second);
  }
  return [...found]
    .map(([t, commit]) => ({ task: t, commit }))
    .sort((a, b) => a.task.localeCompare(b.task));
}

/**
 * The warnings a done report from `cwd` carries, one line each; [] outside a Task's isolated copy. What was found
 * is also kept in the ledger, where the supervisor reads it. Never throws: a warning blocks nothing.
 */
export async function doneScopeWarnings(
  cwd: string,
  o: LedgerOptions = {},
): Promise<string[]> {
  try {
    const { root, berth } = resolveSpacedock(cwd, o.platform, o.home);
    if (berth?.startsWith(BERTH_PREFIX) !== true) return [];
    const task = berth.slice(BERTH_PREFIX.length);
    const [top] = lines(cwd, ["rev-parse", "--show-toplevel"]);
    const plan = readPlan(root, { platform: o.platform, home: o.home });
    const item = plan === undefined ? undefined : findItem(plan, task);
    const name = top === undefined ? undefined : defaultBranchName(top);
    if (top === undefined || item === undefined || name === undefined)
      return [];
    const base =
      lines(top, ["remote", "get-url", "origin"]).length > 0
        ? `refs/remotes/origin/${name}`
        : `refs/heads/${name}`;

    // From the ledger too: an order recorded before orders went on the plan.
    const ordered = new Set<unknown>([
      ...ordersOf(item).map((l) => l.split(" ")[0]),
      ...readLedger(ledgerPath(root, o))
        .records.filter((r) => r.kind === ORDER_KIND && r.data?.task === task)
        .map((r) => r.data?.branch),
    ]);
    const merged = mergedBranches(top, task, base);
    const unordered = merged.filter((m) => !ordered.has(m.task));
    const allowed = merged.filter((m) => ordered.has(m.task));
    const listed = taskFiles(item.desc);
    const changed = ownChangedFileNames(
      top,
      undefined,
      allowed.map((m) => m.commit),
    );
    const outside =
      listed === undefined || changed === undefined
        ? []
        : changed.filter((f) => !listed.some((l) => sameFiles(l, f))).sort();

    const out: string[] = [];
    if (outside.length > 0)
      out.push(
        `${task}'s branch changes ${outside.length} file${outside.length === 1 ? "" : "s"} outside its Files line: ${fewFiles(outside)}`,
      );
    for (const m of unordered)
      out.push(
        `${task}'s branch holds ${m.task}'s branch (at ${m.commit.slice(0, 8)}) and no order for that is recorded; where it was ordered: fleetctl report order ${task} ${m.task} "<the order>"`,
      );
    if (listed === undefined)
      out.push(
        `${task} has no Files line, so the files its branch changes were not compared`,
      );
    else if (changed === undefined)
      out.push(
        `the files ${task}'s branch changes could not be read (origin or the default branch), so they were not compared`,
      );
    if (outside.length > 0 || unordered.length > 0)
      await appendEvent(
        root,
        {
          kind: SCOPE_KIND,
          actor: berth,
          data: {
            task,
            files: outside,
            branches: unordered.map((m) => m.task),
          },
        },
        o,
      );
    return out;
  } catch (e) {
    return [
      `the branch was not compared with its Task: ${(e as Error).message}`,
    ];
  }
}

/**
 * Record the order that lets `task`'s branch hold `branch`'s: `words` is the order in one line. Refused from a
 * Task's isolated copy, whether it runs there (`from`) or names it (`cwd`), and for any agent of a Task wherever it
 * stands: the one warned cannot allow itself. The order goes on the Task in the plan, so every machine counts it.
 */
export async function recordOrder(
  cwd: string,
  task: string,
  branch: string,
  words: string,
  from: string = cwd,
  o: LedgerOptions & RightsIo = {},
): Promise<void> {
  const { root, berth } = resolveSpacedock(cwd, o.platform, o.home);
  // A folder outside every repository is no isolated copy.
  const inside = lines(from, ["rev-parse", "--show-toplevel"]).length > 0;
  const runner = inside
    ? resolveSpacedock(from, o.platform, o.home).berth
    : undefined;
  const { planHolder } = await import("./plan-rights.ts");
  const rank = (await planHolder({ ...o, cwd: from }))?.rank;
  if (
    [berth, runner].some((b) => b?.startsWith(BERTH_PREFIX)) ||
    rank === "commander" ||
    rank === "fighter"
  )
    throw new Error(
      "an order is not recorded by the agent of a Task, or from its isolated copy: the supervisor records it",
    );
  await updatePlan(root, { platform: o.platform, home: o.home }, (current) => {
    if (current === undefined) throw new Error("this project has no plan");
    const item = findItem(current, task);
    const line = `${branch} ${words.replace(/\s+/g, " ")}`;
    const next = {
      ...item,
      detail: {
        ...item.detail,
        [ORDERS_KEY]: [...new Set([...ordersOf(item), line])],
      },
      detail_sources: { ...item.detail_sources, [ORDERS_KEY]: "recorded" },
    };
    return {
      plan: {
        ...current,
        items: current.items.map((i) => (i === item ? next : i)),
      },
      result: undefined,
    };
  });
  await appendEvent(
    root,
    { kind: ORDER_KIND, actor: berth, data: { task, branch, line: words } },
    o,
  );
}
