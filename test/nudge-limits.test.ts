// Nudge limits (ticket 03, P15.SS2.SH1.T1): a repeat First Mate nudge to a Commander whose stop
// has not changed is refused, logged as supervisor.left_for_owner and held for the Fleet Admiral.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { registerSpacedock, repoName } from "../src/fleet-home.ts";
import { answerHold } from "../src/hold.ts";
import { type InboxCore, listInbox, runInboxCommand } from "../src/inbox.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import {
  buildStopFingerprint,
  isFirstMateSender,
  readLastNudge,
  sameStopFingerprint,
} from "../src/nudge-limits.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";
import { REPORT_KIND } from "../src/report.ts";
import { SUPERVISOR_LEFT_FOR_OWNER_KIND } from "../src/supervisor-log.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-nudge-")));
const fleetHome = join(base, "home");
const savedHome = process.env.FLEET_HOME;
process.env.FLEET_HOME = fleetHome;
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const T = "P1.SS1.SH1.T1";
let n = 0;

async function sampleRepo(): Promise<string> {
  const repo = join(base, `repo${n++}`);
  mkdirSync(repo);
  spawnSync("git", ["init", "-q"], { cwd: repo });
  commission(repo, { fleetHome });
  const plan: Plan = {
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
  };
  await Bun.write(planPath(repo), `${JSON.stringify(plan, null, 1)}\n`);
  registerSpacedock({
    fleetHome,
    spacedock: { name: repoName(repo), path: repo },
  });
  return repo;
}

/** A stand-in core with one Commander terminal whose screen is `screen.text`. */
function fakeCommander(repo: string, screen: { text: string }) {
  const sends: string[] = [];
  const core = async (): Promise<InboxCore> => ({
    client: {
      call: async (method: string, params: Record<string, unknown>) => {
        if (method === "terminal.list")
          return {
            terminals: [
              {
                address: "t9",
                state: "running",
                status: { state: "idle" },
                labels: {
                  "fleet.task": T,
                  "fleet.spacedock": repoName(repo),
                  "fleet.role": "commander",
                },
              },
            ],
          };
        if (method === "terminal.read") return { text: screen.text };
        if (method === "terminal.send") {
          sends.push(String(params.text));
          return { started: true };
        }
        throw new Error(`unexpected ${method}`);
      },
    } as unknown as InboxCore["client"],
    close: () => {},
  });
  return { core, sends };
}

async function commanderReports(repo: string, state: string, line: string) {
  await appendEvent(
    repo,
    { kind: REPORT_KIND, actor: `cmd-${T}`, data: { state, line } },
    { mirrorDir: null },
  );
}

async function nudge(
  repo: string,
  line: string,
  core: () => Promise<InboxCore>,
  ...extra: string[]
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runInboxCommand(
    ["send", T, line, ...extra, "--root", repo],
    { out: (l) => out.push(l), err: (l) => err.push(l), core, mirrorDir: null },
  );
  return { code, out, err };
}

function leftForOwner(repo: string) {
  return readLedger(ledgerPath(repo)).records.filter(
    (r) => r.kind === SUPERVISOR_LEFT_FOR_OWNER_KIND,
  );
}

function heldDecisions(repo: string) {
  return (readPlan(repo)?.items ?? []).filter(
    (i) => i.hold !== undefined && i.hold.origin === T,
  );
}

describe("stop fingerprint", () => {
  test("same screen and report match; a changed screen or report does not", () => {
    const report = { state: "paused", line: "waiting", key: null };
    const a = buildStopFingerprint({
      screenText: "x\r\ny  \n",
      lastReport: report,
    });
    const b = buildStopFingerprint({ screenText: "x\ny", lastReport: report });
    const c = buildStopFingerprint({ screenText: "x\nz", lastReport: report });
    const d = buildStopFingerprint({
      screenText: "x\ny",
      lastReport: { ...report, line: "other" },
    });
    expect(sameStopFingerprint(a, b)).toBe(true);
    expect(sameStopFingerprint(a, c)).toBe(false);
    expect(sameStopFingerprint(a, d)).toBe(false);
    expect(
      buildStopFingerprint({ screenText: "  ", lastReport: null }),
    ).toBeNull();
  });

  test("only the First Mate's names count as a First Mate nudge", () => {
    expect(isFirstMateSender("supervisor")).toBe(true);
    expect(isFirstMateSender("First-Mate")).toBe(true);
    expect(isFirstMateSender("admiral")).toBe(false);
  });
});

describe("fleetctl inbox send refuses a repeat nudge", () => {
  test("second nudge to the same stop is refused, logged and held for the owner", async () => {
    const repo = await sampleRepo();
    const screen = { text: "Commander stopped: tests fail\n> " };
    const c = fakeCommander(repo, screen);
    await commanderReports(repo, "paused", "tests fail, waiting");

    const first = await nudge(repo, "run the check and fix the test", c.core);
    expect(first.code).toBe(0);
    expect(first.out[0]).toStartWith("sent 0001; ");
    expect(readLastNudge(repo, T)?.num).toBe(1);

    const second = await nudge(repo, "run the check and fix the test", c.core);
    expect(second.code).toBe(1);
    expect(second.out).toEqual([]);
    expect(second.err.join("\n")).toContain("refused repeat nudge");
    expect(second.err.join("\n")).toContain(`held decision ${T}.D1`);
    // The refused line never reached the inbox or the terminal.
    expect(listInbox(repo, T).map((m) => m.line)).toEqual([
      "run the check and fix the test",
    ]);
    expect(c.sends).toHaveLength(1);

    const left = leftForOwner(repo);
    expect(left).toHaveLength(1);
    expect(String(left[0]?.data?.why)).toContain(
      "refused repeat nudge: Commander stopped the same way as last nudge",
    );
    const held = heldDecisions(repo);
    expect(held).toHaveLength(1);
    expect(held[0]?.hold?.state).toBe("open");

    // A third try is refused too, reuses the same decision, and logs again.
    const third = await nudge(repo, "Run the check  and fix the test", c.core);
    expect(third.code).toBe(1);
    expect(heldDecisions(repo)).toHaveLength(1);
    expect(leftForOwner(repo)).toHaveLength(2);
  });

  test("a First Mate message with new content is delivered at the same stop, no held decision", async () => {
    const repo = await sampleRepo();
    const c = fakeCommander(repo, { text: "idle after answer" });
    await commanderReports(repo, "paused", "waiting on answer");
    expect((await nudge(repo, "answer is option 2", c.core)).code).toBe(0);
    const fix = await nudge(repo, "correction: use option 3", c.core, "--now");
    expect(fix.code).toBe(0);
    expect((await nudge(repo, "also rebase first", c.core)).code).toBe(0);
    expect(listInbox(repo, T)).toHaveLength(3);
    expect(leftForOwner(repo)).toHaveLength(0);
    expect(heldDecisions(repo)).toHaveLength(0);
  });

  test("a nudge after the Commander's stop changed goes through", async () => {
    const repo = await sampleRepo();
    const screen = { text: "stopped: lint error" };
    const c = fakeCommander(repo, screen);
    await commanderReports(repo, "paused", "lint fails");
    expect((await nudge(repo, "fix lint", c.core)).code).toBe(0);

    // Same report, new screen: goes through.
    screen.text = "stopped: type error";
    const r = await nudge(repo, "fix the type error", c.core);
    expect(r.code).toBe(0);

    // Same screen, new report: goes through.
    await commanderReports(repo, "blocked", "needs a key");
    expect((await nudge(repo, "use fleetctl secret", c.core)).code).toBe(0);

    expect(listInbox(repo, T)).toHaveLength(3);
    expect(leftForOwner(repo)).toHaveLength(0);
    expect(heldDecisions(repo)).toHaveLength(0);
  });

  test("a message from someone other than the First Mate is never refused", async () => {
    const repo = await sampleRepo();
    const c = fakeCommander(repo, { text: "stuck" });
    await commanderReports(repo, "paused", "stuck");
    expect((await nudge(repo, "one", c.core)).code).toBe(0);
    const r = await nudge(repo, "two", c.core, "--from", "admiral");
    expect(r.code).toBe(0);
    expect(leftForOwner(repo)).toHaveLength(0);
  });

  test("after the owner answers the held decision, the answer can be relayed", async () => {
    const repo = await sampleRepo();
    const c = fakeCommander(repo, { text: "stuck on the same screen" });
    await commanderReports(repo, "paused", "stuck");
    expect((await nudge(repo, "keep going", c.core)).code).toBe(0);
    expect((await nudge(repo, "keep going", c.core)).code).toBe(1);
    const id = heldDecisions(repo)[0]?.id as string;
    await answerHold(repo, {
      id,
      option: "1",
      words: "tell it to drop the flaky test",
    });
    const relay = await nudge(repo, "Owner says: drop the flaky test", c.core);
    expect(relay.code).toBe(0);
    // The stop still has not changed, so the next First Mate nudge is refused again.
    expect(
      (await nudge(repo, "Owner says: drop the flaky test", c.core)).code,
    ).toBe(1);
  });
});
