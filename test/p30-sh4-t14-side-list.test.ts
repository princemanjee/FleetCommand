// Task P30.SS2.SH4.T14: the side list reaches its full width and closes fully, ten times over, also when the waiting
// steps of its slide are dropped (a change of look) and only the header's next draw is left to end it.
import { afterAll, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resetSharedStore, runCalls, sharedStore } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const bar: Mod = await import(
  pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", "toolbar.js"))
    .href
);

const width = () =>
  runCalls
    .flatMap((c) => {
      const a = c.args as { id?: string; px?: number } | undefined;
      return c.name === "layout.resize" && a?.id === bar.LEFT.id ? [a?.px] : [];
    })
    .at(-1);

const reset = () => {
  bar.endSlide(bar.LEFT.id);
  resetSharedStore();
  runCalls.length = 0;
};

describe("the side list, opened and closed ten times", () => {
  afterAll(reset);

  for (const lost of [false, true])
    it(
      lost
        ? "ends at its width though each slide loses its later steps"
        : "ends at its width each time",
      () => {
        reset();
        let waiting: { at: number; fn: () => void }[] = [];
        let now = 0;
        const cx = {
          notify: () => {},
          timer: {
            after: (ms: number, fn: () => void) => {
              waiting.push({ at: now + ms, fn });
            },
          },
        };
        const run = (ms: number) => {
          const end = now + ms;
          for (;;) {
            waiting.sort((a, b) => a.at - b.at);
            const next = waiting[0];
            if (!next || next.at > end) break;
            waiting.shift();
            now = next.at;
            next.fn();
          }
          now = end;
        };
        const header = Object.create(bar.Header.prototype);
        sharedStore.set(bar.LEFT.key, false);
        const ends: unknown[] = [];
        for (let i = 0; i < 20; i++) {
          bar.userToggleLeft(cx);
          if (lost) {
            run(40);
            waiting = [];
            header.fit(cx, 40);
          }
          run(1000);
          ends.push([width(), bar.isCollapsed(bar.LEFT)]);
        }
        expect(ends).toEqual(
          Array.from({ length: 20 }, (_, i) =>
            i % 2 === 0 ? [bar.LEFT.rail, true] : [bar.LEFT.open, false],
          ),
        );
      },
    );
});
