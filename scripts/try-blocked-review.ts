// Try the Director's review of blocked Tasks (task P10.SS1.SH1.T172) in a throwaway home:
// `bun scripts/try-blocked-review.ts`. One Task blocked on each kind of reason (a decision, a dependency, a login, a
// machine, an owner action), one on free words and one with no reason; each reason is resolved in turn and the next
// pass must unblock exactly that Task. Nothing outside a temporary folder is touched: no core, no agent, no real
// fleet home.
import { readShipsLog } from "../src/ships-log.ts";
import { passLines } from "../src/director.ts";
import { readPlan } from "../src/plan-store.ts";
import {
  blockedStatus,
  CHECKED_BLOCKS,
  makeBlockedFleet,
  resolveBlock,
} from "./blocked-standin.ts";

const say = (s = "") => console.log(s);
let wrong = 0;
const expectSame = (what: string, got: string[], want: string[]) => {
  const ok =
    JSON.stringify([...got].sort()) === JSON.stringify([...want].sort());
  if (!ok) wrong += 1;
  say(`   ${ok ? "ok" : "WRONG"}: ${what}: ${got.join(", ") || "(none)"}`);
};

const f = await makeBlockedFleet();
try {
  say(`Throwaway home: ${f.base}`);
  say("1. The blocked Tasks and what each records:");
  for (const i of readPlan(f.repo)?.items ?? [])
    if (i.id.startsWith("B-"))
      say(`   ${i.id}: ${i.status}, reason: ${i.blocked_reason ?? "(none)"}`);

  say();
  say("2. First pass, every reason still stands:");
  const first = await f.pass();
  for (const l of passLines(first, false)) say(`   | ${l}`);
  expectSame(
    "unblocked",
    first.unblocked.map((u) => u.task),
    [],
  );
  expectSame(
    "raised to the First Mate",
    first.raised.map((r) => r.task),
    ["B-NONE"],
  );

  let n = 3;
  for (const id of CHECKED_BLOCKS) {
    say();
    const what = await resolveBlock(f, id);
    say(`${n}. Resolve ${id}: ${what}. Next pass:`);
    const r = await f.pass();
    for (const u of r.unblocked) say(`   unblocked ${u.task}: ${u.why}`);
    expectSame(
      "unblocked",
      r.unblocked.map((u) => u.task),
      [id],
    );
    expectSame(
      "raised again",
      r.raised.map((x) => x.task),
      [],
    );
    n += 1;
  }

  say();
  say(`${n}. What is left blocked:`);
  const left = Object.entries(blockedStatus(f))
    .filter(([, s]) => s === "blocked")
    .map(([id]) => id);
  expectSame("still blocked", left, ["B-NONE", "B-WORDS"]);

  say();
  say(`${n + 1}. The supervisor log (Ship's Log supervisor entries):`);
  for (const e of readShipsLog(f.repo).entries)
    if (e.kind === "supervisor") say(`   ${e.action} ${e.task}: ${e.text}`);
} finally {
  f.cleanup();
}
say();
say(wrong === 0 ? "All as expected." : `${wrong} result(s) were WRONG.`);
process.exit(wrong === 0 ? 0 : 1);
