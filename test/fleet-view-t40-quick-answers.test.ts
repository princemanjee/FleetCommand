// Task P8.SS1.SH1.T40, seen on 2026-11-27 in the owner's window: Approve was offered on the First Mate's plain
// "received ..." lines (no question in them), and each press sent "Approved. Go ahead." to first-mate as a new
// thread, so it could not tell what was approved. Approve / Reject / Wait now appear only on a message that asks
// something, and a quick answer goes in the asked message's thread.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");
const mod = async (f: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
  (await import(pathToFileURL(joinPath(p, modDir, f)).href)) as any;

describe("quick answers only on a question, in its thread (T40)", () => {
  it("the First Mate's real 'received' lines ask nothing", async () => {
    const { asksSomething } = await mod("counts.js");
    for (const text of [
      "received (First Mate, answering T34 test 2)",
      "received (First Mate, answering the T34 real-window test)",
      "received (First Mate, mid-turn, answering the T38 live test)",
      "Approved the plan and merged it.",
      "Confirmed: the check passes.",
      "I will go ahead with the rebase.",
    ])
      expect(asksSomething({ type: "message", text })).toBe(false);
  });

  it("a question or an approval request asks something", async () => {
    const { asksSomething } = await mod("counts.js");
    for (const text of [
      "Merge T38 now?",
      "May I push the branch",
      "Please approve the release",
      "Should I rebase onto main",
      "OK to delete the old berths",
      "Waiting for your go-ahead to install.",
    ])
      expect(asksSomething({ type: "message", text })).toBe(true);
    expect(asksSomething({ type: "approval", text: "Deploy" })).toBe(true);
    expect(asksSomething({ kind: "approval", text: "Deploy" })).toBe(true);
  });

  it("a quick answer names the asked message as its thread", async () => {
    const { replyThread } = await mod("counts.js");
    expect(replyThread({ id: "m1", thread: "t0" })).toBe("t0");
    expect(replyThread({ id: "m1" })).toBe("m1");
    expect(replyThread({ text: "local" })).toBeUndefined();
    const lib = await mod("lib.js");
    const [pos, opts] = lib.sayArgs(
      "nope:x",
      "first-mate",
      "Approved. Go ahead.",
      null,
      undefined,
      "m1",
    );
    expect(pos).toEqual(["say", "first-mate", "Approved. Go ahead."]);
    expect(opts.thread).toBe("m1");
    expect(lib.sayArgs("nope:x", "a", "hi")[1].thread).toBeUndefined();
  });

  it("the Mailbox, dashboard and chat use the one test and send in the thread", () => {
    const mb = src("mailbox.js");
    expect(mb).toContain('kind: asksSomething(e) ? "ask" : "msg"');
    expect(mb).toContain(
      // Task P10.SS1.SH1.T234: and the owner input it carries.
      "sayTo(it.slug, to, text, it.task, undefined, undefined, it.thread, input)",
    );
    expect(mb).not.toContain("const ASK =");
    expect(src("dashboard.js")).toContain(
      "say(it.slug, to, text, it.task, undefined, undefined, it.thread)",
    );
    const chat = src("chat.js");
    expect(chat).toContain(
      'const askedMe = !mine && !e.fm && e.to === "ty" && asksSomething(e);',
    );
    expect(chat).toContain(
      // Task P31.SS1.SH1.T17: and the message it answers, for a line that goes to another machine.
      "this.sendTo(cx, e.from, text, e.task, replyThread(e), { id: e.id ?? null, from: e.from, ts: e.ts, text: e.text });",
    );
    expect(chat).toContain(
      // Task P10.SS1.SH1.T91: in the copy that holds the message answered (`dest`, onechat.routeSlug).
      "say(dest, to, text, task, undefined, undefined, thread, input)",
    );
  });
});
