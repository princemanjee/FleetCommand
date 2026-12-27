// The folder this machine shares with its live store's container (task P27.SS1.SH2.T2). The container says what time it has
// and whether its server is active (`tick`); fleetctl writes until when it may be (`lease`). The other side is
// containers/live-store/guard.sh. All times are the container's own, in hundredths of a second.
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import guardScript from "../containers/live-store/guard.sh" with {
  type: "text",
};
import { storeDir } from "./livestore-users.ts";
import { refuseRealWrite } from "./test-guard.ts";

export interface Tick {
  boot: string;
  /** Hundredths of a second since the container's kernel started. */
  now: number;
  mode: "active" | "standby";
  term: number;
}

export const guardDir = (fleetHome: string): string =>
  join(storeDir(fleetHome), "guard");

function writeWhole(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

/** Make the folder with this release's guard in it, for the container to mount. */
export function keepGuard(fleetHome: string): string {
  const dir = guardDir(fleetHome);
  mkdirSync(dir, { recursive: true });
  // The container's shell takes no Windows line ends.
  writeWhole(join(dir, "guard.sh"), guardScript.replaceAll("\r", ""));
  return dir;
}

/** What the container said last; null when it never ran. */
export function readTick(fleetHome: string): Tick | null {
  try {
    const [boot = "", now, mode, term] = readFileSync(
      join(guardDir(fleetHome), "tick"),
      "utf8",
    )
      .trim()
      .split(" ");
    if (mode !== "active" && mode !== "standby") return null;
    return { boot, now: Number(now), mode, term: Number(term) };
  } catch {
    return null;
  }
}

/** The server may be active until `ms` after the container's time in `asked`, which was read before the voters were. */
export function grantStore(
  fleetHome: string,
  asked: Tick,
  ms: number,
  term: number,
): void {
  const until = asked.now + Math.floor(ms / 10);
  writeWhole(
    join(guardDir(fleetHome), "lease"),
    `1 ${asked.boot} ${until} ${term}\n`,
  );
}

/** The server goes to standby now. */
export function stopStore(fleetHome: string): void {
  rmSync(join(guardDir(fleetHome), "lease"), { force: true });
}
