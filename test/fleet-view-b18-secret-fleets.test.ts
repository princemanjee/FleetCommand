// Bug B18 (task P2.SS1.SH1.T3, mirror of P10.SS1.SH1.T22): saving a secret in Tokens & Access showed only the Mac
// keychain's "-25308" refusal, with no fleet choice and no word that the PC's copy was saved. The form now saves on
// each fleet the owner picks and says which saved it and which refused, with what to do about a locked keychain.
// Every write is intercepted: no fleetctl runs, no file is written and FleetView is never loaded in Herdr.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const file = joinPath(
  p,
  import.meta.dir,
  "..",
  "mods",
  "fleet-view",
  "secretwizard.js",
);
const m = await import(pathToFileURL(file).href);

const MAC_REFUSAL =
  "fleetctl secret set: the OS store refused the value: User interaction is not allowed. (code: -25308)";
const PC = { name: "local", label: "This fleet", local: true };
const MAC = { name: "mac-studio", displayName: "mac-studio", local: false };

function fakeIo(
  answers: Record<string, { ok: boolean; out?: string; err?: string }>,
) {
  const runs: { fleet: string; pos: string[]; opts: Record<string, string> }[] =
    [];
  const writes: { file: string; text: string }[] = [];
  const unlinks: string[] = [];
  let n = 0;
  return {
    runs,
    writes,
    unlinks,
    io: {
      tmp: () => `/fake/secret-${n++}.tmp`,
      write: async (f: string, text: string) => {
        writes.push({ file: f, text });
      },
      unlink: async (f: string) => {
        unlinks.push(f);
      },
      run: async (
        fleet: string,
        pos: string[],
        opts: Record<string, string>,
      ) => {
        runs.push({ fleet, pos, opts });
        return answers[fleet] ?? { ok: false, err: "no answer" };
      },
    },
  };
}

describe("New Secret saves on each fleet the owner picks (B18)", () => {
  it("saves on every chosen fleet, each from its own value file, and removes each file", async () => {
    const f = fakeIo({
      local: { ok: true, out: "set openai" },
      "mac-studio": { ok: true, out: "set openai" },
    });
    const res = await m.saveOnFleets(
      [PC, MAC],
      "openai",
      "sk-x",
      "openai",
      f.io,
    );
    expect(res.map((r: { ok: boolean }) => r.ok)).toEqual([true, true]);
    expect(f.runs.map((r) => r.fleet)).toEqual(["local", "mac-studio"]);
    for (const r of f.runs) {
      expect(r.pos).toEqual(["secret", "set", "openai"]);
      expect(r.opts.kind).toBe("openai");
      // the value is never on a command line
      expect(JSON.stringify(r)).not.toContain("sk-x");
    }
    expect(f.writes.map((w) => w.file)).toEqual(
      f.runs.map((r) => String(r.opts["value-file"])),
    );
    expect(new Set(f.writes.map((w) => w.file)).size).toBe(2);
    expect(f.unlinks).toEqual(f.writes.map((w) => w.file));
    expect(m.saveReport(res).text).toBe("Saved on This fleet, mac-studio.");
  });

  it("says which fleet saved it and which refused, and that the Mac keychain is locked", async () => {
    const f = fakeIo({
      local: { ok: true, out: "set openai" },
      "mac-studio": { ok: false, err: MAC_REFUSAL },
    });
    const res = await m.saveOnFleets(
      [PC, MAC],
      "openai",
      "sk-x",
      "openai",
      f.io,
    );
    const rep = m.saveReport(res);
    expect(rep.saved).toEqual(["This fleet"]);
    expect(rep.refused).toEqual(["mac-studio"]);
    expect(rep.text).toContain("Saved on This fleet.");
    expect(rep.text).toContain(`Not saved on mac-studio: ${MAC_REFUSAL}`);
    expect(rep.text).toContain("The Mac keychain is locked");
    expect(rep.text).toContain("unlock the login keychain");
  });

  it("a fleet left out is not written to", async () => {
    const f = fakeIo({ local: { ok: true, out: "set k" } });
    await m.saveOnFleets([PC], "k", "v", "generic", f.io);
    expect(f.runs.map((r) => r.fleet)).toEqual(["local"]);
  });

  it("gives no keychain advice for other refusals", () => {
    expect(m.refusalHint("fleet mac-studio is not reachable: offline")).toBe(
      "",
    );
    expect(m.refusalHint(MAC_REFUSAL)).toContain("-25308");
  });

  it("the form offers the fleets before Save and retries only the ones that refused", () => {
    const src = readFileSync(file, "utf8");
    expect(src).toContain('this.label(t, "Save on fleets")');
    expect(src).toContain("this.fleets = await listFleets()");
    expect(src).toContain("this.saveOn.delete(r.fleet.name)");
    expect(src).toContain('"Pick at least one fleet to save the secret on."');
  });
});
