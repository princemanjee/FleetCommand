// Task P33.SS1.SH2.T3: its try-it steps 2 to 4 and the menu's window proof as tests, so a proof can hold them (`fleetctl proof run`
// runs tests only). Each runs one trial with stand-in agents on a private core and a throwaway fleet, prints what it said, and
// fails when the trial does. One hidden window at a time.
//   bun test ./dev/p33-proof-trials.ts -t "step 2"
// Its name does not end in .test.ts: the whole check must not open windows. On a machine that is no Mac the windows are skipped.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIMIT = 150_000;
const mac = process.platform === "darwin";

async function trial(script: string, ...args: string[]) {
  const p = Bun.spawn([process.execPath, resolve("dev", script), ...args], {
    stdout: "pipe",
    stderr: "inherit",
    // A window guesses the fleet home from HOME until fleetctl has named it: never the real one.
    env: { ...process.env, HOME: mkdtempSync(join(tmpdir(), "fc-p33-user-")) },
    timeout: LIMIT - 5_000,
  });
  const said = await new Response(p.stdout).text();
  console.log(said);
  return { code: await p.exited, said };
}
const pictures = () => mkdtempSync(join(tmpdir(), "fc-p33-shots-"));

test.skipIf(!mac)(
  "step 2: the agent keeps one piece, the others start on a copy of its conversation",
  async () => {
    const r = await trial("p33-split-at-work.ts", "room");
    expect(r.code).toBe(0);
    expect(r.said).toContain("RESULT PASS");
  },
  LIMIT,
);

test.skipIf(!mac)(
  "step 3: at the agent limit the split is saved and each piece says what it waits for",
  async () => {
    const r = await trial("p33-split-at-work.ts", "limit");
    expect(r.code).toBe(0);
    expect(r.said).toContain("RESULT PASS");
  },
  LIMIT,
);

test.skipIf(!mac)(
  "step 4: the dialog on a ticket with an agent, in a hidden window",
  async () => {
    const r = await trial("p33-split-ticket-window.ts", pictures(), "agent");
    expect(r.code).toBe(0);
    expect(r.said).toContain("no failure");
  },
  LIMIT,
);

for (const half of ["pointer", "keys"])
  test.skipIf(!mac)(
    `menu ${half}: dev/p33-menu-window.ts, the half with the ${half}`,
    async () => {
      const r = await trial("p33-menu-window.ts", pictures(), "--half", half);
      expect(r.code).toBe(0);
      expect(r.said).not.toContain("FAILED");
    },
    LIMIT,
  );
