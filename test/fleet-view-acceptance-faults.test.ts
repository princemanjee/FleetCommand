// Plan task 155: PC acceptance faults seen in the real app (brief markup in Activity, Dashboard,
// Commander tag, waiting count, Mailbox count). Same on macOS and Windows.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");
const counts: any = await import(
  pathToFileURL(joinPath(p, modDir, "counts.js")).href
);

describe("F10 the brief in Activity", () => {
  const pasted =
    '<pasted_content id="ebd5">\nCommander\'s brief: P1.SS1.SH1.T1 (build)\n\nTask\n  do it\n</pasted_content>';
  it("is recognised and names the Task and the agent", () => {
    expect(counts.briefOf(pasted)).toEqual({
      task: "P1.SS1.SH1.T1",
      kind: "build",
      agent: "cmd-p1.ss1.sh1.t1",
    });
    expect(counts.briefOf("Commander's brief: T9 (scout)\n")?.kind).toBe(
      "scout",
    );
    expect(counts.briefOf("fix the bug")).toBeNull();
  });
  it("loses the paste wrapper", () => {
    expect(counts.stripPasted(pasted)).not.toContain("pasted_content");
  });
  it("is used for the label and the agent", () => {
    const a = src("activity.js");
    expect(a).toContain("briefOf(text)");
    expect(a).toContain("stripPasted(text)");
  });
});

describe("F11 / F12 / F13 / F14 wiring", () => {
  it("the Dashboard shows the spacedock list before every project has loaded", () => {
    const d = src("dashboard.js");
    expect(d).toContain("onPartial");
  });
  it("a Commander (or an agent launched outside FleetCommand) is never the team lead", () => {
    expect(src("lib.js")).toContain(
      "filter((a) => !a?.commander && !a?.outside)",
    );
  });
  it("the status bar and the map count who waits with one function, at each draw", () => {
    expect(src("status.js")).toContain("waitingNow(listNow)");
    expect(src("mapview.js")).toContain("waitingNow(S.projects)");
    expect(src("status.js") + src("mapview.js")).not.toContain("mp.mapCounts");
  });
  it("the Mailbox header takes its count from the list shown", () => {
    const m = src("mailbox.js");
    expect(m).toContain("if (S.at > 0 && !S.failed) publishCount(needsN)");
  });
});
