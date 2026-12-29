// Task P30.SS1.SH1.T36: Approve, Reject and Wait leave a chat question once it is answered
// (in chat, on the Decisions page, or by fleetctl hold answer), marked done via fleetctl mailbox mark,
// or superseded by a newer question in the same thread. Answered/done questions show their answer and when.
import { describe, expect, it } from "bun:test";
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
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { type Drawn, idOf, ownText, walk } from "../src/screen-check-host.ts";
import { setRecordElements } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const repoRoot = joinPath(p, import.meta.dir, "..");
const cliPath = joinPath(p, repoRoot, "src", "cli.ts");
const modDir = joinPath(p, repoRoot, "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");
const mod = async (f: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
  (await import(pathToFileURL(joinPath(p, modDir, f)).href)) as any;
// A copy of the mod that no earlier test in this file has used. mailbox.js keeps its list for the process, and
// bun does not load a module again for a query string, so the copy is written to a temp file (its relative
// imports made absolute), imported once and removed.
const freshMod = async (f: string) => {
  const dir = pathToFileURL(modDir.endsWith("/") ? modDir : `${modDir}/`).href;
  const code = readFileSync(joinPath(p, modDir, f), "utf8").replace(
    /(\bfrom\s*|\bimport\s*\(?\s*)"\.\//g,
    (m) => `${m.slice(0, -2)}${dir}`,
  );
  const tmp = mkdtempSync(joinPath(p, tmpdir(), "t36-mod-"));
  const file = joinPath(p, tmp, f);
  writeFileSync(file, code);
  try {
    // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
    return (await import(pathToFileURL(file).href)) as any;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
};

describe("chat question buttons leave when answered, done, or superseded (P30.SS1.SH1.T36)", () => {
  it("shows the chat answer and when once the owner replies in the same thread (even to all)", async () => {
    const { questionAnswer, formatAnswerLabel } = await mod("counts.js");
    const events = [
      {
        id: "m1",
        type: "message",
        from: "first-mate",
        to: "ty",
        thread: "install-q",
        ts: "2026-12-24T16:10:00.000Z",
        text: "Should I install all packages?",
      },
      {
        id: "m2",
        type: "message",
        from: "ty",
        to: "all",
        thread: "install-q",
        ts: "2026-12-24T16:11:00.000Z",
        text: "install all",
      },
    ];
    const ans = questionAnswer(events, 0);
    expect(ans).toMatchObject({
      kind: "reply",
      text: "install all",
      at: "2026-12-24T16:11:00.000Z",
    });
    expect(formatAnswerLabel(ans)).toContain("install all");
  });

  it("shows the reply answer when the owner writes directly to the sender", async () => {
    const { questionAnswer } = await mod("counts.js");
    const events = [
      {
        id: "m1",
        type: "message",
        from: "first-mate",
        to: "ty",
        thread: "t1",
        ts: "2026-12-24T16:10:00.000Z",
        text: "Merge now?",
      },
      {
        id: "m2",
        type: "message",
        from: "ty",
        to: "first-mate",
        thread: "m2",
        ts: "2026-12-24T16:12:00.000Z",
        text: "Yes, go ahead.",
      },
    ];
    const ans = questionAnswer(events, 0);
    expect(ans).toMatchObject({
      kind: "reply",
      text: "Yes, go ahead.",
      at: "2026-12-24T16:12:00.000Z",
    });
  });

  it("an unthreaded line to all answers only the newest open question; other threads stay open and counts match everywhere", async () => {
    const { answeredLater, questionAnswer, supersededInThread, needsYouCount } =
      await mod("counts.js");
    const events = [
      {
        id: "q1",
        type: "message",
        from: "first-mate",
        to: "ty",
        thread: "q1",
        ts: "2026-12-24T16:00:00.000Z",
        text: "Install package v1?",
      },
      {
        id: "q2",
        type: "message",
        from: "first-mate",
        to: "ty",
        thread: "q1",
        ts: "2026-12-24T16:02:00.000Z",
        text: "Install package v2 instead?",
      },
      {
        id: "qOther",
        type: "message",
        from: "first-mate",
        to: "ty",
        thread: "qOther",
        ts: "2026-12-24T16:03:00.000Z",
        text: "Deploy preview now?",
      },
      {
        id: "ans",
        type: "message",
        from: "ty",
        to: "all",
        thread: "ans",
        ts: "2026-12-24T16:11:00.000Z",
        text: "install all",
      },
    ];
    // q1 is superseded by q2 in thread q1 (no fake "install all" answer).
    expect(supersededInThread(events, 0)).toBe(true);
    expect(questionAnswer(events, 0, { answerer: "first-mate" })).toBeNull();
    expect(answeredLater(events, 0)).toBe(true);
    // q2 (thread q1) stays open because qOther is newer before the unthreaded "install all".
    expect(questionAnswer(events, 1, { answerer: "first-mate" })).toBeNull();
    expect(answeredLater(events, 1)).toBe(false);
    // qOther (newest open question) is answered by "install all".
    expect(questionAnswer(events, 2, { answerer: "first-mate" })).toMatchObject(
      {
        kind: "reply",
        text: "install all",
        at: "2026-12-24T16:11:00.000Z",
      },
    );
    expect(answeredLater(events, 2)).toBe(true);
    // Mailbox/badge count drops from 2 (before ans) to 1 (after ans) to 0 (after marking thread q1 done).
    const { conversationItems } = await mod("mailbox.js");
    const beforeItems = conversationItems(events.slice(0, 3), {
      key: "local:dock",
    });
    expect(needsYouCount(beforeItems, new Set())).toBe(2);
    const afterItems = conversationItems(events, { key: "local:dock" });
    expect(needsYouCount(afterItems, new Set())).toBe(1);
    expect(needsYouCount(afterItems, new Set(["q1"]))).toBe(0);
  });

  it("answeredLater treats a reply from ty in the same thread as an answer to a message question", async () => {
    const { answeredLater } = await mod("counts.js");
    const events = [
      {
        id: "m1",
        type: "message",
        from: "first-mate",
        to: "ty",
        thread: "install-q",
        ts: "2026-12-24T16:10:00.000Z",
        text: "Should I install?",
      },
      {
        id: "m2",
        type: "message",
        from: "ty",
        to: "all",
        thread: "install-q",
        ts: "2026-12-24T16:11:00.000Z",
        text: "install all",
      },
    ];
    expect(answeredLater(events, 0)).toBe(true);
  });

  it("shows the decision answer and when for an approval.ask decided by approval.decide", async () => {
    const { questionAnswer, formatAnswerLabel } = await mod("counts.js");
    const lib = await mod("lib.js");
    const events = lib.mapLedgerEvents([
      {
        id: "ap1",
        ts: "2026-12-24T16:10:00.000Z",
        kind: "approval.ask",
        data: { from: "cmd-a", to: "admiral", prompt: "Install deps?" },
      },
      {
        id: "dec1",
        ts: "2026-12-24T16:15:00.000Z",
        kind: "approval.decide",
        data: { request: "ap1", decision: "approved", by: "admiral" },
      },
    ]);
    const ans = questionAnswer(events, 0);
    expect(ans).toMatchObject({
      kind: "approval",
      at: "2026-12-24T16:15:00.000Z",
    });
    expect(formatAnswerLabel(ans).toLowerCase()).toContain("approved");
  });

  it("shows the hold answer and when when answered via Decisions page or fleetctl hold answer", async () => {
    const { questionAnswer, formatAnswerLabel } = await mod("counts.js");
    const holds = [
      {
        id: "P1.SS1.SH1.T4.D1",
        hold: {
          state: "answered",
          source: "approval:ap1",
          answer: {
            option: "Install all",
            words: "install all",
            at: "2026-12-24T16:11:00.000Z",
          },
        },
      },
      {
        id: "P1.SS1.SH1.T5.D2",
        hold: {
          state: "answered",
          answer: {
            option: "custom",
            words: "wait until tomorrow",
            at: "2026-12-24T16:20:00.000Z",
          },
        },
      },
    ];
    const events = [
      {
        id: "ap1",
        type: "approval",
        approvalId: "ap1",
        from: "first-mate",
        to: "ty",
        text: "Install packages?",
        ts: "2026-12-24T16:10:00.000Z",
      },
      {
        id: "m2",
        type: "message",
        from: "first-mate",
        to: "ty",
        text: "Decision P1.SS1.SH1.T5.D2: deploy now?",
        ts: "2026-12-24T16:12:00.000Z",
      },
      {
        id: "m3",
        type: "message",
        from: "first-mate",
        to: "ty",
        hold: "P1.SS1.SH1.T4.D1",
        text: "Confirm install?",
        ts: "2026-12-24T16:10:30.000Z",
      },
    ];

    const a1 = questionAnswer(events, 0, { holds });
    expect(a1).toMatchObject({
      kind: "hold",
      at: "2026-12-24T16:11:00.000Z",
    });
    expect(formatAnswerLabel(a1)).toBe("Answered: Install all");

    const a2 = questionAnswer(events, 1, { holds });
    expect(a2).toMatchObject({
      kind: "hold",
      text: "wait until tomorrow",
      at: "2026-12-24T16:20:00.000Z",
    });

    const a3 = questionAnswer(events, 2, { holds });
    expect(a3).toMatchObject({
      kind: "hold",
      at: "2026-12-24T16:11:00.000Z",
    });
  });

  it("mapLedgerEvent preserves hold on approval.ask and message.say", async () => {
    const lib = await mod("lib.js");
    const [ask, msg] = lib.mapLedgerEvents([
      {
        id: "ap9",
        ts: "2026-12-24T16:10:00.000Z",
        kind: "approval.ask",
        data: {
          from: "bot",
          to: "admiral",
          prompt: "Go?",
          hold: "P1.SS1.SH1.T1.D1",
        },
      },
      {
        id: "m9",
        ts: "2026-12-24T16:10:05.000Z",
        kind: "message.say",
        data: {
          from: "bot",
          to: "admiral",
          text: "Go?",
          hold: "P1.SS1.SH1.T1.D2",
        },
      },
    ]);
    expect(ask.hold).toBe("P1.SS1.SH1.T1.D1");
    expect(msg.hold).toBe("P1.SS1.SH1.T1.D2");
  });

  it("recognizes fleetctl mailbox mark --done by item id, thread id, or prefixed key", async () => {
    const { questionAnswer, formatAnswerLabel } = await mod("counts.js");
    const events = [
      {
        id: "m1",
        type: "message",
        from: "first-mate",
        to: "ty",
        thread: "th-install",
        src: "local:proj",
        ts: "2026-12-24T16:10:00.000Z",
        text: "Install now?",
      },
    ];
    // Bare thread id
    const byThread = questionAnswer(events, 0, {
      done: new Set(["th-install"]),
      keys: ["local:proj"],
    });
    expect(byThread?.kind).toBe("done");
    expect(formatAnswerLabel(byThread)).toBe("Marked done");

    // Prefixed message id (what mailbox.js writes)
    const byPrefixed = questionAnswer(events, 0, {
      done: new Set(["local:proj:m1"]),
      keys: ["local:proj"],
    });
    expect(byPrefixed?.kind).toBe("done");

    // Prefixed thread id
    const byPrefixedThread = questionAnswer(events, 0, {
      done: new Set(["proj:th-install"]),
      keys: ["local:proj", "proj"],
    });
    expect(byPrefixedThread?.kind).toBe("done");

    // Unrelated id does not mark it done
    const unrelated = questionAnswer(events, 0, {
      done: new Set(["other-thread"]),
      keys: ["local:proj"],
    });
    expect(unrelated).toBeNull();
  });

  it("only the newest open question of a thread is not superseded", async () => {
    const { supersededInThread } = await mod("counts.js");
    const events = [
      {
        id: "q1",
        type: "message",
        from: "first-mate",
        to: "ty",
        thread: "th-1",
        ts: "2026-12-24T16:00:00.000Z",
        text: "Install v1?",
      },
      {
        id: "note",
        type: "message",
        from: "first-mate",
        to: "ty",
        thread: "th-1",
        ts: "2026-12-24T16:01:00.000Z",
        text: "received update",
      },
      {
        id: "q2",
        type: "message",
        from: "first-mate",
        to: "ty",
        thread: "th-1",
        ts: "2026-12-24T16:02:00.000Z",
        text: "Install v2 instead?",
      },
      {
        id: "other-note",
        type: "message",
        from: "first-mate",
        to: "ty",
        thread: "th-1",
        ts: "2026-12-24T16:03:00.000Z",
        text: "Still waiting on your choice.",
      },
      {
        id: "q3",
        type: "message",
        from: "first-mate",
        to: "ty",
        thread: "th-2",
        ts: "2026-12-24T16:04:00.000Z",
        text: "Separate thread question?",
      },
    ];
    expect(supersededInThread(events, 0)).toBe(true); // q1 replaced by q2 in th-1
    expect(supersededInThread(events, 2)).toBe(false); // q2 is newest question in th-1 (other-note asks nothing)
    expect(supersededInThread(events, 4)).toBe(false); // q3 is newest in th-2
  });

  it("chat.js checks questionAnswer, supersededInThread, optimistic sent lines, and mailbox done marks", () => {
    const chat = src("chat.js");
    expect(chat).toContain("questionAnswer(");
    expect(chat).toContain("supersededInThread(");
    expect(chat).toContain("formatAnswerLabel(");
    expect(chat).toContain("withSent(this.events, sent.filter(here)).events");
    expect(chat).toContain("readMarksNow");
  });

  it("Try it (throwaway fleet): 1) ask twice in one thread -> newest only, 2) answer -> buttons gone & answer shown immediately, 3) mailbox mark --done -> gone, 4) reload -> still gone", async () => {
    setRecordElements(true);
    const { Chat } = await mod("chat.js");
    const lib = await mod("lib.js");
    const base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fv-t36-")));
    const fleetHome = joinPath(p, base, "fleet");
    const dock = joinPath(p, base, "dock");
    try {
      const fleet = (args: string[], cwd = dock) => {
        const res = spawnSync(process.execPath, [cliPath, ...args], {
          encoding: "utf8",
          cwd,
          env: { ...process.env, FLEET_HOME: fleetHome },
        });
        if (res.status !== 0) {
          throw new Error(
            `fleetctl ${args.join(" ")} failed (${res.status}): ${res.stderr || res.stdout}`,
          );
        }
        return res.stdout.trim();
      };
      // Made here, not with a `mkdir` program: a Windows shell without Git Bash on PATH (ssh) has none (P30.SS1.SH1.T79).
      for (const d of [fleetHome, dock]) mkdirSync(d, { recursive: true });
      spawnSync("git", ["init", "-q"], { cwd: dock });
      spawnSync("git", ["config", "user.name", "t"], { cwd: dock });
      spawnSync("git", ["config", "user.email", "t@example.invalid"], {
        cwd: dock,
      });
      spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "init"], {
        cwd: dock,
      });

      const readEvents = () => {
        const raw = readFileSync(
          joinPath(p, dock, ".fleet", "ledger", "events.jsonl"),
          "utf8",
        );
        const records = raw
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l));
        return lib.mapLedgerEvents(records);
      };
      const readDone = () =>
        new Set<string>(
          JSON.parse(fleet(["mailbox", "marks", "--json"])).done ?? [],
        );
      const makeChat = (events: unknown[], doneIds: Set<string>) => {
        const c = Object.create(Chat.prototype);
        c.project = {
          slug: "local:dock",
          name: "dock",
          agents: [],
          planItems: [],
        };
        c.eventsSlug = "local:dock";
        c.sendSlug = "local:dock";
        c.events = events;
        c.sent = [];
        c.doneIds = doneIds;
        c.hoverMsg = null;
        c.selMsg = null;
        return c;
      };
      const renderRow = (c: unknown, list: unknown[], i: number) => {
        const tree = (
          c as {
            item: (
              t: Record<string, string>,
              e: unknown,
              i: number,
              prev: unknown,
              list: unknown[],
            ) => Drawn;
          }
        ).item({}, list[i], i, list[i - 1], list);
        const ids: string[] = [];
        const texts: string[] = [];
        for (const el of walk(tree)) {
          const id = idOf(el);
          if (id) ids.push(id);
          const txt = ownText(el);
          if (txt) texts.push(txt);
        }
        return { ids, texts };
      };

      // Commission the throwaway spacedock so real fleetctl say writes to its ledger.
      fleet(["commission", dock]);

      // Step 1: Ask twice in one thread, plus a non-question, plus an open question in another thread.
      const readRaw = () =>
        readFileSync(
          joinPath(p, dock, ".fleet", "ledger", "events.jsonl"),
          "utf8",
        )
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l));
      fleet([
        "say",
        "admiral",
        "Install package v1?",
        "--from",
        "first-mate",
        "--root",
        dock,
      ]);
      const thInstall = String(readRaw().at(-1)?.id);
      fleet([
        "say",
        "admiral",
        "received status update",
        "--from",
        "first-mate",
        "--thread",
        thInstall,
        "--root",
        dock,
      ]);
      fleet([
        "say",
        "admiral",
        "Install package v2 instead?",
        "--from",
        "first-mate",
        "--thread",
        thInstall,
        "--root",
        dock,
      ]);
      fleet([
        "say",
        "admiral",
        "Deploy preview now?",
        "--from",
        "first-mate",
        "--root",
        dock,
      ]);
      const thOther = String(readRaw().at(-1)?.id);

      const events1 = readEvents();
      const chat1 = makeChat(events1, readDone());
      const q1 = renderRow(chat1, events1, 0);
      const plain = renderRow(chat1, events1, 1);
      const q2 = renderRow(chat1, events1, 2);
      const qOther = renderRow(chat1, events1, 3);

      expect(q1.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(false); // older question superseded
      expect(plain.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(false); // plain statement has none
      expect(q2.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(true); // newest in thInstall has Approve
      expect(q2.ids.some((id) => id.startsWith("mp-c-qr-"))).toBe(true); // Reject
      expect(q2.ids.some((id) => id.startsWith("mp-c-qw-"))).toBe(true); // Wait
      expect(qOther.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(true); // newest in thOther has buttons

      // Step 2: Answer it optimistically (in chat, before ledger reload) -> buttons go immediately & answer shows.
      // Drawn from the same events1, in the same step as the answer: nothing was read or waited for in between.
      chat1.sent = [
        {
          type: "message",
          from: "ty",
          to: "all",
          thread: thInstall,
          text: "install all",
          ts: new Date().toISOString(),
          local: true,
        },
      ];
      const q2Answered = renderRow(chat1, events1, 2);
      expect(q2Answered.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(
        false,
      );
      expect(q2Answered.ids).toContain("mp-c-ans-2");
      expect(q2Answered.texts.some((t) => t.includes("install all"))).toBe(
        true,
      );

      // Step 3: Mark thOther done with real `fleetctl mailbox mark <thOther> --done`.
      fleet(["mailbox", "mark", thOther, "--done"]);
      const chatAfterMark = makeChat(events1, readDone());
      const qOtherMarked = renderRow(chatAfterMark, events1, 3);
      expect(qOtherMarked.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(
        false,
      );
      expect(qOtherMarked.texts).toContain("Marked done");

      // Step 4: Reload (fresh Chat reading persisted ledger + mailbox marks after the reply is recorded).
      fleet([
        "say",
        "all",
        "install all",
        "--from",
        "admiral",
        "--thread",
        thInstall,
        "--root",
        dock,
      ]);
      const eventsReloaded = readEvents();
      const chatReloaded = makeChat(eventsReloaded, readDone());
      const q1R = renderRow(chatReloaded, eventsReloaded, 0);
      const q2R = renderRow(chatReloaded, eventsReloaded, 2);
      const qOtherR = renderRow(chatReloaded, eventsReloaded, 3);
      expect(q1R.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(false);
      expect(q2R.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(false);
      expect(q2R.texts.some((t) => t.includes("install all"))).toBe(true);
      expect(qOtherR.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(false);
      expect(qOtherR.texts).toContain("Marked done");
    } finally {
      setRecordElements(false);
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("marking an open thread done shows Marked done only on its newest question while another open thread keeps its buttons and counts agree", async () => {
    setRecordElements(true);
    const { Chat } = await mod("chat.js");
    const { conversationItems } = await mod("mailbox.js");
    const { needsYouCount, answeredLater, isMarkedDone } =
      await mod("counts.js");
    try {
      const events = [
        {
          id: "q1",
          type: "message",
          from: "first-mate",
          to: "ty",
          thread: "q1",
          ts: "2026-12-25T07:00:00.000Z",
          text: "Install package v1?",
        },
        {
          id: "q2",
          type: "message",
          from: "first-mate",
          to: "ty",
          thread: "q1",
          ts: "2026-12-25T07:01:00.000Z",
          text: "Install package v2 instead?",
        },
        {
          id: "q2b",
          type: "message",
          from: "first-mate",
          to: "ty",
          thread: "q2b",
          ts: "2026-12-25T07:02:00.000Z",
          text: "Deploy preview now?",
        },
        {
          id: "q3",
          type: "message",
          from: "first-mate",
          to: "ty",
          thread: "q3",
          ts: "2026-12-25T07:03:00.000Z",
          text: "Publish release notes?",
        },
        {
          id: "ans",
          type: "message",
          from: "ty",
          to: "all",
          thread: "ans",
          ts: "2026-12-25T07:04:00.000Z",
          text: "install all",
        },
      ];
      // Mark the still-open thread q1 done; q2b remains open; q3 is answered by "install all".
      const done = new Set(["q1"]);
      const c = Object.create(Chat.prototype);
      c.project = {
        slug: "local:dock",
        name: "dock",
        agents: [],
        planItems: [],
      };
      c.eventsSlug = "local:dock";
      c.sendSlug = "local:dock";
      c.events = events;
      c.sent = [];
      c.doneIds = done;
      c.hoverMsg = null;
      c.selMsg = null;
      const row = (i: number) => {
        const tree = c.item({}, events[i], i, events[i - 1], events);
        const ids: string[] = [];
        const texts: string[] = [];
        for (const el of walk(tree)) {
          const id = idOf(el);
          if (id) ids.push(id);
          const txt = ownText(el);
          if (txt) texts.push(txt);
        }
        return { ids, texts };
      };

      const r1 = row(0);
      const r2 = row(1);
      const r2b = row(2);
      const r3 = row(3);
      // 1) Superseded q1 stays quiet: no buttons and NO duplicate "Marked done".
      expect(r1.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(false);
      expect(r1.texts).not.toContain("Marked done");
      // 2) Newest question in marked-done thread q1 shows "Marked done" and no buttons.
      expect(r2.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(false);
      expect(r2.texts).toContain("Marked done");
      // 3) Other open thread q2b stays open with buttons; q3 shows "Answered: install all" with no buttons.
      expect(r2b.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(true);
      expect(r3.ids.some((id) => id.startsWith("mp-c-qa-"))).toBe(false);
      expect(r3.texts.some((t) => t.includes("install all"))).toBe(true);
      // 4) Mailbox and Overview/Today agree: exactly 1 open item (q2b).
      const items = conversationItems(events, { key: "local:dock" });
      expect(needsYouCount(items, done)).toBe(1);
      const todayWaiting = events.filter(
        (e, i) =>
          e.to === "ty" &&
          e.from !== "ty" &&
          !answeredLater(events, i, { answerer: "first-mate" }) &&
          !isMarkedDone(e, done, ["local:dock", "dock"]),
      );
      expect(todayWaiting.map((e) => e.id)).toEqual(["q2b"]);
    } finally {
      setRecordElements(false);
    }
  });

  it("mailbox list, tabs and count keep thread, legacy and <slug>:<id> done marks after compactMailbox/restoreMailbox", async () => {
    setRecordElements(true);
    // Earlier tests in this file may leave mailbox items in the shared store: start from an empty one.
    const { sharedStore: store } = await import("./herdr-mod-mock.ts");
    store.clear();
    const mb = await freshMod("mailbox.js");
    const { needsYouCount } = await mod("counts.js");
    try {
      const proj = { slug: "local:dock", name: "dock", local: true };
      const items = [
        {
          id: "dock:q2",
          legacy: "local:dock:q2",
          slug: "local:dock",
          proj,
          kind: "ask",
          from: "first-mate",
          text: "Install package v2 instead?",
          thread: "th-install",
          ts: "2026-12-25T07:01:00.000Z",
          auto: false,
        },
        {
          id: "dock:q2b",
          legacy: "local:dock:q2b",
          slug: "local:dock",
          proj,
          kind: "ask",
          from: "first-mate",
          text: "Deploy preview now?",
          thread: "th-second",
          ts: "2026-12-25T07:02:00.000Z",
          auto: false,
        },
        {
          id: "dock:qLegacy",
          legacy: "local:dock:qLegacy",
          slug: "local:dock",
          proj,
          kind: "ask",
          from: "first-mate",
          text: "Legacy done question?",
          thread: "th-legacy",
          ts: "2026-12-25T07:00:00.000Z",
          auto: false,
        },
        {
          id: "dock:qPref",
          legacy: "local:dock:qPref",
          slug: "local:dock",
          proj,
          kind: "ask",
          from: "first-mate",
          text: "Prefixed thread question?",
          thread: "th-pref",
          ts: "2026-12-25T06:59:00.000Z",
          auto: false,
        },
      ];
      // Three different mark shapes: bare thread id, legacy id, and <slug>:<thread>.
      const doneIds = new Set([
        "th-install",
        "local:dock:qLegacy",
        "local:dock:th-pref",
      ]);
      const saved = mb.compactMailbox({ items, doneIds, snooze: {} });
      const restored = mb.savedMailbox(saved);
      expect(saved.done).toContain("th-install");
      expect(saved.done).toContain("local:dock:qLegacy");
      expect(saved.done).toContain("local:dock:th-pref");
      expect(needsYouCount(restored.items, restored.doneIds)).toBe(1);

      // Verify what mailboxView actually draws on screen (tab counts and visible rows).
      const { sharedStore } = await import("./herdr-mod-mock.ts");
      sharedStore.set(mb.MAILBOX_SAVED_KEY, saved);
      const tree = mb.mailboxView(
        { navMark: (el: unknown) => el },
        {},
        { spawn() {}, notify() {} },
      );
      const texts: string[] = [];
      for (const el of walk(tree)) {
        const txt = ownText(el);
        if (txt) texts.push(txt);
      }
      expect(texts).not.toContain("Install package v2 instead?");
      expect(texts).not.toContain("Legacy done question?");
      expect(texts).not.toContain("Prefixed thread question?");
      expect(texts).toContain("Deploy preview now?");
    } finally {
      setRecordElements(false);
    }
  });
});
