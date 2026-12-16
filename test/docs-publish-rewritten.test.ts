// Task P10.SS1.SH1.T81: a history rewrite changes every commit id, so the commit published.json names
// can be gone from main's history. A git call that fails on it is never "no changes": the commit is
// matched by its tree, else the decision opens listing the changes since the published date.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { commission } from "../src/commission.ts";
import {
  DOCS_PROMPT,
  syncDocsDecision,
  writePublished,
} from "../src/docs-publish.ts";
import { type PlanItem, requirePlan } from "../src/plan-store.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-docs-rewritten-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, args: string[], date?: string): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: date
      ? { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
      : process.env,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(
  dir: string,
  rel: string,
  text: string,
  subject: string,
  date: string,
): string {
  const file = join(dir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  git(dir, ["add", rel]);
  git(dir, ["commit", "-q", "-m", subject], date);
  return git(dir, ["rev-parse", "HEAD"]);
}

let n = 0;
function repo(): string {
  const dir = join(base, `repo${++n}`);
  mkdirSync(dir);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "t@example.invalid"]);
  git(dir, ["config", "user.name", "t"]);
  commit(
    dir,
    "package.json",
    `${JSON.stringify({ name: "x", scripts: { "pages:publish": "echo" } })}\n`,
    "init",
    "2026-01-01T00:00:00Z",
  );
  commission(dir);
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  return dir;
}

function open(dir: string): PlanItem[] {
  return requirePlan(dir).items.filter(
    (i) =>
      i.hold?.source?.startsWith("docs-publish:") &&
      i.hold.state !== "answered",
  );
}

const GONE = "55cf71546d7d808437a4db35ab72adc95645b8de";

describe("the published commit is not in main's history", () => {
  test("a commit that no longer exists opens the decision, listing changes since the published date", async () => {
    const dir = repo();
    commit(dir, "docs/a.md", "a\n", "docs: before", "2026-02-01T00:00:00Z");
    commit(dir, "docs/b.md", "b\n", "docs: after", "2026-04-01T00:00:00Z");
    writePublished(dir, GONE, new Date("2026-03-01T00:00:00Z"));
    const r = await syncDocsDecision(dir);
    expect(r.outcome).toBe("opened");
    expect(r.changes.map((c) => c.subject)).toEqual(["docs: after"]);
    const holds = open(dir);
    expect(holds.length).toBe(1);
    expect(holds[0]?.hold?.prompt).toBe(DOCS_PROMPT);
    expect(holds[0]?.hold?.reasons).toContain("not in main's history");
    expect(holds[0]?.hold?.reasons).toContain("since 2026-03-01");
    expect(holds[0]?.hold?.reasons).toContain("docs: after");
    expect(holds[0]?.hold?.reasons).not.toContain("docs: before");
    // Read again: still the one decision.
    expect((await syncDocsDecision(dir)).outcome).toBe("updated");
    expect(open(dir).length).toBe(1);
  });

  test("with nothing datable to list, the changes are unknown and the decision still opens", async () => {
    const dir = repo();
    commit(dir, "docs/a.md", "a\n", "docs: before", "2026-02-01T00:00:00Z");
    writePublished(dir, GONE, new Date("2026-03-01T00:00:00Z"));
    const r = await syncDocsDecision(dir);
    expect(r.outcome).toBe("opened");
    expect(r.changes).toEqual([]);
    expect(open(dir)[0]?.hold?.reasons).toContain("changes unknown");
  });

  test("a record with no usable date lists every change", async () => {
    const dir = repo();
    commit(dir, "docs/a.md", "a\n", "docs: before", "2026-02-01T00:00:00Z");
    mkdirSync(join(dir, ".fleet", "pages"), { recursive: true });
    writeFileSync(
      join(dir, ".fleet", "pages", "published.json"),
      JSON.stringify({ commit: GONE }),
    );
    const r = await syncDocsDecision(dir);
    expect(r.outcome).toBe("opened");
    expect(r.changes.map((c) => c.subject)).toEqual(["docs: before"]);
  });

  /** Publish main's tip, then rewrite every commit's message, as the co-author rewrite did. */
  function rewritten(dir: string): void {
    commit(dir, "docs/a.md", "a\n", "docs: published", "2026-02-01T00:00:00Z");
    writePublished(dir, git(dir, ["rev-parse", "HEAD"]));
    const tree = git(dir, ["rev-parse", "HEAD^{tree}"]);
    const root = git(dir, ["rev-list", "--max-parents=0", "HEAD"]);
    const twin = git(
      dir,
      ["commit-tree", tree, "-p", root, "-m", "docs: published, rewritten"],
      "2026-02-01T00:00:00Z",
    );
    git(dir, ["reset", "-q", "--hard", twin]);
  }

  test("an old commit still on disk is matched by its tree: only what came after is listed", async () => {
    const dir = repo();
    rewritten(dir);
    commit(dir, "docs/b.md", "b\n", "docs: after", "2026-04-01T00:00:00Z");
    const r = await syncDocsDecision(dir);
    expect(r.outcome).toBe("opened");
    expect(r.changes.map((c) => c.subject)).toEqual(["docs: after"]);
    expect(open(dir)[0]?.hold?.reasons).toContain("1 merged change ");
  });

  test("matched by its tree with nothing after it, no decision opens", async () => {
    const dir = repo();
    rewritten(dir);
    expect((await syncDocsDecision(dir)).outcome).toBe("none");
    expect(open(dir)).toEqual([]);
  });
});
