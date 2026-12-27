// Task P20.SS1.SH1.T2: resume, sleep and teleport for ACP programs through session/load.
//   - The recovery preflight reads each ACP program's session store: the fake program's file
//     store (missing, empty, ready); a server store (OpenClaw, Agent Zero) and a store not known
//     yet (Hermes) through the ACP host's record in the Berth.
//   - Where there is an `hc` program, a Task dispatched to acp-fake in a private core has its
//     terminal killed and is resumed into the same session (session/load, never a second
//     session/new); then it is put to sleep idle, and an inbox message wakes it into that session.
// Teleport's ACP cases are in test/teleport.test.ts. Same command on macOS and Windows:
// bun test test/acp-resume.test.ts
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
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
import { closeAgent, findShipClass, listAgents } from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import {
  SLEEP_EVENT,
  sleepPass,
  WAKE_EVENT,
  wakeTask,
} from "../src/idle-sleep.ts";
import {
  INBOX_COMPLETED,
  inboxPass,
  newInboxTracker,
  sendInbox,
} from "../src/inbox.ts";
import { readLedger } from "../src/ledger.ts";
import { ACP_SESSION_FILE } from "../src/native-session.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";
import { RESUME_EVENT, resumeTask, taskPreflight } from "../src/resume.ts";
import { preflightSession } from "../src/session-preflight.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-acp-resume-")));
const STORE = join(base, "fake-store");
// The fake program's sessions go to the temp folder, never the real home.
const savedStore = process.env.FAKE_ACP_STORE;
process.env.FAKE_ACP_STORE = STORE;
afterAll(() => {
  if (savedStore === undefined) delete process.env.FAKE_ACP_STORE;
  else process.env.FAKE_ACP_STORE = savedStore;
  try {
    rmSync(base, { recursive: true, force: true });
  } catch {
    // Windows may hold a folder a closed program used a moment ago; it is in the temp folder
  }
});
let n = 0;
const fresh = (name: string) => {
  const d = join(base, `${name}-${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};

const rec = (cls: string, session: string, berth: string) => ({
  class: cls,
  session,
  berth,
  sector: "mac",
});
const deps = { machine: "mac", home: base, env: { FAKE_ACP_STORE: STORE } };

describe("the recovery preflight for ACP classes", () => {
  test("the fake program's file store: missing, empty, ready", () => {
    const berth = fresh("berth");
    mkdirSync(STORE, { recursive: true });
    const missing = preflightSession(rec("acp-fake", "s-none", berth), deps);
    expect(missing.status).toBe("missing");
    expect(missing.detail).toContain(join(STORE, "s-none.jsonl"));

    writeFileSync(
      join(STORE, "s-empty.jsonl"),
      `${JSON.stringify({ type: "session", id: "s-empty" })}\n${JSON.stringify({ type: "user", text: "hi" })}\n`,
    );
    expect(
      preflightSession(rec("acp-fake", "s-empty", berth), deps).status,
    ).toBe("empty");

    writeFileSync(
      join(STORE, "s-ready.jsonl"),
      `${JSON.stringify({ type: "session", id: "s-ready" })}\n${JSON.stringify({ type: "user", text: "hi" })}\n${JSON.stringify({ type: "assistant", text: "fake answer: hi" })}\n`,
    );
    const ready = preflightSession(rec("acp-fake", "s-ready", berth), deps);
    expect(ready.status).toBe("ready");
    expect(ready.resume).toEqual([
      "fleetctl",
      "acp-host",
      "--class",
      "acp-fake",
      "--session",
      "s-ready",
    ]);
  });

  test("without the store variable, the file store is under the home folder", () => {
    const home = fresh("home");
    const dir = join(home, ".fleet-fake-acp", "sessions");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "s-home.jsonl"),
      `${JSON.stringify({ type: "assistant", text: "x" })}\n`,
    );
    expect(
      preflightSession(rec("acp-fake", "s-home", fresh("berth")), {
        machine: "mac",
        home,
        env: {},
      }).status,
    ).toBe("ready");
  });

  const hostRecord = (berth: string, data: Record<string, unknown>) => {
    mkdirSync(join(berth, ".fleet"), { recursive: true });
    writeFileSync(join(berth, ...ACP_SESSION_FILE), JSON.stringify(data));
  };

  for (const [cls, server] of [
    ["openclaw", "the OpenClaw gateway"],
    ["agent-zero", "the Agent Zero server"],
  ] as const)
    test(`a server store (${cls}): the ACP host's record says ready, empty or unavailable`, () => {
      const berth = fresh("berth");
      const none = preflightSession(rec(cls, "g1", berth), deps);
      expect(none.status).toBe("unavailable");
      expect(none.detail).toContain(`keeps its sessions on ${server}`);

      hostRecord(berth, { class: cls, session: "g1", at: 1, turns: 0 });
      expect(preflightSession(rec(cls, "g1", berth), deps).status).toBe(
        "empty",
      );

      hostRecord(berth, { class: cls, session: "g1", at: 1, turns: 3 });
      const ready = preflightSession(rec(cls, "g1", berth), deps);
      expect(ready.status).toBe("ready");
      expect(ready.detail).toContain("3 turns");

      hostRecord(berth, { class: cls, session: "other", at: 1, turns: 3 });
      expect(preflightSession(rec(cls, "g1", berth), deps).status).toBe(
        "unavailable",
      );
    });

  test("a store not known yet (hermes) goes by the host's record too", () => {
    const berth = fresh("berth");
    hostRecord(berth, { class: "hermes", session: "h1", at: 1, turns: 1 });
    const r = preflightSession(rec("hermes", "h1", berth), deps);
    expect(r.status).toBe("ready");
    expect(r.detail).toContain("where fleetctl does not read them");
  });

  test("a session recorded on another machine is unavailable", () => {
    expect(
      preflightSession(
        { ...rec("acp-fake", "s-ready", fresh("berth")), sector: "pc" },
        deps,
      ).status,
    ).toBe("unavailable");
  });
});

// ---------------------------------------------------------------------------
// End to end in a private core
// ---------------------------------------------------------------------------

const hc = findHc();
const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";
const MACHINE = "mac";

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const sentLines = (log: string) =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map(
          (l) =>
            JSON.parse(l) as {
              method?: string;
              params?: { sessionId?: string };
            },
        )
    : [];

describe.skipIf(hc === undefined)(
  "an acp-fake Commander killed, resumed, put to sleep and woken (skipped without hc)",
  () => {
    let core: PrivateCore;
    let session: HcSession | undefined;
    const log = join(base, "core-sent.jsonl");
    beforeAll(() => {
      core = startPrivateCore(hc as string, {
        FAKE_ACP_LOG: log,
        FAKE_ACP_STORE: STORE,
      });
    });
    afterAll(() => {
      session?.close();
      core?.stop();
    });

    test("resume reopens the same session with session/load; sleep closes it and an inbox message wakes it into that session", async () => {
      const repo = fresh("repo");
      git(repo, "init", "-q");
      git(repo, "config", "user.email", "t@example.invalid");
      git(repo, "config", "user.name", "t");
      writeFileSync(join(repo, "a.txt"), "a\n");
      writeFileSync(join(repo, ".gitignore"), ".fleet/\n");
      git(repo, "add", "a.txt", ".gitignore");
      git(repo, "commit", "-q", "-m", "init");
      commission(repo);
      await importPlan(repo, JSON.stringify(PLAN), { home: base });
      const ledger = { home: base, mirrorDir: null };
      const records = () =>
        readLedger(join(repo, ".fleet", "ledger", "events.jsonl")).records;

      session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      const ops = createTerminalOps(client as HcClient);
      const d = await dispatchTask(
        client,
        {
          task: TASK,
          repo,
          kind: "build",
          shipClass: findShipClass("acp-fake"),
          readyTimeoutMs: 40_000,
        },
        { home: base, ledger, machine: MACHINE },
      );
      const waitIdle = async (address: string, turns: number) => {
        const end = Date.now() + 40_000;
        for (;;) {
          const row = (await listAgents(client)).find(
            (a) => a.address === address,
          );
          if (row?.state === "idle" && row.turn >= turns) return;
          if (Date.now() > end)
            throw new Error(`${address} still ${row?.state}`);
          await new Promise((res) => setTimeout(res, 250));
        }
      };
      const waitScreen = async (address: string, text: string) => {
        const end = Date.now() + 30_000;
        while (!(await ops.read(address)).text.includes(text)) {
          if (Date.now() > end)
            throw new Error(
              `"${text}" never came on ${address}:\n${(await ops.read(address)).text}`,
            );
          await new Promise((res) => setTimeout(res, 250));
        }
      };
      await waitIdle(d.address, 1);
      await ops.send(d.address, "remember the blue door");
      await waitScreen(d.address, "fake answer: remember the blue door");
      const id = (
        records().find((r) => r.kind === "ship.session")?.data as {
          session: string;
        }
      ).session;
      expect(id).toMatch(/^fake-session-/);

      // The terminal is killed. The preflight sees the session ready in the fake's store.
      await closeAgent(client, d.address);
      const pre = taskPreflight(records(), TASK, {
        home: base,
        machine: MACHINE,
      });
      expect(pre).toMatchObject({ status: "ready", class: "acp-fake", id });

      // fleetctl resume: the same session, with session/load and no second session/new.
      const r = await resumeTask(
        client,
        { task: TASK, repo, readyTimeoutMs: 40_000 },
        {
          home: base,
          ledger,
          machine: MACHINE,
          preflight: { machine: MACHINE },
        },
      );
      expect(r.how).toBe("resume");
      expect(r.session).toBe(id);
      await waitScreen(r.address, `resumed session ${id}`);
      await waitIdle(r.address, 1);
      const sent = sentLines(log);
      expect(sent.filter((m) => m.method === "session/new")).toHaveLength(1);
      expect(
        sent.filter(
          (m) => m.method === "session/load" && m.params?.sessionId === id,
        ),
      ).toHaveLength(1);
      // The old conversation goes on.
      await ops.send(r.address, "what came before?");
      await waitScreen(r.address, "remember the blue door |");
      expect(records().map((x) => x.kind)).toContain(RESUME_EVENT);

      // Idle with nothing in its inbox: the sleep pass closes it.
      await waitIdle(r.address, 2);
      const slept = await sleepPass(
        client,
        [{ root: repo, name: d.spacedock, records: records() }],
        {
          afterMs: 0,
          home: base,
          ledger,
          preflight: { machine: MACHINE, home: base },
          // No machine's programs are read in the tests (test/preload.ts): it left none running.
          jobs: async () => [],
        },
      );
      expect(slept.map((s) => [s.task, s.session])).toEqual([[TASK, id]]);
      const after = await client.call("terminal.list", { all: true });
      expect(
        after.terminals.filter(
          (t) => t.address === r.address && t.state !== "finished",
        ),
      ).toEqual([]);
      expect(records().map((x) => x.kind)).toContain(SLEEP_EVENT);

      // The next inbox message wakes it into the same session, and is typed in once idle.
      const msg = await sendInbox(
        repo,
        TASK,
        "what came before? (after sleep)",
      );
      const woken = await wakeTask(client, repo, TASK, [msg.num], {
        home: base,
        ledger,
        resume: (cl, input) =>
          resumeTask(
            cl,
            { ...input, readyTimeoutMs: 40_000 },
            {
              home: base,
              ledger,
              machine: MACHINE,
              preflight: { machine: MACHINE },
            },
          ),
      });
      expect(woken.how).toBe("resume");
      const wake = records().filter((x) => x.kind === WAKE_EVENT);
      expect(wake.at(-1)?.data).toMatchObject({ how: "resume", session: id });
      expect(
        sentLines(log).filter(
          (m) => m.method === "session/load" && m.params?.sessionId === id,
        ),
      ).toHaveLength(2);
      expect(
        sentLines(log).filter((m) => m.method === "session/new"),
      ).toHaveLength(1);
      await waitIdle(woken.address, 1);
      const tracker = newInboxTracker();
      const pass = async () => {
        const t = await client.call("terminal.get", {
          terminal: woken.address,
        });
        return inboxPass(
          repo,
          TASK,
          t,
          async (a, text, guard) => {
            await ops.send(a, text, guard ? { if: "idle" } : {});
          },
          tracker,
          { settleMs: 2000 },
        );
      };
      expect((await pass()).delivered).toEqual([msg.num]);
      const done = Date.now() + 30_000;
      let completed: number[] = [];
      while (completed.length === 0) {
        if (Date.now() > done) throw new Error("the message never completed");
        await new Promise((res) => setTimeout(res, 250));
        completed = (await pass()).completed;
      }
      expect(completed).toEqual([msg.num]);
      expect(records().map((x) => x.kind)).toContain(INBOX_COMPLETED);
      // The answer names the prompt typed before the sleep: the same conversation went on.
      await waitScreen(woken.address, "| what came before? |");
      await closeAgent(client, woken.address);
    }, 180_000);
  },
);
