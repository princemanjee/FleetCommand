// Task P21.SS1.SH1.T2: permission prompts and approvals as holds of kind permission (the Prompts tab). A prompt is
// held once, answered Allow once / Allow for the session / Deny, denied after its expiry, and `fleetctl hold sync`
// carries the pending `approval.ask` records over once. Everything runs in temporary folders.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  ASK_KIND,
  askApproval,
  decideApproval,
  getApproval,
  holdApprovals,
  waitForApproval,
} from "../src/approvals.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { readDecisionFiles } from "../src/decision-files.ts";
import { answerHold, openHolds } from "../src/hold.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  ALLOW_ONCE,
  ALLOW_SESSION,
  DENY,
  answerOfPermission,
  expirePermissions,
  holdPermission,
  openPrompts,
  verdictOf,
} from "../src/permission.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";

setDefaultTimeout(60_000);

const p = { platform: process.platform as Platform };
const base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-permission-")));
const fleetHome = joinPath(p, base, "fleet-home");
const prevHome = process.env.FLEET_HOME;
afterAll(() => {
  if (prevHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevHome;
  rmSync(base, { recursive: true, force: true });
});

const TASK = "P1.SS1.SH1.T1";
let n = 0;
const mem = { mirrorDir: null, home: fleetHome };

function repo(): string {
  const dir = joinPath(p, base, `repo${n++}`);
  mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: dir });
  commission(dir, { fleetHome });
  const task = (id: string, level: string, parent: string | null) => ({
    id,
    level,
    parent,
    title: id,
    status: "doing",
    desc: "",
  });
  const plan = {
    title: "Sample",
    project: "sample",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      task("P1", "epic", null),
      task("P1.SS1", "feature", "P1"),
      task("P1.SS1.SH1", "sprint", "P1.SS1"),
      {
        ...task(TASK, "task", "P1.SS1.SH1"),
        title: "Run migration",
        ref: 1,
        after: [],
        priority: "normal",
      },
    ],
  } as unknown as Plan;
  mkdirSync(joinPath(p, dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(dir), `${JSON.stringify(plan, null, 1)}\n`);
  return dir;
}

async function cli(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  process.env.FLEET_HOME = fleetHome;
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const hold = (root: string, id: string) =>
  readPlan(root, mem)?.items.find((i) => i.id === id)?.hold;

describe("a hold has a kind", () => {
  test("a permission hold names its kind and expiry; a decision hold has neither", async () => {
    const root = repo();
    const now = new Date();
    const expires = new Date(now.getTime() + 30 * 60_000).toISOString();
    const item = await holdPermission(
      root,
      { origin: TASK, prompt: "run rm?", reasons: "by agent", source: "acp:x", now },
      mem,
    );
    const h = hold(root, item.id);
    expect(h?.kind).toBe("permission");
    expect(h?.expires).toBe(expires);
    expect(h?.options.map((o) => (typeof o === "string" ? o : o.text))).toEqual([
      ALLOW_ONCE,
      ALLOW_SESSION,
      DENY,
    ]);
    // The decision file carries the kind; a file without one reads as a decision.
    const f = readDecisionFiles(root).get(item.id);
    expect(f?.kind).toBe("permission");
    // Held again for the same source: the same hold.
    const again = await holdPermission(
      root,
      { origin: TASK, prompt: "run rm?", reasons: "by agent", source: "acp:x" },
      mem,
    );
    expect(again.id).toBe(item.id);
    // It is listed on the Prompts tab, kind permission, in bearings.
    const open = openHolds(root, mem);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ kind: "permission" });
    expect(openPrompts(root, mem)).toHaveLength(1);
    const b = JSON.parse((await cli("bearings", "--json", "--root", root)).out);
    expect(b.decisions[0].holds[0]).toMatchObject({
      kind: "permission",
      expires: expires,
    });
  });

  test("verdicts: allow once, allow for the session, deny; anything else is a deny", () => {
    expect(verdictOf(ALLOW_ONCE)).toBe("once");
    expect(verdictOf(ALLOW_SESSION)).toBe("session");
    expect(verdictOf(DENY)).toBe("deny");
    expect(verdictOf("reject")).toBe("deny");
    expect(verdictOf("approve")).toBe("once");
    expect(verdictOf("something else")).toBe("deny");
  });
});

describe("fleetctl ask makes a permission hold and approve answers it", () => {
  test("ask → hold of kind permission; approve answers it, approval.decide is written", async () => {
    const root = repo();
    process.env.FLEET_HOME = fleetHome;
    const asked = await cli(
      "ask",
      "may I delete the test folder?",
      "--from",
      "cmd-t1",
      "--task",
      TASK,
      "--json",
      "--root",
      root,
    );
    expect(asked.code).toBe(0);
    const req = JSON.parse(asked.out) as { id: string; hold: string };
    expect(hold(root, req.hold)).toMatchObject({
      kind: "permission",
      source: `approval:${req.id}`,
    });
    const ok = await cli("approve", req.id, "--words", "go ahead", "--root", root);
    expect(ok.code).toBe(0);
    expect(hold(root, req.hold)?.answer?.option).toBe(ALLOW_ONCE);
    const kinds = readLedger(ledgerPath(root, mem)).records.map((r) => r.kind);
    expect(kinds).toContain("approval.ask");
    expect(kinds).toContain("approval.decide");
    expect(getApproval(root, req.id, mem).status).toBe("approved");
  });

  test("answering the hold directly allows for the session; reject answers Deny", async () => {
    const root = repo();
    const a = await askApproval(root, { from: "w", prompt: "one?", task: TASK }, mem);
    await answerHold(root, { id: a.hold as string, option: ALLOW_SESSION, words: "ok" }, mem);
    expect(getApproval(root, a.id, mem).status).toBe("approved");
    expect(answerOfPermission(root, a.hold as string, mem)?.verdict).toBe("session");
    const root2 = repo();
    const b = await askApproval(root2, { from: "w", prompt: "two?", task: TASK }, mem);
    await decideApproval(root2, { id: b.id, decision: "rejected", words: "no" }, mem);
    expect(hold(root2, b.hold as string)?.answer?.option).toBe(DENY);
  });
});

describe("an unanswered prompt is denied after the expiry", () => {
  test("expirePermissions denies a prompt past its time and wait-approval is told", async () => {
    const root = repo();
    const a = await askApproval(root, { from: "w", prompt: "late?", task: TASK }, mem);
    // Not yet: nothing is denied before the time.
    expect(await expirePermissions(root, mem, new Date())).toEqual([]);
    const later = new Date(Date.now() + 31 * 60_000);
    expect(await expirePermissions(root, mem, later)).toEqual([a.hold as string]);
    const h = hold(root, a.hold as string);
    expect(h?.answer?.option).toBe(DENY);
    expect(h?.answer?.words).toContain("Denied: no answer within 30 minutes");
    const w = await waitForApproval(root, a.id, { ...mem, timeoutMs: 2000, pollMs: 20 });
    expect(w.outcome).toBe("decided");
    expect(w.approval.status).toBe("rejected");
    expect(w.approval.answer?.words).toContain("no answer within");
    // The task is released again.
    expect(openHolds(root, mem)).toEqual([]);
  });

  test("the expiry is a setting; wait-approval itself denies a prompt past its time", async () => {
    const root = repo();
    mkdirSync(fleetHome, { recursive: true });
    writeFileSync(
      joinPath(p, fleetHome, "settings.json"),
      JSON.stringify({ fleet_name: "t", permission_expiry_minutes: 5 }),
    );
    const item = await holdPermission(
      root,
      { origin: TASK, prompt: "soon?", reasons: "r", source: "acp:soon" },
      mem,
    );
    expect(hold(root, item.id)?.expires).toBeDefined();
    const mins =
      (Date.parse(hold(root, item.id)?.expires as string) - Date.now()) / 60_000;
    expect(mins).toBeGreaterThan(4);
    expect(mins).toBeLessThanOrEqual(5);
    rmSync(joinPath(p, fleetHome, "settings.json"));
    // A prompt whose time has gone is denied by a waiter.
    const root2 = repo();
    const a = await askApproval(root2, { from: "w", prompt: "x?", task: TASK }, mem);
    const plan = JSON.parse(readFileSync(planPath(root2), "utf8")) as Plan;
    const it = plan.items.find((i) => i.id === a.hold);
    if (it?.hold) it.hold.expires = new Date(Date.now() - 1000).toISOString();
    writeFileSync(planPath(root2), `${JSON.stringify(plan, null, 1)}\n`);
    const w = await waitForApproval(root2, a.id, { ...mem, timeoutMs: 3000, pollMs: 20 });
    expect(w.approval.status).toBe("rejected");
  });
});

describe("fleetctl hold sync carries pending approvals over once", () => {
  test("an old ask with no hold gets one; run twice, still one; an answered one stays in the ledger", async () => {
    const root = repo();
    // Records as they were written before kinds: an ask with no hold, one answered, one with a hold already.
    const ask = async (prompt: string, data: Record<string, unknown> = {}) =>
      (
        await appendEvent(
          root,
          { kind: ASK_KIND, actor: "w", data: { from: "w", to: "admiral", prompt, task: TASK, ...data } },
          mem,
        )
      ).record;
    const pending = await ask("pending one?");
    const answered = await ask("answered one?");
    await appendEvent(
      root,
      { kind: "approval.decide", actor: "admiral", data: { request: answered.id, decision: "approved", by: "admiral", words: "yes" } },
      mem,
    );
    const first = await cli("hold", "sync", "--root", root);
    expect(first.code).toBe(0);
    expect(first.out).toContain("held from pending approvals: 1");
    const second = await cli("hold", "sync", "--root", root);
    expect(second.code).toBe(0);
    expect(second.out).not.toContain("held from pending approvals");
    const holds = (readPlan(root, mem)?.items ?? []).filter(
      (i) => i.hold?.source === `approval:${pending.id}`,
    );
    expect(holds).toHaveLength(1);
    expect(holds[0]?.hold?.kind).toBe("permission");
    // The answered approval made no hold: it stays in the ledger only.
    expect(
      (readPlan(root, mem)?.items ?? []).filter(
        (i) => i.hold?.source === `approval:${answered.id}`,
      ),
    ).toHaveLength(0);
    // And it shows on the Prompts tab.
    expect(openPrompts(root, mem).map((h) => h.prompt)).toEqual(["pending one?"]);
    // The pass itself, run again, holds nothing new.
    expect(await holdApprovals(root, mem)).toEqual({ held: [], answered: [] });
  });

  test("a hold open for an approval that has its decide is answered at once", async () => {
    const root = repo();
    const a = await askApproval(root, { from: "w", prompt: "q?", task: TASK }, mem);
    // The decide is in the ledger but the hold was never answered (a crash between the two writes).
    await appendEvent(
      root,
      { kind: "approval.decide", actor: "admiral", data: { request: a.id, decision: "rejected", by: "admiral", words: "no way" } },
      mem,
    );
    const r = await holdApprovals(root, mem);
    expect(r.answered).toEqual([a.hold as string]);
    expect(hold(root, a.hold as string)?.answer).toMatchObject({ option: DENY, words: "no way" });
    expect(await holdApprovals(root, mem)).toEqual({ held: [], answered: [] });
  });
});
