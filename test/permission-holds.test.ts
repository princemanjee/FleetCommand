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
import { AcpHost, type HostIo, realHostIo } from "../src/acp-host.ts";
import { permissionHandler } from "../src/acp-permission.ts";
import { findShipClass } from "../src/adapters.ts";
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
import { listSpacedocks } from "../src/fleet-home.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { answerHold, holdTask, openHolds } from "../src/hold.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { SAY_KIND } from "../src/mailbox.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  ALLOW_ONCE,
  ALLOW_SESSION,
  answerOfPermission,
  DENY,
  expirePermissions,
  holdPermission,
  openPrompts,
  verdictOf,
} from "../src/permission.ts";
import {
  installPermissionHook,
  runPermissionHook,
} from "../src/permission-hook.ts";
import { type Plan, planPath, readPlan } from "../src/plan-store.ts";
import {
  askedAtPrompt,
  createSupervisorRuntime,
  runSupervisorPass,
  SUPERVISOR_HELD_KIND,
} from "../src/supervisor.ts";

// @ts-expect-error plain JS module of the FleetView mod
const { asksSomething } = await import("../mods/fleet-view/counts.js");
// @ts-expect-error plain JS module of the FleetView mod
const { asksForYes } = await import("../mods/fleet-view/onechat.js");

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
      {
        origin: TASK,
        prompt: "run rm?",
        reasons: "by agent",
        source: "acp:x",
        now,
      },
      mem,
    );
    const h = hold(root, item.id);
    expect(h?.kind).toBe("permission");
    expect(h?.expires).toBe(expires);
    expect(h?.options.map((o) => (typeof o === "string" ? o : o.text))).toEqual(
      [ALLOW_ONCE, ALLOW_SESSION, DENY],
    );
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
    const ok = await cli(
      "approve",
      req.id,
      "--words",
      "go ahead",
      "--root",
      root,
    );
    expect(ok.code).toBe(0);
    expect(hold(root, req.hold)?.answer?.option).toBe(ALLOW_ONCE);
    const kinds = readLedger(ledgerPath(root, mem)).records.map((r) => r.kind);
    expect(kinds).toContain("approval.ask");
    expect(kinds).toContain("approval.decide");
    expect(getApproval(root, req.id, mem).status).toBe("approved");
  });

  test("answering the hold directly allows for the session; reject answers Deny", async () => {
    const root = repo();
    const a = await askApproval(
      root,
      { from: "w", prompt: "one?", task: TASK },
      mem,
    );
    await answerHold(
      root,
      { id: a.hold as string, option: ALLOW_SESSION, words: "ok" },
      mem,
    );
    expect(getApproval(root, a.id, mem).status).toBe("approved");
    expect(answerOfPermission(root, a.hold as string, mem)?.verdict).toBe(
      "session",
    );
    const root2 = repo();
    const b = await askApproval(
      root2,
      { from: "w", prompt: "two?", task: TASK },
      mem,
    );
    await decideApproval(
      root2,
      { id: b.id, decision: "rejected", words: "no" },
      mem,
    );
    expect(hold(root2, b.hold as string)?.answer?.option).toBe(DENY);
  });
});

describe("an unanswered prompt is denied after the expiry", () => {
  test("expirePermissions denies a prompt past its time and wait-approval is told", async () => {
    const root = repo();
    const a = await askApproval(
      root,
      { from: "w", prompt: "late?", task: TASK },
      mem,
    );
    // Not yet: nothing is denied before the time.
    expect(await expirePermissions(root, mem, new Date())).toEqual([]);
    const later = new Date(Date.now() + 31 * 60_000);
    expect(await expirePermissions(root, mem, later)).toEqual([
      a.hold as string,
    ]);
    const h = hold(root, a.hold as string);
    expect(h?.answer?.option).toBe(DENY);
    expect(h?.answer?.words).toContain("Denied: no answer within 30 minutes");
    const w = await waitForApproval(root, a.id, {
      ...mem,
      timeoutMs: 2000,
      pollMs: 20,
    });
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
      (Date.parse(hold(root, item.id)?.expires as string) - Date.now()) /
      60_000;
    expect(mins).toBeGreaterThan(4);
    expect(mins).toBeLessThanOrEqual(5);
    rmSync(joinPath(p, fleetHome, "settings.json"));
    // A prompt whose time has gone is denied by a waiter.
    const root2 = repo();
    const a = await askApproval(
      root2,
      { from: "w", prompt: "x?", task: TASK },
      mem,
    );
    const plan = JSON.parse(readFileSync(planPath(root2), "utf8")) as Plan;
    const it = plan.items.find((i) => i.id === a.hold);
    if (it?.hold) it.hold.expires = new Date(Date.now() - 1000).toISOString();
    writeFileSync(planPath(root2), `${JSON.stringify(plan, null, 1)}\n`);
    const w = await waitForApproval(root2, a.id, {
      ...mem,
      timeoutMs: 3000,
      pollMs: 20,
    });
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
          {
            kind: ASK_KIND,
            actor: "w",
            data: { from: "w", to: "admiral", prompt, task: TASK, ...data },
          },
          mem,
        )
      ).record;
    const pending = await ask("pending one?");
    const answered = await ask("answered one?");
    await appendEvent(
      root,
      {
        kind: "approval.decide",
        actor: "admiral",
        data: {
          request: answered.id,
          decision: "approved",
          by: "admiral",
          words: "yes",
        },
      },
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
    expect(openPrompts(root, mem).map((h) => h.prompt)).toEqual([
      "pending one?",
    ]);
    // The pass itself, run again, holds nothing new.
    expect(await holdApprovals(root, mem)).toEqual({ held: [], answered: [] });
  });

  test("a hold open for an approval that has its decide is answered at once", async () => {
    const root = repo();
    const a = await askApproval(
      root,
      { from: "w", prompt: "q?", task: TASK },
      mem,
    );
    // The decide is in the ledger but the hold was never answered (a crash between the two writes).
    await appendEvent(
      root,
      {
        kind: "approval.decide",
        actor: "admiral",
        data: {
          request: a.id,
          decision: "rejected",
          by: "admiral",
          words: "no way",
        },
      },
      mem,
    );
    const r = await holdApprovals(root, mem);
    expect(r.answered).toEqual([a.hold as string]);
    expect(hold(root, a.hold as string)?.answer).toMatchObject({
      option: DENY,
      words: "no way",
    });
    expect(await holdApprovals(root, mem)).toEqual({ held: [], answered: [] });
  });
});

/** Answers the first open prompt as soon as it shows. */
async function answerNext(root: string, option: string, words = "ok") {
  for (let i = 0; i < 200; i++) {
    const open = openPrompts(root, mem)[0];
    if (open !== undefined) {
      await answerHold(root, { id: open.id, option, words }, mem);
      return open.id;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("no prompt appeared");
}

describe("a program's prompt waits on the Prompts tab and the answer is sent back", () => {
  const req = {
    sessionId: "s1",
    title: "Run the tests",
    options: [
      { optionId: "allow", name: "Allow once", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  };
  const handler = (root: string) =>
    permissionHandler({
      root,
      task: TASK,
      program: "acp-fake",
      options: mem,
      pollMs: 20,
    });

  test("allow once picks the program's allow option; deny picks its reject option", async () => {
    const root = repo();
    const h = handler(root);
    const pending = h(req);
    await answerNext(root, ALLOW_ONCE);
    expect(await pending).toMatchObject({ optionId: "allow" });
    const again = h(req);
    await answerNext(root, DENY, "no");
    expect(await again).toMatchObject({ optionId: "deny" });
  });

  test("allow for the session is remembered: the same request is not asked again", async () => {
    const root = repo();
    const h = handler(root);
    const first = h(req);
    await answerNext(root, ALLOW_SESSION);
    expect((await first).optionId).toBe("allow");
    expect((await h(req)).optionId).toBe("allow");
    expect(openPrompts(root, mem)).toEqual([]);
  });

  test("an unanswered prompt is denied after the expiry and the program is told", async () => {
    const root = repo();
    const h = permissionHandler({
      root,
      task: TASK,
      program: "acp-fake",
      options: mem,
      pollMs: 20,
      expiryMin: 0.0005, // 30 ms
    });
    const r = await h(req);
    expect(r.optionId).toBe("deny");
    expect(r.note).toContain("no answer within");
  });
});

describe("the ACP host with the fake ACP program", () => {
  process.env.FAKE_ACP_STORE = joinPath(p, base, "fake-store");

  async function runTurn(
    root: string,
    answer: (() => Promise<unknown>) | undefined,
  ) {
    const real = realHostIo();
    let screen = "";
    let typed: ((c: string) => void) | undefined;
    const io: HostIo = {
      ...real,
      out: (t) => {
        screen += t;
      },
      input: (cb) => {
        typed = cb;
        return () => {
          typed = undefined;
        };
      },
    };
    const cwd = joinPath(p, base, `acp-berth${n++}`);
    mkdirSync(cwd, { recursive: true });
    const host = new AcpHost(
      {
        cls: findShipClass("acp-fake"),
        cwd,
        permission: permissionHandler({
          root,
          task: TASK,
          program: "acp-fake",
          options: mem,
          pollMs: 20,
        }),
      },
      io,
    );
    await host.start();
    typed?.("ask permission\r");
    // The prompt is on the Prompts tab while the program waits.
    await answer?.();
    // The program's line comes in pieces; wait for the whole of it.
    const whole = /permission outcome: (selected \S+|cancelled)/;
    for (let i = 0; i < 400 && !whole.test(screen); i++)
      await new Promise((r) => setTimeout(r, 25));
    host.stop();
    return screen;
  }

  test("a fake-ACP permission request appears on the Prompts tab and an allow answer reaches the program", async () => {
    const root = repo();
    const screen = await runTurn(root, async () => {
      const id = await answerNext(root, ALLOW_ONCE);
      expect(hold(root, id)?.kind).toBe("permission");
    });
    expect(screen).toContain("waiting for an answer on the Decisions page");
    expect(screen).toContain("permission outcome: selected allow");
  });

  test("a deny answer reaches the program as its reject option", async () => {
    const root = repo();
    const screen = await runTurn(root, () => answerNext(root, DENY, "no"));
    expect(screen).toContain("permission outcome: selected deny");
  });
});

describe("Claude Code's permission hook", () => {
  const stdin = JSON.stringify({
    session_id: "c1",
    tool_name: "Bash",
    tool_input: { command: "rm -rf build" },
  });

  test("allow, allow for the session and deny come back as Claude Code reads them", async () => {
    const root = repo();
    const go = (option: string) =>
      Promise.all([
        runPermissionHook(
          stdin,
          { repo: root, task: TASK },
          { pollMs: 20, home: fleetHome },
        ),
        answerNext(root, option, "because"),
      ]).then(([o]) => JSON.parse(o).hookSpecificOutput);
    expect((await go(ALLOW_ONCE)).decision).toEqual({ behavior: "allow" });
    const s = await go(ALLOW_SESSION);
    expect(s.hookEventName).toBe("PermissionRequest");
    expect(s.decision.updatedPermissions[0]).toMatchObject({
      type: "addRules",
      destination: "session",
      rules: [{ toolName: "Bash", ruleContent: "rm -rf build" }],
    });
    const d = await go(DENY);
    expect(d.decision.behavior).toBe("deny");
    expect(d.decision.message).toContain("because");
  });

  test("a call it cannot hold prints nothing, so Claude Code asks as usual", async () => {
    const root = repo();
    expect(
      await runPermissionHook(
        stdin,
        { repo: root, task: "NOPE.T9" },
        { home: fleetHome },
      ),
    ).toBe("");
    expect(
      await runPermissionHook("not json", { repo: root, task: TASK }),
    ).toBe("");
  });

  test("install writes the PermissionRequest entry once and keeps the other settings", () => {
    const berth = joinPath(p, base, `berth${n++}`);
    mkdirSync(joinPath(p, berth, ".claude"), { recursive: true });
    writeFileSync(
      joinPath(p, berth, ".claude", "settings.local.json"),
      JSON.stringify({
        model: "x",
        hooks: { PreToolUse: [{ matcher: "Bash", hooks: [] }] },
      }),
    );
    for (let i = 0; i < 2; i++)
      installPermissionHook({
        berth,
        repo: "/r",
        task: TASK,
        harness: "claude-code",
        program: ["fleetctl"],
        home: fleetHome,
      });
    const doc = JSON.parse(
      readFileSync(
        joinPath(p, berth, ".claude", "settings.local.json"),
        "utf8",
      ),
    );
    expect(doc.model).toBe("x");
    expect(doc.hooks.PreToolUse).toHaveLength(1);
    expect(doc.hooks.PermissionRequest).toHaveLength(1);
    expect(doc.hooks.PermissionRequest[0].hooks[0].command).toContain(
      "permission hook",
    );
    expect(
      installPermissionHook({
        berth,
        repo: "/r",
        task: TASK,
        harness: "codex",
      }),
    ).toBeNull();
  });
});

// Task P32.SS1.SH2.T27: the supervisor's notice about a permission prompt names what is asked, goes to the agent's
// own project, and closes with the prompt. Made-up screens and projects only.
describe("a notice about a permission prompt", () => {
  const prompt = (command: string) =>
    [
      " Bash command",
      "",
      `   ${command}`,
      "   A made-up description",
      "",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No",
    ].join("\n");
  const GONE = "● Done.\n\n❯ \n";

  function watched(
    role: "first-mate" | "commander",
    shown: string,
    at: { home?: string; cwd?: string } = {},
  ) {
    const home = at.home ?? joinPath(p, base, `watch-home${n++}`);
    process.env.FLEET_HOME = home;
    const other = repo();
    const own = repo();
    for (const dir of [other, own]) commission(dir, { fleetHome: home });
    const docks = listSpacedocks({ fleetHome: home });
    const screen = { text: shown };
    const terminal = {
      address: "t1",
      argv: ["claude"],
      cwd: at.cwd ?? own,
      created: 1_000,
      state: "running",
      status: { state: "idle" },
      labels:
        role === "first-mate"
          ? { "fleet.role": "first-mate", "herdr.space": "fleet-hq" }
          : { "fleet.spacedock": docks[1]?.name, "fleet.task": TASK },
    } as unknown as Terminal;
    const client = {
      call: (async (method: string) => {
        if (method === "terminal.list") return { terminals: [terminal] };
        if (method === "terminal.read")
          return { complete: true, how: "screen", text: screen.text };
        return {};
      }) as never,
    };
    const runtime = createSupervisorRuntime();
    let now = 1_000;
    const pass = () => {
      now += 40_000;
      return runSupervisorPass(client, runtime, { fleetHome: home, now });
    };
    const lines = (root: string) =>
      readLedger(ledgerPath(root))
        .records.filter(
          (r) => r.kind === SAY_KIND && r.data?.from === "supervisor",
        )
        .map((r) => String(r.data?.text));
    const holds = () =>
      (readPlan(own)?.items ?? []).flatMap((i) => (i.hold ? [i.hold] : []));
    return { other, own, screen, terminal, pass, lines, holds };
  }
  const asLine = (text: string) => ({ type: "message", to: "ty", text });

  test("the named action: what is asked, in plain words, without secrets", () => {
    expect(askedAtPrompt(prompt("rm -rf made-up"))).toBe(
      "run the command `rm -rf made-up`",
    );
    const secret = `ghp_${"a1B2c3D4e5".repeat(4)}`;
    const named = askedAtPrompt(prompt(`deploy --token ${secret}`));
    expect(named).toContain("run the command `deploy");
    expect(named).not.toContain(secret);
    expect(
      askedAtPrompt(
        ["● Write(made-up.txt)", " Do you want to proceed?", " ❯ 1. Yes"].join(
          "\n",
        ),
      ),
    ).toBe("write the file `made-up.txt`");
    expect(askedAtPrompt(GONE)).toBeUndefined();
  });

  test("the right project, no Approve under it, and it closes with the prompt", async () => {
    const s = watched("first-mate", prompt("rm -rf made-up?"));
    await s.pass();
    await s.pass();
    expect(s.lines(s.other)).toEqual([]);
    expect(s.lines(s.own)).toHaveLength(1);
    const said = s.lines(s.own)[0] as string;
    expect(said).toContain("run the command `rm -rf made-up?`");
    expect(asksSomething(asLine(said))).toBe(false);
    expect(asksForYes(asLine(said))).toBe(false);

    s.screen.text = GONE;
    await s.pass();
    await s.pass();
    expect(s.lines(s.own)).toHaveLength(2);
    const closed = s.lines(s.own)[1] as string;
    expect(closed).toContain("has closed");
    expect(asksSomething(asLine(closed))).toBe(false);

    // The same command asked again is told again.
    s.screen.text = prompt("rm -rf made-up?");
    await s.pass();
    expect(s.lines(s.own)).toHaveLength(3);
  });

  test("a closed prompt: its question on the Decisions page closes, approving nothing", async () => {
    const s = watched("commander", prompt("made-up-one"));
    await s.pass();
    expect(s.holds()).toHaveLength(1);
    expect(s.holds()[0]?.prompt).toContain("run the command `made-up-one`");
    expect(s.holds()[0]?.state).toBe("open");

    // A screen that cannot be read says nothing: it stays.
    s.screen.text = "";
    await s.pass();
    expect(s.holds()[0]?.state).toBe("open");

    // Another prompt: the first one's question closes, the new one is asked.
    s.screen.text = prompt("made-up-two");
    await s.pass();
    expect(s.holds().map((h) => h.state)).toEqual(["answered", "open"]);

    // Approved in its terminal, the agent works on: nothing is left open.
    s.screen.text = GONE;
    (s.terminal.status as { state: string }).state = "working";
    await s.pass();
    expect(s.holds().map((h) => h.state)).toEqual(["answered", "answered"]);
    expect(s.holds()[1]?.answer?.words).toContain("has closed");
    expect(s.holds()[1]?.answer?.option).toBe("custom");
  });

  test("a lead whose folder is in no project: its notice goes to FleetCommand's chat", async () => {
    const command = joinPath(p, base, `command${n++}`, "FleetCommand");
    mkdirSync(command, { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: command });
    const nowhere = joinPath(p, base, `nowhere${n++}`);
    mkdirSync(nowhere);
    const s = watched("first-mate", prompt("made-up-one"), {
      home: joinPath(p, command, ".fleet", "home"),
      cwd: nowhere,
    });
    await s.pass();
    expect(s.lines(command)).toHaveLength(1);
    expect(s.lines(s.other)).toEqual([]);
    expect(s.lines(s.own)).toEqual([]);
  });

  test("an old notice with no sector closes when its terminal is not listed; another machine's stays", async () => {
    const s = watched("commander", GONE);
    // As written before the sector was recorded.
    for (const terminal of ["gone-1", "other/t9"]) {
      const source = `held-back:made-up:${terminal}:abc`;
      await holdTask(s.own, {
        origin: TASK,
        prompt: `waits in ${terminal}`,
        options: ["a", "b"],
        reasons: "made up",
        noAuto: true,
        source,
      });
      await appendEvent(s.own, {
        kind: SUPERVISOR_HELD_KIND,
        actor: "made-up",
        data: { why: "permission", terminal, source, line: "made up" },
      });
    }
    await s.pass();
    expect(s.holds().map((h) => h.state)).toEqual(["answered", "open"]);
  });
});
