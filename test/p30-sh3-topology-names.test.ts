// Two projects each have a Commander of Task P1.SS1.SH1.T1: Topology listed one name twice. Made-up fleet.
import { describe, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
await import("./herdr-mod-mock.ts");
// @ts-expect-error plain JS module of the FleetView mod
const topo: Any = await import("../mods/fleet-view/topologyview.js");

const commander = (address: string, name: string) => ({ address, name });
const dock = (name: string, loose: Any[]) => ({ name, exists: true, loose });
const texts = (spacedocks: Any[]) =>
  topo
    .topologyRows([{ name: "local", reachable: true, counts: {}, spacedocks }])
    .filter((r: Any) => r.kind === "agent")
    .map((r: Any) => r.text);

describe("two agents have two names on Topology", () => {
  test("a name two projects share says its project", () => {
    expect(
      texts([
        dock("docs", [commander("a", "P1.SS1.SH1.T1")]),
        dock("site", [commander("b", "P1.SS1.SH1.T1")]),
      ]),
    ).toEqual([
      "Commander P1.SS1.SH1.T1 · docs",
      "Commander P1.SS1.SH1.T1 · site",
    ]);
  });

  test("a name only one has is left as it was", () => {
    expect(texts([dock("docs", [commander("a", "cmd-docs-1")])])).toEqual([
      "Commander cmd-docs-1",
    ]);
  });
});
