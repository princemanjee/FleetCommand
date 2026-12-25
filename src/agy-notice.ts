// The chat line for a machine where Antigravity workers cannot use the owner's sign-in (tasks P10.SS1.SH1.T185,
// P10.SS1.SH1.T229): one line to the owner naming the machine and what his store answered, once per machine per day.
// It is posted only on the store's own evidence (src/agy-store.ts: no entry, or an entry no worker can reach), never
// on the worker file and never when the store could not be read. The probes that never open a sign-in are in
// src/agy-guard.ts.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { refuseRealWrite } from "./test-guard.ts";

// The chat modules are loaded when a line is posted, not at import: a static import here made a cycle
// (director -> services-cli -> ... -> supervisor -> mailbox) that broke start-up.

/** What the store answered, as the Director's login check records it. */
export type NoticeState = "signed-out" | "unreachable";

/** True for a login-check state that warrants the line; anything else (signed in, unknown, an older build's file check) does not. */
export function warrantsNotice(
  state: string | undefined,
): state is NoticeState {
  return state === "signed-out" || state === "unreachable";
}

/** The one line the owner reads. */
export function signedOutLine(
  machine: string,
  state: NoticeState,
  detail: string,
): string {
  return state === "signed-out"
    ? `Antigravity has no sign-in on ${machine} (${detail}); Director places no AGY work there until there is one. ` +
        `On ${machine}, run agy in a terminal and sign in; FleetCommand never signs in for you.`
    : `Antigravity workers on ${machine} cannot reach your sign-in (${detail}); Director places no AGY work there until they can.`;
}

/** Posts one line to the owner in the FleetCommand spacedock's chat (as `postToOwner` does for services). */
export async function postOwnerLine(
  fleetHome: string,
  line: string,
): Promise<void> {
  const { listSpacedocks } = await import("./fleet-home.ts");
  const { say } = await import("./mailbox.ts");
  const { OWNER_CHAT_NAME } = await import("./services-cli.ts");
  const sd = listSpacedocks({ fleetHome }).find(
    (s) => s.name === "FleetCommand" && s.exists,
  );
  if (sd === undefined)
    throw new Error("no spacedock named FleetCommand on this machine");
  await say(sd.path, "director", OWNER_CHAT_NAME, line);
}

interface NoticeBook {
  /** machine -> the day (YYYY-MM-DD, UTC) of its last notice. */
  machines: Record<string, string>;
}

export function noticeBookPath(fleetHome: string): string {
  return join(fleetHome, "director", "agy-signout-notices.json");
}

function readNotices(fleetHome: string): NoticeBook {
  try {
    const raw = JSON.parse(readFileSync(noticeBookPath(fleetHome), "utf8"));
    if (raw && typeof raw.machines === "object" && raw.machines !== null)
      return { machines: raw.machines };
  } catch {
    // none yet
  }
  return { machines: {} };
}

/**
 * Posts the chat line for `machine` unless one went out for it today (UTC). Returns true when a line was
 * posted. A failed post is not recorded, so it is tried again at the next check.
 */
export async function noticeAgySignedOut(
  fleetHome: string,
  machine: string,
  found: { state: NoticeState; detail: string },
  now: Date,
  post: (line: string) => Promise<void>,
): Promise<boolean> {
  const day = now.toISOString().slice(0, 10);
  const book = readNotices(fleetHome);
  if (book.machines[machine] === day) return false;
  await post(signedOutLine(machine, found.state, found.detail));
  book.machines[machine] = day;
  const file = noticeBookPath(fleetHome);
  mkdirSync(dirname(file), { recursive: true });
  refuseRealWrite(file, "the real fleet home");
  writeFileSync(file, `${JSON.stringify(book, null, 2)}\n`);
  return true;
}
