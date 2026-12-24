// Task P10.SS1.SH1.T153: a merge that changes the manuals publishes the docs update without opening a
// decision; the Ship's Log gets one line with the commit; the First Mate is woken once, only if the publish
// fails; no manuals change, no publish; one publish at a time, a second merge queues once; the charter's
// only `[docs] auto_publish = true` does this; absent or false asks. Throwaway repositories; the publish is a stand-in.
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
import { commission } from "../src/commission.ts";
import { readPublished, syncDocsDecision } from "../src/docs-publish.ts";
import {
  type AutoStarter,
  autoPublishOn,
  DOCS_PUBLISH_EVENT,
  DOCS_PUBLISH_FAILED_EVENT,
  readAutoState,
  runAutoPublish,
  syncDocs,
} from "../src/docs-publish-auto.ts";
import type { PublishPlace } from "../src/docs-publish-run.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { ADMIRAL, inbox } from "../src/mailbox.ts";
import { type PlanItem, requirePlan } from "../src/plan-store.ts";
import { wakeFromRecord } from "../src/wake-queue.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-docs-auto-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(dir: string, rel: string, text: string, subject: string) {
  const file = join(dir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  git(dir, "add", rel);
  git(dir, "commit", "-q", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}

let n = 0;
function repo(charterExtra = "[docs]\nauto_publish = true"): string {
  const dir = join(base, `repo${++n}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  commit(
    dir,
    "package.json",
    `${JSON.stringify({ name: "x", scripts: { "pages:publish": "echo" } })}\n`,
    "init",
  );
  commission(dir);
  if (charterExtra !== "")
    appendFileSync(join(dir, ".fleet", "ops.toml"), `\n${charterExtra}\n`);
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({ title: "t", project: "p", labels: { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" }, items: [] })}\n`,
  );
  return dir;
}

function records(dir: string, kind: string) {
  return readLedger(ledgerPath(dir)).records.filter((r) => r.kind === kind);
}

function openDocsHolds(dir: string): PlanItem[] {
  return requirePlan(dir).items.filter(
    (i) =>
      i.hold?.source?.startsWith("docs-publish:") &&
      i.hold.state !== "answered",
  );
}

/** A starter that records the commits it was asked to publish and says it runs (this very process). */
function starter(): { start: AutoStarter; started: string[] } {
  const started: string[] = [];
  return {
    started,
    start: (_root, c) => {
      started.push(c);
      return process.pid;
    },
  };
}

function place(
  built: string[],
  result: { code: number; output: string } = { code: 0, output: "ok" },
  during?: () => Promise<void>,
): PublishPlace {
  return {
    where: "this machine (pc)",
    docker: async () => ({ ok: true, why: "29.0.1" }),
    publish: async (c) => {
      built.push(c);
      if (during !== undefined) await during();
      return result;
    },
  };
}

const chat = (dir: string) =>
  inbox(dir, ADMIRAL).map((m) => `${m.from}: ${m.text}`);

describe("the docs update publishes itself", () => {
  // Task P30.SS1.SH1.T20: the result is said once; the one question appears only when a publish fails.
  test("a publish says its result once in the First Mate chat and closes an open docs question", async () => {
    const dir = repo();
    await syncDocs(dir, { autoStart: starter().start });
    const c1 = commit(dir, "docs/a.md", "a\n", "docs: a");
    await syncDocsDecision(dir, { raises: true });
    expect(openDocsHolds(dir)).toHaveLength(1);
    const run = () =>
      runAutoPublish(dir, c1, {
        places: { places: [place([])], skipped: [] },
      });
    await run();
    await run();
    expect(chat(dir)).toHaveLength(1);
    expect(chat(dir)[0]).toContain(
      `first-mate: Docs update published (${c1.slice(0, 7)})`,
    );
    expect(openDocsHolds(dir)).toEqual([]);
  });

  test("a failed publish asks, with one open question however often it fails", async () => {
    const dir = repo();
    await syncDocs(dir, { autoStart: starter().start });
    const fail = {
      places: {
        places: [place([], { code: 1, output: "boom" })],
        skipped: [],
      },
    };
    await runAutoPublish(dir, commit(dir, "docs/a.md", "a\n", "docs: a"), fail);
    await runAutoPublish(dir, commit(dir, "docs/b.md", "b\n", "docs: b"), fail);
    expect(openDocsHolds(dir)).toHaveLength(1);
    expect(chat(dir)).toEqual([]);
  });

  test("a manuals change starts one publish and opens no decision", async () => {
    const dir = repo();
    const s = starter();
    expect(autoPublishOn(dir)).toBe(true);
    // The first look sets the start; nothing changed since.
    expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe("none");
    const c1 = commit(dir, "docs/a.md", "a\n", "docs: a");
    const r = await syncDocs(dir, { autoStart: s.start });
    expect(r.outcome).toBe("started");
    expect(s.started).toEqual([c1]);
    expect(openDocsHolds(dir)).toEqual([]);
    expect(readAutoState(dir)?.state).toBe("running");
    // Looking again while it runs starts nothing more.
    expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe(
      "running",
    );
    expect(s.started).toEqual([c1]);
  });

  test("a change that is not to the manuals publishes nothing", async () => {
    const dir = repo();
    const s = starter();
    await syncDocs(dir, { autoStart: s.start });
    commit(dir, "src.txt", "code\n", "code only");
    expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe("none");
    expect(s.started).toEqual([]);
    expect(openDocsHolds(dir)).toEqual([]);
  });

  test("success writes one Ship's Log line with the commit and wakes no one", async () => {
    const dir = repo();
    await syncDocs(dir, { autoStart: starter().start });
    const c1 = commit(dir, "docs/a.md", "a\n", "docs: a");
    const built: string[] = [];
    const r = await runAutoPublish(dir, c1, {
      places: { places: [place(built)], skipped: [] },
    });
    expect(r.ok).toBe(true);
    expect(built).toEqual([c1]);
    const lines = records(dir, DOCS_PUBLISH_EVENT);
    expect(lines.length).toBe(1);
    expect(lines[0]?.data?.commit).toBe(c1);
    expect(String(lines[0]?.data?.line)).toContain(c1.slice(0, 7));
    expect(readPublished(dir)?.commit).toBe(c1);
    expect(readAutoState(dir)).toBeUndefined();
    expect(records(dir, DOCS_PUBLISH_FAILED_EVENT)).toEqual([]);
    for (const rec of readLedger(ledgerPath(dir)).records)
      expect(wakeFromRecord("p", rec)).toBeUndefined();
  });

  test("a failed publish wakes the First Mate once and is not retried until the branch moves", async () => {
    const dir = repo();
    await syncDocs(dir, { autoStart: starter().start });
    const c1 = commit(dir, "docs/a.md", "a\n", "docs: a");
    const before = readPublished(dir)?.commit;
    const r = await runAutoPublish(dir, c1, {
      places: {
        places: [place([], { code: 1, output: "[pages] boom" })],
        skipped: [],
      },
    });
    expect(r.ok).toBe(false);
    expect(readPublished(dir)?.commit).toBe(before as string);
    expect(records(dir, DOCS_PUBLISH_EVENT)).toEqual([]);
    const failed = records(dir, DOCS_PUBLISH_FAILED_EVENT);
    expect(failed.length).toBe(1);
    const wakes = readLedger(ledgerPath(dir))
      .records.map((rec) => wakeFromRecord("p", rec))
      .filter((w) => w !== undefined);
    expect(wakes.length).toBe(1);
    expect(wakes[0]?.state).toBe("failed");
    expect(wakes[0]?.line).toContain("boom");
    // Looking again at the same commit neither retries nor wakes again.
    const s = starter();
    expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe(
      "failed-before",
    );
    expect(s.started).toEqual([]);
    expect(records(dir, DOCS_PUBLISH_FAILED_EVENT).length).toBe(1);
    // The branch moves: it is tried again.
    const c2 = commit(dir, "docs/b.md", "b\n", "docs: b");
    expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe(
      "started",
    );
    expect(s.started).toEqual([c2]);
  });

  test("a merge while one runs queues once and is published afterwards, one at a time", async () => {
    const dir = repo();
    await syncDocs(dir, { autoStart: starter().start });
    const c1 = commit(dir, "docs/a.md", "a\n", "docs: a");
    const s = starter();
    expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe(
      "started",
    );
    // The job runs (this process); while it builds c1, two more manuals merges land.
    let c3 = "";
    const built: string[] = [];
    const during = async () => {
      commit(dir, "docs/b.md", "b\n", "docs: b");
      expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe(
        "queued",
      );
      c3 = commit(dir, "docs/c.md", "c\n", "docs: c");
      expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe(
        "queued",
      );
      during2 = async () => {};
    };
    let during2: (() => Promise<void>) | undefined = during;
    const p: PublishPlace = {
      where: "this machine (pc)",
      docker: async () => ({ ok: true, why: "29" }),
      publish: async (c) => {
        built.push(c);
        const f = during2;
        during2 = undefined;
        await f?.();
        return { code: 0, output: "ok" };
      },
    };
    await runAutoPublish(dir, c1, { places: { places: [p], skipped: [] } });
    // c1 first, then once more for the tip: never a third, never in parallel.
    expect(built).toEqual([c1, c3]);
    expect(s.started).toEqual([c1]);
    expect(records(dir, DOCS_PUBLISH_EVENT).length).toBe(2);
    expect(readPublished(dir)?.commit).toBe(c3);
    expect(readAutoState(dir)).toBeUndefined();
  });

  // T228: automatic publishing is not approved by default, so only an explicit true publishes.
  test("with no [docs] auto_publish it asks: one decision, no publish", async () => {
    const dir = repo("");
    const s = starter();
    expect(autoPublishOn(dir)).toBe(false);
    await syncDocs(dir, { autoStart: s.start });
    commit(dir, "docs/a.md", "a\n", "docs: a");
    expect((await syncDocs(dir, { autoStart: s.start })).outcome).toBe(
      "opened",
    );
    expect(s.started).toEqual([]);
    expect(openDocsHolds(dir).length).toBe(1);
  });

  test("[docs] auto_publish = false asks instead: one decision, no publish", async () => {
    const dir = repo("[docs]\nauto_publish = false");
    const s = starter();
    expect(autoPublishOn(dir)).toBe(false);
    await syncDocs(dir, { autoStart: s.start });
    commit(dir, "docs/a.md", "a\n", "docs: a");
    const r = await syncDocs(dir, { autoStart: s.start });
    expect(r.outcome).toBe("opened");
    expect(s.started).toEqual([]);
    expect(openDocsHolds(dir).length).toBe(1);
    expect(existsSync(join(dir, ".fleet", "pages", "auto-publish.json"))).toBe(
      false,
    );
  });
});
