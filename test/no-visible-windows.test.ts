// Task P10.SS1.SH1.T171: agents, proofs and tests open no window on the owner's desktop. The owner, 19 Dec 2026:
// "instead of running a bunch of temrinal windows that disrtupt my usingf the deskop, maybe open them headless".
// These checks read the source, so a new window-opening path fails here before it reaches a machine:
//
//   1. Every child process fleetctl starts passes `windowsHide`: on Windows a program started without it from the
//      watcher (which has no console) opens a console window of its own.
//   2. A dev proof or a test starts herdr-app's window only through dev/proof-window.ts (a hidden desktop on
//      Windows, a hidden instance off every screen on the Mac).
//   3. The agent launchers start agents without the Herdr window's labels unless asked (`show`).
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

/** Every call of a child-process function in a file, with its line and full argument text. */
function childCalls(text: string): { line: number; call: string }[] {
  const out: { line: number; call: string }[] = [];
  const re = /(?<![.\w])(spawn|spawnSync|execFile|execFileSync|execSync)\(/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    // A declaration or a method of the same name (`spawn(argv: string[], ...)`) is not a call of node:child_process.
    if (/^\w+\(\s*\w+\??\s*:\s/.test(text.slice(m.index, m.index + 200)))
      continue;
    if (/function\s+$/.test(text.slice(Math.max(0, m.index - 20), m.index)))
      continue;
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) break;
    }
    out.push({
      line: text.slice(0, m.index).split("\n").length,
      call: text.slice(m.index, i + 1),
    });
  }
  return out;
}

function importsChildProcess(text: string): boolean {
  return /from\s+["']node:child_process["']/.test(text);
}

/** The names a file imports from node:child_process (an injected `spawn` parameter is not one of them). */
function childProcessNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const m of text.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*["']node:child_process["']/g,
  ))
    for (const part of (m[1] ?? "").split(",")) {
      const name = part
        .replace(/\btype\b/, "")
        .trim()
        .split(/\s+as\s+/)
        .pop();
      if (name) names.add(name.trim());
    }
  return names;
}

/** Calls that may show a window, each with why. */
const SHOWN_ON_PURPOSE: Record<string, string> = {
  // The owner asked to open the file in his editor: that program's window is the point.
  "src/editor-choice.ts": "the owner opens his editor",
};

describe("no visible windows (task P10.SS1.SH1.T171)", () => {
  test("every child process fleetctl starts passes windowsHide", () => {
    const missing: string[] = [];
    for (const f of readdirSync(join(ROOT, "src"), {
      recursive: true,
    }) as string[]) {
      if (!f.endsWith(".ts")) continue;
      const rel = `src/${f.replace(/\\/g, "/")}`;
      const text = readFileSync(join(ROOT, rel), "utf8");
      if (!importsChildProcess(text)) continue;
      const imported = childProcessNames(text);
      for (const c of childCalls(text)) {
        if (!imported.has(c.call.slice(0, c.call.indexOf("(")))) continue;
        if (c.call.includes("windowsHide")) continue;
        if (SHOWN_ON_PURPOSE[rel] !== undefined) continue;
        missing.push(
          `${rel}:${c.line}: ${c.call.slice(0, 80).replace(/\s+/g, " ")}`,
        );
      }
    }
    expect(missing).toEqual([]);
  });

  test("dev proofs and tests start herdr-app's window only through dev/proof-window.ts", () => {
    const offenders: string[] = [];
    const files = [
      ...(readdirSync(join(ROOT, "dev")) as string[]).map((f) => `dev/${f}`),
      ...(readdirSync(join(ROOT, "test")) as string[]).map((f) => `test/${f}`),
    ].filter(
      (f) =>
        f.endsWith(".ts") &&
        f !== "dev/proof-window.ts" &&
        f !== "test/no-visible-windows.test.ts",
    );
    for (const rel of files) {
      const text = readFileSync(join(ROOT, rel), "utf8");
      // The window starts when herdr-app runs with no arguments (its own help: "With no arguments it opens the
      // window"): `spawn(app, [] ...)`, `spawn(program, opts.args ?? [] ...)`, or `open -a <bundle>`.
      for (const c of childCalls(text)) {
        const noArgs =
          /^spawn(Sync)?\(\s*(app|program|opts\.program|herdrApp)\s*,\s*(\[\s*\]|opts\.args\s*\?\?\s*\[\s*\])/.test(
            c.call,
          );
        const openApp =
          /^spawn(Sync)?\(\s*["']open["']/.test(c.call) &&
          /["']-a["']/.test(c.call);
        if (noArgs || openApp)
          offenders.push(
            `${rel}:${c.line}: ${c.call.slice(0, 70).replace(/\s+/g, " ")}`,
          );
      }
    }
    expect(offenders).toEqual([]);
  });

  test("the agent launchers add the Herdr window's labels only when asked", async () => {
    const { commanderLabels } = await import("../src/dispatch.ts");
    const { captainLabels } = await import("../src/captain.ts");
    const { admiralLabels } = await import("../src/admiral.ts");
    const hidden = [
      commanderLabels({
        task: "T1",
        ship: null,
        spacedock: "d",
        kind: "build",
        space: "d",
        tab: "d:T1",
      }),
      captainLabels({ ship: "S1", spacedock: "d" }),
      admiralLabels({ planet: "P1", spacedock: "d" }),
    ];
    for (const labels of hidden) {
      expect(labels["herdr.space"]).toBeUndefined();
      expect(labels["herdr.tab"]).toBeUndefined();
      expect(labels["fleet.space"]).toBe("d");
    }
    expect(
      commanderLabels({
        task: "T1",
        ship: null,
        spacedock: "d",
        kind: "build",
        space: "d",
        tab: "d:T1",
        show: true,
      })["herdr.space"],
    ).toBe("d");
  });

  test("the fleet setting agents_in_window turns the window back on; the default is headless", async () => {
    const { agentsInWindow } = await import("../src/agent-window.ts");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const home = mkdtempSync(join(tmpdir(), "fc-t171-"));
    expect(agentsInWindow({ fleetHome: home })).toBe(false);
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({ fleet_name: "f", agents_in_window: "on" }),
    );
    expect(agentsInWindow({ fleetHome: home })).toBe(true);
    expect(agentsInWindow({ fleetHome: home, show: false })).toBe(false);
    writeFileSync(
      join(home, "settings.json"),
      JSON.stringify({ fleet_name: "f", agents_in_window: "off" }),
    );
    expect(agentsInWindow({ fleetHome: home, show: true })).toBe(true);
    expect(agentsInWindow({ fleetHome: home })).toBe(false);
  });
});
