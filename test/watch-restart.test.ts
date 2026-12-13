// P8.SS1.SH1.T25: `fleetctl watch restart` and the stale-build check, through a fake client and a
// real throwaway child process standing in for the watcher. bun test test/watch-restart.test.ts
import { afterAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  restartWatcherTerminal,
  shellWatchLine,
  watcherIsStale,
  watcherTerminalName,
} from "../src/watch-cli.ts";
import {
  acquireWatcher,
  runningWatcher,
  watcherPaths,
} from "../src/watcher.ts";
import { getVersion } from "../src/version.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-wrestart-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function lock(home: string, pid: number, build?: string): void {
  const p = watcherPaths(home);
  mkdirSync(p.dir, { recursive: true });
  writeFileSync(
    p.pid,
    JSON.stringify({
      pid,
      token: "t",
      started: new Date().toISOString(),
      ...(build ? { build } : {}),
    }),
  );
}

describe("the watcher lock records its build", () => {
  test("acquire writes this build; a differing or missing build is stale", async () => {
    const home = join(base, "a");
    await acquireWatcher(watcherPaths(home));
    expect(runningWatcher(watcherPaths(home))?.build).toBe(getVersion());
    expect(watcherIsStale(home)).toBeUndefined();
    expect(watcherIsStale(home, "9.9.9 (other)")?.pid).toBe(process.pid);
    const old = join(base, "b");
    lock(old, process.pid); // a lock an older build wrote has no build
    expect(watcherIsStale(old)?.pid).toBe(process.pid);
    expect(watcherIsStale(join(base, "none"))).toBeUndefined();
  });
});

describe("shellWatchLine", () => {
  test("quotes for PowerShell and for sh", () => {
    expect(shellWatchLine(["C:\a b\f.exe", "watch"], "win32")).toBe(
      "& 'C:\a b\f.exe' 'watch'",
    );
    expect(shellWatchLine(["/a b/f", "it's"], "darwin")).toBe(
      "'/a b/f' 'it'\\''s'",
    );
  });
});

describe("restartWatcherTerminal", () => {
  function fake(terminals: Record<string, unknown>[], onRun?: () => void) {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    return {
      calls,
      call: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        if (method === "terminal.list") return { terminals };
        if (method === "terminal.run") onRun?.();
        return {};
      },
    };
  }

  test("stops the watcher, then types the start line into the kept shell: same terminal, no new one", async () => {
    const home = join(base, "c");
    const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], {
      stdio: "ignore",
    });
    lock(home, child.pid as number, "old");
    const c = fake(
      [{ address: "t6j", state: "live", foreground: { argv: ["pwsh.exe"] } }],
      () => {},
    );
    // The "new watcher" appears once the line is typed.
    const origCall = c.call;
    c.call = async (m, p) => {
      const r = await origCall(m, p);
      if (m === "terminal.send") await acquireWatcher(watcherPaths(home));
      return r;
    };
    const r = await restartWatcherTerminal(c as never, home, {
      argv: ["fleetctl", "watch"],
      waitMs: 5000,
    });
    expect(r).toMatchObject({ ok: true, how: "in-place", previous: child.pid });
    expect(r.ok && r.pid).not.toBe(child.pid);
    expect(c.calls.some((x) => x.method === "terminal.run")).toBe(false);
    const send = c.calls.find((x) => x.method === "terminal.send");
    expect(send?.params.terminal).toBe("t6j");
    expect(String(send?.params.text)).toContain("watch");
    expect(c.calls.some((x) => /focus|close|kill/.test(x.method))).toBe(false);
    child.kill();
  });

  test("a finished watcher terminal is removed and started again under the same name", async () => {
    const home = join(base, "d");
    const c = fake(
      [{ address: "t1", state: "finished" }],
      () => void acquireWatcher(watcherPaths(home)),
    );
    const r = await restartWatcherTerminal(c as never, home, {
      argv: ["fleetctl", "watch"],
      waitMs: 5000,
    });
    expect(r).toMatchObject({ ok: true, how: "new-run" });
    expect(c.calls.map((x) => x.method)).toEqual([
      "terminal.list",
      "terminal.rm",
      "terminal.run",
    ]);
    expect(c.calls[2]?.params.name).toBe(watcherTerminalName());
  });

  test("another machine's fleet-watcher terminal is never reused: a new one runs here", async () => {
    const home = join(base, "f");
    const c = fake(
      [
        {
          address: "prince-desktop/t6s",
          state: "live",
          foreground: { argv: ["pwsh.exe"] },
        },
      ],
      () => void acquireWatcher(watcherPaths(home)),
    );
    const r = await restartWatcherTerminal(c as never, home, {
      argv: ["fleetctl", "watch"],
      waitMs: 5000,
    });
    expect(r).toMatchObject({ ok: true, how: "new-run" });
    expect(c.calls.some((x) => x.method === "terminal.send")).toBe(false);
    expect(c.calls.some((x) => x.method === "terminal.rm")).toBe(false);
  });

  test("reports when no watcher takes the lock", async () => {
    const home = join(base, "e");
    const c = fake([]);
    const r = await restartWatcherTerminal(c as never, home, {
      argv: ["x"],
      waitMs: 300,
    });
    expect(r.ok).toBe(false);
  });
});
