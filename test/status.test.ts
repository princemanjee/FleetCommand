import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { sendInbox } from "../src/inbox.ts";
import { appendEvent } from "../src/ledger.ts";
import {
  ago,
  clip,
  openItems,
  readStatus,
  readTimeline,
  renderStatus,
  runStatusCommand,
  taskOfActor,
  writeStatusFile,
} from "../src/status.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-status-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const gitEnv = { ...process.env, GIT_CONFIG_COUNT: "0" };
function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const o = { mirrorDir: null };
const fleetHome = join(base, "fleet-home");
let n = 0;

function task(id: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    level: "task",
    parent: "P1.SS1.SH1",
    title: `title of ${id}`,
    status,
    desc: "",
    ref: Number(id.split("T").pop()),
    after: [],
    priority: "normal",
    ...extra,
  };
}

/** A commissioned repo with a plan of one Ship and the given tasks. */
function sampleRepo(tasks: ReturnType<typeof task>[]): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  commission(dir, { fleetHome });
  const items = [
    {
      id: "P1",
      level: "epic",
      parent: null,
      title: "P",
      status: "doing",
      desc: "",
    },
    {
      id: "P1.SS1",
      level: "feature",
      parent: "P1",
      title: "S",
      status: "doing",
      desc: "",
    },
    {
      id: "P1.SS1.SH1",
      level: "sprint",
      parent: "P1.SS1",
      title: "Sh",
      status: "doing",
      desc: "",
    },
    ...tasks,
  ];
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    JSON.stringify({
      title: "t",
      project: "p",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items,
    }),
  );
  return dir;
}

const rep = (root: string, actor: string, data: Record<string, unknown>) =>
  appendEvent(root, { kind: "ship.report", actor, data }, o);

describe("helpers", () => {
  test("a berth actor names its task in any case", () => {
    const ids = ["P1.SS1.SH1.T1", "P1.SS1.SH1.T2"];
    expect(taskOfActor("cmd-P1.SS1.SH1.T2", ids)).toBe("P1.SS1.SH1.T2");
    expect(taskOfActor("cmd-p1.ss1.sh1.t1", ids)).toBe("P1.SS1.SH1.T1");
    expect(taskOfActor("first-mate", ids)).toBeUndefined();
    expect(taskOfActor(undefined, ids)).toBeUndefined();
  });

  test("ago and clip keep the text short", () => {
    const now = new Date("2026-11-28T12:00:00Z");
    expect(ago("2026-11-28T11:59:40Z", now)).toBe("just now");
    expect(ago("2026-11-28T11:15:00Z", now)).toBe("45m ago");
    expect(ago("2026-11-28T02:00:00Z", now)).toBe("10h ago");
    expect(ago("2026-11-20T12:00:00Z", now)).toBe("8d ago");
    expect(clip("a\n  b")).toBe("a b");
    expect(clip("x".repeat(200), 10)).toHaveLength(10);
  });

  test("a resolved report closes the open item with its key only", () => {
    const r = (state: string, key: string, line: string, ts: string) => ({
      v: 1 as const,
      id: line,
      ts,
      kind: "ship.report",
      data: { state, key, line },
    });
    const open = openItems([
      r("needs-decision", "a", "which way", "2026-11-28T01:00:00Z"),
      r("blocked", "b", "no login", "2026-11-28T02:00:00Z"),
      r("resolved", "a", "went left", "2026-11-28T03:00:00Z"),
    ]);
    expect(open.map((x) => x.key)).toEqual(["b"]);
    expect(open[0]?.state).toBe("blocked");
  });
});

describe("readStatus", () => {
  test("in-flight tasks carry their last report, open items and newer order", async () => {
    const root = sampleRepo([
      task("P1.SS1.SH1.T1", "doing"),
      task("P1.SS1.SH1.T2", "blocked", {
        blocked_reason: "waiting on a login",
      }),
      task("P1.SS1.SH1.T3", "done"),
      task("P1.SS1.SH1.T4", "backlog"),
    ]);
    await rep(root, "cmd-P1.SS1.SH1.T1", {
      state: "working",
      line: "building the parser",
    });
    await rep(root, "cmd-P1.SS1.SH1.T1", {
      state: "needs-decision",
      line: "keep the old flag?",
      key: "old-flag",
      status: "open",
    });
    await rep(root, "cmd-P1.SS1.SH1.T3", {
      state: "done",
      line: "parser shipped",
    });
    await rep(root, "cmd-P1.SS1.SH1.T3", {
      state: "resolved",
      line: "kept the flag",
      key: "k",
    });
    await appendEvent(
      root,
      {
        kind: "ship.merge",
        actor: "fleetctl",
        data: { task: "P1.SS1.SH1.T3", branch: "main" },
      },
      o,
    );
    await sendInbox(root, "P1.SS1.SH1.T2", "use the stand-in login", {
      from: "first-mate",
    });

    const s = readStatus(root, {});
    expect(s.inFlight.map((t) => t.id)).toEqual([
      "P1.SS1.SH1.T1",
      "P1.SS1.SH1.T2",
    ]);
    expect(s.queued).toBe(1);
    const t1 = s.inFlight[0];
    expect(t1?.last?.state).toBe("needs-decision");
    expect(t1?.open.map((x) => x.key)).toEqual(["old-flag"]);
    const t2 = s.inFlight[1];
    expect(t2?.last).toBeUndefined();
    expect(t2?.blockedReason).toBe("waiting on a login");
    expect(t2?.lastOrder?.line).toBe("use the stand-in login");
    expect(t2?.lastOrder?.from).toBe("first-mate");
    expect(s.decided.map((d) => d.line)).toEqual(["kept the flag"]);
    expect(s.finished.map((f) => f.how).sort()).toEqual(["done", "merged"]);

    const text = renderStatus(s, new Date()).join("\n");
    expect(text).toContain("2 in flight, 1 queued, 1 open in tasks");
    expect(text).toContain(
      "P1.SS1.SH1.T1 [doing] needs-decision just now: keep the old flag?",
    );
    expect(text).toContain("OPEN needs-decision old-flag");
    expect(text).toContain("blocked because: waiting on a login");
    expect(text).toContain(
      "last order just now from first-mate (not yet read): use the stand-in login",
    );
    expect(text).toContain("P1.SS1.SH1.T3 resolved: kept the flag");
    expect(text).toContain("P1.SS1.SH1.T3 done: parser shipped");
  });

  test("decided and finished keep to the window", async () => {
    const root = sampleRepo([task("P1.SS1.SH1.T1", "done")]);
    await rep(root, "cmd-P1.SS1.SH1.T1", { state: "done", line: "old news" });
    const later = new Date(Date.now() + 48 * 3_600_000);
    expect(readStatus(root, { now: later }).finished).toEqual([]);
    expect(
      readStatus(root, { now: later, sinceHours: 72 }).finished,
    ).toHaveLength(1);
  });

  test("only the newest done per task is listed", async () => {
    const root = sampleRepo([task("P1.SS1.SH1.T1", "review")]);
    await rep(root, "cmd-P1.SS1.SH1.T1", { state: "done", line: "batch 1" });
    await rep(root, "cmd-P1.SS1.SH1.T1", { state: "done", line: "batch 2" });
    expect(readStatus(root).finished.map((f) => f.line)).toEqual(["batch 2"]);
  });

  test("a repo with no plan has nothing in flight", () => {
    const dir = join(base, `bare${n++}`);
    mkdirSync(dir);
    git(dir, "init", "-q");
    commission(dir, { fleetHome });
    const s = readStatus(dir);
    expect(s.inFlight).toEqual([]);
    expect(s.waiting).toEqual([]);
  });
});

describe("timeline and the status file", () => {
  test("one task's reports and orders in time order", async () => {
    const root = sampleRepo([task("P1.SS1.SH1.T1", "doing")]);
    await rep(root, "cmd-P1.SS1.SH1.T1", { state: "working", line: "first" });
    await Bun.sleep(5);
    await sendInbox(root, "P1.SS1.SH1.T1", "then this", { from: "first-mate" });
    await Bun.sleep(5);
    await rep(root, "cmd-P1.SS1.SH1.T1", { state: "working", line: "second" });
    const t = readTimeline(root, "p1.ss1.sh1.t1");
    expect(t.entries.map((e) => e.line)).toEqual([
      "first",
      "then this",
      "second",
    ]);
    expect(t.entries[1]?.kind).toBe("order");
    expect(() => readTimeline(root, "P1.SS1.SH1.T9")).toThrow("no task");
  });

  test("writeStatusFile writes .fleet/status.md", async () => {
    const root = sampleRepo([task("P1.SS1.SH1.T1", "doing")]);
    await rep(root, "cmd-P1.SS1.SH1.T1", { state: "working", line: "on it" });
    const file = writeStatusFile(root);
    expect(file).toBe(join(root, ".fleet", "status.md"));
    const md = readFileSync(file, "utf8");
    expect(md).toContain("where things are");
    expect(md).toContain("P1.SS1.SH1.T1 [doing] working just now: on it");
  });

  test("fleetctl report from a berth rewrites the status file", async () => {
    const root = sampleRepo([task("P1.SS1.SH1.T1", "doing")]);
    writeFileSync(join(root, "a.txt"), "a\n");
    git(root, "add", ".");
    git(
      root,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-qm",
      "init",
    );
    const berth = join(root, ".fleet", "spacedock", "cmd-P1.SS1.SH1.T1");
    git(root, "worktree", "add", "-q", "-b", "fleet/cmd/P1.SS1.SH1.T1", berth);
    const cwd = process.cwd();
    const out: string[] = [];
    try {
      process.chdir(berth);
      expect(
        await main(
          ["report", "working", "reading the parser"],
          (l) => out.push(l),
          () => {},
        ),
      ).toBe(0);
    } finally {
      process.chdir(cwd);
    }
    const file = join(root, ".fleet", "status.md");
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toContain(
      "working just now: reading the parser",
    );
  });
});

describe("fleetctl status", () => {
  test("--root prints one spacedock; --json and --task work; bad flags are refused", async () => {
    const root = sampleRepo([task("P1.SS1.SH1.T1", "doing")]);
    await rep(root, "cmd-P1.SS1.SH1.T1", {
      state: "blocked",
      line: "no key",
      key: "key",
    });
    const out: string[] = [];
    const err: string[] = [];
    const io = {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
    };
    expect(await runStatusCommand(["--root", root], io)).toBe(0);
    expect(out.join("\n")).toContain("OPEN blocked key");

    out.length = 0;
    expect(await runStatusCommand(["--root", root, "--json"], io)).toBe(0);
    const docs = JSON.parse(out.join("\n"));
    expect(docs[0].inFlight[0].open[0].key).toBe("key");

    out.length = 0;
    expect(
      await runStatusCommand(["--root", root, "--task", "P1.SS1.SH1.T1"], io),
    ).toBe(0);
    expect(out[0]).toContain("P1.SS1.SH1.T1 [doing, normal]");

    expect(await runStatusCommand(["--since", "0"], io)).toBe(2);
    expect(await runStatusCommand(["--bogus"], io)).toBe(2);
    expect(await runStatusCommand(["--root"], io)).toBe(2);
  });

  test("with no --root it reads every registered spacedock and --write writes each file", async () => {
    const home = join(base, `fh${n++}`);
    const a = join(base, `multi${n++}`);
    mkdirSync(a);
    git(a, "init", "-q");
    commission(a, { fleetHome: home });
    writeFileSync(
      join(a, ".fleet", "ledger", "plan.json"),
      readFileSync(
        join(
          sampleRepo([task("P1.SS1.SH1.T1", "doing")]),
          ".fleet",
          "ledger",
          "plan.json",
        ),
      ),
    );
    const out: string[] = [];
    const io = {
      out: (l: string) => out.push(l),
      err: () => {},
      fleetHome: home,
    };
    expect(await runStatusCommand(["--write"], io)).toBe(0);
    expect(out.join("\n")).toContain("1 in flight");
    expect(existsSync(join(a, ".fleet", "status.md"))).toBe(true);
  });
});
