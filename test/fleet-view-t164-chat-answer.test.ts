// Task P10.SS1.SH1.T164: the chat's side. A line sent through the First Mate pill names, in its screen line, the
// folder whose ledger keeps the conversation; the First Mate's Stop hook writes the answer there (src/chat-answer.ts),
// and the window's own copy read from the terminal is then not written a second time (`say --once`). The chat shows
// the whole answer once, and once again after the window's memory is cleared (a restart).
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { recordChatAnswers } from "../src/chat-answer.ts";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { runMailboxCommand } from "../src/mailbox.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { getVersion } from "../src/version.ts";
import {
  resetHcHandler,
  resetSharedStore,
  setExecHandler,
  setHcHandler,
  setTerminalsList,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const load = (f: string): Promise<Any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

let tmp = "";
let repo = "";
const prevHome = process.env.FLEET_HOME;
beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t164-fm-")));
  process.env.FLEET_HOME = joinPath(p, tmp, "home");
  repo = joinPath(p, tmp, "FleetCommand");
  spawnSync("git", ["init", "-q", repo]);
  await commission(repo);
});
afterAll(() => {
  if (prevHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = prevHome;
  resetHcHandler();
  setTerminalsList([]);
  rmSync(tmp, { recursive: true, force: true });
});

function fakeFleetctl(calls: string[][]) {
  const V = getVersion();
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
}

const LONG = Array.from(
  { length: 30 },
  (_, i) =>
    `Item ${i + 1}: the berth for task T${100 + i} is working and reported on time.`,
)
  .join("\n\n")
  .padEnd(3000, " more.");

describe("T164: a chat line's answer, written by the First Mate's Stop hook, shows once", () => {
  it("the screen line names where the chat is kept; the hook's answer is kept, the window's copy is not written again", async () => {
    const lib = await load("lib.js");
    const { Chat } = await load("chat.js");
    const calls: string[][] = [];
    lib.clearSpacedockCache();
    resetSharedStore();
    fakeFleetctl(calls);
    const sd = (await lib.listSpacedockGroups())
      .flatMap((g: Any) => g.spacedocks)
      .find((s: Any) => s.name === "FleetCommand");
    const project = await lib.loadProject(sd.slug);
    const name = "first-mate";
    const kept = (globalThis as Any).__fvLocalChat as Record<string, unknown>;
    if (kept) delete kept[`fm:${name}`];
    setTerminalsList([
      {
        address: "t7",
        name,
        state: "live",
        status: "idle",
        labels: { "fleet.role": "first-mate" },
      },
    ]);

    let typed = "";
    let hookRan = false;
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
        // The First Mate's turn: it answered, a Stop hook carried it on, and at its stop the hook kept the answer.
        if (!hookRan) {
          hookRan = true;
          const ts = new Date().toISOString();
          const f = joinPath(p, tmp, "fm.jsonl");
          writeFileSync(
            f,
            `${[
              {
                type: "user",
                uuid: "c1",
                timestamp: ts,
                message: { content: typed },
              },
              {
                type: "assistant",
                uuid: "c2",
                timestamp: ts,
                message: { content: [{ type: "text", text: LONG }] },
              },
              {
                type: "user",
                isMeta: true,
                uuid: "c3",
                timestamp: ts,
                message: {
                  content: "Stop hook feedback:\nFleet wake: 1 item needs you.",
                },
              },
              {
                type: "assistant",
                uuid: "c4",
                timestamp: ts,
                message: { content: [{ type: "text", text: "Wake handled." }] },
              },
            ]
              .map((x) => JSON.stringify(x))
              .join("\n")}\n`,
          );
          await recordChatAnswers(f, {
            home: String(process.env.FLEET_HOME),
            waitMs: 0,
          });
        }
        // What the screen shows: the answer cut short by the terminal, as a read-back gets it.
        const context = typed.split("\n")[0] ?? "";
        const text = [
          `❯ ${context}`,
          "  I Need A status update.",
          "",
          "● Item 1: the berth for task T100 is working",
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

    const pending: Promise<unknown>[] = [];
    const cx: Any = {
      notify() {},
      spawn: (f: (cx: unknown) => Promise<unknown>) => {
        pending.push(Promise.resolve().then(() => f(cx)));
      },
      timer: {
        every: (_ms: number, f: (cx: unknown) => void) => {
          pending.push(Promise.resolve().then(() => f(cx)));
          return { cancel() {} };
        },
      },
    };
    let input = "";
    const chat: Any = Object.create(Chat.prototype);
    Object.assign(chat, {
      fmTo: { address: "t7", name, machine: null, label: "First Mate" },
      input: {
        set_value: (v: string) => {
          input = v;
        },
        value: () => input,
      },
      draft: "",
      scroll: { scroll_to_item: () => {} },
      project,
      events: [],
      sent: [],
      sendSlug: sd.slug,
      tab: "chat",
      filter: null,
      pair: null,
      reload: () => {},
    });
    chat.sendFirstMate(cx, "I Need A status update.");
    for (let i = 0; i < 30 && pending.length; i++)
      await Promise.all(pending.splice(0));

    expect(typed.split("\n")[0]).toMatch(
      new RegExp(
        `· chat kept in ${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]$`,
      ),
    );
    expect(hookRan).toBe(true);

    const said = readLedger(ledgerPath(repo)).records.filter(
      (r) => r.kind === "message.say",
    );
    const owner = said.find((r) => r.data?.from === "ty");
    const answers = said.filter((r) => r.data?.from === "first-mate");
    expect(owner?.data?.text).toBe("I Need A status update.");
    // The whole answer once, in the thread of the line; the window's short copy and the wake's answer never.
    expect(answers.map((r) => r.data?.text).join(" ")).toBe(
      LONG.replace(/\s+/g, " ").trim(),
    );
    expect(answers.every((r) => r.data?.thread === owner?.id)).toBe(true);
    // The window asked with --once and wrote nothing.
    expect(
      calls.filter((a) => a[0] === "say" && a.includes("--once")).length,
    ).toBe(1);

    // Shown once from the ledger: the window's own copy goes once the ledger read has the hook's lines.
    chat.events = await lib.loadEvents(sd.slug);
    const texts = chat.visible().map((e: Any) => e.text);
    expect(texts[0]).toBe("I Need A status update.");
    expect(texts.slice(1).join(" ")).toBe(LONG.replace(/\s+/g, " ").trim());
    expect(
      texts.some(
        (t: string) => t === "Item 1: the berth for task T100 is working",
      ),
    ).toBe(false);

    // A restart: the window's memory is gone, the ledger shows the same, once.
    for (const k of Object.keys(
      (globalThis as Any).__fvLocalChat as Record<string, unknown>,
    ))
      delete (globalThis as Any).__fvLocalChat[k];
    expect(chat.visible().map((e: Any) => e.text)).toEqual(texts);
  });

  it("where the chat is kept is named only when that folder is on the First Mate's machine", async () => {
    const lib = await load("lib.js");
    expect(
      lib.withChatKept("[Screen: page overview]", " · chat kept in /r"),
    ).toBe("[Screen: page overview · chat kept in /r]");
    expect(lib.withChatKept("[Screen: page overview]", "")).toBe(
      "[Screen: page overview]",
    );
    expect(lib.chatKeptTag(null, null)).toBe("");
  });
});
