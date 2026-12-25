// Task P29.SS2.SH1.T1: what an agent could not establish (`fleetctl report unknown`) is the First Mate's to answer. It
// is not on the owner's Decisions page and in none of the owner's counts, it wakes the First Mate, the answer reaches the agent and
// closes the key, and only `fleetctl hold up` puts it to the owner.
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
import { runBearingsCommand, runHoldCommand } from "../src/hold.ts";
import { listInbox } from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { holdValue, taskValue } from "../src/livestore-keys.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { inbox } from "../src/mailbox.ts";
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
/** A repository whose Task T1 is in hand, and its agent's report that it does not know something. */
async function asked() {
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
  const r = await report(
    { state: "unknown", line: "why the page is slow", key: "slow" },
    {
      cwd: berth,
      mirrorDir: null,
      push: false,
      transcripts: null,
      heredocScan: null,
      pane: null,
      fleetHome: join(base, "home"),
    },
  );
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
      m.json.decisions.flatMap((d: Any) => d.holds.map((h: Any) => h.id)),
    ),
    open: (sums.changes()[0] as Any).value.open,
  };
}

test("it is not on the owner's Decisions page", async () => {
  const s = await asked();
  const b = await bearings(s.repo);
  expect(b.decisions).toEqual([]);
  expect(b.firstMate[0].holds[0].id).toBe(s.id);
  expect((await live(s.repo, s.id)).page).toEqual([]);
});

test("it is in none of the owner's counts, and raises no alert for the owner", async () => {
  const s = await asked();
  expect((await live(s.repo, s.id)).open).toEqual([]);
  expect(alertFromRecord("s", s.record)).toBeUndefined();
  const status = readStatus(s.repo);
  expect(status.waiting).toEqual([]);
  const text = renderStatus(status, new Date()).join("\n");
  expect(text).not.toContain("WAITING ON YOU");
  expect(text).toContain(`WAITING ON THE FIRST MATE ${s.id}`);
  // The Projects page and the Tasks page read the hold itself.
  const h = findItem(requirePlan(s.repo), s.id).hold;
  const { isOpenHold } = await mod("projectsmodel");
  expect(isOpenHold(h)).toBe(false);
  const { taskState } = await mod("tasksmodel");
  expect(taskState({ status: "blocked", hold: h })).toBe(
    "waiting on the First Mate",
  );
});

test("the First Mate is woken, and a mailbox line says how to answer", async () => {
  const s = await asked();
  const wake = wakeFromRecord("s", s.record);
  expect(wake?.state).toBe("unknown");
  expect(wake?.line).toContain("yours to answer");
  const mail = inbox(s.repo, "first-mate");
  expect(mail).toHaveLength(1);
  expect(mail[0]?.text).toContain(`fleetctl answer ${s.id} --option`);
  expect(mail[0]?.text).toContain(`fleetctl hold up ${s.id}`);
});

test("the Task waits, and the answer reaches the agent and closes the key", async () => {
  const s = await asked();
  await expect(setItem(s.repo, "T1", { status: "done" })).rejects.toThrow(
    "held for the First Mate",
  );
  const r = await hold(
    s.repo,
    "answer",
    s.id,
    "--option",
    "2",
    "--words",
    "not worth more",
  );
  expect(r.code).toBe(0);
  const got = listInbox(s.repo, "T1");
  expect(got).toHaveLength(1);
  expect(got[0]?.line).toBe(
    "Answer to what you did not know (slow): stop here: not worth more",
  );
  const closed = readLedger(ledgerPath(s.repo)).records.filter(
    (x) => x.data?.state === "resolved",
  );
  expect(closed.map((x) => x.data?.key)).toEqual(["slow"]);
  expect(closed[0]?.data?.line).toBe("answered by the First Mate: stop here");
  const status = readStatus(s.repo);
  expect(status.firstMate).toEqual([]);
  expect(status.inFlight.find((t) => t.id === "T1")?.open).toEqual([]);
  // A second pass closes and tells nothing twice.
  expect((await bearings(s.repo)).answered).toEqual([]);
  expect(listInbox(s.repo, "T1")).toHaveLength(1);
});

test("only `hold up` puts it to the owner, with why, and the owner's answer reaches the agent", async () => {
  const s = await asked();
  // Taken as an answer, "ask the level above" would close the question with nobody asked.
  const no = await hold(
    s.repo,
    "answer",
    s.id,
    "--option",
    "3",
    "--words",
    "ask",
  );
  expect(no.code).not.toBe(0);
  expect(no.text).toContain(`fleetctl hold up ${s.id}`);
  expect((await hold(s.repo, "up", s.id)).code).not.toBe(0);
  expect((await bearings(s.repo)).decisions).toEqual([]);

  expect((await hold(s.repo, "up", s.id, "it is a matter of money")).code).toBe(
    0,
  );
  const b = await bearings(s.repo);
  expect(b.firstMate).toBeUndefined();
  expect(b.decisions[0].holds.map((h: Any) => h.id)).toEqual([s.id]);
  expect(b.decisions[0].holds[0].reasons).toContain("it is a matter of money");
  expect(b.decisions[0].holds[0].options).toHaveLength(2);
  const shown = await live(s.repo, s.id);
  expect(shown.page).toEqual([s.id]);
  expect(shown.open).toEqual([s.id]);
  expect(readStatus(s.repo).waiting.map((h) => h.id)).toEqual([s.id]);
  expect(
    readLedger(ledgerPath(s.repo)).records.find((x) => x.kind === "hold.up")
      ?.data,
  ).toMatchObject({ hold: s.id, why: "it is a matter of money" });
  expect((await hold(s.repo, "up", s.id, "again")).code).not.toBe(0);

  await hold(s.repo, "answer", s.id, "--option", "2", "--words", "leave it");
  expect(listInbox(s.repo, "T1")[0]?.line).toContain("stop here: leave it");
  expect(readStatus(s.repo).waiting).toEqual([]);
});
