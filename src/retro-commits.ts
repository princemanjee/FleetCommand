// A retro's commit is not the Task's work (task P29.SS3.SH1.T2). `.fleet/retros/<item>.md` is committed on the
// item's branch after its done report, so every check that asks "is the branch still on the commit that was proved,
// pictured, reported or accepted" looks past commits that change retros and nothing else.
import { runGitHidden } from "./git-run.ts";

export const RETRO_DIR = ".fleet/retros";

export const isRetroFile = (file: string): boolean =>
  file.startsWith(`${RETRO_DIR}/`);

/** The newest commit at or below `commit` that holds work: single-parent commits of retros alone are passed over. */
export function workHead(dir: string, commit: string): string {
  let at = commit;
  for (;;) {
    const r = runGitHidden(dir, [
      "log",
      "-1",
      "--format=%H %P",
      "--name-only",
      "--no-renames",
      at,
    ]);
    if (r.code !== 0) return at;
    const [ids = "", ...rest] = r.out.split(/\r?\n/);
    const files = rest.filter((f) => f !== "");
    const [, ...parents] = ids.split(" ").filter(Boolean);
    if (parents.length !== 1 || files.length === 0 || !files.every(isRetroFile))
      return at;
    at = parents[0] as string;
  }
}
