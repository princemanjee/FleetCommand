// Task P30.SS2.SH2.T8: the owner's window crashed when its script heap (256 MiB) filled. A hidden window over a made-up fleet
// of his size (dev/p30-heap-holders.ts --count --ledger-mib 3) showed what fills it: this machine's ledger, over the app's
// 1 MiB read, was asked of fleetctl (`screen events`, about 3 MiB of answer) 14 to 21 times a minute, for the Mailbox, the
// Dashboard, the sidebar, the notifier and the chat, each of which reads every local project's conversation; herdr-app
// 0.1.21 does not let go of an exec's output (issue 1953). Each answer raised the peak by about 25 MiB.
// Now one read of a local ledger runs at a time for every caller, and while the live store is joined none runs again until
// a line of that project comes into the live values (then at most one every LEDGER_HOLD.gapMs) or LEDGER_HOLD.againMs
// passed; a line written from this window reads it at once.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { extractFleetFlag } from "../src/fleets.ts";
import { ledgerPath, makeRecord } from "../src/ledger.ts";
import { say } from "../src/mailbox.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { runScreenCommand } from "../src/screen-helpers.ts";
import { getVersion } from "../src/version.ts";
import {
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setReadTextFileHandler,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;

describe("T8: a local ledger is not read again and again", () => {
  let tmp = "";
  let repo = "";
  let file = "";
  let lib: Any;
  let slug = "";
  const calls: string[][] = [];
  const reads = () =>
    calls.filter((a) => a.includes("screen") && a.includes("events")).length;
  // A later load as after some seconds: fleetctl's kept answers (lib.js fleetctlFor) are gone, so a read runs fleetctl.
  const later = (o?: Any) => {
    lib.resetReads();
    return lib.loadEvents(slug, o);
  };
  const texts = (events: Any[]) =>
    events.filter((e) => e.type === "message").map((e) => e.text);
  const hold = { gapMs: 0, againMs: 0 };
  // fleetctl's `screen events` fails while `failEvents`, and answers once `gate` is open.
  let failEvents = false;
  let gate: Promise<void> = Promise.resolve();

  beforeAll(async () => {
    tmp = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t8-")));
    repo = joinPath(p, tmp, "FleetCommand");
    spawnSync("git", ["init", "-q", repo]);
    await commission(repo);
    await say(repo, "ty", "first-mate", "first line");
    file = ledgerPath(repo);
    lib = await import(
      pathToFileURL(
        joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "lib.js"),
      ).href
    );
    hold.gapMs = lib.LEDGER_HOLD.gapMs;
    hold.againMs = lib.LEDGER_HOLD.againMs;
    // The app refuses the file, as it does a ledger over 1 MiB on the PC's W: drive: fleetctl reads it.
    setReadTextFileHandler(async (path) => {
      if (path.replace(/\\/g, "/") === file.replace(/\\/g, "/"))
        throw new Error("file is larger than 1 MiB");
      return readFile(path, "utf8").catch(() => null);
    });
  });
  afterAll(() => {
    resetReadTextFileHandler();
    lib.setLiveWho({ here: null });
    lib.LEDGER_HOLD.gapMs = hold.gapMs;
    lib.LEDGER_HOLD.againMs = hold.againMs;
    rmSync(tmp, { recursive: true, force: true });
  });

  beforeEach(async () => {
    const V = getVersion();
    lib.clearSpacedockCache();
    resetSharedStore();
    lib.setLiveWho({ here: null });
    lib.LEDGER_HOLD.gapMs = hold.gapMs;
    lib.LEDGER_HOLD.againMs = hold.againMs;
    failEvents = false;
    gate = Promise.resolve();
    setExecHandler(async (_c, args = []) => {
      calls.push([...args]);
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
      const x = extractFleetFlag(args);
      if (x.fleet === undefined && x.rest[0] === "spacedock")
        return ok([{ name: "FleetCommand", path: repo }]);
      if (x.rest[0] === "screen" && x.rest[1] === "events") {
        if (failEvents) return { code: 1, stdout: "", stderr: "it failed" };
        await gate;
        const out: string[] = [];
        const code = await runScreenCommand(
          x.rest.slice(1),
          (l) => out.push(l),
          () => {},
        );
        return { code, stdout: out.join("\n"), stderr: "" };
      }
      if (x.rest[0] === "say")
        return { code: 0, stdout: "said 1a2b3c in thread 4d5e6f", stderr: "" };
      return ok([]);
    });
    const groups = await lib.listSpacedockGroups();
    slug = groups
      .flatMap((g: Any) => g.spacedocks)
      .find((s: Any) => s.name === "FleetCommand").slug;
    calls.length = 0;
  });

  it("with no live store every load reads the ledger, as before", async () => {
    await later();
    await later();
    expect(reads()).toBe(2);
  });

  it("loads at the same time share one read", async () => {
    const all = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        lib.loadEvents(slug, { brief: i % 2 === 0 }),
      ),
    );
    expect(reads()).toBe(1);
    for (const e of all) expect(texts(e)).toEqual(["first line"]);
  });

  it("with the live store joined, loads one after another read it once", async () => {
    lib.setLiveWho({ here: "pc64" });
    for (let i = 0; i < 10; i++)
      expect(texts(await later())).toEqual(["first line"]);
    expect(reads()).toBe(1);
  });

  it("a line of that project in the live values reads it again; a line of another does not", async () => {
    lib.setLiveWho({ here: "pc64" });
    lib.LEDGER_HOLD.gapMs = 0;
    await later();
    lib.liveValues().set("log", "pc64.Other.1", { kind: "message.say" });
    lib.liveValues().set("log", "mac.FleetCommand.1", { kind: "message.say" });
    await later();
    expect(reads()).toBe(1);
    await say(repo, "first-mate", "admiral", "a new line");
    lib.liveValues().set("log", "pc64.FleetCommand.2", { kind: "message.say" });
    expect(texts(await later())).toEqual(["first line", "a new line"]);
    expect(reads()).toBe(2);
  });

  it("other lines than chat lines that come quickly read it at most once in the gap", async () => {
    lib.setLiveWho({ here: "pc64" });
    lib.LEDGER_HOLD.gapMs = 60_000;
    await later();
    lib
      .liveValues()
      .set("log", "pc64.FleetCommand.3", { kind: "usage.tokens" });
    await later();
    expect(reads()).toBe(1);
  });

  it("nothing new for againMs: it is read again all the same", async () => {
    lib.setLiveWho({ here: "pc64" });
    lib.LEDGER_HOLD.gapMs = 0;
    lib.LEDGER_HOLD.againMs = 0;
    await later();
    await later();
    expect(reads()).toBe(2);
  });

  it("a line written from this window reads it at once", async () => {
    lib.setLiveWho({ here: "pc64" });
    lib.LEDGER_HOLD.gapMs = 60_000;
    await later();
    await lib.say(slug, "first-mate", "hello");
    await later();
    expect(reads()).toBe(2);
  });

  it("a chat line of that project ends the hold at once, gap or not", async () => {
    lib.setLiveWho({ here: "pc64" });
    lib.LEDGER_HOLD.gapMs = 60_000;
    await later();
    await say(repo, "ty", "first-mate", "the owner's line");
    lib.liveValues().set("log", "pc64.FleetCommand.4", { kind: "message.say" });
    expect(texts(await later()).at(-1)).toBe("the owner's line");
    expect(reads()).toBe(2);
  });

  it("a read that failed is not held: the next load reads again, and the chat says so until one works", async () => {
    lib.setLiveWho({ here: "pc64" });
    lib.LEDGER_HOLD.gapMs = 60_000;
    await later();
    failEvents = true;
    lib.liveValues().set("log", "pc64.FleetCommand.5", { kind: "message.say" });
    await later();
    expect(lib.chatUnread(slug)).toContain("could not be read");
    failEvents = false;
    await later();
    expect(reads()).toBe(3);
    expect(lib.chatUnread(slug)).toBeNull();
  });

  it("a line written from here while a read runs: read once more after it, not the old answer", async () => {
    lib.setLiveWho({ here: "pc64" });
    lib.LEDGER_HOLD.gapMs = 60_000;
    await later();
    let open = () => {};
    gate = new Promise<void>((r) => {
      open = r;
    });
    lib.liveValues().set("log", "pc64.FleetCommand.6", { kind: "message.say" });
    const running = later();
    await say(repo, "ty", "first-mate", "sent while it read");
    await lib.say(slug, "first-mate", "sent while it read");
    const after = lib.loadEvents(slug);
    open();
    await running;
    expect(texts(await after).at(-1)).toBe("sent while it read");
    expect(reads()).toBe(3);
  });

  it("after its first read fleetctl is asked only for the last records", async () => {
    lib.setLiveWho({ here: "pc64" });
    await later();
    await lib.say(slug, "first-mate", "x");
    await later();
    // The first read of this window was whole (the tests before); every one after asks for the last records.
    const asks = calls.filter((a) => a.includes("events"));
    expect(asks).toHaveLength(2);
    expect(asks[1]).not.toContain("--older-days");
    expect(asks[1]?.[asks[1].indexOf("--limit") + 1]).toBe(
      String(lib.LEDGER_NEW),
    );
  });

  it("the last records join onto the last read where they overlap; else none", () => {
    const e = (id: string) => ({ id });
    const had = ["a", "b", "c", "d"].map(e);
    expect(lib.ledgerTail(had, ["c", "d", "e"].map(e), 3)).toEqual(
      ["a", "b", "c", "d", "e"].map(e),
    );
    expect(lib.ledgerTail(had, ["x", "y", "z"].map(e), 3)).toBeNull();
    // Fewer records than asked for: they are all there is.
    expect(lib.ledgerTail(had, ["x", "y"].map(e), 3)).toEqual(
      ["x", "y"].map(e),
    );
  });

  it("joined line by line, the list holds no more than a whole read does", () => {
    const now = Date.parse("2026-12-29T12:00:00Z");
    const at = (days: number) => new Date(now - days * 86400000).toISOString();
    const ev = (id: string, kind: string, days: number) => ({
      id,
      kind,
      ts: at(days),
      type: kind === "message.say" ? "message" : "system",
      text: id,
    });
    let had = [
      ev("m-old", "message.say", 90),
      ev("r-old", "ship.report", 90),
      ev("r-1", "ship.report", 3),
      ev("r-2", "ship.report", 2),
    ];
    // A thousand new lines, ten at a time, with room for four whole.
    for (let n = 0; n < 100; n++) {
      const tail = [
        had.at(-1) as Any,
        ...Array.from({ length: 9 }, (_, i) =>
          ev(`n-${n}-${i}`, "usage.tokens", 0),
        ),
      ];
      had = lib.ledgerTail(had, tail, 10, 10, 4, now);
    }
    const ids = had.map((e: Any) => e.id);
    // The old message whole; the report of 90 days gone; the recent ones as time and kind only; the last four whole.
    expect(had[0]).toMatchObject({ id: "m-old", text: "m-old" });
    expect(ids).not.toContain("r-old");
    expect(had.find((e: Any) => e.id === "r-1")).toMatchObject({
      brief: true,
      text: "",
    });
    expect(had.slice(-4).every((e: Any) => !e.brief)).toBe(true);
    expect(had.slice(-4).map((e: Any) => e.id)).toEqual([
      "n-99-5",
      "n-99-6",
      "n-99-7",
      "n-99-8",
    ]);
    // Brief ones grow with the lines of the last 31 days, as a whole read's do; none whole beyond the last four.
    expect(had.filter((e: Any) => !e.brief).length).toBe(5);
  });

  it("the chat-only file is held the same way", async () => {
    // The chat-only file beside the ledger (fleetctl say writes it too): loadChatEvents reads it, not the ledger.
    appendFileSync(
      joinPath(p, repo, ".fleet", "ledger", "chat.jsonl"),
      `${JSON.stringify(makeRecord({ kind: "message.say", actor: "ty", data: { from: "ty", to: "first-mate", text: "in the chat file" } }))}\n`,
    );
    let chatReads = 0;
    setReadTextFileHandler(async (path) => {
      const f = path.replace(/\\/g, "/");
      if (f === file.replace(/\\/g, "/"))
        throw new Error("file is larger than 1 MiB");
      if (f.endsWith("/chat.jsonl")) chatReads++;
      return readFile(path, "utf8").catch(() => null);
    });
    lib.setLiveWho({ here: "pc64" });
    for (let i = 0; i < 5; i++) {
      lib.resetReads();
      expect(texts(await lib.loadChatEvents(slug)).at(-1)).toBe(
        "in the chat file",
      );
    }
    expect(chatReads).toBe(1);
    expect(reads()).toBe(0);
  });
});

// Supervisor, message 13: in the real window, 5 s after a change of project, the First Mate chat said over all its lines that
// FleetCommand's messages on two other machines "could not be read just now", both online. With the live store joined such a
// copy's lines come from the live copy; one that is not in it yet is being read, not failed.
describe("T8: another machine's copy not in the live copy yet", () => {
  it("is said to be reading, never 'could not be read', and the chat has no note over its lines", async () => {
    const lib: Any = await import(
      pathToFileURL(
        joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "lib.js"),
      ).href
    );
    const slug = "macstudio:FleetCommand";
    lib.cacheSpacedocks([
      {
        slug,
        name: "FleetCommand",
        fleet: "macstudio",
        path: "/Users/x/FleetCommand",
      },
    ]);
    lib.setLiveWho({ here: "pc64" });
    lib.setLiveState({ phase: "live" });
    lib.liveValues().set("fleet", "pc64._.machine", { reachable: true });
    try {
      await lib.loadEvents(slug);
      expect(String(lib.chatUnread(slug))).not.toContain("could not be read");
      expect(lib.chatNote([slug], true)).toBeNull();
    } finally {
      lib.liveValues().set("fleet", "pc64._.machine", undefined);
      lib.setLiveState({ phase: null });
      lib.setLiveWho({ here: null });
      lib.clearSpacedockCache();
    }
  });
});
