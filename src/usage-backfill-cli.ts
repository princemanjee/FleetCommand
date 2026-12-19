// `fleetctl usage backfill` (task P20.SS2.SH1.T1): carry every past `ship.session` over into
// `usage.tokens` records, read once from the session's transcript and marked `source: "backfill"`.
// A session that already has records is skipped, so a second run writes nothing.
import { listSpacedocks } from "./fleet-home.ts";
import { findRepoRoot } from "./plan-store.ts";
import { type TokenPassResult, writeTokenRecords } from "./token-ledger.ts";

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  home: string;
}

export async function runUsageBackfill(
  args: string[],
  io: Io,
): Promise<number> {
  let repo: string | undefined;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") json = true;
    else if (a === "--repo") {
      repo = args[++i];
      if (repo === undefined) throw new Error("--repo needs a value");
    } else throw new Error(`unexpected argument ${a}`);
  }
  const roots =
    repo !== undefined
      ? [{ name: repo, path: findRepoRoot(repo, { home: io.home }) }]
      : listSpacedocks({ home: io.home })
          .filter((s) => s.exists)
          .map((s) => ({ name: s.name, path: s.path }));
  const per: ({ spacedock: string } & TokenPassResult)[] = [];
  for (const r of roots) {
    try {
      per.push({
        spacedock: r.name,
        ...(await writeTokenRecords(r.path, {
          home: io.home,
          mode: "backfill",
          ledger: { home: io.home },
        })),
      });
    } catch (e) {
      // A spacedock with no ledger yet (not commissioned) has nothing to carry over.
      io.err(`${r.name}: skipped: ${(e as Error).message}`);
    }
  }
  if (json) {
    io.out(JSON.stringify({ spacedocks: per }, null, 2));
    return 0;
  }
  let written = 0;
  let differ = 0;
  for (const p of per) {
    written += p.written;
    io.out(
      `${p.spacedock}: ${p.sessions} session(s), ${p.written} record(s) written, ${p.skipped} already had records, ${p.missing} transcript(s) not on this machine`,
    );
    for (const c of p.comparisons)
      if (c.difference !== null && c.difference !== 0) {
        differ++;
        io.out(
          `  ${c.task}: transcript reader ${c.before}, new count ${c.after} (difference ${c.difference})`,
        );
      }
  }
  io.out(
    `total: ${written} record(s) written${differ > 0 ? `; ${differ} Task(s) differ from the transcript reader (listed above)` : "; every backfilled Task matches the transcript reader"}`,
  );
  return 0;
}
