// P1.SS2.SH1.T19: a line sent from the chat to a First Mate in its turn. hc send holds it until the turn ends
// (about 20 minutes once), so the chat shows it at once marked waiting, then delivered; the composer is free
// meanwhile, and a resend of the same line while it waits is not sent twice.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

// A throwaway fleet home: nothing here reads or writes the owner's.
const home = mkdtempSync(join(tmpdir(), "fv-t19-"));
const prevHome = process.env.FLEET_HOME;
beforeAll(() => {
  process.env.FLEET_HOME = home;
});
// The mod remembers, for the whole process, each terminal where it last found no agent. Another test file that uses the
// address t9 too and ends with its First Mate gone left this one's First Mate "away" (task P30.SS1.SH1.T88). Bun picks
// the order of the files itself (on the Mac fleet-view-t96-kept-lines.test.ts ran first), so each test here starts clean.
beforeEach(() => {
  (globalThis as { __fvNoAgentAt?: Set<string> }).__fvNoAgentAt?.clear();
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevHome;
  rmSync(home, { recursive: true, force: true });
});

type Line = {
  to?: string;
  text: string;
  wait?: string | null;
  delivered?: string;
  failed?: string;
};

// A chat with the First Mate pill on, its composer and a cx whose spawned work is collected.
function chatSelf(name: string) {
  let input = "";
  const pending: Promise<unknown>[] = [];
  const self = {
    fmTo: { address: "t9", name, machine: null, label: "First Mate" },
    input: {
      set_value: (v: string) => {
        input = v;
      },
      value: () => input,
    },
    draft: "",
    scroll: { scroll_to_item: () => {} },
    visible: () => [],
    // Keeping the line in the ledger (task P10.SS1.SH1.T132) is test/fleet-view-t132-first-mate-kept.test.ts's to check.
    keepFirstMateLine: () => {},
  };
  const inner = {
    notify() {},
    timer: { every: () => ({ cancel() {} }) },
    spawn: (f: (cx: unknown) => Promise<unknown>) => {
      pending.push(f(inner));
    },
  };
  const cx = {
    notify() {},
    spawn: (f: (cx: unknown) => Promise<unknown>) => {
      pending.push(f(inner));
    },
  };
  return {
    self,
    cx,
    pending,
    type: (v: string) => {
      input = v;
    },
    input: () => input,
  };
}

describe("fleet-view: chat to a busy First Mate (P1.SS2.SH1.T19)", () => {
  it("shows the line at once, marked waiting for the First Mate's turn, then delivered; a resend is not sent twice", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    const { Chat } = await load("chat.js");
    const name = "fm-t19-busy";
    mock.setTerminalsList([
      {
        address: "t9",
        name,
        state: "live",
        status: "working",
        labels: { "fleet.role": "first-mate" },
      },
    ]);
    // hc send is held until the First Mate's turn ends: here, until release() is called.
    const sends: string[][] = [];
    const held: Array<() => void> = [];
    mock.setHcHandler(async (args) => {
      if (args[0] !== "send") return { code: 1, stdout: "", stderr: "" };
      const nth = sends.push(args);
      await new Promise<void>((r) => held.push(r));
      // The first is typed while the First Mate is still working (Claude Code queues it); the rest once it is idle.
      const status = nth === 1 ? "working" : "idle";
      return {
        code: 0,
        stdout: JSON.stringify({ started: true, status }),
        stderr: "",
      };
    });
    const c = chatSelf(name);
    try {
      c.type("status?");
      Chat.prototype.sendFirstMate.call(c.self, c.cx, "status?");
      // At once, before hc send returns: the line is in the chat, marked waiting, and the composer is empty.
      const lines = (): Line[] => lib.localChat(`fm:${name}`);
      expect(lines().map((e) => e.text)).toEqual(["status?"]);
      expect(lines()[0]?.wait).toBe("queued");
      expect(lib.sentLineState(lines()[0])).toEqual({
        kind: "waiting",
        text: "Waiting · queued for the First Mate's turn",
      });
      expect(c.input()).toBe("");
      // Task P10.SS1.SH1.T234: typed once the owner-input backup holds it. The first write and the backup are each work
      // of no view (freeTask), which waits up to a second when an earlier file in this process left a timer lent.
      const until = async (ok: () => boolean) => {
        const end = Date.now() + 5000;
        while (!ok() && Date.now() < end)
          await new Promise((r) => setTimeout(r, 1));
      };
      await until(() => sends.length === 1);
      expect(sends.length).toBe(1);

      // The owner sends the same line again while it waits: shown once, sent once.
      c.type("status?");
      Chat.prototype.sendFirstMate.call(c.self, c.cx, "  status?  ");
      expect(sends.length).toBe(1);
      expect(lines().length).toBe(1);

      // The composer is not blocked: another line is taken. It is typed after the first, never beside it, so the two
      // arrive in the order they were written (task P30.SS1.SH1.T96).
      Chat.prototype.sendFirstMate.call(c.self, c.cx, "and the PC?");
      await new Promise((r) => setTimeout(r, 50));
      expect(sends.length).toBe(1);
      for (const r of held.splice(0)) r();
      await until(() => sends.length === 2);
      expect(sends.length).toBe(2);
      expect(sends[1]?.slice(0, 3)).toEqual(["send", "--json", "t9"]);
      expect(sends[1]?.[3]).toEndWith("\nand the PC?");
      expect(lines().map((e) => e.text)).toEqual(["status?", "and the PC?"]);

      // The First Mate's turn ends: hc send returns and both read delivered.
      for (const r of held.splice(0)) r();
      await Promise.all(c.pending.splice(0));
      expect(lines().every((e) => !e.wait && Boolean(e.delivered))).toBe(true);
      expect(lib.sentLineState(lines()[0])).toEqual({
        kind: "delivered",
        text: "Delivered · in its queue until the step it is on ends",
      });
      expect(lib.sentLineState(lines()[1])).toEqual({
        kind: "delivered",
        text: "Delivered",
      });

      // Typed while it worked, the first sits in Claude Code's queue: while the First Mate still works, sending it
      // again does nothing (live on the Mac it arrived twice when only hc send's wait was counted).
      Chat.prototype.sendFirstMate.call(c.self, c.cx, "status?");
      expect(sends.length).toBe(2);
      // Its turn over (idle), the queue has been read: the same line may be sent again on purpose.
      mock.setTerminalsList([
        {
          address: "t9",
          name,
          state: "live",
          status: "idle",
          labels: { "fleet.role": "first-mate" },
        },
      ]);
      expect(lib.sentLineState(lines()[0], Date.now(), false)?.text).toBe(
        "Delivered",
      );
      Chat.prototype.sendFirstMate.call(c.self, c.cx, "status?");
      await until(() => sends.length === 3);
      expect(sends.length).toBe(3);
      for (const r of held.splice(0)) r();
      await Promise.all(c.pending.splice(0));
    } finally {
      for (const r of held.splice(0)) r();
      mock.resetHcHandler();
      mock.setTerminalsList([]);
    }
  });

  it("an idle First Mate's line reads Sending… until hc send returns, then waiting if it is held past 3 s", async () => {
    const lib = await load("lib.js");
    const ts = new Date(1_000_000).toISOString();
    expect(lib.sentLineState({ ts, wait: "sending" }, 1_000_000 + 500)).toEqual(
      { kind: "waiting", text: "Sending…" },
    );
    expect(
      lib.sentLineState({ ts, wait: "sending" }, 1_000_000 + 4000).text,
    ).toBe("Waiting · queued for the First Mate's turn");
    expect(lib.sentLineState({ ts, failed: "offline" })).toEqual({
      kind: "failed",
      text: "Not delivered: offline",
    });
    expect(lib.sentLineState({ ts })).toBeNull();
  });

  it("a send that fails is marked not delivered, and the line stays kept for the next try", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    const keep = await load("ownerkeep.js");
    const { mateLines } = await load("mateline.js");
    const { Chat } = await load("chat.js");
    const name = "fm-t19-fail";
    mock.setTerminalsList([
      {
        address: "t9",
        name,
        state: "live",
        status: "idle",
        labels: { "fleet.role": "first-mate" },
      },
    ]);
    mock.setHcHandler(async () => ({
      code: 1,
      stdout: "",
      stderr: "terminal t9 is gone",
    }));
    const c = chatSelf(name);
    try {
      c.type("hello");
      Chat.prototype.sendFirstMate.call(c.self, c.cx, "hello");
      const line: Line = lib.localChat(`fm:${name}`)[0];
      expect(line.wait).toBe("sending");
      await Promise.all(c.pending.splice(0));
      expect(line.wait).toBeNull();
      expect(line.failed).toBe("terminal t9 is gone");
      // Task P30.SS1.SH1.T96: it is typed again by itself, so its words do not go back into the box as well.
      expect(c.input()).toBe("");
      expect(
        mateLines().map((s: { input: { text: string } }) => s.input.text),
      ).toEqual(["hello"]);
    } finally {
      for (const s of mateLines()) keep.sentSuperseded(s.input.id, "test over");
      mock.resetHcHandler();
      mock.setTerminalsList([]);
    }
  });

  it("a scripted line (palette first-mate-say, sent from render) never calls cx.notify() there, and still goes out", async () => {
    const mock = await import("./herdr-mod-mock.ts");
    const lib = await load("lib.js");
    const { Chat } = await load("chat.js");
    const name = "fm-t19-scripted";
    mock.setTerminalsList([
      {
        address: "t9",
        name,
        state: "live",
        status: "working",
        labels: { "fleet.role": "first-mate" },
      },
    ]);
    const sends: string[][] = [];
    mock.setHcHandler(async (args) => {
      if (args[0] === "send") sends.push(args);
      return { code: 0, stdout: '{"status":"working"}', stderr: "" };
    });
    const c = chatSelf(name);
    // Live in the window: "cx.notify() is not allowed during the `render` phase", and the send never ran.
    const renderCx = {
      ...c.cx,
      notify() {
        throw new Error("cx.notify() is not allowed during the render phase");
      },
    };
    try {
      c.type("my draft");
      Chat.prototype.sendFirstMate.call(
        c.self,
        renderCx,
        "where are things?",
        true,
      );
      Chat.prototype.sendFirstMate.call(
        c.self,
        renderCx,
        "where are things?",
        true,
      );
      await Promise.all(c.pending.splice(0));
      expect(sends.length).toBe(1);
      expect(c.input()).toBe("my draft");
      const line = lib.localChat(`fm:${name}`)[0];
      expect(lib.sentLineState(line)?.kind).toBe("delivered");
    } finally {
      mock.resetHcHandler();
      mock.setTerminalsList([]);
    }
  });

  it("the chat card shows the state under the owner's line", async () => {
    const { readFileSync } = await import("node:fs");
    const chat = readFileSync(joinPath(p, modDir, "chat.js"), "utf8");
    expect(chat).toContain("const sent = own ? sentLineState(own, Date.now()");
    expect(chat).toContain(".when(Boolean(sent), (el) =>");
    expect(chat).toContain("if (waitingLine(key, text, busy))");
    // Once it answers, the line is no longer in its queue.
    expect(chat).toContain("line.queued = false;");
  });
});
