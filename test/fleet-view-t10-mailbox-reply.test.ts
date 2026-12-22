// Task P8.SS1.SH1.T10, seen in the owner's window: replying to a pending fleetctl approval request in the Mailbox
// (Reply, then the Send icon) moved it to Done although fleetctl still had it pending and the agent still waited
// for Approve or Reject. A reply now leaves an approval request open; a question is still marked answered.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { joinPath, type Platform } from "../src/paths.ts";

const p = { platform: process.platform as Platform };
const src = readFileSync(
  joinPath(p, import.meta.dir, "..", "mods", "fleet-view", "mailbox.js"),
  "utf8",
);
const sayFn = src.slice(
  // Task P10.SS1.SH1.T234 added the owner input it carries: `function say(cx, it, text, input = null)`.
  src.indexOf("function say(cx, it, text"),
  src.indexOf("// Approval requests: hp approve|reject"),
);

describe("Mailbox reply to an approval request (T10)", () => {
  it("keeps the request open and says it still waits", () => {
    expect(sayFn).toContain('if (it.kind === "approval") { S.replyId = null;');
    expect(sayFn).toContain("The request still waits for Approve or Reject.");
    // The approval branch returns before the row is marked done.
    expect(
      sayFn.indexOf('if (it.kind === "approval") { S.replyId'),
    ).toBeLessThan(sayFn.lastIndexOf("setDone(cx, it, true);"));
  });
  it("a question is still marked answered by a reply", () => {
    expect(sayFn).toContain("setDone(cx, it, true);");
  });
});
