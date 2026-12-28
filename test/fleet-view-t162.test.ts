// Task 162: small faults found again on the Mac, in the real app, after the acceptance report was lost.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

describe("panels the layout shows against the remembered state (task 162)", () => {
  it("a collapsed explorer at its open width, or a hidden chat still on screen, is stray", async () => {
    const tb = await load("toolbar.js");
    const ok = {
      leftCollapsed: true,
      chatHidden: true,
      leftPx: 48,
      rightPx: 0,
    };
    expect(tb.strayFrom(ok)).toBe(false);
    // The live upgrade left both columns at the layout file's sizes: blank explorer and blank chat.
    expect(tb.strayFrom({ ...ok, leftPx: 268 })).toBe(true);
    expect(tb.strayFrom({ ...ok, rightPx: 380 })).toBe(true);
    // An open explorer and chat are fine; sizes not known are not guessed.
    expect(
      tb.strayFrom({
        leftCollapsed: false,
        chatHidden: false,
        leftPx: 268,
        rightPx: 380,
      }),
    ).toBe(false);
    expect(
      tb.strayFrom({
        leftCollapsed: true,
        chatHidden: true,
        leftPx: null,
        rightPx: null,
      }),
    ).toBe(false);
  });

  it("the sidebar sets the mode's panels outright once the state has been stray for a while", () => {
    const sb = src("sidebar.js");
    expect(sb).toContain("strayPanels()");
    expect(sb).toMatch(
      /__fvStray > 1500\) \{ G\.__fvStray = 0; cx\.timer\.after\(1, \(cx\) => \{ forceMode\(mode\)/,
    );
  });
});

describe("a Planet is not a second blocked Task (task 162)", () => {
  it("tasksOnly leaves the Planets out, and the Today card uses it", async () => {
    const c = await load("counts.js");
    const plan = [
      { id: "E4", kind: "epic", status: "blocked" },
      { id: "E4.SS1.SH1.T2", kind: "task", status: "blocked" },
      { id: "E3.SS1.SH1.T3", level: "task", status: "blocked" },
    ];
    expect(c.tasksOnly(plan).map((x: { id: string }) => x.id)).toEqual([
      "E4.SS1.SH1.T2",
      "E3.SS1.SH1.T3",
    ]);
    expect(c.tasksOnly(undefined)).toEqual([]);
    // What the Today card goes through: a blocked, a begun and a finished Planet beside Tasks of each kind.
    const started = "2026-12-01T10:00:00Z";
    const completed = "2026-12-02T10:00:00Z";
    const day = c.dayTasks([
      ...plan,
      { id: "E5", kind: "epic", status: "doing", started },
      { id: "E6", level: "epic", status: "done", completed },
      { id: "E5.SS1.SH1.T1", status: "doing", started },
      { id: "E5.SS1.SH1.T2", status: "review", started },
      { id: "E6.SS1.SH1.T1", status: "done", completed },
    ]);
    const ids = (l: { x: { id: string } }[]) => l.map((e) => e.x.id).sort();
    expect(day.blocked.map((x: { id: string }) => x.id)).toEqual([
      "E4.SS1.SH1.T2",
      "E3.SS1.SH1.T3",
    ]);
    expect(ids(day.begun)).toEqual(["E5.SS1.SH1.T1", "E5.SS1.SH1.T2"]);
    expect(ids(day.done)).toEqual(["E6.SS1.SH1.T1"]);
  });
});

describe("a background-task notice is not a prompt (task 162)", () => {
  it("the Activity run list does not take <task-notification> as a run's title", async () => {
    const a = await load("activity.js");
    const P = a._test.newProject();
    const line = (message: unknown) =>
      JSON.stringify({
        type: "user",
        timestamp: "2026-11-21T12:00:00Z",
        sessionId: "s",
        message,
      });
    a._test.ingest(
      P,
      { prov: "claude" },
      [
        line({
          content:
            "<task-notification>\n<task-id>b797inhje</task-id>\n<status>completed</status></task-notification>",
        }),
        line({ content: "build the thing" }),
      ].join("\n"),
    );
    const prompts = a._test
      .actItemsOf(P)
      .filter((x: { k: string }) => x.k === "prompt");
    expect(prompts.map((x: { l: string }) => x.l)).toEqual(["build the thing"]);
    // Caches written before the rule hold the notice; the version moves so they are read again.
    expect(src("activity.js")).toMatch(/VER = 4;/);
  });
});

describe("this computer's machine page (task 162)", () => {
  it("takes uptime and cores from fleetctl stats, and shows no network figure it did not measure", () => {
    const st = src("status.js");
    expect(st).toContain("uptime = Number(d.uptimeSeconds) > 0");
    expect(st).toContain("cores: s.cores ?? null, uptime: s.uptime ?? null");
    expect(st).toContain("rx: null, tx: null");
    expect(st).not.toContain("rx: 0, tx: 0");
    const vm = src("vmview.js");
    expect(vm).toContain("Number.isFinite(st?.rx) && Number.isFinite(st?.tx)");
    expect(vm).toContain("st?.ok && netKnown ? rate(st.rx + st.tx)");
  });

  it("the disk tooltip does not say 'checking…' for a cleanup this build has no command for", () => {
    const st = src("status.js");
    expect(st).toContain(
      'engineHas("maintain") ? "Herdr data size: checking…" : "This computer: disk"',
    );
  });

  it("Settings names the real rate of the figures for this computer", () => {
    const s = src("secrets.js");
    expect(s).toContain("`about every ${FLEET_EVERY / 1000} s`");
    expect(s).not.toContain('"every 5 s"');
  });
});

describe("counts of one (task 162)", () => {
  it("'1 epic', '2 epics'", async () => {
    const a = await load("artifacts.js");
    expect(a.countedLabel(1, "epic", "epics")).toBe("1 epic");
    expect(a.countedLabel(2, "epic", "epics")).toBe("2 epics");
    expect(a.countedLabel(7, "task", "tasks")).toBe("7 tasks");
  });
});
