// Plan task 44, proof run: launch each real harness in a private herdr-core with
// its cheapest model and one trivial message, and watch `agent ls` report it
// working and then idle. A real launch costs model tokens, so this runs only when
// FLEET_PROOF_LAUNCH is set: `1` for every class, or a comma list of class names
// (for example `FLEET_PROOF_LAUNCH=claude-code`). A harness that is not installed
// is skipped, never installed; one that is installed but not signed in fails at
// the launch step (it never becomes idle). Nothing here prints a credential.
// The same command on macOS and Windows:
//   FLEET_PROOF_LAUNCH=1 bun test --timeout 300000 test/ship-proof.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  closeAgent,
  launchAgent,
  listAgents,
  SHIP_CLASSES,
} from "../src/adapters.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { fsIsFile, type Platform, resolveProgram } from "../src/paths.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

const platform = process.platform as Platform;
const want = process.env.FLEET_PROOF_LAUNCH ?? "";
const hc = findHc();

function selected(name: string): boolean {
  if (want === "") return false;
  return want === "1" || want.split(",").includes(name);
}

function installed(program: string): boolean {
  return (
    resolveProgram(program, {
      platform,
      pathEnv: process.env.PATH ?? "",
      isFile: fsIsFile(platform),
    }) !== undefined
  );
}

describe.skipIf(want === "" || hc === undefined)(
  "real harnesses (opt-in: FLEET_PROOF_LAUNCH)",
  () => {
    let core: PrivateCore;
    let session: HcSession | undefined;
    // The repository itself: a folder the harness has been told to trust, or
    // (on a fresh clone) one whose trust prompt the adapter answers.
    const cwd = join(import.meta.dir, "..");
    beforeAll(() => {
      core = startPrivateCore(hc as string);
    });
    afterAll(() => {
      session?.close();
      core?.stop();
    });

    for (const cls of SHIP_CLASSES) {
      const run = selected(cls.name) && installed(cls.program);
      test.skipIf(!run)(
        `${cls.name}: working, then idle, as agent ls reports it`,
        async () => {
          session ??= await core.connect(60_000);
          const client = createHcClient(session);
          const r = await launchAgent(client, cls, {
            cwd,
            name: "proof44",
            model: cls.cheapModel,
            message: "reply with the single word ready",
            readyTimeoutMs: 120_000,
          });
          const seen: string[] = [];
          const deadline = Date.now() + 180_000;
          try {
            for (;;) {
              const row = (await listAgents(client)).find(
                (x) => x.address === r.address,
              );
              const state = row?.state ?? "gone";
              if (seen.at(-1) !== state) seen.push(state);
              // working must come first; idle again after it is the end of the turn
              if (seen.includes("working") && state === "idle") break;
              if (state === "exited" || state === "error" || state === "gone")
                break;
              if (Date.now() > deadline) break;
              await new Promise((x) => setTimeout(x, 500));
            }
          } finally {
            await closeAgent(client, r.address);
          }
          console.log(`proof ${cls.name} ${platform}: ${seen.join(" -> ")}`);
          expect(seen).toContain("working");
          expect(seen.at(-1)).toBe("idle");
          expect(await listAgents(client, { all: true })).toEqual([]);
        },
        300_000,
      );
    }
  },
);
