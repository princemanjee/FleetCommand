// A project's records, watched (task P10.SS1.SH1.T225): the feeds are told the moment a ledger or a plan is written, so a
// change does not wait for their timed pass.
//
// The folder is watched, not the files: a plan is written beside the old one and renamed over it, and a watch on a file
// stays with the one that was replaced. A folder that cannot be watched (not made yet, a share that sends no events) is
// tried again at the next `follow`; until then the timed pass finds its changes.
import { type FSWatcher, statSync, watch } from "node:fs";
import { basename, dirname } from "node:path";
import { ledgerPath } from "./ledger.ts";
import { planPath } from "./plan-store.ts";

export interface RecordWatch {
  /** Watch exactly these projects from now on. Cheap when nothing changed. */
  follow(spacedocks: readonly { path: string }[]): void;
  close(): void;
}

export function watchRecords(onChange: () => void): RecordWatch {
  const held = new Map<string, { ino: number; watcher: FSWatcher }>();
  const drop = (dir: string) => {
    const h = held.get(dir);
    held.delete(dir);
    try {
      h?.watcher.close();
    } catch {
      // already closed
    }
  };
  return {
    follow(spacedocks) {
      const want = new Map<string, Set<string>>();
      for (const s of spacedocks) {
        const ledger = ledgerPath(s.path);
        want.set(
          dirname(ledger),
          new Set([basename(ledger), basename(planPath(s.path))]),
        );
      }
      for (const dir of [...held.keys()]) if (!want.has(dir)) drop(dir);
      for (const [dir, files] of want) {
        let ino: number;
        try {
          ino = statSync(dir).ino;
        } catch {
          drop(dir);
          continue;
        }
        const h = held.get(dir);
        if (h?.ino === ino) continue;
        drop(dir); // the folder was made again: the old watch sees nothing of it
        try {
          const watcher = watch(dir, (_event, name) => {
            // Some systems do not say which file it was.
            if (name === null || files.has(String(name))) onChange();
          });
          watcher.on("error", () => drop(dir));
          held.set(dir, { ino, watcher });
          // What was written before the watch began.
          onChange();
        } catch {
          // tried again at the next follow
        }
      }
    },
    close() {
      for (const dir of [...held.keys()]) drop(dir);
    },
  };
}
