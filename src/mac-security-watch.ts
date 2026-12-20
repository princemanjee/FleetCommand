// The Mac's security services (task P10.SS1.SH1.T117). On 16-17 Dec a stuck macOS security
// dialog left every `security` call hanging, which froze builds, worker starts and tests for
// hours with nobody told. Every few minutes the watcher asks `security` a question that touches
// no secret (`list-keychains`); when it does not answer within SECURITY_TIMEOUT_MS twice running,
// one wake goes to the First Mate, which tells the owner chat what is blocking and what to do.
// A stuck service is woken for once an hour, not every probe. It never kills or restarts
// anything. Off a Mac it does nothing.
import { execFile } from "node:child_process";
import { SECURITY_TIMEOUT_MS, stalledMessage } from "./mac-secrets.ts";
import { enqueueWake, type WakeQueuePaths } from "./wake-queue.ts";

export const SECURITY_WAKE_WINDOW_MS = 3_600_000;
/** Probes in a row that must time out before the owner is told, so one slow moment is not a wake. */
export const STALLS_BEFORE_WAKE = 2;

/** Resolves true when `security` answered in time (whatever it said), false when it did not. */
export type SecurityProbe = () => Promise<boolean>;

export const realSecurityProbe: SecurityProbe = () =>
  new Promise((resolve) => {
    execFile(
      "security",
      ["list-keychains"],
      {
        timeout: SECURITY_TIMEOUT_MS,
        killSignal: "SIGKILL",
        windowsHide: true,
      },
      (err) => {
        const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null;
        // A missing program or a non-zero exit still means the service answered.
        resolve(!(e !== null && e.killed === true));
      },
    );
  });

export interface MacSecurityState {
  stalled: number;
}

export interface MacSecurityTickOptions {
  wakes: WakeQueuePaths;
  state: MacSecurityState;
  now?: number;
  probe?: SecurityProbe;
  log?: (line: string) => void;
}

/** One probe. Returns true when it queued a wake. */
export async function macSecurityTick(
  o: MacSecurityTickOptions,
): Promise<boolean> {
  const answered = await (o.probe ?? realSecurityProbe)();
  if (answered) {
    o.state.stalled = 0;
    return false;
  }
  o.state.stalled += 1;
  if (o.state.stalled < STALLS_BEFORE_WAKE) return false;
  const now = o.now ?? Date.now();
  const line = `The Mac's security services have stopped answering: ${stalledMessage("security list-keychains")} Until then fleetctl secret get and set fail fast, and anything that signs or reads the keychain will hang. Nothing was closed or restarted.`;
  const queued = enqueueWake(o.wakes, {
    id: `mac-security-${Math.floor(now / SECURITY_WAKE_WINDOW_MS)}`,
    ts: new Date(now).toISOString(),
    spacedock: "fleet",
    state: "blocked",
    line,
    reason: "mac-security-stalled",
  });
  if (queued) o.log?.(`mac security: ${line}`);
  return queued;
}
