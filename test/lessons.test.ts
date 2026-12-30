// Plan task P15.SS3.SH1.T1: lessons. `fleetctl lesson add|list|rm` and their ledger kinds, the Hindsight
// client against a fake Hindsight on a local port (retain, list, delete, the offline queue while it is down),
// the MemPalace drawer, corrections becoming proposed lessons, and the lessons block in the First Mate's wake.
// Nothing here touches the real Hindsight, MemPalace or fleet home. The same command in PowerShell and zsh:
// bun test test/lessons.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { flushHindsightQueue, readHindsightQueue } from "../src/hindsight.ts";
import { installFirstMateHook, WAKE_COMPACT_COMMAND } from "../src/hq.ts";
import { readLedger } from "../src/ledger.ts";
import {
  answeredAgainstRecommendation,
  isOwnerCorrection,
} from "../src/lesson-corrections.ts";
import {
  formatLessonsBlock,
  lessonsDelta,
  lessonsWakeBlock,
  readLessonsSent,
  resetLessonsSent,
} from "../src/lesson-wake.ts";
import {
  addLesson,
  fleetLessonsLedgerPath,
  type Lesson,
  listLocalLessons,
  loadActiveLessons,
  removeLesson,
} from "../src/lessons.ts";
import { say } from "../src/mailbox.ts";
import type { Hold, Plan } from "../src/plan-store.ts";
import { planPath } from "../src/plan-store.ts";
import {
  deliverWakes,
  enqueueWake,
  FIRST_MATE_ROLE,
  ROLE_LABEL,
  stopHookOutput,
  wakeQueuePaths,
} from "../src/wake-queue.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-lesson-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function newHome(name: string): { fleetHome: string; home: string } {
  const root = join(base, name);
  const fleetHome = join(root, "fleet-home");
  mkdirSync(fleetHome, { recursive: true });
  return { fleetHome, home: root };
}

// ---------------------------------------------------------------------------
// A fake Hindsight: the endpoints the client uses, keyed by bank and document id.

interface Doc {
  id: string;
  content: string;
  metadata: Record<string, string>;
  tags: string[];
  created_at: string;
}

interface FakeHindsight {
  port: number;
  url: string;
  banks: Map<string, Map<string, Doc>>;
  stop(): Promise<void>;
  start(): Promise<void>;
}

async function fakeHindsight(): Promise<FakeHindsight> {
  const banks = new Map<string, Map<string, Doc>>();
  const bank = (id: string) => {
    let b = banks.get(id);
    if (b === undefined) {
      b = new Map();
      banks.set(id, b);
    }
    return b;
  };
  let server: Server | undefined;
  let port = 0;
  const handler = (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
  ) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      const body =
        chunks.length === 0
          ? undefined
          : JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const send = (status: number, value: unknown) => {
        res.statusCode = status;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(value));
      };
      if (url.pathname === "/health") return send(200, { status: "healthy" });
      const m =
        /^\/v1\/default\/banks\/([^/]+)(\/memories(?:\/recall)?|\/documents(?:\/([^/]+))?)?$/.exec(
          url.pathname,
        );
      if (m === null) return send(404, { detail: "not found" });
      const b = bank(decodeURIComponent(m[1] as string));
      const rest = m[2];
      if (rest === undefined && req.method === "PUT")
        return send(200, { bank_id: m[1] });
      if (rest === "/memories" && req.method === "POST") {
        for (const it of body.items) {
          b.set(it.document_id, {
            id: it.document_id,
            content: it.content,
            metadata: it.metadata,
            tags: it.tags,
            created_at: it.timestamp,
          });
        }
        return send(200, { success: true, items_count: body.items.length });
      }
      if (rest === "/memories/recall" && req.method === "POST") {
        const q = String(body.query).toLowerCase();
        return send(200, {
          results: [...b.values()]
            .filter((d) =>
              q.split(/\s+/).some((w) => d.content.toLowerCase().includes(w)),
            )
            .map((d) => ({
              id: `u-${d.id}`,
              text: d.content,
              document_id: d.id,
              metadata: d.metadata,
              tags: d.tags,
            })),
        });
      }
      if (rest === "/documents" && req.method === "GET")
        return send(200, {
          items: [...b.values()].map((d) => ({
            id: d.id,
            bank_id: m[1],
            created_at: d.created_at,
            document_metadata: d.metadata,
            tags: d.tags,
          })),
          total: b.size,
          limit: 1000,
          offset: 0,
        });
      if (m[3] !== undefined && req.method === "DELETE") {
        const id = decodeURIComponent(m[3]);
        if (!b.has(id)) return send(404, { detail: "no document" });
        b.delete(id);
        return send(200, { success: true });
      }
      send(405, { detail: "method" });
    });
  };
  const start = () =>
    new Promise<void>((resolve) => {
      server = createServer(handler);
      server.listen(port, "127.0.0.1", () => {
        port = (server?.address() as { port: number }).port;
        resolve();
      });
    });
  await start();
  return {
    get port() {
      return port;
    },
    get url() {
      return `http://127.0.0.1:${port}`;
    },
    banks,
    start,
    stop: () =>
      new Promise<void>((resolve) => {
        server?.closeAllConnections();
        server?.close(() => resolve());
      }),
  };
}

async function run(args: string[], cwd: string, env: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  const prevCwd = process.cwd();
  process.chdir(cwd);
  try {
    const code = await main(
      args,
      (l) => out.push(l),
      (l) => err.push(l),
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    process.chdir(prevCwd);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function lessonRecords(fleetHome: string) {
  const f = fleetLessonsLedgerPath({ fleetHome });
  return existsSync(f) ? readLedger(f).records : [];
}

// ---------------------------------------------------------------------------

describe("fleetctl lesson add, list and rm", () => {
  test("add and rm append memory.lesson and memory.lesson_removed; list shows what is active", async () => {
    const h = newHome("cli");
    const cwd = mkdtempSync(join(base, "cwd-"));
    const env = {
      FLEET_HOME: h.fleetHome,
      FLEETCTL_NO_HINDSIGHT: "1",
    };
    const added = await run(
      [
        "lesson",
        "add",
        "Never",
        "push",
        "to",
        "main",
        "--meaning",
        "Commanders work on their task branch only",
        "--id",
        "L-cli1",
        "--json",
      ],
      cwd,
      env,
    );
    expect(added.err).toBe("");
    expect(added.code).toBe(0);
    const j = JSON.parse(added.out);
    expect(j.lesson).toMatchObject({
      id: "L-cli1",
      scope: "fleet",
      target: "fleet",
      words: "Never push to main",
      meaning: "Commanders work on their task branch only",
      source: "owner",
    });
    expect(lessonRecords(h.fleetHome).map((r) => r.kind)).toEqual([
      "memory.lesson",
    ]);

    const task = await run(
      [
        "lesson",
        "add",
        "Use the Mac for Docker",
        "--scope",
        "task",
        "--target",
        "P9.SS1.SH1.T1",
        "--id",
        "L-cli2",
      ],
      cwd,
      env,
    );
    expect(task.code).toBe(0);
    expect(task.out).toContain("added lesson L-cli2 [task/P9.SS1.SH1.T1]");

    const missing = await run(
      ["lesson", "add", "no target", "--scope", "project"],
      cwd,
      env,
    );
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("needs a --target");

    const listed = await run(["lesson", "list"], cwd, env);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain("L-cli1  [fleet/fleet]");
    expect(listed.out).toContain("L-cli2  [task/P9.SS1.SH1.T1]");

    const scoped = await run(
      ["lesson", "list", "--scope", "task", "--json"],
      cwd,
      env,
    );
    expect(JSON.parse(scoped.out).lessons.map((l: Lesson) => l.id)).toEqual([
      "L-cli2",
    ]);

    const rm = await run(
      ["lesson", "rm", "L-cli1", "--reason", "replaced"],
      cwd,
      env,
    );
    expect(rm.code).toBe(0);
    expect(rm.out).toBe("removed lesson L-cli1");
    const kinds = lessonRecords(h.fleetHome).map((r) => r.kind);
    expect(kinds).toEqual([
      "memory.lesson",
      "memory.lesson",
      "memory.lesson_removed",
    ]);
    const after = await run(["lesson", "list"], cwd, env);
    expect(after.out).not.toContain("L-cli1");
    expect(after.out).toContain("L-cli2");
  });

  test("a lesson in a commissioned repository is written to its ledger", async () => {
    const h = newHome("repo-ledger");
    const repo = join(h.home, "repo");
    mkdirSync(repo, { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: repo });
    commission(repo, { fleetHome: h.fleetHome });
    const r = await addLesson(
      { scope: "project", words: "Keep plans out of the public repo" },
      { ...h, root: repo, syncHindsight: false, syncMemPalace: false },
    );
    expect(r.lesson.target).not.toBe("");
    const recs = readLedger(
      join(repo, ".fleet", "ledger", "events.jsonl"),
    ).records.filter((x) => x.kind === "memory.lesson");
    expect(recs).toHaveLength(1);
    expect(recs[0]?.data).toMatchObject({ id: r.lesson.id, scope: "project" });
  });
});

describe("Hindsight and MemPalace", () => {
  test("a lesson is retained in Hindsight and filed as a MemPalace drawer; another Sector reads it back", async () => {
    const hs = await fakeHindsight();
    try {
      const h = newHome("hs-ok");
      const drawers: { wing: string; room: string; content: string }[] = [];
      const r = await addLesson(
        {
          id: "L-hs1",
          scope: "fleet",
          words: "Docker runs on the Mac only",
        },
        {
          ...h,
          baseUrl: hs.url,
          fileMemPalace: async (d) => {
            drawers.push(d);
            return {
              status: "filed",
              id: "drawer-1",
              wing: d.wing,
              room: d.room,
            };
          },
        },
      );
      expect(r.hindsight.status).toBe("retained");
      expect(r.mempalace.status).toBe("filed");
      const doc = hs.banks.get("fleet-lessons")?.get("L-hs1");
      expect(doc?.metadata).toMatchObject({
        lesson_id: "L-hs1",
        scope: "fleet",
        words: "Docker runs on the Mac only",
      });
      expect(doc?.tags).toContain("lesson");
      expect(drawers).toHaveLength(1);
      expect(drawers[0]).toMatchObject({
        wing: "fleet-lessons",
        room: "fleet",
      });
      expect(drawers[0]?.content).toContain(
        "Words: Docker runs on the Mac only",
      );
      expect(readHindsightQueue(h)).toEqual([]);

      // Another Sector's fleet home has no local record: it reads the lesson from Hindsight.
      const other = newHome("hs-other");
      const got = await loadActiveLessons({
        ...other,
        baseUrl: hs.url,
        allSpacedocks: true,
      });
      expect(got.hindsightReachable).toBe(true);
      expect(got.lessons.map((l) => l.id)).toEqual(["L-hs1"]);

      const recall = await run(
        ["lesson", "recall", "docker", "--hindsight-url", hs.url],
        mkdtempSync(join(base, "cwd-")),
        { FLEET_HOME: other.fleetHome },
      );
      expect(recall.code).toBe(0);
      expect(recall.out).toContain("L-hs1");

      const rm = await removeLesson("L-hs1", { ...h, baseUrl: hs.url });
      expect(rm.hindsight.status).toBe("deleted");
      expect(hs.banks.get("fleet-lessons")?.has("L-hs1")).toBe(false);
    } finally {
      await hs.stop();
    }
  });

  test("with Hindsight down the lesson queues, and is sent when it returns", async () => {
    const hs = await fakeHindsight();
    await hs.stop();
    try {
      const h = newHome("hs-down");
      const r = await addLesson(
        {
          id: "L-q1",
          scope: "fleet",
          words: "Ask once, on the Decisions page",
        },
        { ...h, baseUrl: hs.url, syncMemPalace: false, timeoutMs: 2000 },
      );
      expect(r.hindsight.status).toBe("queued");
      expect(r.hindsight.waiting).toBe(1);
      // The ledger has it even while Hindsight is down.
      expect(listLocalLessons(h).active.map((l) => l.id)).toEqual(["L-q1"]);
      const q = readHindsightQueue(h);
      expect(q).toHaveLength(1);
      expect(q[0]).toMatchObject({ op: "retain", bank: "fleet-lessons" });

      const still = await flushHindsightQueue({
        ...h,
        baseUrl: hs.url,
        timeoutMs: 2000,
      });
      expect(still.sent).toEqual([]);
      expect(still.waiting).toBe(1);

      await hs.start();
      const sent = await flushHindsightQueue({ ...h, baseUrl: hs.url });
      expect(sent.sent).toHaveLength(1);
      expect(sent.waiting).toBe(0);
      expect(hs.banks.get("fleet-lessons")?.get("L-q1")?.metadata.words).toBe(
        "Ask once, on the Decisions page",
      );
      expect(readHindsightQueue(h)).toEqual([]);
    } finally {
      await hs.stop();
    }
  });
});

// ---------------------------------------------------------------------------

function plan(T: string): Plan {
  return {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      {
        id: "P1",
        level: "epic",
        parent: null,
        title: "e",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1",
        level: "feature",
        parent: "P1",
        title: "f",
        status: "doing",
        desc: "",
      },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        parent: "P1.SS1",
        title: "s",
        status: "doing",
        desc: "",
      },
      {
        id: T,
        level: "task",
        parent: "P1.SS1.SH1",
        title: "Build it",
        status: "doing",
        desc: "",
        ref: 1,
        after: [],
        priority: "normal",
      },
    ],
  } as Plan;
}

function proposals(repo: string) {
  return readLedger(
    join(repo, ".fleet", "ledger", "events.jsonl"),
  ).records.filter((r) => r.kind === "memory.lesson_proposed");
}

describe("corrections become proposed lessons", () => {
  test("which answers are against the recommendation", () => {
    const hold = (chosen: string[], words = "w"): Hold =>
      ({
        origin: "x",
        prompt: "q",
        options: [
          { text: "a", recommended: true, reason: "r" },
          { text: "b", recommended: false, reason: "r" },
        ],
        reasons: "",
        state: "answered",
        answer: {
          option: chosen.join("; ") || "custom",
          words,
          at: "",
          chosen,
        },
      }) as Hold;
    expect(answeredAgainstRecommendation(hold(["a"]))).toBe(false);
    expect(answeredAgainstRecommendation(hold(["b"]))).toBe(true);
    expect(answeredAgainstRecommendation(hold([], "do something else"))).toBe(
      true,
    );
    expect(
      answeredAgainstRecommendation(
        hold([], "closed by the worker's resolved report: fixed"),
      ),
    ).toBe(false);
    expect(
      isOwnerCorrection("admiral", "first-mate", "Never ask me twice"),
    ).toBe(true);
    expect(
      isOwnerCorrection("admiral", "first-mate", "How is P15 going?"),
    ).toBe(false);
    expect(isOwnerCorrection("first-mate", "admiral", "never mind")).toBe(
      false,
    );
  });

  test("a decision answered against the recommendation, a rejected Task and the owner's words each propose a lesson", async () => {
    const h = newHome("corr");
    const repo = join(h.home, "repo");
    mkdirSync(repo, { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: repo });
    commission(repo, { fleetHome: h.fleetHome });
    const T = "P1.SS1.SH1.T1";
    mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
    await Bun.write(planPath(repo), `${JSON.stringify(plan(T), null, 1)}\n`);
    registerSpacedock({
      fleetHome: h.fleetHome,
      spacedock: { name: "repo", path: repo },
    });
    const env = { FLEET_HOME: h.fleetHome, FLEETCTL_NO_LESSON_PROPOSALS: "0" };
    const root = ["--root", repo];

    // Answered with the recommendation: no lesson.
    let r = await run(
      [
        "hold",
        T,
        ...root,
        "--prompt",
        "Which store?",
        "--option",
        "sqlite",
        "--reason",
        "one file",
        "--option",
        "files",
        "--reason",
        "plain",
        "--recommend",
        "1",
      ],
      repo,
      env,
    );
    expect(r.code).toBe(0);
    r = await run(["answer", `${T}.D1`, "--option", "1", ...root], repo, env);
    expect(r.code).toBe(0);
    expect(proposals(repo)).toHaveLength(0);

    // Answered against it: a proposed lesson with the owner's words.
    r = await run(
      [
        "hold",
        T,
        ...root,
        "--prompt",
        "Where do tests run?",
        "--option",
        "the PC",
        "--reason",
        "here",
        "--option",
        "the Mac",
        "--reason",
        "Docker",
        "--recommend",
        "1",
      ],
      repo,
      env,
    );
    expect(r.code).toBe(0);
    r = await run(
      [
        "answer",
        `${T}.D2`,
        "--option",
        "2",
        "--words",
        "Docker is Mac only",
        ...root,
      ],
      repo,
      env,
    );
    expect(r.code).toBe(0);
    let p = proposals(repo);
    expect(p).toHaveLength(1);
    expect(p[0]?.data).toMatchObject({
      id: `P-${T}.D2`,
      scope: "project",
      words: "Docker is Mac only",
      source: `decision:${T}.D2`,
    });
    expect(String(p[0]?.data?.meaning)).toContain(
      'over the recommended "the PC"',
    );

    // A rejected Task's words.
    r = await run(
      ["task", "reject", T, "The", "check", "was", "never", "run", ...root],
      repo,
      env,
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    p = proposals(repo);
    expect(p).toHaveLength(2);
    expect(p[1]?.data).toMatchObject({
      scope: "task",
      target: T,
      words: "The check was never run",
      source: `reject:${T}`,
    });

    // The owner's words to the First Mate: a correction proposes, a question does not.
    process.env.FLEETCTL_NO_LESSON_PROPOSALS = "0";
    try {
      await say(repo, "admiral", "first-mate", "How is it going?", {
        home: h.home,
        mirrorDir: null,
      });
      const m = await say(
        repo,
        "admiral",
        "first-mate",
        "Stop asking me about obvious recommendations, elect them",
        { home: h.home, mirrorDir: null },
      );
      p = proposals(repo);
      expect(p).toHaveLength(3);
      expect(p[2]?.data).toMatchObject({
        scope: "fleet",
        target: "fleet",
        source: `say:${m.id}`,
      });
    } finally {
      process.env.FLEETCTL_NO_LESSON_PROPOSALS = "1";
    }

    // Proposals are listed and can be approved into lessons.
    const listed = await run(["lesson", "list", "--proposed", "--json"], repo, {
      FLEET_HOME: h.fleetHome,
    });
    expect(JSON.parse(listed.out).proposed).toHaveLength(3);
    const ok = await run(
      [
        "lesson",
        "approve",
        `P-${T}.D2`,
        "--no-hindsight",
        "--no-mempalace",
        ...root,
      ],
      repo,
      { FLEET_HOME: h.fleetHome },
    );
    expect(ok.err).toBe("");
    expect(ok.code).toBe(0);
    const active = listLocalLessons({ ...h, root: repo }).active.map(
      (l) => l.id,
    );
    expect(active).toEqual([`P-${T}.D2`]);
  });
});

// ---------------------------------------------------------------------------

const L = (id: string, meaning: string): Lesson => ({
  id,
  scope: "fleet",
  target: "fleet",
  words: meaning,
  meaning,
  source: "owner",
  created: "2026-12-18T00:00:00.000Z",
});

describe("the lessons block in the wake", () => {
  test("full set first, then +, ~ and - deltas; an unchanged set adds nothing", () => {
    const first = lessonsDelta([L("L-1", "one"), L("L-2", "two")], undefined);
    expect(first.full).toBe(true);
    expect(formatLessonsBlock(first)).toBe(
      "Lessons (precedents, never permission; the full set, 2): L-1 [fleet/fleet] one | L-2 [fleet/fleet] two.",
    );
    const same = lessonsDelta([L("L-1", "one"), L("L-2", "two")], first.next);
    expect(formatLessonsBlock(same)).toBe("");
    const moved = lessonsDelta(
      [L("L-1", "one, changed"), L("L-3", "three")],
      first.next,
    );
    expect(formatLessonsBlock(moved)).toBe(
      "Lessons changed (precedents, never permission): + L-3 [fleet/fleet] three | ~ L-1 [fleet/fleet] one, changed | - L-2.",
    );
    // Hindsight out of reach: a lesson known only there is not reported gone.
    const kept = lessonsDelta([L("L-1", "one")], first.next, {
      keepUnseen: true,
      removedIds: new Set(),
    });
    expect(formatLessonsBlock(kept)).toBe("");
    expect(Object.keys(kept.next).sort()).toEqual(["L-1", "L-2"]);
    expect(formatLessonsBlock(lessonsDelta([], undefined))).toBe("");
  });

  test("the next First Mate wake after a lesson is added carries a '+' line; compaction sends the full set again", async () => {
    const h = newHome("wake");
    const o = { ...h, syncHindsight: false, syncMemPalace: false };
    await addLesson({ id: "L-w1", scope: "fleet", words: "first rule" }, o);
    const paths = wakeQueuePaths(h.fleetHome);
    const report = (line: string) => {
      const e = {
        id: `w-${Math.random()}`,
        ts: new Date().toISOString(),
        spacedock: "p",
        actor: "berth-a",
        state: "blocked",
        line,
        reason: "report",
      };
      enqueueWake(paths, e as never);
    };
    const sent: string[] = [];
    const client = {
      call: (async (method: string, params: { text?: string }) => {
        if (method === "terminal.list")
          return {
            terminals: [
              {
                address: "t1",
                argv: [],
                cols: 80,
                created_ms: 0,
                cwd: "/",
                labels: { [ROLE_LABEL]: FIRST_MATE_ROLE },
                rows: 24,
                screen: "",
                state: "live",
                status: { state: "idle" },
              },
            ],
            hidden_finished: 0,
            machines: [],
          };
        // What a real idle agent shows: its empty prompt.
        if (method === "terminal.read")
          return { text: "──────────────────────\n❯ \n──────────────────────" };
        if (method === "terminal.send") {
          sent.push(params.text as string);
          return { turn: 1 };
        }
        return {};
      }) as never,
    };
    const lessons = () => lessonsWakeBlock(o);

    report("one");
    await deliverWakes(client, paths, { lessons });
    expect(sent[0]).toContain(
      "Lessons (precedents, never permission; the full set, 1): L-w1 [fleet/fleet] first rule.",
    );

    report("two");
    await deliverWakes(client, paths, { lessons });
    expect(sent[1]).not.toContain("Lessons");

    await addLesson({ id: "L-w2", scope: "fleet", words: "second rule" }, o);
    report("three");
    await deliverWakes(client, paths, { lessons });
    expect(sent[2]).toContain(
      "Lessons changed (precedents, never permission): + L-w2 [fleet/fleet] second rule.",
    );

    await removeLesson("L-w1", o);
    report("four");
    const hook = JSON.parse(
      stopHookOutput(paths, undefined, (await lessonsWakeBlock(o)).text),
    );
    expect(hook.reason).toContain(
      "Lessons changed (precedents, never permission): - L-w1.",
    );

    // The hook's text was not committed here, so the removal is still owed to the next wake.
    expect(readLessonsSent(h.fleetHome)).toMatchObject({
      "L-w1": expect.any(String),
    });

    resetLessonsSent(h.fleetHome);
    report("five");
    await deliverWakes(client, paths, { lessons });
    expect(sent[3]).toContain(
      "the full set, 1): L-w2 [fleet/fleet] second rule.",
    );
  });

  test("the First Mate's folder gets the compaction hook beside the Stop hook, once", () => {
    const dir = join(base, "fm");
    installFirstMateHook(dir);
    installFirstMateHook(dir);
    const s = JSON.parse(
      readFileSync(join(dir, ".claude", "settings.json"), "utf8"),
    );
    expect(s.hooks.SessionStart).toEqual([
      { hooks: [{ type: "command", command: WAKE_COMPACT_COMMAND }] },
    ]);
    expect(s.hooks.Stop).toHaveLength(1);
  });

  test("fleetctl wake compact forgets what was sent", async () => {
    const h = newHome("compact");
    const o = { ...h, syncHindsight: false, syncMemPalace: false };
    await addLesson({ id: "L-c1", scope: "fleet", words: "x" }, o);
    (await lessonsWakeBlock(o)).commit();
    expect(readLessonsSent(h.fleetHome)).not.toBeUndefined();
    const r = await run(["wake", "compact"], h.home, {
      FLEET_HOME: h.fleetHome,
    });
    expect(r.code).toBe(0);
    expect(readLessonsSent(h.fleetHome)).toBeUndefined();
  });
});
