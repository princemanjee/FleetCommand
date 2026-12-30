// P30.SS2.SH1.T14: what the made-up fleet must hold for the buttons the whole-app check did not find. Each case is
// the app's own rule for drawing one of them, fed the data the commit message of this file proposes.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";

const mod = (f: string) => join(import.meta.dir, "..", "mods", "fleet-view", f);
const load = (f: string) => import(pathToFileURL(mod(f)).href);
const { asksForYes } = await load("onechat.js");
const { commentRows } = await load("planmodel.js");
const { crewOf } = await load("crew.js");
const { noteRoom, noteShows } = await load("updatenote.js");

describe('"Reject" and "Wait" in the chat: two more questions that ask for a yes', () => {
  for (const text of [
    "The order page is ready on staging. May I merge it?",
    "The courier test failed once. May I run it again?",
  ])
    it(text, () => {
      expect(
        asksForYes({
          type: "message",
          from: "cmd-p1.ss2.sh1.t1",
          to: "ty",
          text,
        }),
      ).toBe(true);
    });
});

describe('"Ended": an agent with no terminal, on a Task that is not done', () => {
  const ended = (status: string) => {
    const p = {
      slug: "local:sample-shop",
      name: "sample-shop",
      tasks: [{ id: "T9", status }],
    };
    const a = { name: "cmd-t9", task: "T9" };
    return crewOf({
      rows: [{ p, a }],
      terminals: [],
      covers: () => true,
      live: () => null,
      old: () => null,
      seen: () => null,
      away: new Map(),
      here: [],
      make: () => null,
    }).ended.length;
  };
  it("is listed", () => expect(ended("doing")).toBe(1));
  it("is not, once its Task is done", () => expect(ended("done")).toBe(0));
});

it("a comment's \"Details\": an unsent owner comment with a program's message", () => {
  const row = (notSent: string) =>
    commentRows([{ kind: "owner", text: "x", notSent }])[0];
  expect(row("the message could not be written (EACCES)").raw).toBe("EACCES");
  expect(row("no agent is running for this Task").raw).toBeUndefined();
});

it('the room for the "Updated" note: the check writes down the running version, so there is none', () => {
  const room = (seen: string) =>
    noteRoom({ shows: noteShows({ seen, version: "1.2.3" }), closed: false });
  expect(room("1.2.3")).toBe(0);
  expect(room("0.0.0")).toBeGreaterThan(0);
});

it("the four buttons the check's window never draws are still in the app", () => {
  const has = (file: string, ...parts: string[]) => {
    const source = readFileSync(mod(file), "utf8");
    for (const part of parts) expect(source).toContain(part);
  };
  has("chat.js", "`mp-chat-to-${id}`", 'chip("terminal"');
  has("sidebar.js", "`mp-tr-chev-${n.key}`");
  has("workspace.js", '"mp-plan-none"', "Open FleetCommand's plan");
  has("secrets.js", '"mp-sec-empty"', '"Add a secret"');
});
