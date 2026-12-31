// Task P31.SS1.SH1.T17: an approval pressed in the First Mate chat of a window on a machine where no First Mate runs was
// kept on that machine "until he is back", for ever (30 Dec 2026). It goes to the machine that has one, with the message it
// answers; with none in reach the chat says at once that it was not delivered; and a line kept that way before is shown as
// not delivered, never sent late. The machines, the terminals, the backup's files and all words here are made up.
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { walk } from "../src/screen-check-host.ts";
import {
  keepModState,
  notifyCalls,
  resetHcHandler,
  setExecHandler,
  setHcHandler,
  setMachinesList,
  setRecordElements,
  setTerminalsList,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );
const core = await load("ownerinputs.js");
const keep = await load("ownerkeep.js");
const lib = await load("lib.js");
const mate = await load("mateline.js");
const { Chat, syncOwnerLines } = await load("chat.js");
const G = globalThis as Any;
const putBack = keepModState();
const CHATS = ["fm:first-mate", "fm:orchestrator"];
const chatsBefore = CHATS.map((k) => G.__fvLocalChat[k]);
const fleetBefore = G.__fvStore.fleet;
const hereBefore = { ...G.__fvMateHere };

let files = new Map<string, string>();
const backup = () =>
  core.makeBackup({
    dir: "/kept",
    list: async () => [...files.keys()].map((f) => f.split("/").at(-1)),
    read: async (f: string) => files.get(f) ?? null,
    write: async (f: string, text: string) => {
      files.set(f, text);
    },
    mkdir: async () => {},
  });

let typed: { to: string; text: string }[] = [];
function clear() {
  G.__fvMateLines.running.clear();
  G.__fvMateLines.keeping.clear();
  G.__fvNoAgentAt.clear();
  for (const k of CHATS) delete G.__fvLocalChat[k];
  for (const k of Object.keys(G.__fvMateHere)) delete G.__fvMateHere[k];
}
beforeEach(() => {
  clear();
  files = new Map();
  typed = [];
  keep.setBackupForTest(backup());
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "not here" }));
});
afterEach(() => {
  resetHcHandler();
  setTerminalsList([]);
  setMachinesList([]);
  G.__fvStore.fleet = fleetBefore;
});
afterAll(() => {
  clear();
  Object.assign(G.__fvMateHere, hereBefore);
  CHATS.forEach((k, i) => {
    if (chatsBefore[i]) G.__fvLocalChat[k] = chatsBefore[i];
  });
  keep.setBackupForTest(null);
  putBack();
});

const agent = (address: string, role: string) => ({
  address,
  name: role,
  argv: ["claude"],
  state: "live",
  status: { state: "idle" },
  labels: { "fleet.role": role, "fleet.class": "claude-code" },
});
/** This window is machine B's: a builder runs here, and `role` runs on machine A when `there`. */
function fleet({ role = "first-mate", there = true, link = "ready" } = {}) {
  const worker = agent("t1", "commander");
  const other = agent("alpha/t7", role);
  G.__fvStore.fleet = {
    val: {
      terminals: there
        ? [
            {
              address: "alpha/t7",
              machine: "alpha",
              name: role,
              role,
              launched: "fleetcommand",
              fleet: "alpha",
            },
          ]
        : [],
    },
  };
  setMachinesList([{ name: "alpha", layout: link }]);
  const up = there && link === "ready";
  setTerminalsList(up ? [worker, other] : [worker]);
  setHcHandler(async (args: string[]) => {
    if (args[0] === "get" && up)
      return { code: 0, stdout: JSON.stringify(other), stderr: "" };
    if (args[0] !== "send" || !up)
      return { code: 1, stdout: "", stderr: "not reached" };
    typed.push({ to: String(args[2]), text: String(args[3]) });
    return {
      code: 0,
      stdout: JSON.stringify({ started: true, status: "idle" }),
      stderr: "",
    };
  });
}
function panel(role: string | null = null) {
  const pending: Promise<unknown>[] = [];
  let words = "";
  const c: Any = Object.create(Chat.prototype);
  Object.assign(c, {
    project: null,
    events: [],
    draft: "",
    fmTo: {
      address: null,
      name: role ?? "first-mate",
      machine: null,
      label: "First Mate",
      ...(role ? { role } : {}),
    },
    scroll: { scroll_to_item: () => {} },
    visible: () => [],
    keepFirstMateLine: () => {},
    firstMateSlugNow: () => "FleetCommand",
    input: {
      set_value: (v: string) => {
        words = v;
      },
      value: () => words,
    },
  });
  const cx: Any = {
    notify() {},
    timer: { every: () => ({ cancel() {} }), after: () => ({ cancel() {} }) },
    spawn: (f: (cx: unknown) => Promise<unknown>) => {
      pending.push(f(cx));
    },
  };
  const settle = async () => {
    while (pending.length) await Promise.all(pending.splice(0));
  };
  return { c, cx, settle, box: () => words };
}
const asked = (from: string) => ({
  type: "message",
  from,
  to: "ty",
  id: "abcdef0123456789",
  ts: "2026-12-30T15:04:00.000Z",
  text: "May I land the made-up branch · today?\nIs that approved?",
});
const line = (text: string, who = "first-mate") =>
  lib.localChat(`fm:${who}`).find((l: Any) => l.text === text);
const says = (l: Any) => String(lib.sentLineState(l)?.text);
/** The words under the box. */
const under = (c: Any) => {
  setRecordElements(true);
  try {
    const el = c.teamHint(new Proxy({}, { get: () => "#888" }));
    return JSON.stringify(walk(el).map((x) => (x as Any).__ops));
  } finally {
    setRecordElements(false);
  }
};

describe("a line written on a machine where no First Mate runs", () => {
  for (const role of ["first-mate", "orchestrator"])
    it(`Approve goes to the machine that has the ${role}, with the message it answers`, async () => {
      fleet({ role });
      const { c, cx, settle } = panel(role === "orchestrator" ? role : null);
      c.sendTo(cx, role, "Approved, go ahead.", null, null, asked(role));
      await settle();

      expect(typed.map((t) => t.to)).toEqual(["alpha/t7"]);
      const [screen, ...words] = (typed[0]?.text ?? "").split("\n");
      expect(words).toEqual(["Approved, go ahead."]);
      expect(screen).toContain(
        `answers the message abcdef01 from ${role} of 2026-12-30T15:04Z: "May I land the made-up branch - today? Is that approved?"`,
      );
      expect(says(line("Approved, go ahead.", role))).toBe("Delivered");
      expect(mate.mateLines()).toEqual([]);
    });

  it("the press on Approve hands the message on", () => {
    const got: Any[] = [];
    const { c, cx } = panel();
    c.sendTo = (...a: Any[]) => got.push(a);
    const e = { ...asked("first-mate"), text: "Do you approve the landing?" };
    c.answerAsk(cx, e, "a", "Approved, go ahead.");
    expect(got[0]?.[5]).toMatchObject({ id: e.id, text: e.text });
  });

  it("the window's own core is enough to find it, before fleetctl's list has it", async () => {
    fleet();
    G.__fvStore.fleet = { val: null };
    const { c, cx, settle } = panel();
    expect(under(c)).toContain("First Mate on alpha · typed into its terminal");
    c.sendFirstMate(cx, "found by the core");
    await settle();
    expect(typed.map((t) => t.to)).toEqual(["alpha/t7"]);
  });

  for (const role of ["first-mate", "orchestrator"])
    it(`with that machine off, the chat says at once that the ${role} did not get it`, async () => {
      fleet({ role, link: "unavailable" });
      const { c, cx, settle, box } = panel(
        role === "orchestrator" ? role : null,
      );
      notifyCalls.length = 0;
      c.sendTo(cx, role, "Approved, go ahead.", null, null, asked(role));
      c.sendFirstMate(cx, "and one I wrote");
      await settle();

      expect(typed).toEqual([]);
      for (const t of ["Approved, go ahead.", "and one I wrote"]) {
        expect(says(line(t, role))).toStartWith("Not delivered: ");
        expect(says(line(t, role))).toContain(
          "alpha is off or cannot be reached",
        );
      }
      expect(box()).toBe("and one I wrote");
      expect(c.awayNote()).toContain("marked as not delivered");
      expect(under(c)).toContain("Not delivered if you send it now · alpha is");

      // The machine is back: neither is sent late.
      fleet({ role });
      c.mateTick(cx, Date.now() + 60_000);
      await settle();
      expect(typed).toEqual([]);
      expect(mate.mateLines()).toEqual([]);
    });

  it("with no First Mate anywhere it is not delivered either, and a second press is a new line", async () => {
    fleet({ there: false });
    const { c, cx, settle } = panel();
    c.sendFirstMate(cx, "anyone there?");
    await settle();
    expect(says(line("anyone there?"))).toContain("no First Mate runs on this");
    fleet();
    c.sendFirstMate(cx, "anyone there?");
    await settle();
    expect(typed.length).toBe(1);
  });

  it("while the lists are not read yet it is looked for again, and refused when they stay unread", async () => {
    fleet();
    setTerminalsList([]);
    G.__fvStore.fleet = { val: null };
    const { c, cx, settle } = panel();
    c.sendFirstMate(cx, "early one");
    await settle();
    expect(line("early one").wait).toBe("sending");
    fleet();
    c.mateTick(cx);
    await settle();
    expect(typed.length).toBe(1);

    setTerminalsList([]);
    G.__fvStore.fleet = { val: null };
    const other = panel();
    other.c.sendFirstMate(other.cx, "never told");
    await other.settle();
    const s = mate.mateLines()[0];
    s.input.at = new Date(Date.now() - lib.SEND_LIMIT_MS - 1000).toISOString();
    other.c.mateTick(other.cx);
    await other.settle();
    expect(says(line("never told"))).toStartWith("Not delivered: ");
  });

  it("the answer is still found under a screen line that runs over several rows", () => {
    const ctx = lib.withAnswered("[Screen: page dashboard]", asked("alpha"));
    const cut = ctx.indexOf(" ", 60);
    const screen = `❯ ${ctx.slice(0, cut)}\n  ${ctx.slice(cut + 1)}\n  Approved.\n\n● Landed.\n\n❯ next one`;
    expect(lib.firstMateReply(screen, ctx)).toEqual({
      text: "Landed.",
      done: true,
    });
  });
});

describe("a line kept before this", () => {
  /** What the window of before wrote into the backup: no word of where the line may wait. */
  const old = (to: string, text: string) =>
    `${JSON.stringify({ v: 1, id: `oi-made-up-${to}`, at: "2026-12-30T15:05:07.000Z", kind: "first-mate", machine: null, to, text, act: { type: "first-mate", context: "[Screen: page dashboard]" } })}\n`;

  for (const to of ["first-mate", "orchestrator"])
    it(`to the ${to} is shown as not delivered after the start, and stays so`, async () => {
      files.set("/kept/parts.txt", "2026-12-30.jsonl\n");
      files.set("/kept/2026-12-30.jsonl", old(to, "Approved, long ago."));
      // The one it was for runs on this very machine now: still it is not sent.
      const here = agent("t9", to);
      setTerminalsList([here]);
      setHcHandler(async (args: string[]) => {
        if (args[0] === "send")
          typed.push({ to: String(args[2]), text: String(args[3]) });
        return { code: 0, stdout: JSON.stringify(here), stderr: "" };
      });
      for (let start = 0; start < 2; start++) {
        clear();
        keep.setBackupForTest(backup());
        await keep.startOwnerInputs();
        const { c, cx, settle } = panel(to === "orchestrator" ? to : null);
        c.mateTick(cx);
        await settle();
        syncOwnerLines(c);
        expect(says(line("Approved, long ago.", to))).toStartWith(
          "Not delivered: ",
        );
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(typed).toEqual([]);
      expect([...files.values()].join("")).toContain('"step":"superseded"');
    });
});
