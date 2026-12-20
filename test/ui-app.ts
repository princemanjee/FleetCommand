// Task P8.SS1.SH1.T72: UI test lifecycle helper for real herdr-app windows.
// Ensures:
// 1. Tests that launch real herdr-app only run when FLEET_UI_TESTS=1 is set.
// 2. Any test that launches herdr-app closes every window it opened, even on failure or timeout.
import { afterAll, afterEach } from "bun:test";
import { type ChildProcess, spawnSync } from "node:child_process";
import { openProofWindow, type ProofWindow } from "../dev/proof-window.ts";
import { processAlive, processEnd } from "../src/proc.ts";

export interface ManagedApp {
  app: Pick<ChildProcess, "pid">;
  program: string;
  env?: Record<string, string | undefined>;
  /** The hidden window it was opened as (task P10.SS1.SH1.T171). */
  win?: ProofWindow;
}

const activeApps = new Set<ManagedApp>();

/** Whether real UI tests driving the real herdr-app are enabled. */
export function isUiTest(): boolean {
  return process.env.FLEET_UI_TESTS === "1";
}

/**
 * Close a single herdr-app instance completely.
 * Sends window.close, app.quit, and uses processEnd (taskkill /F on Windows, SIGKILL on POSIX)
 * if still alive.
 */
export function closeHerdrApp(managed: ManagedApp): void {
  activeApps.delete(managed);
  const { app, program, env } = managed;
  try {
    managed.win?.close();
  } catch {}
  try {
    spawnSync(program, ["do", "window.close"], {
      env,
      windowsHide: true,
      timeout: 5_000,
    });
  } catch {}
  try {
    spawnSync(program, ["do", "app.quit"], {
      env,
      windowsHide: true,
      timeout: 5_000,
    });
  } catch {}
  if (app.pid !== undefined) {
    try {
      if (processAlive(app.pid)) {
        processEnd(app.pid);
      }
    } catch {}
  }
}

/**
 * Open herdr-app's window hidden (dev/proof-window.ts: a hidden desktop on Windows, a hidden instance off every
 * screen on the Mac; task P10.SS1.SH1.T171) and track it for guaranteed cleanup on success, failure, or timeout.
 */
export function spawnHerdrApp(opts: {
  program: string;
  env?: Record<string, string | undefined>;
}): { app: Pick<ChildProcess, "pid">; quit: () => void } {
  const env = opts.env ?? { ...process.env };
  const win = openProofWindow({
    app: opts.program,
    env,
    name: `fc-ui-test-${process.pid}-${activeApps.size}`,
    ...(env.HERDR_APP_HOME === undefined
      ? {}
      : { appHome: env.HERDR_APP_HOME }),
  });
  const app = { pid: win.pid };
  const managed: ManagedApp = {
    app,
    program: opts.program,
    env: opts.env,
    win,
  };
  activeApps.add(managed);
  const quit = () => {
    closeHerdrApp(managed);
  };
  return { app, quit };
}

/** Close all currently tracked herdr-app instances. */
export function closeAllHerdrApps(): void {
  for (const managed of [...activeApps]) {
    closeHerdrApp(managed);
  }
}

// Automatically close any leftover windows after each test (including after timeouts/failures)
afterEach(() => {
  closeAllHerdrApps();
});

afterAll(() => {
  closeAllHerdrApps();
});

if (typeof process !== "undefined") {
  process.on("exit", () => {
    closeAllHerdrApps();
  });
  process.on("SIGINT", () => {
    closeAllHerdrApps();
  });
}
