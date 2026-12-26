// A message to an agent on another machine lands in that machine's inbox (task P30.SS1.SH1.T85). On 25 Dec three
// orders sent on the PC to a busy agent on the Mac stayed in the PC's inbox, and two of them were never shown to it.
// Two repositories with a fleet home each stand for the two machines; the call between them is the real answering code.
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
import { join } from "node:path";
import { COMMANDER_ENV } from "../src/command-guard-hook.ts";
import { commission } from "../src/commission.ts";
import { thisSector } from "../src/fleet-home.ts";
import {
  ackInbox,
  type InboxCore,
  inboxPass,
  inboxView,
  newInboxTracker,
  runInboxCommand,
  sendInbox,
} from "../src/inbox.ts";
import {
  askBack,
  type CarryAnswer,
  type CarryAsk,
  type CarryCall,
  carriedTasks,
  carryStep,
  newCarryRuntime,
  placeOfAgent,
  takeCarried,
} from "../src/inbox-carry.ts";
import { runInboxHook } from "../src/inbox-hook.ts";
import { tellUnread } from "../src/inbox-unread.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { planPath } from "../src/plan-store.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";

setDefaultTimeout(60_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-t85-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const TASK = "P1.SS1.SH1.T1";
const FAR = "farbox";
const CONNECTED = [{ name: FAR, host: "far-host", state: "connected" }];
const AWAY = [
  { name: FAR, host: "far-host", state: "unreachable", why: "no route" },
];
let n = 0;

/** One machine: a fleet home and its own checkout of the same project. */
function machine(): { home: string; repo: string } {
  const dir = join(base, `m${n++}`);
  const repo = join(dir, "dock");
  const home = join(dir, "home");
  mkdirSync(repo, { recursive: true });
  const r = spawnSync("git", ["init", "-q"], { cwd: repo });
  if (r.status !== 0) throw new Error("git init failed");
  commission(repo, { fleetHome: home });
  return { home, repo };
}

/** A plan whose one Task is worked on where `task` says. */
function emptyPlanFor(repo: string, id: string, task: object): void {
  const parts = id.split(".");
  const levels = ["epic", "feature", "sprint", "task"];
  const items = levels.map((level, i) => ({
    id: parts.slice(0, i + 1).join("."),
    level,
    parent: i === 0 ? null : parts.slice(0, i).join("."),
    title: level,
    status: "doing",
    desc: "",
    ...(level === "task"
      ? { ref: 1, after: [], priority: "normal", ...task }
      : {}),
  }));
  const labels = {
    epic: "Epic",
    feature: "Feature",
    sprint: "Sprint",
    task: "Task",
    item: "Work item",
  };
  writeFileSync(
    planPath(repo),
    JSON.stringify({ title: "t", project: "dock", labels, items }),
  );
}

type State = "idle" | "working";
const terminal = (address: string, state: State) =>
  ({
    address,
    state: "running",
    status: { state },
    created_ms: 0,
    labels: {},
  }) as never;

/** A core that lists `terminals` and `machines`; what is typed goes to `typed`. */
function core(
  terminals: unknown[],
  machines: unknown[] = CONNECTED,
  typed: string[] = [],
) {
  return async () =>
    ({
      client: {
        call: async (method: string, p: { text?: string }) => {
          if (method === "terminal.list") return { terminals, machines };
          if (method === "terminal.read")
            return { complete: true, how: "screen", text: "❯ \n" };
          if (method === "terminal.send") {
            typed.push(String(p.text));
            return { turn: 1 };
          }
          throw new Error(`unexpected ${method}`);
        },
      },
      close: () => {},
    }) as unknown as InboxCore;
}

interface Link {
  cut: boolean;
  lost: boolean;
  asks: CarryAsk[];
  typed: string[];
  call: CarryCall;
}

/** The link between the two machines; `cut` makes the other one not answer, `lost` drops an answer after the work. */
function link(far: { home: string }, state: State = "working"): Link {
  const l: Link = {
    cut: false,
    lost: false,
    asks: [],
    typed: [],
    call: async (_machine, ask) => {
      l.asks.push(ask);
      if (l.cut) return { why: "it did not answer in time" };
      const answer: CarryAnswer = await takeCarried(
        JSON.parse(JSON.stringify(ask)),
        {
          fleetHome: far.home,
          core: core([terminal("t2", state)], [], l.typed),
        },
      );
      return l.lost ? { why: "it did not answer in time" } : { answer };
    },
  };
  return l;
}

async function cli(
  repo: string,
  l: { call: CarryCall },
  terminals: unknown[],
  machines: unknown[],
  ...args: string[]
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runInboxCommand([...args, "--root", repo], {
    out: (x) => out.push(x),
    err: (x) => err.push(x),
    core: core(terminals, machines),
    carry: l.call,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const hook = (repo: string) =>
  runInboxHook(
    JSON.stringify({ hook_event_name: "PostToolUse", session_id: "s1" }),
    { repo, task: TASK, harness: "claude-code" },
    { env: { [COMMANDER_ENV]: TASK } },
  );
const lines = (repo: string) => inboxView(repo, TASK).map((m) => m.line);
const farAgent = [terminal(`${FAR}/t2`, "working")];
const dock = (repo: string) => ({ root: repo, task: TASK, spacedock: "dock" });

/** One pass of the watcher's step, waited for. */
async function step(
  repo: string,
  l: { call: CarryCall },
  agent: never | undefined,
  machines: typeof CONNECTED = CONNECTED,
  rt = newCarryRuntime(),
  now = Date.now(),
) {
  carryStep(dock(repo), agent, machines, rt, { call: l.call, now });
  await Promise.all(rt.busy.values());
  return rt;
}

describe("inbox send to an agent on another machine", () => {
  test("three in a row are in that machine's inbox, and reach the agent at its next step, in order, once", async () => {
    const near = machine();
    const far = machine();
    const l = link(far);
    for (const w of ["one", "two", "three"]) {
      const r = await cli(
        near.repo,
        l,
        farAgent,
        CONNECTED,
        ...["send", TASK, w, "--now"],
      );
      expect(r.code).toBe(0);
      expect(r.out).toContain(`it is in the inbox on ${FAR} as 000`);
    }
    expect(lines(far.repo)).toEqual(["one", "two", "three"]);
    const text = JSON.parse(await hook(far.repo)).systemMessage as string;
    const at = ["one", "two", "three"].map((w) => text.indexOf(`: ${w} (when`));
    expect(at.every((x) => x > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(await hook(far.repo)).toBe("");
    // The acknowledgement comes back to the sender's list.
    await ackInbox(far.repo, TASK, 1);
    await askBack(near.repo, TASK, { call: l.call });
    const list = await cli(
      near.repo,
      l,
      farAgent,
      CONNECTED,
      ...["list", TASK, "--all"],
    );
    expect(list.out).toMatch(/0001 {2}read just now, handled \(on farbox/);
    expect(list.out).toMatch(/0002 {2}read just now \(on farbox, as 0002\)/);
    const mine = inboxView(near.repo, TASK);
    const there = inboxView(far.repo, TASK);
    expect(mine.map((m) => m.deliveredAt)).toEqual(
      there.map((m) => m.deliveredAt),
    );
  });

  test("an idle agent there has it typed at once, by its own machine only", async () => {
    const near = machine();
    const far = machine();
    const l = link(far, "idle");
    const agent = terminal(`${FAR}/t2`, "idle");
    const r = await cli(near.repo, l, [agent], CONNECTED, "send", TASK, "go");
    expect(r.out).toBe(`sent 0001; told the agent in ${FAR}/t2`);
    expect(l.typed).toHaveLength(1);
    const here: string[] = [];
    await inboxPass(
      near.repo,
      TASK,
      agent,
      async (_a, t) => {
        here.push(t);
      },
      newInboxTracker(),
    );
    expect(here).toEqual([]);
  });

  test("a machine that does not answer: NOT SENT, and the message goes once when it is back", async () => {
    const near = machine();
    const far = machine();
    const l = link(far);
    l.cut = true;
    const r = await cli(
      near.repo,
      l,
      farAgent,
      CONNECTED,
      ...["send", TASK, "wait"],
    );
    expect(r.out).toStartWith(`NOT SENT yet to ${FAR}: it did not answer`);
    expect(r.out).not.toMatch(/\bsent 0001/);
    const list = () =>
      cli(near.repo, l, farAgent, CONNECTED, ...["list", TASK]);
    expect((await list()).out).toContain(`NOT SENT yet, waits here for ${FAR}`);
    expect(lines(far.repo)).toEqual([]);
    l.cut = false;
    await step(near.repo, l, farAgent[0]);
    expect(lines(far.repo)).toEqual(["wait"]);
    expect((await list()).out).toContain("not read yet");
    // its files name the first sender's machine and time
    const file = readFileSync(
      inboxView(far.repo, TASK)[0]?.file as string,
      "utf8",
    );
    expect(file).toContain(`origin: ${thisSector()}`);
    expect(file).toContain(`sent: ${inboxView(near.repo, TASK)[0]?.sent}`);
  });

  test("an answer that got lost never writes the message twice", async () => {
    const near = machine();
    const far = machine();
    const l = link(far);
    l.lost = true;
    await cli(near.repo, l, farAgent, CONNECTED, "send", TASK, "once");
    expect(lines(far.repo)).toEqual(["once"]);
    l.lost = false;
    await cli(near.repo, l, farAgent, CONNECTED, "send", TASK, "then this");
    expect(lines(far.repo)).toEqual(["once", "then this"]);
  });

  test("sent again under its request while it waits here: tried again, and called sent only once it is there", async () => {
    const near = machine();
    const far = machine();
    const l = link(far);
    l.cut = true;
    const send = async () =>
      (
        await cli(
          near.repo,
          l,
          farAgent,
          CONNECTED,
          ...["send", TASK, "ask", "--request", "q-1", "--from", "captain"],
        )
      ).out;
    expect(await send()).toStartWith("NOT SENT yet");
    expect(await send()).toStartWith("NOT SENT yet");
    l.cut = false;
    expect(await send()).toStartWith("sent 0001; it is in the inbox on");
    expect(await send()).toBe("sent 0001; it was already there");
    expect(lines(near.repo)).toEqual(["ask"]);
    expect(lines(far.repo)).toEqual(["ask"]);
  });

  test("a machine whose answer does not show the message has not got it", async () => {
    const near = machine();
    const call: CarryCall = async () => ({ answer: { v: 1, states: [] } });
    const r = await cli(
      near.repo,
      { call },
      farAgent,
      CONNECTED,
      ...["send", TASK, "x"],
    );
    expect(r.out).toStartWith("NOT SENT yet");
  });

  test("cancel and now work on the copy there; move says it cannot", async () => {
    const near = machine();
    const far = machine();
    const l = link(far);
    const run = (...a: string[]) =>
      cli(near.repo, l, farAgent, CONNECTED, ...a);
    await run("send", TASK, "a");
    await run("send", TASK, "b");
    expect((await run("cancel", TASK, "1")).out).toBe(
      `cancelled 0001 (on ${FAR})`,
    );
    expect(inboxView(far.repo, TASK)[0]?.state).toBe("cancelled");
    expect(inboxView(near.repo, TASK)[0]?.state).toBe("cancelled");
    expect((await run("move", TASK, "2", "first")).err).toContain(FAR);
    await hook(far.repo);
    expect((await run("cancel", TASK, "2")).err).toContain("already delivered");
  });
});

describe("the watcher carries what every other sender wrote", () => {
  test("the owner's comment on a card reaches the agent's machine, with its receipts back", async () => {
    const near = machine();
    const far = machine();
    const l = link(far);
    // What a card's comment does (P21.SS2.SH1.T2): only the message file, under a request id of its own.
    await sendInbox(near.repo, TASK, "Comment on card: use blue", {
      from: "admiral",
      request: "comment-1",
    });
    await step(near.repo, l, farAgent[0]);
    expect(inboxView(far.repo, TASK)[0]).toMatchObject({
      from: "admiral",
      request: "comment-1",
      line: "Comment on card: use blue",
    });
    await hook(far.repo);
    const rt = await step(near.repo, l, farAgent[0]);
    expect(inboxView(near.repo, TASK)[0]?.state).toBe("delivered");
    // asked again only after a while
    const asked = l.asks.length;
    await step(near.repo, l, farAgent[0], CONNECTED, rt);
    expect(l.asks).toHaveLength(asked);
  });

  test("more than one call holds go over in order", async () => {
    const near = machine();
    const far = machine();
    const l = link(far);
    const all = Array.from({ length: 13 }, (_, i) => `order ${i}`);
    for (const w of all) await sendInbox(near.repo, TASK, w);
    await step(near.repo, l, farAgent[0]);
    expect(lines(far.repo)).toEqual(all);
    expect(l.asks.map((a) => a.put?.length)).toEqual([10, 3]);
  });

  test("a message that came from another machine is never carried on", async () => {
    const near = machine();
    const far = machine();
    const l = link(far);
    await sendInbox(near.repo, TASK, "from afar", { origin: "third" });
    await step(near.repo, l, farAgent[0]);
    expect(l.asks).toEqual([]);
  });

  test("an agent that moved here before it read the message gets it here, and not there too", async () => {
    const near = machine();
    const far = machine();
    const l = link(far);
    await sendInbox(near.repo, TASK, "follow me");
    await step(near.repo, l, farAgent[0]);
    expect(await hook(near.repo)).toBe("");
    await step(near.repo, l, terminal("t1", "working"));
    expect(inboxView(far.repo, TASK)[0]?.state).toBe("cancelled");
    expect(await hook(near.repo)).toContain("follow me");
    expect(await hook(far.repo)).toBe("");
  });

  test("an acknowledgement after the end still comes back; then nobody asks any more", async () => {
    const near = machine();
    const far = machine();
    const l = link(far);
    await sendInbox(near.repo, TASK, "do it");
    await step(near.repo, l, farAgent[0]);
    await hook(far.repo);
    await ackInbox(far.repo, TASK, 1);
    await step(near.repo, l, undefined);
    expect(inboxView(near.repo, TASK)[0]).toMatchObject({
      handled: true,
      state: "completed",
    });
    const { readReceipts } = await import("../src/inbox.ts");
    expect(carriedTasks(readReceipts(near.repo)).size).toBe(0);
  });
});

describe("a machine that is away", () => {
  test("the plan says where the agent works when its terminal is not in sight", () => {
    const near = machine();
    emptyPlanFor(near.repo, TASK, { machine: FAR, status: "doing" });
    const at = (m: typeof CONNECTED) =>
      placeOfAgent(near.repo, TASK, undefined, m);
    expect(at(CONNECTED)).toEqual({ machine: FAR });
    expect(at(AWAY as never)).toEqual({
      machine: FAR,
      down: "it is not connected (unreachable: no route)",
    });
    // its isolated copy is here: so is the agent
    mkdirSync(join(near.repo, ".fleet", "spacedock", `cmd-${TASK}`), {
      recursive: true,
    });
    expect(at(CONNECTED)).toBeUndefined();
    const done = machine();
    emptyPlanFor(done.repo, TASK, { machine: FAR, status: "done" });
    expect(placeOfAgent(done.repo, TASK, undefined, CONNECTED)).toBeUndefined();
    const here = machine();
    emptyPlanFor(here.repo, TASK, { machine: thisSector(), status: "doing" });
    expect(placeOfAgent(here.repo, TASK, undefined, CONNECTED)).toBeUndefined();
  });

  test("the sender is told, the First Mate once after 10 minutes, and it goes when the machine is back", async () => {
    const near = machine();
    const far = machine();
    const l = link(far);
    emptyPlanFor(near.repo, TASK, { machine: FAR, status: "doing" });
    for (const w of ["a", "b"]) {
      const r = await cli(near.repo, l, [], AWAY, "send", TASK, w);
      expect(r.out).toStartWith(
        `NOT SENT yet to ${FAR}: it is not connected (unreachable: no route)`,
      );
    }
    expect(l.asks).toEqual([]);
    const wakes = wakeQueuePaths(near.home);
    const tell = (minutes: number) =>
      tellUnread(near.repo, TASK, "dock", undefined, wakes, {
        now: Date.now() + minutes * 60_000,
      });
    expect(await tell(9)).toEqual([]);
    expect(await tell(11)).toEqual([1, 2]);
    expect(await tell(30)).toEqual([]);
    const told = listPending(wakes);
    expect(told).toHaveLength(1);
    expect(told[0]?.line).toContain(
      `messages 0001, 0002 for it are NOT SENT for 11 minutes: ${FAR} has not taken them`,
    );
    const rt = await step(near.repo, l, undefined, AWAY as never);
    expect(l.asks).toEqual([]);
    await step(near.repo, l, undefined, CONNECTED, rt);
    expect(lines(far.repo)).toEqual(["a", "b"]);
    // where it stands is written once, not at every pass
    const kinds = readLedger(ledgerPath(near.repo)).records.filter(
      (r) => r.kind === "inbox.carried",
    );
    expect(kinds).toHaveLength(4);
  });

  test("only the machine that sent a message tells that it stays unread", async () => {
    const near = machine();
    const far = machine();
    const l = link(far);
    await cli(near.repo, l, farAgent, CONNECTED, "send", TASK, "read me");
    const at = { now: Date.now() + 11 * 60_000 };
    const told = async (m: { repo: string; home: string }, agent: unknown) =>
      tellUnread(
        m.repo,
        TASK,
        "dock",
        agent as never,
        wakeQueuePaths(m.home),
        at,
      );
    expect(await told(far, terminal("t2", "working"))).toEqual([]);
    expect(await told(near, farAgent[0])).toEqual([1]);
  });

  test("the other machine answers in words when it has no such project", async () => {
    const out: string[] = [];
    const ask = { spacedock: "nowhere", task: TASK, from: "x" };
    const code = await runInboxCommand(
      ["take", Buffer.from(JSON.stringify(ask)).toString("base64url")],
      { out: (l) => out.push(l), err: () => {}, fleetHome: machine().home },
    );
    expect(code).toBe(1);
    expect(JSON.parse(out[0] as string)).toEqual({
      v: 1,
      error: "it has no project named nowhere",
    });
  });
});
