// Task P30.SS2.SH1.T11: the Auto-restart switch of an agent's page, pressed twice before the page is drawn again.
import { afterEach, expect, test } from "bun:test";
import { resetSharedStore, setRecordElements } from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const t: Any = new Proxy({}, { get: () => "#000000" });
afterEach(() => {
  setRecordElements(false);
  resetSharedStore();
});
// @ts-expect-error plain JS module of the FleetView mod
const load = (): Promise<Any> => import("../mods/fleet-view/workspace.js");

test("on and off again: each press counts, and the last one is what is saved", async () => {
  const { autoRestartSwitch } = await load();
  for (const loose of [false, true]) {
    const agent: Any = { name: "cmd-1" };
    const saved: boolean[] = [];
    setRecordElements(true);
    const el = autoRestartSwitch(t, { loose }, agent, (_cx: Any, on: boolean) =>
      saved.push(on),
    );
    setRecordElements(false);
    const click = el.__ops.find(([n]: [string]) => n === "on_click")[1][0];
    const cx = { notify: () => {} };
    click({}, cx);
    click({}, cx);
    // A project's agent starts as on, one of no project as off.
    expect(saved).toEqual([loose, !loose]);
    expect(agent.autorestart).toBe(!loose);
  }
});

test("two saves of one switch reach fleetctl in the order they were pressed", async () => {
  const { afterLast } = await load();
  const said: string[] = [];
  const slow = afterLast("a", async () => {
    await new Promise((ok) => setTimeout(ok, 20));
    said.push("on");
    throw new Error("refused");
  }).catch(() => {});
  const fast = afterLast("a", async () => said.push("off"));
  await Promise.all([slow, fast]);
  expect(said).toEqual(["on", "off"]);
});
