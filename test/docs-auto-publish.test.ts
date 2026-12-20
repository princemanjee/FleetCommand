// Task P10.SS1.SH1.T153: a merge to main that changes the manuals publishes the docs update without
// opening a decision. One publish per merge; a second merge while one runs queues once. The publish is
// logged on the Ship's Log (the ledger) as one line with the commit; only a failed publish wakes the First Mate,
// once. `[docs] auto_publish = false` in the charter turns it back to asking. Throwaway repositories; the
// build is a stand-in, so nothing is built, pushed or opened.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import {
  DOCS_PUBLISH_EVENT,
  readAutoState,
  runAutoPublishJob,
  syncDocs,
} from "../src/docs-auto-publish.ts";
import { readPublished } from "../src/docs-publish.ts";
import type { PublishPlace } from "../src/docs-publish-run.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { readPlan } from "../src/plan-store.ts";
import { wakeFromRecord } from "../src/wake-queue.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-docs-auto-")));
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

let n = 0;
/** A commissioned repository with a pages:publish script and one commit. */
function makeRepo(charterExtra = ""): string {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  put(
    repo,
    "package.json",
    `${JSON.stringify({ name: "x", scripts: { "pages:publish": "echo no" } })}\n`,
  );
  put(repo, "docs/manuals/user/README.md", "# User\n");
  put(repo, "src.txt", "code\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  put(
    repo,
    ".fleet/ledger/plan.json",
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  if (charterExtra !== "")
    appendFileSync(join(repo, ".fleet", "ops.toml"), `\n${charterExtra}\n`);
  return repo;
}
function commit(repo: string, file: string, text: string): string {
  put(repo, file, text);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", `edit ${file}`);
  return git(repo, "rev-parse", "main");
}

const docsHolds = (repo: string) =>
  (readPlan(repo)?.items ?? []).filter((i) =>
    i.hold?.source?.startsWith("docs-publish:"),
  );
const events = (repo: string) => readLedger(ledgerPath(repo)).records;

const okPlace = (built: string[]): PublishPlace => ({
  where: "this machine (pc)",
  docker: async () => ({ ok: true, why: "29" }),
  publish: async (c) => {
    built.push(c);
    return { code: 0, output: "[pages] Published" };
  },
});
const noDocker: PublishPlace = {
  where: "this machine (pc)",
  docker: async () => ({ ok: false, why: "Cannot connect to Docker" }),
  publish: async () => {
    throw new Error("must not build without Docker");
  },
};

describe("docs publish after a merge", () => {
  test("the charter switch is [docs] auto_publish, on unless turned off", () => {
    expect(parseCharter("schema_version = 1\n").docs.auto_publish).toBe(true);
    expect(
      parseCharter("schema_version = 1\n[docs]\nauto_publish = false\n").docs
        .auto_publish,
    ).toBe(false);
    expect(() =>
      parseCharter('schema_version = 1\n[docs]\nauto_publish = "no"\n'),
    ).toThrow();
  });

  test("a manuals change publishes with no decision, once per merge", async () => {
    const repo = makeRepo();
    const start = git(repo, "rev-parse", "main");
    const tip = commit(repo, "docs/manuals/user/README.md", "# User\n\nOne.\n");
    const started: string[] = [];
    const r = await syncDocs(repo, {
      start,
      raises: true,
      spawnJob: (_root, c) => void started.push(c),
    });
    expect(r.outcome).toBe("started");
    expect(started).toEqual([tip]);
    expect(docsHolds(repo)).toEqual([]);
    expect(readAutoState(repo).running?.commit).toBe(tip);
  });

  test("no change to the manuals, no publish", async () => {
    const repo = makeRepo();
    const start = git(repo, "rev-parse", "main");
    commit(repo, "src.txt", "code 2\n");
    const started: string[] = [];
    const r = await syncDocs(repo, {
      start,
      raises: true,
      spawnJob: (_root, c) => void started.push(c),
    });
    expect(r.outcome).toBe("none");
    expect(started).toEqual([]);
    expect(docsHolds(repo)).toEqual([]);
  });

  test("a second merge while one runs queues once; the job then publishes the queued tip", async () => {
    const repo = makeRepo();
    const start = git(repo, "rev-parse", "main");
    const first = commit(repo, "docs/manuals/user/README.md", "# 1\n");
    const started: string[] = [];
    const o = {
      start,
      raises: true,
      alive: () => true,
      spawnJob: (_root: string, c: string) => void started.push(c),
    };
    await syncDocs(repo, o);
    commit(repo, "docs/manuals/user/README.md", "# 2\n");
    const third = commit(repo, "docs/manuals/user/README.md", "# 3\n");
    const q = await syncDocs(repo, o);
    expect(q.outcome).toBe("queued");
    const q2 = await syncDocs(repo, o);
    expect(q2.outcome).toBe("queued");
    expect(started).toEqual([first]);
    expect(readAutoState(repo).queued).toBe(third);

    // The running job finishes the first, then takes the queued tip once.
    const built: string[] = [];
    await runAutoPublishJob(repo, first, {
      places: { places: [okPlace(built)], skipped: [] },
    });
    expect(built).toEqual([first, third]);
    expect(readAutoState(repo)).toEqual({});
    expect(readPublished(repo)?.commit).toBe(third);
  });

  test("a success is one line on the Ship's Log with the commit and wakes no one", async () => {
    const repo = makeRepo();
    const tip = commit(repo, "docs/manuals/user/README.md", "# 1\n");
    await runAutoPublishJob(repo, tip, {
      places: { places: [okPlace([])], skipped: [] },
    });
    const log = events(repo).filter((e) => e.kind === DOCS_PUBLISH_EVENT);
    expect(log.length).toBe(1);
    expect(String(log[0]?.data?.line)).toContain(tip.slice(0, 7));
    expect(log[0]?.data?.commit).toBe(tip);
    expect(wakeFromRecord("p", log[0] as never)).toBeUndefined();
    expect(events(repo).some((e) => e.data?.state === "failed")).toBe(false);
  });

  test("a failed publish wakes the First Mate once", async () => {
    const repo = makeRepo();
    const tip = commit(repo, "docs/manuals/user/README.md", "# 1\n");
    await runAutoPublishJob(repo, tip, {
      places: { places: [noDocker], skipped: [] },
    });
    const failed = events(repo).filter((e) => e.data?.state === "failed");
    expect(failed.length).toBe(1);
    expect(String(failed[0]?.data?.line)).toContain("Docker");
    expect(String(failed[0]?.data?.line)).toContain(tip.slice(0, 7));
    expect(wakeFromRecord("p", failed[0] as never)?.state).toBe("failed");
    expect(readPublished(repo)?.commit).not.toBe(tip);
    expect(readAutoState(repo)).toEqual({});
  });

  test("with the switch off, the manuals change asks the owner and publishes nothing", async () => {
    const repo = makeRepo("[docs]\nauto_publish = false");
    const start = git(repo, "rev-parse", "main");
    commit(repo, "docs/manuals/user/README.md", "# 1\n");
    const started: string[] = [];
    const r = await syncDocs(repo, {
      start,
      raises: true,
      spawnJob: (_root, c) => void started.push(c),
    });
    expect(r.outcome).toBe("opened");
    expect(started).toEqual([]);
    expect(docsHolds(repo).length).toBe(1);
  });
});
