// Where GitHub Pages serves the site from (task P2.SS1.SH1.T42, mirror of PC task P10.SS1.SH1.T37).
// `bun run pages:publish` builds the site locally and pushes it to the gh-pages branch, but the
// repository's Pages source was main with GitHub's own ("legacy") Jekyll build: GitHub rebuilt the site
// from main on every push and never served what the publish wrote. The source is gh-pages now, and
// `fleetctl doctor` warns when it is anything else. Only a repository with a `pages:publish` script is
// looked at; the check asks GitHub through `gh api` and never changes the setting.
import { spawnSync } from "node:child_process";
import { publishesDocs } from "./docs-publish.ts";

/** The branch `pages:publish` writes (scripts/pages-publish.ts BRANCH). */
export const PAGES_BRANCH = "gh-pages";

/** What `gh api repos/{owner}/{repo}/pages` answered, or why it could not be asked. */
export type PagesAnswer =
  | { ok: true; json: string }
  | { ok: false; why: string };

/** Asks GitHub for the repository's Pages settings (`gh` reads the repository from `root`'s remote). */
export type PagesProbe = (root: string) => PagesAnswer;

export const ghPagesProbe: PagesProbe = (root) => {
  const r = spawnSync("gh", ["api", "repos/{owner}/{repo}/pages"], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
  });
  if (r.error !== undefined) return { ok: false, why: r.error.message };
  if (r.status !== 0)
    return {
      ok: false,
      why:
        (r.stderr || r.stdout || `exit ${r.status}`).trim().split("\n")[0] ??
        "",
    };
  return { ok: true, json: r.stdout };
};

export interface PagesSourceCheck {
  /** False when the source is not gh-pages: the line is then a warning. */
  ok: boolean;
  line: string;
}

/** The command that sets the source to gh-pages at the root, for the owner to run. */
export const SET_SOURCE_COMMAND =
  "gh api -X PUT repos/{owner}/{repo}/pages -f build_type=legacy -f source[branch]=gh-pages -f source[path]=/";

/** Read GitHub's answer into one doctor line. */
export function pagesSourceLine(answer: PagesAnswer): PagesSourceCheck {
  if (!answer.ok)
    return {
      ok: true,
      line: `Pages source: not checked (gh api: ${answer.why}${/\b404\b/.test(answer.why) ? "; no Pages site, or gh is not signed in to an account that can see this repository: gh auth status" : ""})`,
    };
  let v: {
    build_type?: string;
    source?: { branch?: string; path?: string };
  };
  try {
    v = JSON.parse(answer.json);
  } catch {
    return {
      ok: true,
      line: "Pages source: not checked (gh api answered no JSON)",
    };
  }
  const branch = v.source?.branch ?? "(none)";
  const path = v.source?.path ?? "/";
  const type = v.build_type ?? "legacy";
  if (type === "workflow")
    return {
      ok: false,
      line: `warning: Pages source is GitHub Actions (build_type workflow), but bun run pages:publish writes ${PAGES_BRANCH}; set Settings > Pages > Source to "Deploy from a branch", ${PAGES_BRANCH} / (root): ${SET_SOURCE_COMMAND}`,
    };
  if (branch !== PAGES_BRANCH)
    return {
      ok: false,
      line: `warning: Pages source is ${branch} ${path} (GitHub rebuilds the site from it on every push), but bun run pages:publish writes ${PAGES_BRANCH}; set Settings > Pages > Source to ${PAGES_BRANCH} / (root): ${SET_SOURCE_COMMAND}`,
    };
  return { ok: true, line: `Pages source: ${PAGES_BRANCH} ${path} (ok)` };
}

/**
 * The doctor line for the spacedock at `root`, or undefined when it publishes no Pages site
 * (no `pages:publish` script).
 */
export function checkPagesSource(
  root: string,
  probe: PagesProbe = ghPagesProbe,
): PagesSourceCheck | undefined {
  if (!publishesDocs(root)) return undefined;
  return pagesSourceLine(probe(root));
}
