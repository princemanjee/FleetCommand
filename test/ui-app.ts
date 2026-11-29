// Task P8.SS1.SH1.T72: UI test lifecycle helper for real herdr-app windows.
// Ensures:
// 1. Tests that launch real herdr-app only run when FLEET_UI_TESTS=1 is set.
// 2. Any test that launches herdr-app closes every window it opened, even on failure or timeout.
import { afterAll, afterEach } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { processAlive, processEnd } from "../src/proc.ts";

export interface ManagedApp {
  app: ChildProcess;
  program: string;
  env?: Record<string, string | undefined>;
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
 * Spawn herdr-app and track it for guaranteed cleanup on success, failure, or timeout.
 */
export function spawnHerdrApp(opts: {
  program: string;
  args?: string[];
  env?: Record<string, string | undefined>;
}): { app: ChildProcess; quit: () => void } {
  const app = spawn(opts.program, opts.args ?? [], {
    env: opts.env,
    stdio: "ignore",
    detached: true,
  });
  app.unref();
  const managed: ManagedApp = {
    app,
    program: opts.program,
    env: opts.env,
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
