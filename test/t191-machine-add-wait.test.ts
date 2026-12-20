// Task P10.SS1.SH1.T191: on the ROG every other machine stayed "not added here yet". The roster sync
// asked herdr-core for machine.add on a session whose reply limit was 5 s (the watcher) or 10 s (the
// commands), so an add whose ssh took longer (Windows, over Tailscale) was recorded as failed although
// the 60 s limit (ADD_TIMEOUT_MS) was meant. machine.add now waits that long for its reply.
import { describe, expect, test } from "bun:test";
import { createHcClient } from "../src/herdr/client.ts";
import {
  MACHINE_ADD_SECONDS,
  REPLY_MARGIN_MS,
  replyWaitMs,
} from "../src/herdr/transport.ts";
import { ADD_TIMEOUT_MS } from "../src/fleet-roster.ts";
import { findHc, startPrivateCore } from "./private-core.ts";

describe("T191: how long machine.add may take", () => {
  test("a session's short limit does not cut an add short", () => {
    for (const session of [5000, 10_000])
      expect(
        replyWaitMs("machine.add", { name: "x", target: "u@h" }, session),
      ).toBe(MACHINE_ADD_SECONDS * 1000 + REPLY_MARGIN_MS);
    // Other requests keep the session's limit.
    expect(replyWaitMs("machine.list", {}, 5000)).toBe(5000);
  });

  test("the reply limit is longer than the roster's own limit, so its message is the one shown", () => {
    expect(MACHINE_ADD_SECONDS * 1000).toBeGreaterThanOrEqual(ADD_TIMEOUT_MS);
  });

  const hc = findHc();
  test.skipIf(hc === undefined)(
    "in a private core a 5 s session sees the core's own answer to a slow add, not a timeout",
    async () => {
      const core = startPrivateCore(hc as string);
      try {
        // 10.255.255.1 takes the core's ssh about 10 s to give up on: longer than this session's 3 s.
        const session = await core.connect(3000);
        const client = createHcClient(session);
        await client.hello();
        let message = "";
        try {
          await client.call("machine.add", {
            name: "slow",
            target: "u@10.255.255.1",
          });
        } catch (e) {
          message = e instanceof Error ? e.message : String(e);
        }
        expect(message).not.toContain("timed out after");
        expect(message).toContain("unreachable");
        session.close();
      } finally {
        core.stop();
      }
    },
    60_000,
  );
});
