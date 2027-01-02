// P30.SS2.SH1.T14: an agent with no model on record reads the same on its chip and in Activity, never "default".
// P32.SS1.SH2.T51: it has no model there at all, as `fleetctl agent ls` names none: no "?".
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./herdr-mod-mock.ts";

const mod = (f: string) => join(import.meta.dir, "..", "mods", "fleet-view", f);
const load = (f: string) => import(pathToFileURL(mod(f)).href);

describe("the model tag of an agent with no model on record", () => {
  it("is empty on an Activity row, as on the chip", async () => {
    const { projectRuns } = await load("projectactivity.js");
    const project = {
      slug: "local:tags",
      name: "tags",
      agents: [{ name: "cmd-t1", class: "claude-code" }],
      tasks: [],
    };
    const events = [
      {
        type: "tool",
        from: "cmd-t1",
        project: "local:tags",
        text: "bun test",
        ts: new Date().toISOString(),
      },
    ];
    const runs = projectRuns({ events }, project, null);
    expect(runs.map((r: { tags: { model: string } }) => r.tags.model)).toEqual([
      "",
    ]);
  });

  it("is never drawn from the record alone on the Dashboard or the Map", () => {
    for (const f of ["dashboard.js", "mapview.js", "projectactivity.js"])
      expect(readFileSync(mod(f), "utf8")).not.toMatch(
        /(tagChips\(t, |tags: [^,}]*\? )agentTags\(|agentTags\([^)]*\)\?\.model/,
      );
  });
});
