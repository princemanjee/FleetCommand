// Inbox delivery to a Commander at its prompt behind a background shell (task P10.SS1.SH1.T162).
// herdr-core reports a Claude Code agent `working` while a background shell it started runs, even
// once its turn is over; the watcher now reads the screen and delivers then, and `inbox send --now`
// delivers on one screen read. A Commander mid-turn is never typed into.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { repoName } from "../src/fleet-home.ts";
import {
  type InboxCore,
  inboxPass,
  inboxView,
  newInboxTracker,
  runInboxCommand,
  sendInbox,
} from "../src/inbox.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { screenWaitsOnlyOnShell } from "../src/prompt-idle.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-t162-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let n = 0;
function sampleRepo(): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  const r = spawnSync("git", ["init", "-q"], { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  commission(dir, { fleetHome: join(base, "fleet-home") });
  return dir;
}

const RULE = "─".repeat(80);
/** Read from a live Claude Code (t1b6, 19 Dec 2026) that ended its turn with `sleep 900` in the background. */
const BEHIND_SHELL = [
  "❯ Start the shell command 'sleep 900' as a background task and then end your turn.",
  "● Bash(sleep 900)",
  "  ⎿  Running in the background (↓ to manage)",
  "● waiting on the background sleep",
  "✻ Cooked for 11s · done 6:03 AM · 1 shell still running",
  RULE,
  "❯ ",
  RULE,
  "    ▪  bgtry ▪  57% ▪  78% (24G/31G) ▪  2026-12-19 @  06:03:09      81114 tokens",
  "  ⏵⏵ auto mode on · 1 shell · ← 5 agents · ↓ to manage",
  "",
  "",
].join("\n");
/** Read from a live Claude Code (rog/t2b, 19 Dec 2026) mid-turn with a background shell and monitors. */
const MID_TURN = [
  "· Doing… (1m 28s · ↓ 6.5k tokens)",
  "  ⎿  Tip: Use /btw to ask a side question without interrupting Claude",
  RULE,
  "❯ ",
  RULE,
  "  ⏵⏵ auto mode on · 1 shell, 2 monitors · esc to interrupt · ↓ to manage",
].join("\n");

describe("screenWaitsOnlyOnShell", () => {
  test("a prompt behind a background shell is seen; a turn in progress is not", () => {
    expect(screenWaitsOnlyOnShell(BEHIND_SHELL)).toBe(true);
    expect(
      screenWaitsOnlyOnShell(
        `${RULE}\n❯ \n${RULE}\n  ⏵⏵ bypass permissions on · 2 shells, 1 monitor`,
      ),
    ).toBe(true);
    // rog/t2b, 19 Dec 2026 06:14: a ROG agent at its prompt behind a hung check and a monitor
    expect(
      screenWaitsOnlyOnShell(
        [
          "● Noted (77 s). Waiting.",
          "✻ Cooked for 1s · done 6:14 AM · 1 shell, 1 monitor still running",
          RULE,
          "❯ ",
          RULE,
          "  ⏵⏵ auto mode on · 1 shell, 1 monitor · ↓ to manage",
        ].join("\n"),
      ),
    ).toBe(true);
    expect(screenWaitsOnlyOnShell(MID_TURN)).toBe(false);
    // the spinner alone, the esc hint alone, Codex's working line: each is a turn
    for (const sign of [
      "✻ Billowing… (12m 3s · ↓ 1.2k tokens)",
      "  esc to interrupt",
      "• Working (14m 02s • esc to interrupt)",
    ])
      expect(screenWaitsOnlyOnShell(`${BEHIND_SHELL}\n${sign}`)).toBe(false);
  });

  test("no background shell, a typed draft or an old spinner far up decide it correctly", () => {
    // a plain idle prompt is herdr-core's to report
    expect(
      screenWaitsOnlyOnShell(`${RULE}\n❯ \n${RULE}\n  ⏵⏵ auto mode on`),
    ).toBe(false);
    // something typed at the prompt: not empty, so not typed over
    expect(
      screenWaitsOnlyOnShell(BEHIND_SHELL.replace("❯ \n", "❯ half a draft\n")),
    ).toBe(false);
    // an old spinner line far above the last 25 lines does not count
    const old = `✻ Billowing… (1m 3s · ↓ 1k tokens)\n${"line\n".repeat(40)}${BEHIND_SHELL}`;
    expect(screenWaitsOnlyOnShell(old)).toBe(true);
    expect(screenWaitsOnlyOnShell("")).toBe(false);
  });
});

const working = (address = "t1") =>
  ({
    address,
    state: "running",
    status: { state: "working" },
    labels: {},
  }) as never;

function typer() {
  const typed: string[] = [];
  return {
    typed,
    send: async (_a: string, text: string) => {
      typed.push(text);
    },
  };
}

describe("the watcher's pass", () => {
  test("a message to a Commander behind a background shell is delivered on the second look, once", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "check the hung shell");
    const t = typer();
    const tracker = newInboxTracker();
    let screen = BEHIND_SHELL;
    const o = { readScreen: async () => screen };
    // first look: seen, not yet trusted
    let p = await inboxPass(repo, "7", working(), t.send, tracker, o);
    expect(p.delivered).toEqual([]);
    // second look in a row: typed
    p = await inboxPass(repo, "7", working(), t.send, tracker, o);
    expect(p.delivered).toEqual([1]);
    expect(t.typed).toHaveLength(1);
    expect(t.typed[0]).toContain("check the hung shell");
    const d = readLedger(ledgerPath(repo)).records.find(
      (r) => r.kind === "inbox.delivered",
    );
    expect(d?.data?.behindShell).toBe(true);
    // the agent works on it, then is back at its prompt behind the shell: completed
    screen = MID_TURN;
    await inboxPass(repo, "7", working(), t.send, tracker, o);
    expect(inboxView(repo, "7")[0]?.state).toBe("delivered");
    screen = BEHIND_SHELL;
    await inboxPass(repo, "7", working(), t.send, tracker, o);
    p = await inboxPass(repo, "7", working(), t.send, tracker, o);
    expect(p.completed).toEqual([1]);
    expect(inboxView(repo, "7")[0]?.state).toBe("completed");
    expect(t.typed).toHaveLength(1);
  });

  test("a Commander mid-turn is never typed into, background shell or not", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    const t = typer();
    const tracker = newInboxTracker();
    for (let i = 0; i < 4; i++) {
      const p = await inboxPass(repo, "7", working(), t.send, tracker, {
        readScreen: async () => MID_TURN,
      });
      expect(p.delivered).toEqual([]);
    }
    // a turn seen between two prompt screens resets the count
    const screens = [BEHIND_SHELL, MID_TURN, BEHIND_SHELL];
    for (const s of screens) {
      const p = await inboxPass(repo, "7", working(), t.send, tracker, {
        readScreen: async () => s,
      });
      expect(p.delivered).toEqual([]);
    }
    expect(t.typed).toEqual([]);
    expect(inboxView(repo, "7")[0]?.state).toBe("accepted");
  });

  test("a turn starting between the look and the typing stops the delivery", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    const t = typer();
    const tracker = newInboxTracker();
    const reads = [BEHIND_SHELL, BEHIND_SHELL, MID_TURN];
    const o = { readScreen: async () => reads.shift() ?? MID_TURN };
    await inboxPass(repo, "7", working(), t.send, tracker, o);
    const p = await inboxPass(repo, "7", working(), t.send, tracker, o);
    expect(p.delivered).toEqual([]);
    expect(t.typed).toEqual([]);
    expect(inboxView(repo, "7")[0]?.state).toBe("accepted");
  });

  test("without a screen reader the old rule stands: working waits", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    const t = typer();
    const tracker = newInboxTracker();
    await inboxPass(repo, "7", working(), t.send, tracker);
    const p = await inboxPass(repo, "7", working(), t.send, tracker);
    expect(p.delivered).toEqual([]);
  });
});

/** A stand-in core with one Commander for task 42 reporting `working` and showing `screen`. */
function standInCore(repo: string, screen: () => string) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  return {
    calls,
    core: async (): Promise<InboxCore> => ({
      client: {
        call: async (method: string, params: Record<string, unknown>) => {
          calls.push({ method, params });
          if (method === "terminal.list")
            return {
              terminals: [
                {
                  address: "t9",
                  state: "running",
                  status: { state: "working" },
                  labels: {
                    "fleet.task": "42",
                    "fleet.spacedock": repoName(repo),
                    "fleet.role": "commander",
                  },
                },
              ],
            };
          if (method === "terminal.read")
            return { complete: true, how: "screen", text: screen() };
          if (method === "terminal.send") return { started: true };
          if (method === "terminal.interrupt")
            return { key: "esc", outcome: "stopped" };
          throw new Error(`unexpected ${method}`);
        },
      } as unknown as InboxCore["client"],
      close: () => {},
    }),
  };
}

async function cli(
  repo: string,
  core: () => Promise<InboxCore>,
  ...args: string[]
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runInboxCommand([...args, "--root", repo], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    core,
  });
  return { code, out, err };
}

describe("fleetctl inbox send --now", () => {
  test("types at once to a Commander at its prompt behind a background shell", async () => {
    const repo = sampleRepo();
    const c = standInCore(repo, () => BEHIND_SHELL);
    const r = await cli(
      repo,
      c.core,
      "send",
      "42",
      "the check is hung, kill it",
      "--from",
      "first-mate",
      "--now",
    );
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["sent 0001; told the agent in t9"]);
    const sends = c.calls.filter((x) => x.method === "terminal.send");
    expect(sends).toHaveLength(1);
    expect(String(sends[0]?.params.text)).toContain("kill it");
    expect(c.calls.some((x) => x.method === "terminal.interrupt")).toBe(false);
  });

  test("leaves the message accepted for a Commander mid-turn, and never interrupts it", async () => {
    const repo = sampleRepo();
    const c = standInCore(repo, () => MID_TURN);
    const r = await cli(repo, c.core, "send", "42", "steer left", "--now");
    expect(r.code).toBe(0);
    expect(r.out[0]).toContain("mid-turn");
    expect(r.out[0]).toContain("accepted");
    expect(c.calls.some((x) => x.method === "terminal.send")).toBe(false);
    expect(c.calls.some((x) => x.method === "terminal.interrupt")).toBe(false);
    expect(inboxView(repo, "42")[0]?.state).toBe("accepted");
  });

  test("without --now a single send does not type behind a shell; the watcher does", async () => {
    const repo = sampleRepo();
    const c = standInCore(repo, () => BEHIND_SHELL);
    const r = await cli(repo, c.core, "send", "42", "steer left");
    expect(r.code).toBe(0);
    expect(r.out[0]).toContain("behind a background shell");
    expect(c.calls.some((x) => x.method === "terminal.send")).toBe(false);
  });

  test("--now types its own message ahead of one still waiting", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "42", "older one");
    const c = standInCore(repo, () => BEHIND_SHELL);
    const r = await cli(repo, c.core, "send", "42", "urgent one", "--now");
    expect(r.out).toEqual(["sent 0002; told the agent in t9"]);
    const sends = c.calls.filter((x) => x.method === "terminal.send");
    expect(sends).toHaveLength(1);
    expect(String(sends[0]?.params.text)).toContain("Message 0002");
    expect(inboxView(repo, "42").find((m) => m.num === 1)?.state).toBe(
      "accepted",
    );
  });

  test("--now belongs to send only", async () => {
    const repo = sampleRepo();
    const c = standInCore(repo, () => BEHIND_SHELL);
    const r = await cli(repo, c.core, "list", "42", "--now");
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("--now is only valid for inbox send");
  });
});

describe("fleetctl inbox now", () => {
  test("does not press the stop key at a prompt behind a background shell", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "42", "steer left");
    const c = standInCore(repo, () => BEHIND_SHELL);
    const r = await cli(repo, c.core, "now", "42", "1");
    expect(r.err).toEqual([]);
    expect(r.out).toEqual(["delivered 0001 now"]);
    expect(c.calls.some((x) => x.method === "terminal.interrupt")).toBe(false);
    expect(c.calls.filter((x) => x.method === "terminal.send")).toHaveLength(1);
  });

  test("still interrupts a Commander mid-turn", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "42", "steer left");
    const c = standInCore(repo, () => MID_TURN);
    const r = await cli(repo, c.core, "now", "42", "1");
    expect(r.out).toEqual(["delivered 0001 now (the agent was interrupted)"]);
    expect(c.calls.some((x) => x.method === "terminal.interrupt")).toBe(true);
  });
});
