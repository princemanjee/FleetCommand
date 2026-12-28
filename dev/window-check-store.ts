// How the watcher's own feed code writes into the in-memory live store of a window check (test/fake-live-store.ts).
import type { FeedStore } from "../src/livestore-feed.ts";
import type { FakeStore } from "../test/fake-live-store.ts";

/** The watcher's feed writes here as it writes to the real store. */
export function feedStoreOver(store: FakeStore): FeedStore {
  return {
    get: async (bucket, key) => {
      const m = store
        .stream(bucket)
        .msgs.find((x) => x.subject === `$KV.${bucket}.${key}`);
      if (!m || m.del) return null;
      try {
        return JSON.parse(m.data);
      } catch {
        return null;
      }
    },
    values: async (bucket, machine) => {
      const out = new Map<string, Record<string, unknown>>();
      const lead = `$KV.${bucket}.`;
      for (const m of store.stream(bucket).msgs) {
        const key = m.subject.slice(lead.length);
        if (m.del || !key.startsWith(`${machine}.`)) continue;
        try {
          out.set(key, JSON.parse(m.data));
        } catch {}
      }
      return out;
    },
    put: async (bucket, key, value) => store.put(bucket, key, value),
    delete: async (bucket, key) => store.del(bucket, key),
    append: async (key, line) => store.log(key, line),
    confirm: async () => {},
    close: () => {},
  };
}
