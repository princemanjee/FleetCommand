// Task P29.SS2.SH1.T1: what an agent could not establish (`fleetctl report unknown`) is a question like any other (task
// P28.SS5.SH1.T1): the level above holds it, it is in none of the owner's counts, the answer reaches the agent and closes
// the key, and `fleetctl hold up` takes it one level up, at the end to the owner. Its three options are fixed.
// The same command on macOS and Windows: bun test test/report-unknown.test.ts
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alertFromRecord } from "../src/alerts.ts";
import { validateBearings } from "../src/bearings.ts";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import {
  runAnswerCommand,
  runBearingsCommand,
  runHoldCommand,
} from "../src/hold.ts";
import { listInbox } from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { holdValue, taskValue } from "../src/livestore-keys.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem, findItem, requirePlan, setItem } from "../src/plan-store.ts";
import { report } from "../src/report.ts";
import { readStatus, renderStatus } from "../src/status.ts";
import { wakeFromRecord } from "../src/wake-queue.ts";

// biome-ignore lint/suspicious/noExplicitAny: the window's modules are plain JavaScript
type Any = any;
const mod = (name: string): Promise<Any> =>
  import(`../mods/fleet-view/${name}.js`);

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-unknown-")));
process.env.FLEET_HOME = join(base, "home");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]) {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@x.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
const UNKNOWN = { state: "unknown", line: "why the page is slow", key: "slow" };
/** A repository whose Task T1 is in hand, and its agent's report that it does not know something, or `what`. */
async function asked(what: Parameters<typeof report>[0] = UNKNOWN) {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "r\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo);
  await runPlanCommand("plan", ["init", "--root", repo], {
    out: () => {},
    err: () => {},
  });
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, { level: "task", id: "T1", parent: "S1", title: "T" });
  await setItem(repo, "T1", { status: "doing" });
  const berth = getBerth(repo, "T1").berth.path;
  const r = await report(what, {
    cwd: berth,
    mirrorDir: null,
    push: false,
    transcripts: null,
    heredocScan: null,
    pane: null,
    fleetHome: join(base, "home"),
    callerLabels: async () => undefined,
  });
  return { repo, record: r.record, id: r.held?.[0] as string };
}

async function hold(repo: string, ...args: string[]) {
  const said: string[] = [];
  const code = await runHoldCommand(args, {
    out: (l) => said.push(l),
    err: (l) => said.push(l),
    cwd: repo,
    env: {},
  });
  return { code, text: said.join("\n") };
}

/** `fleetctl answer`, the command a level is told to use. */
async function said(repo: string, ...args: string[]) {
  const lines: string[] = [];
  const code = await runAnswerCommand(args, {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    cwd: repo,
    env: {},
  });
  return { code, text: lines.join("\n") };
}

async function bearings(repo: string) {
  const out: string[] = [];
  const code = await runBearingsCommand(["--json", "--root", repo], {
    out: (l) => out.push(l),
    err: () => {},
  });
  expect(code).toBe(0);
  const doc = JSON.parse(out.join("\n"));
  expect(validateBearings(doc)).toEqual([]);
  return doc;
}

/** The live store's values for one decision, and what the Decisions page draws from them. */
async function live(repo: string, id: string) {
  const item = findItem(requirePlan(repo), id) as Any;
  const values = new Map<string, Any>([
    [`decisions/pc.s.${id}`, holdValue(item)],
    [`tasks/pc.s.${id}`, taskValue(item)],
  ]);
  const { liveBearings } = await mod("livepages");
  const page = liveBearings(
    {
      get: (b: string, k: string) => values.get(`${b}/${k}`),
      entries: (b: string) =>
        [...values]
          .filter(([k]) => k.startsWith(`${b}/`))
          .map(([k, v]) => [k.slice(b.length + 1), v]),
      keys: (b: string) =>
        [...values.keys()]
          .filter((k) => k.startsWith(`${b}/`))
          .map((k) => k.slice(b.length + 1)),
    },
    { here: "pc" },
  );
  const sums = new Summaries();
  sums.note("tasks", `pc.s.${id}`, taskValue(item));
  sums.note("decisions", `pc.s.${id}`, holdValue(item));
  return {
    page: page.flatMap((m: Any) =>
      m.json.decisions.flatMap((d: Any) =>
        d.holds.map((h: Any) => [h.id, h.with ?? "owner"]),
      ),
    ),
    task: taskValue(item) as Any,
    row: (sums.changes()[0] as Any).value,
  };
}
const holdNow = (s: { repo: string; id: string }): Any =>
  findItem(requirePlan(s.repo), s.id).hold;
const toOrchestrator = async (s: { repo: string; id: string }) => {
  for (const why of ["not mine", "nor mine", "nor mine either"])
    expect((await hold(s.repo, "up", s.id, why)).code).toBe(0);
  expect(holdNow(s).with).toBe("orchestrator");
};

test("the level above holds it, with the three fixed options", async () => {
  const s = await asked();
  expect(holdNow(s)).toMatchObject({ with: "captain", holder: "S1" });
  expect(holdNow(s).options.map((o: Any) => o.text)).toEqual([
    "look further with a step you name in the answer",
    "stop here",
    "ask the level above",
  ]);
  const b = await bearings(s.repo);
  expect(b.decisions[0].holds[0]).toMatchObject({ id: s.id, with: "captain" });
  expect((await live(s.repo, s.id)).page).toEqual([[s.id, "captain"]]);
});

const QUESTION = {
  state: "needs-decision",
  line: "which file format",
  key: "format",
  options: [
    { text: "TOML", reason: "as the charter", recommended: true },
    { text: "JSON", reason: "easy to parse", recommended: false },
  ],
};
for (const [name, what] of [
  ["what an agent does not know", UNKNOWN],
  ["an ordinary question", QUESTION],
] as const)
  test(`${name}, held below the owner, is in none of the owner's counts until its holder was not told`, async () => {
    const s = await asked(what);
    const status = readStatus(s.repo);
    expect(status.waiting).toEqual([]);
    expect(status.questions.map((h) => h.id)).toEqual([s.id]);
    expect(renderStatus(status, new Date()).join("\n")).toContain(
      `HELD BY THE CAPTAIN OF S1 ${s.id}`,
    );
    // The window reads the hold itself, the live store's value of the item, or its short row.
    const { heldBelow } = await mod("counts");
    const { task, row } = await live(s.repo, s.id);
    const short = row.tasks.find((t: Any) => t.id === s.id);
    const later = Date.now() + 3 * 60_000;
    for (const x of [{ hold: holdNow(s) }, task, short]) {
      expect(heldBelow(x)).toBe(true);
      expect(heldBelow(x, later)).toBe(false);
      expect(
        heldBelow(
          { ...x, woken: "now", hold: x.hold && { ...x.hold, woken: "now" } },
          later,
        ),
      ).toBe(true);
    }
    const { taskState } = await mod("tasksmodel");
    expect(taskState({ status: "blocked", hold: holdNow(s) })).toBe(
      "waiting on the Captain of S1",
    );
  });

test("it raises no alert for the owner, and its wake says what it is", async () => {
  const s = await asked();
  expect(alertFromRecord("s", s.record)).toBeUndefined();
  expect(wakeFromRecord("s", s.record)?.state).toBe("unknown");
});

test("the Task waits; the holder's answer reaches the agent once and closes the key", async () => {
  const s = await asked();
  await expect(setItem(s.repo, "T1", { status: "done" })).rejects.toThrow(
    "cannot be completed",
  );
  const answer = ["--option", "2", "--words", "not worth more"];
  expect((await hold(s.repo, "answer", s.id, ...answer)).code).not.toBe(0);
  const r = await said(s.repo, s.id, ...answer, "--by", "captain");
  expect(r.text).toContain("sent to T1");
  expect(r.code).toBe(0);
  const got = listInbox(s.repo, "T1");
  expect(got).toHaveLength(1);
  expect(got[0]?.line).toContain("stop here");
  const closed = readLedger(ledgerPath(s.repo)).records.filter(
    (x) => x.data?.state === "resolved",
  );
  expect(closed.map((x) => x.data?.key)).toEqual(["slow"]);
  expect(closed[0]?.data?.line).toBe(
    "answered by the Captain of S1: stop here",
  );
  const status = readStatus(s.repo);
  expect(status.questions).toEqual([]);
  expect(status.inFlight.find((t) => t.id === "T1")?.open).toEqual([]);
  // A second pass closes and tells nothing twice.
  await bearings(s.repo);
  expect(listInbox(s.repo, "T1")).toHaveLength(1);
});

test("the First Mate's answer reaches the agent too", async () => {
  const s = await asked();
  await toOrchestrator(s);
  const r = await hold(
    s.repo,
    "answer",
    s.id,
    "--option",
    "2",
    "--words",
    "leave it",
    "--by",
    "first-mate",
  );
  expect(r.code).toBe(0);
  expect(listInbox(s.repo, "T1").map((m) => m.line)).toEqual([
    "Answer to what you did not know (slow): stop here: leave it",
  ]);
});

test("asking the level above is `hold up`, not an answer; the owner is offered no level above, and that answer reaches the agent", async () => {
  const s = await asked();
  const no = await hold(
    s.repo,
    "answer",
    s.id,
    "--option",
    "3",
    "--words",
    "ask",
    "--by",
    "captain",
  );
  expect(no.code).not.toBe(0);
  expect(no.text).toContain(`fleetctl hold up ${s.id}`);
  await toOrchestrator(s);
  expect(holdNow(s).options).toHaveLength(3);
  expect((await hold(s.repo, "up", s.id, "a matter of taste")).code).toBe(0);
  expect(holdNow(s).options).toHaveLength(2);
  expect((await live(s.repo, s.id)).page).toEqual([[s.id, "owner"]]);
  expect(readStatus(s.repo).waiting.map((h) => h.id)).toEqual([s.id]);
  await hold(
    s.repo,
    "answer",
    s.id,
    "--option",
    "2",
    "--words",
    "leave it",
    "--by",
    "fleet-admiral",
  );
  expect(listInbox(s.repo, "T1")[0]?.line).toContain("stop here: leave it");
  expect(readStatus(s.repo).waiting).toEqual([]);
});
