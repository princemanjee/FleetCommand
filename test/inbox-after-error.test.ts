// Inbox delivery to an agent that stopped on an error (task P30.SS2.SH4.T4). herdr-core reports it as `error`, never
// `idle`, so its messages waited for a prompt that had long been there. They are typed when its screen shows the empty
// prompt; never while it works, asks for a permission, sits at a sign-in or waits out a usage limit.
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

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-f4-")));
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
/** The end of a Claude Code screen: `said` above the prompt, `typed` in it, `foot` under it. */
const screenOf = (said: string, typed = "", foot = "auto mode on") =>
  [said, "", RULE, `❯ ${typed}`, RULE, `  ⏵⏵ ${foot}`].join("\n");
const STOPPED = screenOf(
  "● API Error: The response stopped arriving.\n\n✻ Cooked for 4m 10s · done 11:02 PM",
);
const AGAIN = screenOf(
  "● Working on it.\n\n✻ Billowing… (12s · ↓ 1.2k tokens)",
  "",
  "auto mode on · esc to interrupt",
);

const inState = (state: string, kind?: string) =>
  ({
    address: "t1",
    state: "running",
    status: { state, ...(kind === undefined ? {} : { kind }) },
    labels: {},
  }) as never;

async function passes(
  repo: string,
  terminal: never,
  screens: string[],
  o: { times?: number; now?: () => number } = {},
) {
  const typed: { text: string; guard: boolean }[] = [];
  const tracker = newInboxTracker();
  let last = {} as Awaited<ReturnType<typeof inboxPass>>;
  for (let i = 0; i < (o.times ?? 3); i++)
    last = await inboxPass(
      repo,
      "7",
      terminal,
      async (_a, text, guard) => {
        typed.push({ text, guard });
      },
      tracker,
      {
        readScreen: async () =>
          (screens.length > 1 ? screens.shift() : screens[0]) as string,
        ...(o.now === undefined ? {} : { now: o.now }),
      },
    );
  return { typed, last };
}

describe("an agent that stopped on an error", () => {
  test("gets its waiting message, once", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    const { typed } = await passes(repo, inState("error"), [STOPPED]);
    expect(typed).toHaveLength(1);
    expect(typed[0]?.text).toContain("steer left");
    // The core's own guard knows only idle and working, and would refuse this agent.
    expect(typed[0]?.guard).toBe(false);
    expect(inboxView(repo, "7")[0]?.state).toBe("delivered");
  });

  test("gets the second after the first had its time, not both at once", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    await sendInbox(repo, "7", "then right");
    const soon = await passes(repo, inState("error"), [STOPPED]);
    expect(soon.typed).toHaveLength(1);
    const later = await passes(repo, inState("error"), [STOPPED], {
      now: () => Date.now() + 40_000,
    });
    expect(later.typed.map((x) => x.text.includes("then right"))).toEqual([
      true,
    ]);
  });

  test("with background work left running it is at its prompt all the same", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    const screen = screenOf(
      "● API Error: The response stopped arriving.\n\n✻ Cooked for 3s · 1 shell still running",
      "",
      "auto mode on · 1 shell · ↓ to manage",
    );
    const { typed } = await passes(repo, inState("error"), [screen]);
    expect(typed).toHaveLength(1);
  });

  test("is not typed into while it works, is asked something, signs in or waits out a limit", async () => {
    const DIALOG =
      "● Bash(rm x)\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No";
    for (const [why, screen, kind] of [
      ["tries again by itself", AGAIN],
      ["asks for a permission", `${RULE}\n${DIALOG}`],
      ["sign-in menu", " Select login method:\n ❯ 1. Account\n   2. Key"],
      [
        "signed out",
        screenOf("● Please run /login · API Error: 401 authentication_error"),
      ],
      ["the core says sign-in", STOPPED, "auth"],
      [
        "usage limit",
        screenOf("● You've hit your weekly limit · resets in 3 hours"),
      ],
      ["text of unknown origin", screenOf("● API Error: gone", "half a dra")],
      ["no prompt", "API Error: gone"],
      ["unreadable", ""],
    ] as [string, string, string?][]) {
      const repo = sampleRepo();
      await sendInbox(repo, "7", "steer left");
      const { typed } = await passes(repo, inState("error", kind), [screen], {
        times: 2,
      });
      expect([why, typed.length]).toEqual([why, 0]);
      expect([why, inboxView(repo, "7")[0]?.state]).toEqual([why, "accepted"]);
    }
  });

  test("a turn that starts between the look and the typing stops the delivery", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    const { typed } = await passes(repo, inState("error"), [STOPPED, AGAIN], {
      times: 1,
    });
    expect(typed).toEqual([]);
  });

  test("an agent that is asked something is never typed into, whatever its screen shows", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "7", "steer left");
    for (const state of ["blocked", "working"]) {
      const { typed } = await passes(repo, inState(state), [STOPPED]);
      expect(typed).toEqual([]);
    }
  });
});

function standInCore(repo: string, screen: string) {
  const calls: string[] = [];
  const core = async (): Promise<InboxCore> => ({
    client: {
      call: async (method: string) => {
        calls.push(method);
        if (method === "terminal.list")
          return {
            terminals: [
              {
                address: "t9",
                state: "running",
                status: { state: "error" },
                labels: {
                  "fleet.task": "42",
                  "fleet.spacedock": repoName(repo),
                  "fleet.role": "commander",
                },
              },
            ],
          };
        if (method === "terminal.read")
          return { complete: true, how: "screen", text: screen };
        if (method === "terminal.send") return { started: true };
        if (method === "terminal.interrupt")
          return { key: "esc", outcome: "stopped" };
        throw new Error(`unexpected ${method}`);
      },
    } as unknown as InboxCore["client"],
    close: () => {},
  });
  return { calls, core };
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

describe("the commands", () => {
  test("inbox send tells an agent that stopped on an error at once", async () => {
    const repo = sampleRepo();
    const c = standInCore(repo, STOPPED);
    const r = await cli(repo, c.core, "send", "42", "carry on");
    expect(r.out).toEqual(["sent 0001; told the agent in t9"]);
  });

  test("inbox send says why the message waits when it cannot be typed", async () => {
    const repo = sampleRepo();
    const c = standInCore(repo, screenOf("● Please run /login"));
    const r = await cli(repo, c.core, "send", "42", "carry on");
    expect(r.out[0]).toContain("stopped on an error");
    expect(r.out[0]).toContain("accepted");
    expect(r.out[0]).not.toContain("busy");
    expect(c.calls).not.toContain("terminal.send");
  });

  test("inbox now presses no stop key at a prompt after an error", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "42", "carry on");
    const c = standInCore(repo, STOPPED);
    const r = await cli(repo, c.core, "now", "42", "1");
    expect(r.err).toEqual([]);
    expect(c.calls).toContain("terminal.send");
    expect(c.calls).not.toContain("terminal.interrupt");
  });

  test("inbox now does not type at a sign-in", async () => {
    const repo = sampleRepo();
    await sendInbox(repo, "42", "carry on");
    const c = standInCore(repo, screenOf("● Please run /login"));
    const r = await cli(repo, c.core, "now", "42", "1");
    expect(r.code).toBe(1);
    expect(r.err[0]).toContain("sign-in");
    expect(c.calls).not.toContain("terminal.send");
    expect(c.calls).not.toContain("terminal.interrupt");
  });
});
