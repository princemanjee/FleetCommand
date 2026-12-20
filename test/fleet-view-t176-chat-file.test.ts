// Task P10.SS1.SH1.T176: the owner, 19 Dec 15:54, "chat window is empty AGAIN.. when are we going to have apermenant
// fix for this??". The PC's ledger (2.9 MB, on W:) is over the app's 1 MiB read, so the chat read it through `fleetctl
// screen events`, which stalls when the PC is busy; at the window's start nothing had been read yet, so the chat was
// empty. Now fleetctl keeps `.fleet/ledger/chat.jsonl` (under 512 KiB, src/chat-log.ts) and the window reads it
// itself; and the chat saves its last list and draws it at once after a restart, marked "as of".
//
// Here fleetctl never answers (every call hangs, as on the busy PC) and the ledger is refused as too big: the chat
// must still have its lines within 1 s.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { CHAT_LOG_MAX, chatLogPath } from "../src/chat-log.ts";
import { commission } from "../src/commission.ts";
import { extractFleetFlag } from "../src/fleets.ts";
import { ledgerPath, makeRecord } from "../src/ledger.ts";
import { say } from "../src/mailbox.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import {
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setHomes,
  setReadTextFileHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const MiB = 1024 * 1024;
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const modUrl = (f: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
    .href;

describe("T176: the chat reads its own small file, never the whole ledger", () => {
  let tmp = "";
  let repo = "";
  let file = "";
  let lib: Any;
  let conv: Any;
  let saved: Any;
  let chatMod: Any;
  let slug = "";
  let hang = false;
  const calls: string[][] = [];

  beforeAll(async () => {
    tmp = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t176-")));
    repo = joinPath(p, tmp, "FleetCommand");
    spawnSync("git", ["init", "-q", repo]);
    await commission(repo);
    file = ledgerPath(repo);
    const lines: string[] = [];
    for (let i = 0; i < 9000; i++)
      lines.push(
        JSON.stringify(
          makeRecord({
            kind: "land.step",
            actor: "fleetctl",
            data: { step: i, line: "x".repeat(250) },
          }),
        ),
      );
    appendFileSync(file, `${lines.join("\n")}\n`);
    await say(repo, "ty", "first-mate", "chat window is empty AGAIN..");
    await say(
      repo,
      "first-mate",
      "admiral",
      "The chat reads its own file now.",
    );
    lib = await import(modUrl("lib.js"));
    conv = await import(modUrl("conversation.js"));
    saved = await import(modUrl("chatsaved.js"));
    chatMod = await import(modUrl("chat.js"));
    // The app refuses a file over 1 MiB, as the PC's 2.9 MB ledger on W:.
    setReadTextFileHandler(async (path) => {
      if (path.replace(/\\/g, "/") === file.replace(/\\/g, "/"))
        throw new Error("file is larger than 1 MiB");
      return readFile(path, "utf8").catch(() => null);
    });
    setHomes({ appHome: joinPath(p, tmp, "app-home") });
    const V = getVersion();
    lib.clearSpacedockCache();
    resetSharedStore();
    setExecHandler(async (_c, args = []) => {
      calls.push([...args]);
      // The busy PC: fleetctl never answers.
      if (hang) return new Promise(() => {});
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
      // `screen events` hangs as on the PC: the chat must never need it.
      if (x.rest[0] === "screen" && x.rest[1] === "events")
        return new Promise(() => {});
      return ok([]);
    });
    slug = (await lib.listSpacedockGroups())
      .flatMap((g: Any) => g.spacedocks)
      .find((s: Any) => s.name === "FleetCommand").slug;
  });
  afterAll(() => {
    resetReadTextFileHandler();
    setHomes({ appHome: null });
    rmSync(tmp, { recursive: true, force: true });
  });
  const texts = (events: Any[]) =>
    events.filter((e) => e.type === "message").map((e) => e.text);
  const screenEvents = () =>
    calls.filter((a) => a.includes("screen") && a.includes("events")).length;
  const within = async (ms: number, f: () => Promise<Any>): Promise<Any> => {
    const t0 = Date.now();
    const out = await Promise.race([
      f(),
      new Promise<never>((_, no) =>
        setTimeout(() => no(new Error(`no answer in ${ms} ms`)), ms),
      ),
    ]);
    expect(Date.now() - t0).toBeLessThan(ms);
    return out;
  };

  it("the ledger is over 1 MiB and its chat file is under 512 KiB", () => {
    expect(statSync(file).size).toBeGreaterThan(2 * MiB);
    expect(existsSync(chatLogPath(file))).toBe(true);
    expect(statSync(chatLogPath(file)).size).toBeLessThan(CHAT_LOG_MAX);
  });

  it("the chat's records come from the chat file within 1 s, with no fleetctl call", async () => {
    const before = screenEvents();
    const events = await within(1000, () => lib.loadChatEvents(slug));
    expect(texts(events)).toEqual([
      "chat window is empty AGAIN..",
      "The chat reads its own file now.",
    ]);
    expect(screenEvents()).toBe(before);
  });

  it("the conversation the chat and the Mailbox draw from reads it too", async () => {
    const before = screenEvents();
    const c = await within(1000, () => conv.loadConversation(slug));
    expect(texts(c.events)).toEqual([
      "chat window is empty AGAIN..",
      "The chat reads its own file now.",
    ]);
    expect(screenEvents()).toBe(before);
  });

  it("a line written after is read at once", async () => {
    await say(repo, "first-mate", "admiral", "and a third.");
    expect(texts(await lib.loadChatEvents(slug)).at(-1)).toBe("and a third.");
  });

  it("the very first start, nothing saved yet: the folder comes from the fleet home's spacedocks.json, no fleetctl", async () => {
    const h = joinPath(p, tmp, "user-home");
    setHomes({ home: h });
    const fh = lib.fleetHome();
    mkdirSync(fh, { recursive: true });
    writeFileSync(
      joinPath(p, fh, "spacedocks.json"),
      JSON.stringify([{ name: "FleetCommand", path: repo }]),
    );
    lib.clearSpacedockCache();
    hang = true;
    sharedStore.set("mp.project", slug);
    const before = calls.length;
    const c = freshChat();
    await within(1000, () => c.opening(slug, { notify: () => {} }));
    expect(c.asOf).toBeNull();
    expect(texts(c.visible())).toEqual([
      "chat window is empty AGAIN..",
      "The chat reads its own file now.",
      "and a third.",
    ]);
    expect(calls.length).toBe(before);
    expect(
      await lib.localSpacedockPath("other-machine:FleetCommand"),
    ).toBeNull();
    hang = false;
    setHomes({ home: null });
    await lib.listSpacedockGroups();
  });

  it("the shared store keeps the main chat's newest lines, read with no file read; a restarted chat starts with them", async () => {
    const lines = [
      {
        type: "message",
        from: "ty",
        to: "all",
        text: "mine",
        id: "a",
        ts: "1",
      },
      {
        type: "message",
        from: "cmd-x",
        to: "first-mate",
        text: "cmd",
        id: "b",
        ts: "2",
      },
      {
        type: "message",
        from: "first-mate",
        to: "ty",
        text: "fm",
        id: "c",
        ts: "3",
      },
    ];
    expect(
      await saved.saveChat("shared-test", {
        path: repo,
        fleet: "local",
        voices: new Set(["first-mate"]),
        events: lines,
      }),
    ).toBe(true);
    const s = saved.sharedSaved("shared-test");
    expect(texts(s.events)).toEqual(["mine", "fm"]); // a Commander's line is in its box, not the main chat
    expect(s.path).toBe(repo);
    expect(saved.sharedSaved("another-project")).toBeNull();
    // "shared-test" and "local:shared-test" are one copy: the window renames the first to the second.
    expect(texts(saved.sharedSaved("local:shared-test").events)).toEqual([
      "mine",
      "fm",
    ]);
    expect(
      texts((await saved.readSavedChat("local:shared-test")).events),
    ).toEqual(["mine", "cmd", "fm"]);
    expect(saved.savedKey("pc:shared-test")).toBe("pc:shared-test");
    // A chat opened on it: the list is there before any read, then the chat file replaces it.
    sharedStore.set("mp.project", "shared-test");
    const c = freshChat();
    c.showSaved(s, "shared-test");
    expect(typeof c.asOf).toBe("string");
    expect(texts(c.visible())).toEqual(["mine", "fm"]);
    await c.opening("shared-test", { notify: () => {} });
    expect(c.asOf).toBeNull();
    expect(texts(c.visible()).at(-1)).toBe("and a third.");
    sharedStore.delete("mp.chatLast");
  });

  it("the saved list round-trips, kept to the chat's own lines", async () => {
    const events = [
      ...(await lib.loadChatEvents(slug)),
      { type: "system", text: "noise", ts: "2026-12-19T00:00:00Z" },
    ];
    expect(
      await saved.saveChat(slug, {
        path: repo,
        fleet: "local",
        voices: new Set(["first-mate"]),
        events,
      }),
    ).toBe(true);
    // the same list again writes nothing
    expect(
      await saved.saveChat(slug, {
        path: repo,
        fleet: "local",
        voices: new Set(["first-mate"]),
        events,
      }),
    ).toBe(false);
    const back = await saved.readSavedChat(slug);
    expect(back.path).toBe(repo);
    expect(back.voices).toEqual(["first-mate"]);
    expect(texts(back.events)).toEqual([
      "chat window is empty AGAIN..",
      "The chat reads its own file now.",
      "and a third.",
    ]);
    expect(back.events.some((e: Any) => e.type === "system")).toBe(false);
    expect(await saved.readSavedChat("no-such-project")).toBeNull();
  });

  it("'as of' reads the time, with the day when it is not today", () => {
    const now = new Date(2026, 11, 19, 16, 0);
    expect(
      saved.asOfText(new Date(2026, 11, 19, 15, 54).toISOString(), now),
    ).toBe("as of 15:54");
    expect(
      saved.asOfText(new Date(2026, 11, 18, 9, 5).toISOString(), now),
    ).toBe("as of 18 Dec 09:05");
  });

  // A chat panel as the window makes it at start: no project known, nothing read yet.
  const freshChat = () => {
    const c: Any = Object.create(chatMod.Chat.prototype);
    Object.assign(c, {
      project: null,
      events: [],
      sent: [],
      tab: "chat",
      filter: null,
      pair: null,
      fmTo: null,
      scroll: { scroll_to_item: () => {} },
    });
    return c;
  };

  it("a restarted window on a busy machine: the chat file's lines within 1 s, no fleetctl call", async () => {
    lib.clearSpacedockCache(); // the window knows no spacedock yet
    hang = true; // and fleetctl answers nothing
    sharedStore.set("mp.project", slug);
    const before = calls.length;
    const c = freshChat();
    let drawn = 0;
    await within(1000, () => c.opening(slug, { notify: () => drawn++ }));
    expect(drawn).toBeGreaterThan(0);
    expect(c.asOf).toBeNull(); // read live from the chat file
    expect(texts(c.visible())).toEqual([
      "chat window is empty AGAIN..",
      "The chat reads its own file now.",
      "and a third.",
    ]);
    expect(c.openingList()).toBe(true);
    expect(calls.length).toBe(before);
  });

  it("no chat file readable: the saved list is drawn at once, marked 'as of'", async () => {
    rmSync(chatLogPath(file));
    const c = freshChat();
    await within(1000, () => c.opening(slug, { notify: () => {} }));
    expect(typeof c.asOf).toBe("string");
    expect(texts(c.visible()).at(-1)).toBe("and a third.");
    // and the next fleetctl write builds the chat file again from the whole ledger
    hang = false;
    await lib.listSpacedockGroups(); // the window learns its spacedocks again
    await say(repo, "first-mate", "admiral", "rebuilt.");
    expect(texts(await lib.loadChatEvents(slug)).slice(-2)).toEqual([
      "and a third.",
      "rebuilt.",
    ]);
  });

  it("the saved list keeps the main chat's voices before the project is known", async () => {
    const c = freshChat();
    Object.assign(c, {
      savedVoices: new Set(["first-mate"]),
      events: [
        { type: "message", from: "ty", to: "all", text: "mine", ts: "1" },
        { type: "message", from: "first-mate", to: "ty", text: "fm", ts: "2" },
        {
          type: "message",
          from: "cmd-x",
          to: "first-mate",
          text: "cmd",
          ts: "3",
        },
      ],
    });
    expect(texts(c.visible())).toEqual(["mine", "fm"]);
  });
});

describe("T176: the saved file lives in the mod's own folder", () => {
  it("under <app home>/mods/fleet-view/.gen/chat-last", async () => {
    const tmp = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t176b-")));
    setHomes({ appHome: tmp });
    const saved = await import(modUrl("chatsaved.js"));
    expect(saved.savedFile("local:Fleet Command").replace(/\\/g, "/")).toBe(
      `${tmp.replace(/\\/g, "/")}/mods/fleet-view/.gen/chat-last/local_Fleet_Command.json`,
    );
    mkdirSync(tmp, { recursive: true });
    setHomes({ appHome: null });
    rmSync(tmp, { recursive: true, force: true });
  });

  it("stays under the app's 1 MiB read however long the lines are; the newest are kept", async () => {
    const tmp = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t176c-")));
    setHomes({ appHome: tmp });
    const saved = await import(modUrl("chatsaved.js"));
    const events = Array.from({ length: 400 }, (_, i) => ({
      type: "message",
      from: "first-mate",
      to: "ty",
      id: `m${i}`,
      ts: `t${i}`,
      text: `${i} ${"é".repeat(3000)}`,
    }));
    expect(await saved.saveChat("big", { path: "/x", events })).toBe(true);
    const bytes = statSync(saved.savedFile("big")).size;
    expect(bytes).toBeLessThan(1024 * 1024);
    const back = await saved.readSavedChat("big");
    expect(back.events.at(-1).id).toBe("m399");
    expect(back.events.length).toBeLessThan(400);
    setHomes({ appHome: null });
    rmSync(tmp, { recursive: true, force: true });
  });
});
