// Task P2.SS1.SH1.T20 (mirror of PC task P10.SS1.SH1.T34): merged changes to the manuals never
// rebuild or publish the site on their own. They keep ONE open owner decision, "The manuals changed:
// publish the docs update?", listing every change since the last publish; a later change joins it.
// Choosing to publish starts the one local publish once. Throwaway repositories in a temp folder;
// the publish is a stand-in, so nothing is built, pushed or opened.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getBerth } from "../src/berth.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  DOCS_PROMPT,
  type DocsPublishJob,
  LATER_OPTION,
  PUBLISH_OPTION,
  readPublished,
  writePublished,
} from "../src/docs-publish.ts";
import { type PublishPlace, runPublishJob } from "../src/docs-publish-run.ts";
import {
  answeredHolds,
  runAnswerCommand,
  runBearingsCommand,
} from "../src/hold.ts";
import {
  acceptItem,
  addItem,
  findItem,
  type PlanItem,
  requirePlan,
} from "../src/plan-store.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-docs-decision-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function put(dir: string, rel: string, text: string) {
  const file = join(dir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const repo = join(base, "repo");
const tasks = ["t1", "t2", "t3"];

async function setup() {
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  // A real publish would leave this file; the merges must never run it.
  put(
    repo,
    "package.json",
    `${JSON.stringify({ name: "x", scripts: { "pages:publish": "echo ran > PUBLISHED-BY-SCRIPT" } }, null, 2)}\n`,
  );
  put(repo, "docs/manuals/user/README.md", "# User manual\n");
  put(repo, "src.txt", "code\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  // These tests are about the question; the charter switch turns the automatic publish off (task P10.SS1.SH1.T153).
  appendFileSync(
    join(repo, ".fleet", "ops.toml"),
    "\n[docs]\nauto_publish = false\n",
  );
  put(
    repo,
    ".fleet/ledger/plan.json",
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  await addItem(repo, { level: "epic", id: "P1", title: "Planet" });
  await addItem(repo, {
    level: "feature",
    id: "SS1",
    parent: "P1",
    title: "S",
  });
  await addItem(repo, {
    level: "sprint",
    id: "s1",
    parent: "SS1",
    title: "Ship",
  });
  for (const t of tasks) {
    await addItem(repo, { level: "task", id: t, parent: "s1", title: t });
    await acceptItem(repo, t, "accepted for the test");
  }
}

/** One commit on the task's berth branch (started from main as it is now), then merged by fleetctl. */
async function mergeWork(task: string, file: string, text: string) {
  const { berth } = getBerth(repo, task, { ship: "s1" });
  put(berth.path, file, text);
  git(berth.path, "add", file);
  git(berth.path, "commit", "-q", "-m", `${task}: edit ${file}`);
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    ["ship", "merge", task, "--repo", repo],
    (l) => out.push(l),
    (l) => err.push(l),
  );
  expect(err.filter((l) => !l.startsWith("warning"))).toEqual([]);
  expect(code).toBe(0);
}

function docsHolds(): PlanItem[] {
  return requirePlan(repo).items.filter((i) =>
    i.hold?.source?.startsWith("docs-publish:"),
  );
}
function openDocsHolds(): PlanItem[] {
  return docsHolds().filter((i) => i.hold?.state !== "answered");
}

const sink = { out: () => {}, err: () => {} };
async function bearings() {
  const err: string[] = [];
  expect(
    await runBearingsCommand(["--root", repo, "--json"], {
      ...sink,
      err: (l) => err.push(l),
    }),
  ).toBe(0);
  expect(err).toEqual([]);
}

let published = 0;
const jobs: DocsPublishJob[] = [];
async function answer(id: string, option: string) {
  const out: string[] = [];
  const code = await runAnswerCommand(
    ["--root", repo, id, "--option", option],
    {
      out: (l) => out.push(l),
      err: (l) => out.push(`ERR ${l}`),
      publishDocs: (_root, job) => {
        published++;
        jobs.push(job);
        return { log: join(repo, ".fleet", "pages", "publish.log") };
      },
    },
  );
  expect(code).toBe(0);
  return out.join("\n");
}

describe("the docs update decision", () => {
  test("merged manuals changes join one decision; nothing is built or published until the owner chooses", async () => {
    await setup();

    await mergeWork(
      "t1",
      "docs/manuals/user/README.md",
      "# User manual\n\nOne.\n",
    );
    let open = openDocsHolds();
    expect(open.length).toBe(1);
    const id = open[0]?.id as string;
    expect(open[0]?.hold?.prompt).toBe(DOCS_PROMPT);
    expect(open[0]?.hold?.reasons).toContain(
      "t1: edit docs/manuals/user/README.md",
    );
    // Nothing ran: no publish, no site build.
    expect(existsSync(join(repo, "PUBLISHED-BY-SCRIPT"))).toBe(false);
    expect(existsSync(join(repo, "docs", "manuals", "site"))).toBe(false);
    expect(existsSync(join(repo, ".fleet", "pages", "publish.log"))).toBe(
      false,
    );

    // A change outside the manuals' sources does not touch the decision.
    await mergeWork("t2", "src.txt", "code 2\n");
    expect(openDocsHolds().length).toBe(1);
    expect(openDocsHolds()[0]?.hold?.reasons).not.toContain("t2:");

    // A second manuals change joins the same decision instead of making a new one.
    await mergeWork("t3", "docs/manuals/admin/README.md", "# Admin manual\n");
    open = openDocsHolds();
    expect(open.map((i) => i.id)).toEqual([id]);
    expect(open[0]?.hold?.reasons).toContain("2 merged changes");
    expect(open[0]?.hold?.reasons).toContain(
      "t1: edit docs/manuals/user/README.md",
    );
    expect(open[0]?.hold?.reasons).toContain(
      "t3: edit docs/manuals/admin/README.md",
    );

    // The Decisions page's read keeps it one decision.
    await bearings();
    await bearings();
    expect(openDocsHolds().map((i) => i.id)).toEqual([id]);
    expect(docsHolds().length).toBe(1);

    // Choosing to publish starts the one publish, once, and puts its standing Task back in the backlog.
    const said = await answer(id, PUBLISH_OPTION);
    expect(said).toContain("publishing the docs update");
    expect(published).toBe(1);
    const origin = findItem(requirePlan(repo), id).hold?.origin as string;
    expect(findItem(requirePlan(repo), origin).status).toBe("backlog");
    expect(openDocsHolds()).toEqual([]);

    // Task P2.SS1.SH1.T42: the publish is told which decision and which commit (main's tip), and the
    // decision says at once that it is running, so the Decisions page never shows a silent answer.
    const tip = git(repo, "rev-parse", "main");
    expect(jobs.at(-1)).toEqual({ id, commit: tip });
    expect(findItem(requirePlan(repo), id).hold?.publish).toMatchObject({
      state: "running",
      commit: tip,
    });

    // The publish fails where Docker answers nowhere: the reason goes on the decision, nothing is recorded
    // as published, and the Decisions page's read carries it under the answer.
    const before = readPublished(repo)?.commit;
    const noDocker: PublishPlace = {
      where: "this machine (pc)",
      docker: async () => ({
        ok: false,
        why: "Cannot connect to the Docker daemon",
      }),
      publish: async () => {
        throw new Error("must not build without Docker");
      },
    };
    const failed = await runPublishJob(repo, id, tip, {
      places: { places: [noDocker], skipped: [] },
    });
    expect(failed.ok).toBe(false);
    const hold = findItem(requirePlan(repo), id).hold;
    expect(hold?.publish?.state).toBe("failed");
    expect(hold?.publish?.line).toContain("Docker answered on no machine");
    expect(hold?.publish?.line).toContain(
      "Cannot connect to the Docker daemon",
    );
    expect(readPublished(repo)?.commit).toBe(before as string);
    const shown = answeredHolds(repo).find((h) => h.id === id);
    expect(shown?.publish?.state).toBe("failed");

    // Tried again: this machine has no Docker, the Mac has; it builds and pushes there, and the
    // commit is recorded as published here.
    const built: string[] = [];
    const mac: PublishPlace = {
      where: "Sector macos (mac)",
      docker: async () => ({ ok: true, why: "29.0.1" }),
      publish: async (c) => {
        built.push(c);
        return { code: 0, output: "[pages] Published commit@abc to gh-pages" };
      },
    };
    const ok = await runPublishJob(repo, id, tip, {
      places: { places: [noDocker, mac], skipped: [] },
    });
    expect(ok.ok).toBe(true);
    expect(built).toEqual([tip]);
    expect(findItem(requirePlan(repo), id).hold?.publish).toMatchObject({
      state: "published",
      commit: tip,
      where: "Sector macos (mac)",
    });
    expect(readPublished(repo)?.commit).toBe(tip);

    // pages:publish records what it published; with nothing new, no decision comes back.
    writePublished(repo, git(repo, "rev-parse", "main"));
    await bearings();
    expect(openDocsHolds()).toEqual([]);
    expect(published).toBe(1);
  });

  test("a later change opens a fresh decision with only what is unpublished; Not now publishes nothing", async () => {
    put(repo, "docs/manuals/user/README.md", "# User manual\n\nTwo.\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "owner: manuals edit on main");
    await bearings();
    const open = openDocsHolds();
    expect(open.length).toBe(1);
    expect(open[0]?.hold?.reasons).toContain("1 merged change ");
    expect(open[0]?.hold?.reasons).toContain("owner: manuals edit on main");
    expect(open[0]?.hold?.reasons).not.toContain("t1:");

    // The same standing Task carries the new decision.
    const first = docsHolds().find((i) => i.hold?.state === "answered");
    expect(open[0]?.hold?.origin).toBe(first?.hold?.origin as string);
    expect(open[0]?.id).not.toBe(first?.id as string);
    const said = await answer(open[0]?.id as string, LATER_OPTION);
    expect(said).toContain("not published");
    expect(published).toBe(1);
    expect(
      findItem(requirePlan(repo), open[0]?.id as string).hold?.publish,
    ).toBeUndefined();
    // Not asked again until another change lands.
    await bearings();
    expect(openDocsHolds()).toEqual([]);
  });
});
