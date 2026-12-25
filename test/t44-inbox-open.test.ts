// Task P30.SS1.SH1.T44: the watcher asks of every inbox, every 5 s, whether a message in it is still open. It read all
// 6,000 message files on the Mac for that; now an inbox is read again only when its folders change.
import { afterAll, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ackInbox,
  hasOpenMessage,
  inboxPath,
  inboxView,
  readReceipts,
  sendInbox,
} from "../src/inbox.ts";
import { appendEvent } from "../src/ledger.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t44-inbox-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const root = join(base, "repo");
mkdirSync(join(root, ".fleet"), { recursive: true });
const o = { mirrorDir: null, home: base };
const T = "P1.SS1.SH1.T1";
const dir = inboxPath(root, T, o);

/** The answer, which must be the one the full reading gives. */
function open(): boolean {
  const slow = inboxView(root, T, o).some(
    (m) => m.state === "accepted" || m.state === "delivered",
  );
  expect(hasOpenMessage(root, T, readReceipts(root, o), o)).toBe(slow);
  return slow;
}
/** Make the folders' times old, as they are a few seconds after the last change. */
function settle(ago = 60_000) {
  const at = new Date(Date.now() - ago);
  for (const d of [dir, join(dir, "handled")])
    try {
      utimesSync(d, at, at);
    } catch {
      // no handled folder yet
    }
}
const receipt = (kind: string, request: string) =>
  appendEvent(root, { kind: `inbox.${kind}`, data: { task: T, request } }, o);

test("open from sent to completed, through every change", async () => {
  expect(open()).toBe(false); // no inbox at all
  const { request, num } = await sendInbox(root, T, "Go on.", o);
  expect(open()).toBe(true);
  settle();
  expect(open()).toBe(true);
  // Only the ledger changes from here: the folders are as they were.
  await receipt("delivered", request);
  expect(open()).toBe(true);
  await receipt("completed", request);
  expect(open()).toBe(false);
  // A second message into an inbox that was remembered.
  const two = await sendInbox(root, T, "And this.", o);
  expect(open()).toBe(true);
  settle(50_000);
  expect(open()).toBe(true);
  await ackInbox(root, T, num, o);
  expect(open()).toBe(true);
  await ackInbox(root, T, two.num, o); // an ack completes it
  expect(open()).toBe(false);
});

test("a settled inbox is not read again", () => {
  settle(40_000);
  const receipts = readReceipts(root, o);
  expect(hasOpenMessage(root, T, receipts, o)).toBe(false);
  // Its messages made unreadable in place: the folders' times stay, so nothing opens them.
  const handled = join(dir, "handled");
  const files = readdirSync(handled).map((f) => join(handled, f));
  expect(files.length).toBe(2);
  for (const f of files) {
    writeFileSync(f, "no body");
    if (process.platform !== "win32") chmodSync(f, 0o000);
  }
  expect(hasOpenMessage(root, T, receipts, o)).toBe(false);
  for (const f of files) chmodSync(f, 0o600);
  // A change to the folder reads it, and a damaged message is still an error to log.
  settle(30_000);
  expect(() => hasOpenMessage(root, T, receipts, o)).toThrow("malformed");
});
