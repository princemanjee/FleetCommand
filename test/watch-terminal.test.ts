// P8.SS1.SH1.T19: the watcher is started inside its own Herdr terminal (kept open, not detached),
// through a fake client here; no real Herdr terminal is opened. bun test test/watch-terminal.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startWatcherTerminal, watcherTerminalName } from "../src/watch-cli.ts";
import { acquireWatcher, watcherPaths } from "../src/watcher.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-wterm-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

type Call = { method: string; params: Record<string, unknown> };
function fakeClient(opts: { live?: boolean; onRun?: () => void }) {
  const calls: Call[] = [];
  return {
    calls,
    call: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      if (method === "terminal.list")
        return {
          terminals: opts.live
            ? [{ address: "t9", labels: params.labels }]
            : [],
        };
      if (method === "terminal.run") {
        opts.onRun?.();
        return { address: "t10" };
      }
      throw new Error(`unexpected ${method}`);
    },
  };
}

describe("startWatcherTerminal", () => {
  test("opens one kept terminal running `fleetctl watch`, never detached", async () => {
    const home = join(base, "h1");
    const c = fakeClient({
      onRun: () => void acquireWatcher(watcherPaths(home)),
    });
    const r = await startWatcherTerminal(c as never, home, {
      argv: ["fleetctl", "watch"],
      waitMs: 5000,
    });
    expect(r.ok).toBe(true);
    const run = c.calls.find((x) => x.method === "terminal.run");
    expect(run?.params.argv).toEqual(["fleetctl", "watch"]);
    expect(run?.params.keep).toBe(true);
    expect(run?.params.no_parent).toBe(true);
    expect(run?.params.outlive_parent).toBe(true);
    expect(run?.params.name).toBe(watcherTerminalName());
    expect(run?.params.name).toStartWith("fleet-watcher-");
    expect(run?.params.labels).toEqual({ "fleet.role": "watcher" });
  });

  test("a watcher already holding the lock starts nothing", async () => {
    const home = join(base, "h2");
    await acquireWatcher(watcherPaths(home));
    const c = fakeClient({});
    const r = await startWatcherTerminal(c as never, home, {
      argv: ["fleetctl", "watch"],
    });
    expect(r).toMatchObject({ ok: true, started: false });
    expect(c.calls.some((x) => x.method === "terminal.run")).toBe(false);
  });

  test("a live watcher terminal is not duplicated", async () => {
    const home = join(base, "h3");
    const c = fakeClient({ live: true });
    const r = await startWatcherTerminal(c as never, home, {
      argv: ["fleetctl", "watch"],
      waitMs: 300,
    });
    expect(c.calls.some((x) => x.method === "terminal.run")).toBe(false);
    expect(r.ok).toBe(false); // the terminal is there but holds no lock yet: reported, not doubled
  });

  test("P30.SS1.SH1.T38: a kept terminal left with a shell (after `watch stop`) gets the start line, no second terminal", async () => {
    const home = join(base, "h-shell");
    const sent: unknown[] = [];
    const c = {
      call: async (method: string, params: Record<string, unknown>) => {
        if (method === "terminal.list")
          return { terminals: [{ address: "t9", state: "live" }] };
        if (method !== "terminal.send") throw new Error(`unexpected ${method}`);
        sent.push(params.text);
        await acquireWatcher(watcherPaths(home));
        return {};
      },
    };
    const r = await startWatcherTerminal(c as never, home, {
      argv: ["fleetctl", "watch"],
      waitMs: 50,
    });
    expect(r).toMatchObject({ ok: true, started: true });
    expect(sent).toHaveLength(1);
  });

  test("a terminal that never takes the lock is reported", async () => {
    const home = join(base, "h4");
    const c = fakeClient({});
    const r = await startWatcherTerminal(c as never, home, {
      argv: ["fleetctl", "watch"],
      waitMs: 300,
    });
    expect(r.ok).toBe(false);
  });
});

describe("P4.SS1.SH1.T18: a name of its own per machine", () => {
  test("the name is fleet-watcher-<machine>, safe for a terminal name", () => {
    expect(watcherTerminalName("prince-desktop")).toBe(
      "fleet-watcher-prince-desktop",
    );
    expect(watcherTerminalName("Princes-Mac-Studio.local")).toBe(
      "fleet-watcher-princes-mac-studio",
    );
    expect(watcherTerminalName("ROG Laptop_1")).toBe(
      "fleet-watcher-rog-laptop-1",
    );
    expect(watcherTerminalName("")).toBe("fleet-watcher-local");
  });

  test("every name fits Herdr's rule: 1-32 of a-z 0-9 - _ . and distinct for long hosts", () => {
    const hosts = [
      "MacStudios-Mac-Studio.local",
      "DESKTOP-ABCDEFGHIJKLMNOP",
      "a".repeat(200),
      "a".repeat(199) + "b",
      "Ünï côdé host!!",
      "---",
      "ROG-STRIX-G16-2025-LAPTOP-OF-PRINCE",
    ];
    const names = hosts.map((h) => watcherTerminalName(h));
    for (const n of names) {
      expect(n.length).toBeLessThanOrEqual(32);
      expect(n).toMatch(/^[a-z0-9][a-z0-9._-]*$/);
      expect(n).not.toMatch(/-$/);
    }
    expect(names[2]).not.toBe(names[3]);
    expect(watcherTerminalName("MacStudios-Mac-Studio.local")).toMatch(
      /^fleet-watcher-macstudios-m-[0-9a-f]{5}$/,
    );
  });

  test("another machine's watcher terminal (named, or addressed machine/t6) never counts as ours", async () => {
    const home = join(base, "h-other");
    const calls: string[] = [];
    const c = {
      call: async (method: string, params: Record<string, unknown>) => {
        calls.push(method);
        if (method === "terminal.list")
          return {
            terminals: [
              { address: "prince-desktop/t6s", name: "fleet-watcher" },
              { address: "t3", name: "fleet-watcher-someone-else" },
            ],
          };
        if (method === "terminal.run") {
          expect(params.name).toBe(watcherTerminalName());
          void acquireWatcher(watcherPaths(home));
          return { address: "t10" };
        }
        throw new Error(`unexpected ${method}`);
      },
    };
    const r = await startWatcherTerminal(c as never, home, {
      argv: ["fleetctl", "watch"],
      waitMs: 5000,
    });
    expect(r).toMatchObject({ ok: true, started: true });
  });

  test("a local terminal that still has the old name counts as ours (no second one is opened)", async () => {
    const home = join(base, "h-legacy");
    const calls: string[] = [];
    const c = {
      call: async (method: string) => {
        calls.push(method);
        if (method === "terminal.list")
          return { terminals: [{ address: "t4", name: "fleet-watcher" }] };
        throw new Error(`unexpected ${method}`);
      },
    };
    const r = await startWatcherTerminal(c as never, home, {
      argv: ["fleetctl", "watch"],
      waitMs: 300,
    });
    expect(calls).not.toContain("terminal.run");
    expect(r.ok).toBe(false);
  });
});
