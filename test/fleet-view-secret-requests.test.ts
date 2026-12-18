// Task P18.SS5.SH1.T1: the Tokens & Access page's card for secret requests. Open requests are read with
// `fleetctl secret requests --json`; a stored secret is picked with `secret answer <id> --use <name>`; an entered value
// goes through a file, never a command line. No fleetctl runs: the exec is intercepted.
import { beforeEach, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { setExecHandler } from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const dir = (f: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
    .href;
await import(dir("lib.js"));
const m = await import(dir("secretrequests.js"));

const VALUE = "sk-throwaway-P18-value";
const REQ = {
  id: "abc-1",
  name: "stripe",
  env: "FLEET_SECRET_STRIPE",
  task: "P1.T1",
  state: "open",
};
const calls: string[][] = [];
function answer(stdout: string, code = 0) {
  calls.length = 0;
  setExecHandler(async (_c, args) => {
    calls.push((args ?? []).map(String));
    return { code, stdout, stderr: "" };
  });
}
beforeEach(() => answer("[]"));

describe("secret request card", () => {
  it("lists only open requests", async () => {
    answer(JSON.stringify([REQ, { ...REQ, id: "x", state: "answered" }]));
    const got = await m.loadSecretRequests();
    expect(got.map((r: { id: string }) => r.id)).toEqual(["abc-1"]);
    expect(
      calls.some((a) => a.includes("secret") && a.includes("requests")),
    ).toBe(true);
  });

  it("a failing or garbled answer lists nothing", async () => {
    answer("not json", 1);
    expect(await m.loadSecretRequests()).toEqual([]);
  });

  it("a stored secret is picked by name", async () => {
    answer("answered stripe: written");
    const r = await m.answerWithStored(REQ, "my-stripe");
    expect(r.ok).toBe(true);
    const a = calls.find((c) => c.includes("answer")) as string[];
    expect(a.slice(a.indexOf("secret"))).toEqual([
      "secret",
      "answer",
      "abc-1",
      "--use",
      "my-stripe",
    ]);
  });

  it("an entered value goes through a file that is deleted, never an argument", async () => {
    answer("answered stripe: written");
    const files = new Map<string, string>();
    let ran: string[] = [];
    const r = await m.answerWithValue(REQ, VALUE, {
      home: () => "/app",
      write: async (f: string, t: string) => void files.set(f, t),
      unlink: async (f: string) => void files.delete(f),
      run: async (f: string) => {
        expect(files.get(f)).toBe(VALUE);
        ran = [f];
        return { ok: true };
      },
    });
    expect(r.ok).toBe(true);
    expect(ran.length).toBe(1);
    expect(files.size).toBe(0);
    for (const c of calls) expect(c.join(" ")).not.toContain(VALUE);
  });
});
