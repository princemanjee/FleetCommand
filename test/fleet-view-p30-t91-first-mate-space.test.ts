// Task P30.SS1.SH1.T91: the owner, 25 Dec 17:52 on the PC, "Why [...] is chat empty AGAIN??". The First Mate's own
// space was open (slug herdr-fleet-hq). For a slug that starts with herdr- the chat listed only the lines typed since
// the window started, while the First Mate writes to FleetCommand's ledger: in its own space its chat was always
// empty. The five earlier fixes read the FleetCommand project and never opened this space.
//
// Here every kind of project the panel can have (a real project, the First Mate's space by its terminal and by its
// agent page, another Herdr space, none) is read after a restart of the window, against a ledger with messages.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runMailboxCommand, say } from "../src/mailbox.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import {
  keepModState,
  resetHcHandler,
  resetSharedStore,
  setAgentsList,
  setExecHandler,
  setHcHandler,
  setHomes,
  setSpacesList,
  setTerminalsList,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );
const g = globalThis as Any;

const FM_SPACE = "herdr-fleet-hq";
const OTHER_SPACE = "herdr-scratch";
const ASKED = "Why is the chat empty again?";
const TOLD = "The chat shows the First Mate's own conversation now.";

let tmp = "";
let repo = "";
let backupDir = "";
let lib: Any;
let chatMod: Any;
let keep: Any;
let core: Any;
let counts: Any;
let fcSlug = "";
let hang = false;
let undo: () => void = () => {};
const calls: string[][] = [];
const prevHome = process.env.FLEET_HOME;

/** The owner-input backup over a real folder, as the window keeps it. */
function realBackup(dir: string) {
  return core.makeBackup({
    dir,
    list: async (d: string) => readdir(d).catch(() => []),
    read: async (f: string) => readFile(f, "utf8").catch(() => null),
    write: async (f: string, text: string, expected: string | null) => {
      const now = await readFile(f, "utf8").catch(() => null);
      if (now !== expected) throw new Error("stale snapshot");
      writeFileSync(f, text);
    },
    mkdir: async (d: string) => {
      mkdirSync(d, { recursive: true });
    },
  });
}

// A chat panel as the window makes it at start: no project known, nothing read yet.
const freshChat = () => {
  let input = "";
  const c: Any = Object.create(chatMod.Chat.prototype);
  Object.assign(c, {
    project: null,
    events: [],
    sent: [],
    tab: "chat",
    filter: null,
    pair: null,
    fmTo: null,
    draft: "",
    scroll: { scroll_to_item: () => {} },
    input: {
      set_value: (v: string) => {
        input = v;
      },
      value: () => input,
    },
  });
  return c;
};
const frame = () => {
  const pending: Promise<unknown>[] = [];
  const cx: Any = {
    notify() {},
    spawn: (f: (cx: unknown) => Promise<unknown>) => {
      const run = Promise.resolve().then(() => f(cx));
      pending.push(run.catch(() => {}));
      return run;
    },
    timer: {
      after: (ms: number, f: (cx: unknown) => void) =>
        void setTimeout(() => f(cx), ms),
      // The reply watch runs once at once here, instead of every 3 s.
      every: (_ms: number, f: (cx: unknown) => void) => {
        pending.push(Promise.resolve().then(() => f(cx)));
        return { cancel() {} };
      },
    },
  };
  const settle = async () => {
    for (let i = 0; i < 40 && pending.length; i++)
      await Promise.all(pending.splice(0));
  };
  return { cx, settle };
};
/** The window starts again: its memory is gone, its files are not. */
async function restart() {
  for (const k of Object.keys(g.__fvLocalChat ?? {})) delete g.__fvLocalChat[k];
  lib.clearSpacedockCache();
  keep.setBackupForTest(realBackup(backupDir));
  await keep.startOwnerInputs();
  return freshChat();
}
const open = {
  real: () => {
    sharedStore.delete("mp.view");
    sharedStore.set("mp.project", fcSlug);
  },
  terminal: () => {
    sharedStore.delete("mp.view");
    sharedStore.set("mp.project", FM_SPACE);
  },
  agentPage: () => {
    sharedStore.set("mp.project", FM_SPACE);
    sharedStore.set("mp.view", {
      kind: "project",
      slug: FM_SPACE,
      tab: "agent",
      agent: "first-mate",
    });
  },
  other: () => {
    sharedStore.delete("mp.view");
    sharedStore.set("mp.project", OTHER_SPACE);
  },
  none: () => {
    sharedStore.delete("mp.view");
    sharedStore.delete("mp.project");
  },
};
/** The lines the panel lists after a restart of the window with `where` open. */
async function afterRestart(where: keyof typeof open) {
  open[where]();
  const c = await restart();
  // The agent's page follows its agent (chat.js draw: pick).
  if (where === "agentPage") c.filter = "first-mate";
  await c.reload(frame().cx);
  return c;
}
const texts = (c: Any): string[] => c.visible().map((e: Any) => e.text);

beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-p30-t91-")));
  process.env.FLEET_HOME = joinPath(p, tmp, "home");
  repo = joinPath(p, tmp, "FleetCommand");
  backupDir = joinPath(p, tmp, "owner-inputs");
  spawnSync("git", ["init", "-q", repo]);
  await commission(repo);
  await say(repo, "ty", "first-mate", ASKED);
  await say(repo, "first-mate", "admiral", TOLD);
  // A Commander's line to the First Mate is in that Commander's own box, never the main chat.
  await say(repo, "cmd-P1.SS1.SH1.T1", "first-mate", "a Commander's line");
  lib = await load("lib.js");
  chatMod = await load("chat.js");
  keep = await load("ownerkeep.js");
  core = await load("ownerinputs.js");
  counts = await load("counts.js");
  // After the mod is loaded: what it keeps for the whole process is put back, not removed (the next file reads it).
  undo = keepModState();
  setHomes({
    home: joinPath(p, tmp, "user-home"),
    appHome: joinPath(p, tmp, "app-home"),
  });
  const fh = lib.fleetHome();
  mkdirSync(fh, { recursive: true });
  writeFileSync(
    joinPath(p, fh, "spacedocks.json"),
    JSON.stringify([{ name: "FleetCommand", path: repo }]),
  );
  lib.clearSpacedockCache();
  resetSharedStore();
  const V = getVersion();
  setExecHandler(async (_c, args = []) => {
    calls.push([...args]);
    // The busy PC: fleetctl never answers. The owner-input backup's own calls (its copy, its wait) still do: one left hanging
    // would hold every later copy of this process (the next test file's too).
    const own =
      args[0] === "owner-inputs" ||
      (args[0] === "screen" && args[1] === "sleep");
    if (hang && !own) return new Promise(() => {});
    const ok = (o: unknown) => ({
      code: 0,
      stdout: JSON.stringify(o),
      stderr: "",
    });
    if (args[0] === "fleet")
      return ok({
        fleets: [
          {
            name: "local",
            local: true,
            version: V,
            reachable: true,
            compatible: true,
          },
        ],
      });
    if (args[0] === "spacedock")
      return ok([{ name: "FleetCommand", path: repo }]);
    if (args[0] === "say") {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runMailboxCommand("say", args.slice(1), {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
      });
      return { code, stdout: out.join("\n"), stderr: err.join("\n") };
    }
    return ok([]);
  });
  // The First Mate runs in its own space (`fleetctl hq`: space fleet-hq, tab first-mate); another agent in a plain space.
  setTerminalsList([
    {
      address: "t7",
      name: "first-mate",
      state: "live",
      status: "idle",
      labels: { "fleet.role": "first-mate" },
    },
  ]);
  setAgentsList([
    {
      address: "t7",
      space: "fleet-hq",
      space_name: "First Mate",
      tab_name: "first-mate",
      app: "claude",
    },
    {
      address: "t9",
      space: "scratch",
      space_name: "Scratch",
      tab_name: "codex",
      app: "codex",
    },
  ]);
  setSpacesList([
    { id: "fleet-hq", named: true },
    { id: "scratch", named: true },
  ]);
  fcSlug = (await lib.listSpacedockGroups())
    .flatMap((x: Any) => x.spacedocks)
    .find((s: Any) => s.name === "FleetCommand").slug;
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevHome;
  keep.setBackupForTest(null);
  resetHcHandler();
  setTerminalsList([]);
  setAgentsList([]);
  setSpacesList([]);
  setHomes({ home: null, appHome: null });
  undo();
  rmSync(tmp, { recursive: true, force: true });
});

describe("T91: after a restart of the window, against a ledger with messages", () => {
  it("the FleetCommand project lists the First Mate's lines and the owner's", async () => {
    const c = await afterRestart("real");
    expect(c.project?.name).toBe("FleetCommand");
    expect(texts(c)).toEqual([ASKED, TOLD]);
  });

  it("the First Mate's own space, opened by its terminal, lists the same lines", async () => {
    const c = await afterRestart("terminal");
    expect(lib.isFirstMateSpace(c.project)).toBe(true);
    expect(c.firstMateHome()).toBe(true);
    expect(texts(c)).toEqual([ASKED, TOLD]);
  });

  it("the First Mate's agent page lists the same lines", async () => {
    const c = await afterRestart("agentPage");
    expect(c.firstMateHome()).toBe(true);
    expect(texts(c)).toEqual([ASKED, TOLD]);
  });

  it("no project open lists the same lines", async () => {
    const c = await afterRestart("none");
    expect(c.project).toBeNull();
    expect(texts(c)).toEqual([ASKED, TOLD]);
  });

  it("another Herdr space says in words which chat it is and why it is empty", async () => {
    const c = await afterRestart("other");
    expect(c.project?.name).toBe("Scratch");
    expect(c.firstMateHome()).toBe(false);
    expect(texts(c)).toEqual([]);
    const said = c.emptyText(c.note([]));
    expect(said).toContain("Scratch");
    expect(said).toContain("plain Herdr space");
    expect(said).toContain("It is empty because you have typed none");
  });

  it("another Herdr space with lines typed to its agent still lists them", async () => {
    keep.setBackupForTest(realBackup(backupDir));
    const id = await keep.keepInput({
      kind: "terminal",
      where: OTHER_SPACE,
      to: "codex",
      text: "run the tests again",
    });
    await keep.sentOk(id);
    // A line whose words went back into the box was never sent: it is not listed.
    const back = await keep.keepInput({
      kind: "terminal",
      where: OTHER_SPACE,
      to: "codex",
      text: "never delivered",
    });
    await keep.sentSuperseded(back, "not delivered");
    const c = await afterRestart("other");
    expect(texts(c)).toEqual(["run the tests again"]);
    // and they are no part of the First Mate's conversation
    expect(texts(await afterRestart("terminal"))).toEqual([ASKED, TOLD]);
  });

  it("on a busy machine (fleetctl answers nothing) the First Mate's lines are there at once, with no fleetctl call", async () => {
    for (const where of ["terminal", "agentPage", "none"] as const) {
      open[where]();
      const c = await restart();
      hang = true;
      const before = calls.length;
      try {
        await c.opening(lib.currentSlug(), frame().cx, c.firstMateHome());
        expect(texts(c)).toEqual([ASKED, TOLD]);
        // The owner-input backup copies its own lines in the background; the chat asks fleetctl nothing.
        expect(
          calls
            .slice(before)
            .filter((a) => a[0] !== "owner-inputs" && a[1] !== "sleep"),
        ).toEqual([]);
      } finally {
        hang = false;
      }
    }
    await lib.listSpacedockGroups();
  });
});

describe("T91: what the owner typed in the First Mate's space before the fix", () => {
  it("stands in the conversation in time order, in its space and in FleetCommand", async () => {
    keep.setBackupForTest(realBackup(backupDir));
    const id = await keep.keepInput({
      kind: "terminal",
      where: FM_SPACE,
      to: "first-mate",
      text: "NOTHING is in the chat window",
    });
    await keep.sentOk(id);
    await new Promise((r) => setTimeout(r, 15));
    await say(repo, "first-mate", "admiral", "Looking at it now.");
    const want = [
      ASKED,
      TOLD,
      "NOTHING is in the chat window",
      "Looking at it now.",
    ];
    for (const where of ["terminal", "agentPage", "none", "real"] as const)
      expect(texts(await afterRestart(where))).toEqual(want);
  });
});

describe("T91: a line typed in the First Mate's space", () => {
  it("is kept in FleetCommand's ledger with its answer, and both stay after a restart", async () => {
    const c = await afterRestart("terminal");
    // The panel talks to the First Mate at once in its own space (chat.js draw).
    c.fmTo = lib.firstMateTalk();
    expect(c.fmTo?.name).toBe("first-mate");
    let typed = "";
    setHcHandler(async (args) => {
      if (args[0] === "send") {
        typed = String(args[3] ?? "");
        return {
          code: 0,
          stdout: JSON.stringify({ started: true, status: "idle" }),
          stderr: "",
        };
      }
      if (args[0] === "read") {
        const text = [
          `❯ ${typed.split("\n")[0] ?? ""}`,
          "  is it fixed?",
          "",
          "● It is, Fleet Admiral: your space shows the whole conversation.",
          "",
          "❯ ",
        ].join("\n");
        return {
          code: 0,
          stdout: JSON.stringify({ text, why: "idle" }),
          stderr: "",
        };
      }
      return { code: 1, stdout: "", stderr: "" };
    });
    const f = frame();
    c.sendFirstMate(f.cx, "is it fixed?");
    await f.settle();
    // The screen line names the folder the conversation is kept in, so the First Mate's own hook writes its answer there.
    expect(typed.split("\n")[0]).toContain("chat kept in");
    const said = readLedger(ledgerPath(repo))
      .records.filter((r) => r.kind === "message.say")
      .map((r) => [r.data?.from, r.data?.to, r.data?.text]);
    expect(said.slice(-2)).toEqual([
      ["ty", "first-mate", "is it fixed?"],
      [
        "first-mate",
        "admiral",
        "It is, Fleet Admiral: your space shows the whole conversation.",
      ],
    ]);
    const tail = [
      "is it fixed?",
      "It is, Fleet Admiral: your space shows the whole conversation.",
    ];
    for (const where of ["terminal", "agentPage", "none", "real"] as const)
      expect(texts(await afterRestart(where)).slice(-2)).toEqual(tail);
  });

  it("the pill's × leaves the conversation: its lines are not drawn as the space's own", async () => {
    const c = await afterRestart("terminal");
    c.fmTo = lib.firstMateTalk();
    expect(texts(c).length).toBeGreaterThan(0);
    c.leaveFirstMate();
    expect(c.firstMateHome()).toBe(false);
    // Only what was typed into this space's terminals, from the owner-input backup.
    expect(texts(c)).toEqual(["NOTHING is in the chat window"]);
    await c.reload(frame().cx);
    expect(texts(c)).toEqual(["NOTHING is in the chat window"]);
  });
});

describe("T91: an answer that only went to the First Mate's terminal", () => {
  const context =
    "[Screen: spacedock herdr-fleet-hq · page overview · chat kept in C:/Users/someone/AppData/Local/Temp/ft91-abc/FleetCommand]";

  it("is read although the terminal shows the long screen line on several rows", () => {
    const screen = [
      "❯ [Screen: spacedock herdr-fleet-hq · page overview · chat kept in C:/Users/someone/AppData/Local/Temp/f",
      "t91-abc/FleetCommand]",
      "  is it fixed?",
      "",
      "● It is, Fleet Admiral.",
      "",
      "❯ ",
    ].join("\n");
    expect(lib.firstMateReply(screen, context)).toEqual({
      text: "It is, Fleet Admiral.",
      done: false,
    });
  });

  it("is still read from one row, and another prompt is not taken for it", () => {
    const one = [`❯ ${context}`, "  is it fixed?", "", "● Yes.", ""].join("\n");
    expect(lib.firstMateReply(one, context).text).toBe("Yes.");
    const other = ["❯ [Screen: page dashboard]", "  hello", "", "● Hi."].join(
      "\n",
    );
    expect(lib.firstMateReply(other, context).text).toBeNull();
  });
});

describe("T91: a chat with no lines says which conversation it shows and why it is empty", () => {
  const empty = (over: Record<string, unknown>) => {
    const c = freshChat();
    Object.assign(c, over);
    return c.emptyText(null) as string;
  };

  it("the First Mate conversation: where it is kept, and that nobody wrote yet", () => {
    open.terminal();
    const said = empty({
      eventsSlug: chatMod.FM_CHAT,
      homeChat: { home: fcSlug, name: "FleetCommand", path: repo, why: null },
    });
    expect(said).toContain("your conversation with the First Mate");
    expect(said).toContain("FleetCommand");
    expect(said).toContain("It is empty because neither of you has written");
  });

  it("the First Mate conversation with no FleetCommand project here", () => {
    open.none();
    const said = empty({
      eventsSlug: chatMod.FM_CHAT,
      homeChat: { home: null, name: "FleetCommand", path: null, why: "none" },
    });
    expect(said).toContain("your conversation with the First Mate");
    expect(said).toContain(
      "It is empty because FleetCommand is not a project on this computer",
    );
  });

  it("the First Mate conversation whose copy could not be read", () => {
    open.none();
    const said = empty({
      eventsSlug: chatMod.FM_CHAT,
      homeChat: { home: null, name: "FleetCommand", path: repo, why: "unread" },
    });
    expect(said).toContain("could not be read just now");
  });

  it("a real project's team chat", async () => {
    open.real();
    const project = await lib.loadProject(fcSlug);
    const said = empty({ project });
    expect(said).toContain("No messages yet in the team chat of FleetCommand");
  });
});

describe("T91: a question that is on the Decisions page", () => {
  const ask = {
    type: "message",
    id: "q1",
    from: "first-mate",
    to: "ty",
    ts: "2026-12-25T23:25:08.143Z",
    text: "One question for you is on the Decisions page: may I commit and push it on the agent's own branch? I recommend yes.",
  };
  const commit = {
    id: "P30.SS1.SH1.T85.D1",
    title: "Commit and push the agent's work on its own branch?",
    open: false,
    at: "2026-12-25T23:42:00.000Z",
    option: "Yes, commit and push",
    words: "",
  };
  // Answered before the message was written: it cannot be the one the message is about.
  const earlier = {
    id: "P1.SS1.SH1.T1.D1",
    title: "Publish the docs update?",
    open: false,
    at: "2026-12-25T20:00:00.000Z",
    option: "No",
  };
  const other = {
    id: "P24.SS1.SH1.T2.D1",
    title: "Take the test page down from the public site?",
    open: false,
    at: "2026-12-25T23:30:00.000Z",
    option: "Take it down",
  };
  const stillOpen = { ...other, open: true, at: null, option: undefined };

  it("shows the answer when exactly one decision can have been open when it was written", () => {
    expect(counts.decisionsPageAnswer(ask, [earlier, commit])).toMatchObject({
      kind: "hold",
      text: "Yes, commit and push",
      decision: "P30.SS1.SH1.T85.D1",
    });
  });

  it("with two that can have been open it shows no answer of another question: a link to the page, no buttons", () => {
    // The review's case: the other one was answered first, and its answer stood under this question.
    expect(counts.decisionsPageAnswer(ask, [other, commit])).toEqual({
      kind: "page",
    });
    expect(counts.decisionsPageAnswer(ask, [stillOpen, commit])).toEqual({
      kind: "page",
    });
    // None answered yet, or none known: still no Approve, Reject or Wait under it.
    expect(
      counts.decisionsPageAnswer(ask, [{ ...commit, open: true, at: null }]),
    ).toEqual({ kind: "page" });
    expect(counts.decisionsPageAnswer(ask, [])).toEqual({ kind: "page" });
  });

  it("a message that names its decision, by id or by its title, shows that decision's answer", () => {
    const byId = {
      ...ask,
      text: "P30.SS1.SH1.T85.D1 is on the Decisions page: may I commit it?",
    };
    expect(counts.decisionsPageAnswer(byId, [other, commit])).toMatchObject({
      kind: "hold",
      decision: "P30.SS1.SH1.T85.D1",
    });
    const byTitle = {
      ...ask,
      text: "On the Decisions page: Commit and push the agent's work on its own branch? I recommend yes.",
    };
    expect(counts.decisionsPageAnswer(byTitle, [other, commit])).toMatchObject({
      kind: "hold",
      text: "Yes, commit and push",
    });
    // Named and still open: no answer yet.
    expect(
      counts.decisionsPageAnswer(byId, [
        other,
        { ...commit, open: true, at: null },
      ]),
    ).toEqual({ kind: "page" });
  });

  it("a message about no decision is left as it was", () => {
    expect(
      counts.decisionsPageAnswer({ ...ask, text: "May I commit it?" }, [
        commit,
      ]),
    ).toBeNull();
  });

  it("in the chat: the answer and no buttons, or the link and no buttons", () => {
    const was = g.__fvDec3?.raw;
    g.__fvDec3 ??= {};
    const raw = (items: Any[]) => [
      { fleet: "local", project: "FleetCommand", items },
    ];
    const answered = {
      key: commit.id,
      title: commit.title,
      answer: { option: commit.option, words: "", at: commit.at },
    };
    const second = {
      key: other.id,
      title: other.title,
      answer: { option: other.option, words: "", at: other.at },
    };
    try {
      const c = freshChat();
      c.events = [ask];
      g.__fvDec3.raw = raw([answered]);
      const one = c.questionState(ask, c.events);
      expect(one.answered).toBe(true);
      expect(one.page).toBe(false);
      expect(one.ans.text).toBe("Yes, commit and push");
      g.__fvDec3.raw = raw([second, answered]);
      const two = c.questionState(ask, c.events);
      expect(two.answered).toBe(false);
      expect(two.ans).toBeNull();
      expect(two.page).toBe(true);
      // A permission prompt is no decision: it does not make the one decision two.
      g.__fvDec3.raw = raw([
        answered,
        { key: "T1.D9", kind: "permission", title: "Bash: ls", answer: null },
      ]);
      expect(c.questionState(ask, c.events).answered).toBe(true);
    } finally {
      g.__fvDec3.raw = was ?? [];
    }
  });

  it("is counted by the Decisions page, not a second time in NEED YOU", () => {
    expect(counts.waitsOnYou(ask)).toBe(false);
    expect(counts.waitsOnYou({ ...ask, text: "May I commit it?" })).toBe(true);
  });
});

describe("T91: a plain statement gets no Approve, Reject or Wait", () => {
  const asks = (text: string) =>
    counts.asksSomething({ type: "message", text }) as boolean;

  it("the First Mate's line of 25 Dec 18:30, under which the owner pressed Approve", () => {
    expect(
      asks(
        "You need to choose nothing. The 1 was a DeskCam agent's permission request.",
      ),
    ).toBe(false);
  });

  it("the bare word permission asks nothing; asking for it does", () => {
    expect(asks("The agent's permission request was denied by itself.")).toBe(
      false,
    );
    expect(asks("I need your permission before I push.")).toBe(true);
    expect(asks("Do I have permission to push it?")).toBe(true);
    expect(asks("It has permission to push now.")).toBe(false);
  });

  it("a line that says nothing is needed asks nothing, unless it also asks", () => {
    expect(asks("No action is needed: your approval was recorded.")).toBe(
      false,
    );
    expect(asks("You need to do nothing now. Shall I go on?")).toBe(true);
  });

  it("'your call app' in a statement is no question", () => {
    expect(asks("Then choose the camera in your call app.")).toBe(false);
    expect(asks("It is your call.")).toBe(true);
  });
});
