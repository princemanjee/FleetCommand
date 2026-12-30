// One agent's Activity runs: its reports name it as typed ("cmd-P1.SS2.SH1.T13"), its terminal by its
// lower-case name. They are one run, and that run is live while the terminal works (task P1.SS2.SH1.T13).
import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";

describe("an agent named in two cases is one live run (P1.SS2.SH1.T13)", () => {
  it("joins the steps and finds the live terminal under either name", async () => {
    const m = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "activityview.js"),
      ).href
    );
    const now = Date.now();
    const items = [
      { t: now - 60000, a: "cmd-p1.ss2.sh1.t13", k: "bash", l: "bun test" },
      {
        t: now - 30000,
        a: "cmd-P1.SS2.SH1.T13",
        k: "message",
        l: "driving the window",
      },
    ];
    const live = (n: string) =>
      n === "cmd-p1.ss2.sh1.t13" ? { status: "working" } : null;
    const runs = m.buildRuns(items, { slug: "case-test", tasks: [] }, live);
    expect(runs.length).toBe(1);
    expect(runs[0].steps.length).toBe(2);
    expect(runs[0].outcome[0]).toBe("running");
  });
});

// P31.SS1.SH1.T12: a working agent writes nothing while a long command runs; its run was "ended" after ten minutes.
describe("a working agent's newest run (P31.SS1.SH1.T12)", () => {
  const outcomeOf = async (status: string | null) => {
    const m = await import(
      pathToFileURL(
        join(import.meta.dir, "..", "mods", "fleet-view", "activityview.js"),
      ).href
    );
    const then = Date.now() - 25 * 60 * 1000;
    const items = [{ t: then, a: "quiet", k: "bash", l: "bun test" }];
    const slug = `quiet-${status}`;
    return m.buildRuns(items, { slug, tasks: [] }, () =>
      status ? { status } : null,
    )[0].outcome[0];
  };

  it("is running however long ago its last line was", async () => {
    expect(await outcomeOf("working")).toBe("running");
  });

  it("is ended once the agent no longer works", async () => {
    expect(await outcomeOf("idle")).toBe("ended");
    expect(await outcomeOf(null)).toBe("ended");
  });
});
