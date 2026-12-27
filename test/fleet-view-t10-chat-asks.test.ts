// Task P8.SS1.SH1.T10, seen in the owner's window: a scratch spacedock with two fleetctl asks to him (one open,
// one approved) showed "No messages yet" in the chat column. The Chat tab listed only messages and tasks, so a
// ledger approval request never showed and its Approve / Reject never appeared; had it shown, the answered check
// read only the listed events (never the decision record) and the buttons sent a chat message, which leaves a
// fleetctl approval open.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = () => Bun.file(joinPath(p, modDir, "chat.js")).text();
const mod = async (f: string) =>
  // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
  (await import(pathToFileURL(joinPath(p, modDir, f)).href)) as any;

describe("chat column: fleetctl asks to you (T10)", () => {
  it("the Chat tab lists approval requests", async () => {
    expect(await src()).toContain(
      'list.filter((e) => e.type === "message" || e.type === "task" || e.type === "approval")',
    );
  });

  it("an ask is answered by its decision even though the decision is not listed", async () => {
    const s = await src();
    expect(s).toContain("questionAnswer(allEv, evIdx,");
    expect(s).toContain(
      "const qState = askedMe ? this.questionState(e, allEv)",
    );
    const lib = await mod("lib.js");
    const counts = await mod("counts.js");
    const ev = lib.mapLedgerEvents([
      {
        id: "a",
        ts: "2026-11-27T11:04:00Z",
        kind: "approval.ask",
        data: { from: "t10-bot", to: "admiral", prompt: "ask A" },
      },
      {
        id: "b",
        ts: "2026-11-27T11:04:10Z",
        kind: "approval.ask",
        data: { from: "t10-bot", to: "admiral", prompt: "ask B" },
      },
      {
        id: "d",
        ts: "2026-11-27T11:05:00Z",
        kind: "approval.decide",
        data: { request: "b", decision: "approved", by: "admiral" },
      },
    ]);
    // What the Chat tab shows: both asks; the decision is a system record it does not list.
    const shown = ev.filter((e: { type: string }) => e.type === "approval");
    expect(shown.map((e: { text: string }) => e.text)).toEqual([
      "ask A",
      "ask B",
    ]);
    const open = shown.filter(
      (e: object) => !counts.answeredLater(ev, ev.indexOf(e)),
    );
    expect(open.map((e: { text: string }) => e.text)).toEqual(["ask A"]);
  });

  it("Approve / Reject on an approval run fleetctl approve|reject <id>; buttons and keys share it", async () => {
    const s = await src();
    // Task P10.SS1.SH1.T91: decided in the copy whose ledger holds the request (`src`), else the open one, if one is open.
    expect(s).toContain("const at = e.src ?? this.project?.slug;");
    expect(s).toContain(
      'const r = await hp([verb, String(e.approvalId)], { p: at, as: "ty" });',
    );
    expect(s).toContain(
      ".on_click((_e, cx) => this.answerAsk(cx, e, key, text))",
    );
    expect(s).toContain("this.answerAsk(cx, list[cur], q[0], q[3]);");
  });

  it("the screen's approve call becomes fleetctl approve <id> --root <spacedock>", async () => {
    const lib = await mod("lib.js");
    const calls = lib.toFleetctlCalls(
      ["approve", "db8fcf90"],
      { p: "local:t10-scratch2", as: "ty" },
      () => ({
        name: "t10-scratch2",
        path: "W:/Code/Github/t10-scratch2",
        fleet: "local",
        agents: [],
      }),
    );
    expect(calls).toEqual([
      {
        positional: ["approve", "db8fcf90"],
        options: { root: "W:/Code/Github/t10-scratch2" },
      },
    ]);
  });
});
