// Reading what `git merge-tree --write-tree` prints (task P30.SS1.SH1.T28): the merged tree's object
// id on a line of its own, then the conflicted files. A merge driver's own output goes to the same
// place: the shared plan's driver printed "merged the plan: ..." ahead of the id, the landing took that
// line for the tree and `git commit-tree` refused it. The driver now writes to stderr; an installed
// fleetctl from before that, or any other driver, is passed over here.

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export interface MergeTreeOutput {
  /** The merged tree's object id. */
  tree: string;
  /** The lines after it: the conflicted files, when there are any. */
  rest: string[];
}

/** The tree and the lines after it. Throws when no line is an object id. */
export function readMergeTree(out: string): MergeTreeOutput {
  const lines = out.split(/\r?\n/);
  const at = lines.findIndex((l) => OBJECT_ID.test(l));
  if (at < 0)
    throw new Error(
      `git merge-tree printed no tree: ${out.trim().slice(0, 300) || "nothing"}`,
    );
  return {
    tree: lines[at] as string,
    rest: lines.slice(at + 1).filter((l) => l !== ""),
  };
}
