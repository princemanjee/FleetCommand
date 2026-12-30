// The live store is listed on "macos", the system's name, when this computer's machine has another name: its own
// Services tab said it hosted 2 of the 3 services. Made-up machines.
import { describe, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
await import("./herdr-mod-mock.ts");
// @ts-expect-error plain JS module of the FleetView mod
const sv: Any = await import("../mods/fleet-view/servicesview.js");

const machines = [{ name: "far" }, { name: "box", local: true }];
const json = {
  this_host: "macos",
  services: [
    { name: "gateway", host: "box" },
    { name: "live-store", host: "macos" },
  ],
};

describe("what this computer hosts", () => {
  test("a service listed under the system's name is counted here", () => {
    const me = sv.thisComputer(json, machines);
    expect(me).toBe("box");
    expect(sv.hostedOn(sv.serviceRows(json, me), "box")).toHaveLength(2);
  });

  test("a name fleetctl already knows is kept, and another system is not this one", () => {
    expect(sv.thisComputer({ this_host: "desk" }, machines)).toBe("desk");
    expect(sv.thisComputer({ this_host: "windows" }, machines)).toBe("windows");
    expect(sv.thisComputer({}, machines)).toBe(null);
  });

  // P31.SS1.SH1.T12: a fleetctl whose list knows no name for this computer says the system's word, "windows" here,
  // and the page named the primary "windows" until the slower `services choices` said "sample-mac".
  test("the fleet's name for this computer wins over the system's word, on the first draw", () => {
    const fleet = [{ name: "windows", label: "sample-mac", local: true }];
    const listed = {
      this_host: "windows",
      services: [{ name: "gateway", host: "macos" }],
    };
    const me = sv.thisComputer(listed, fleet);
    expect(me).toBe("sample-mac");
    expect(sv.serviceRows(listed, me)[0].host).toBe("sample-mac");
  });

  test("a machine the fleet never named keeps the system's word", () => {
    const fleet = [{ name: "windows", label: "windows", local: true }];
    expect(sv.thisComputer({ this_host: "windows" }, fleet)).toBe("windows");
  });
});
