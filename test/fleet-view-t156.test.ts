// Plan task 156: faults found by clicking every FleetView control in the real app (PC, scratch spacedock).
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { joinPath, type Platform } from "../src/paths.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");

describe("task panel controls (t156)", () => {
  it("the Task actions button is left out when fleetctl offers no task action", () => {
    const tp = src("taskpanel.js");
    expect(tp).toContain("moreItems.length === 0 ? null : dropdown(");
    // the header only adds the button when there is one
    expect(tp).toMatch(
      /\.when\(Boolean\(extra\), \(el\) => el\.child\(extra\)\)/,
    );
  });

  it("a fleetctl spacedock's task is told fleetctl commands, not hp ones", () => {
    const tp = src("taskpanel.js");
    // every user-facing hp hint is behind isEngineProject(p) with a fleetctl text first
    const hints = tp
      .split("\n")
      .filter((l) => /\.child\(.*\bhp (task|ssh)\b/.test(l));
    expect(hints.length).toBeGreaterThan(0);
    for (const l of hints) expect(l).toMatch(/isEngineProject\(p\) \? /);
    expect(tp).toContain(`fleetctl dispatch ${"$"}{x.id}`);
    expect(tp).not.toMatch(
      /\.child\("Assign an agent to work on this task \(… → Reassign\)\."\)/,
    );
  });
});

describe("machine editor on a Herdr-connected machine (t156)", () => {
  it("offers no Try Again / Install SSH Key when the SSH editor cannot reach it", () => {
    expect(src("editor.js")).toMatch(
      /state: "error", editor: true, noRetry: true, at: Date\.now\(\),\s*err: m\.local/,
    );
    expect(src("toolbar.js")).toContain(
      ".when(!st.noRetry, (el) => el.child(h_flex().gap(8)",
    );
  });
});

describe("tour form step (t156)", () => {
  it("centres the tutorial form in the window part the root box covers, not the whole root box", () => {
    const tour = src("tour.js");
    expect(tour).toContain(
      "const AW = Math.min(aw, aw / zm), AH = Math.min(ah, ah / zm);",
    );
    expect(tour).toContain(
      "Math.round((AW - (fw + GAP + GW)) / 2)), fy = Math.max(M, Math.round((AH - fh) / 2));",
    );
  });
});
