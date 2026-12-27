// Task P10.SS1.SH1.T132: "why do chat messages keep getting erased or showing no messages for first mate?" (the Fleet
// Admiral, 18 Dec 17:17Z). A line typed to the First Mate through the chat's First Mate pill went into its terminal
// and was kept only in the window's memory, with the answer read back from the terminal: a restart of the window
// erased both, and no other machine ever had them. Now both are written to the ledger (`say --delivered terminal`),
// shown from there after a restart, and the watcher does not type them into the First Mate a second time.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { inbox, runMailboxCommand, say } from "../src/mailbox.ts";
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
  tmp = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-t132-fm-")));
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

// fleetctl as FleetView calls it: `say` runs the real mailbox command against the throwaway repo.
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

describe("T132: the First Mate conversation is kept in the ledger", () => {
  it("a line to the First Mate and its answer are written to the ledger and show again after a restart", async () => {
    const lib = await load("lib.js");
    const { Chat } = await load("chat.js");
    const calls: string[][] = [];
    lib.clearSpacedockCache();
    resetSharedStore();
    fakeFleetctl(calls);
    const groups = await lib.listSpacedockGroups();
    const sd = groups
      .flatMap((g: Any) => g.spacedocks)
      .find((s: Any) => s.name === "FleetCommand");
    expect(sd).toBeDefined();
    const project = await lib.loadProject(sd.slug);

    const name = "first-mate";
    // Other files in the same run leave lines in the window's memory under this name.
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
    // The First Mate takes the line and answers in its terminal (what `hc read` shows after its turn).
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
        const context = typed.split("\n")[0] ?? "";
        const text = [
          `❯ ${context}`,
          "  why are my chat messages gone?",
          "",
          "● The PC ledger holds all 83, Fleet Admiral.",
          "  The window could not read past 1 MiB.",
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
      // The reply watch runs once at once here, instead of every 3 s.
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
      hookFirstMs: 1, // no hook runs here
    });
    chat.sendFirstMate(cx, "why are my chat messages gone?");
    for (let i = 0; i < 20 && pending.length; i++)
      await Promise.all(pending.splice(0));

    // Both lines are in the ledger, marked as already typed into the terminal.
    const said = readLedger(ledgerPath(repo)).records.filter(
      (r) => r.kind === "message.say",
    );
    expect(
      said.map((r) => [
        r.data?.from,
        r.data?.to,
        r.data?.text,
        r.data?.delivered,
      ]),
    ).toEqual([
      ["ty", "first-mate", "why are my chat messages gone?", "terminal"],
      [
        "first-mate",
        "admiral",
        "The PC ledger holds all 83, Fleet Admiral.\nThe window could not read past 1 MiB.",
        "terminal",
      ],
    ]);
    expect(calls.some((a) => a[0] === "say" && a.includes("--delivered"))).toBe(
      true,
    );

    // While the ledger read has not caught up, the window's own copy shows them, once each.
    expect(chat.visible().map((e: Any) => e.text)).toEqual([
      "why are my chat messages gone?",
      "The PC ledger holds all 83, Fleet Admiral.\nThe window could not read past 1 MiB.",
    ]);
    // Once it has, they show from the ledger only (not twice).
    chat.events = await lib.loadEvents(sd.slug);
    expect(chat.visible().map((e: Any) => e.text)).toEqual([
      "why are my chat messages gone?",
      "The PC ledger holds all 83, Fleet Admiral.\nThe window could not read past 1 MiB.",
    ]);

    // The window restarts: its memory is gone, the ledger is not.
    for (const k of Object.keys(
      (globalThis as Any).__fvLocalChat as Record<string, unknown>,
    ))
      delete (globalThis as Any).__fvLocalChat[k];
    expect(lib.localChat(`fm:${name}`)).toEqual([]);
    expect(chat.visible().map((e: Any) => e.from)).toEqual([
      "ty",
      "first-mate",
    ]);

    // The CLI sees the owner's line in the First Mate's inbox.
    expect(inbox(repo, "first-mate").map((m) => m.text)).toContain(
      "why are my chat messages gone?",
    );
  });

  it("a long line of the owner's is kept whole, as several of one thread cut between words; an answer is one message", async () => {
    const lib = await load("lib.js");
    const words = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");
    const parts: string[] = lib.chatChunks(words);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((x) => x.length <= lib.CHAT_LINE_MAX)).toBe(true);
    expect(parts.join(" ")).toBe(words);
    const calls: string[][] = [];
    lib.clearSpacedockCache();
    resetSharedStore();
    fakeFleetctl(calls);
    const groups = await lib.listSpacedockGroups();
    const sd = groups
      .flatMap((g: Any) => g.spacedocks)
      .find((s: Any) => s.name === "FleetCommand");
    const before = readLedger(ledgerPath(repo)).records.length;
    const r = await lib.recordChatLine(sd.slug, "ty", "first-mate", words);
    expect(r.ok).toBe(true);
    expect(r.ids.length).toBe(parts.length);
    const added = readLedger(ledgerPath(repo)).records.slice(before);
    expect(added.map((x) => x.data?.text).join(" ")).toBe(words);
    const thread = added[0]?.id;
    expect(added.slice(1).every((x) => x.data?.thread === thread)).toBe(true);

    // Task P30.SS2.SH4.T10.
    const answer = `${words}\n\n- one\n- two`;
    const a = await lib.recordChatLine(
      sd.slug,
      "first-mate",
      "admiral",
      answer,
    );
    expect(a.ids.length).toBe(1);
    expect(readLedger(ledgerPath(repo)).records.at(-1)?.data?.text).toBe(
      answer,
    );
  });
});

describe("T132: the watcher does not nudge a line already typed into the terminal", () => {
  it("say --delivered terminal is recorded; any other value is refused", async () => {
    const m = await say(repo, "ty", "first-mate", "typed already", {
      delivered: "terminal",
    });
    const rec = readLedger(ledgerPath(repo)).records.find((r) => r.id === m.id);
    expect(rec?.data?.delivered).toBe("terminal");
    await expect(
      say(repo, "ty", "first-mate", "x", { delivered: "carrier-pigeon" }),
    ).rejects.toThrow(/--delivered takes terminal/);
  });
});
