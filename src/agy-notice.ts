// The chat line for a machine signed out of Antigravity (task P10.SS1.SH1.T185): one line to the owner naming the
// machine and the exact steps, once per machine per day. Director places no AGY work there while its login check says
// signed out, so the line is the whole of what the owner has to act on. The probes that never open a sign-in are in
// src/agy-guard.ts.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// The chat modules are loaded when a line is posted, not at import: a static import here made a cycle
// (director -> services-cli -> ... -> supervisor -> mailbox) that broke start-up.

/** The one line the owner reads. */
export function signedOutLine(machine: string): string {
  return (
    `Antigravity is signed out on ${machine}; Director places no AGY work there until it is signed in. ` +
    `On ${machine}: open a terminal and run \`fleetctl signin antigravity\`, open the link it prints, ` +
    `then run \`fleetctl signin antigravity --code <code>\` with the code the page shows ` +
    `(\`fleetctl signin antigravity --check\` confirms it).`
  );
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
 * Posts the chat line for a signed-out `machine` unless one went out for it today (UTC). Returns true when a
 * line was posted. A failed post is not recorded, so it is tried again at the next check.
 */
export async function noticeAgySignedOut(
  fleetHome: string,
  machine: string,
  now: Date,
  post: (line: string) => Promise<void>,
): Promise<boolean> {
  const day = now.toISOString().slice(0, 10);
  const book = readNotices(fleetHome);
  if (book.machines[machine] === day) return false;
  await post(signedOutLine(machine));
  book.machines[machine] = day;
  const file = noticeBookPath(fleetHome);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(book, null, 2)}\n`);
  return true;
}
