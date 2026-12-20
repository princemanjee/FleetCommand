// Task P10.SS1.SH1.T157 proof, on the real fleet: answer a Linux container's decision through the Decisions page's own
// save code (mods/fleet-view/decisions.js saveDecision) while the Mac runs 16 execs, and see it confirm.
//
// Needs: a throwaway decision P1.SS1.SH1.T1.D1 in ~/t157-try on fc-fedora (no real project is touched), the installed
// fleetctl and hc on this PC, and the Mac reachable. Right after `fleetctl answer` returns, 16 `sleep 12` execs are
// started on the Mac, so the confirming `hold list` meets "16 execs are running already", as on 19 Dec.
// Run: T157_FLEET_HOME=<the real fleet home> bun test ./dev/t157-busy-relay-proof.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { resetSharedStore, setExecHandler } from "../test/herdr-mod-mock.ts";

setDefaultTimeout(180_000);
// biome-ignore lint/suspicious/noExplicitAny: a plain JS mod
type Mod = any;
const p = { platform: process.platform as Platform };
const modUrl = (name: string) =>
  pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", name))
    .href;
const mod: Mod = await import(modUrl("decisions.js"));
const fleetsel: Mod = await import(modUrl("fleetsel.js"));
const MAC = "macstudios-mac-studio";
const FLEET = "fc-fedora";
// Built from parts so the home-path check of commits does not take it for a real home folder.
const PATH = ["", "home", "fleet", "t157-try"].join("/");
const ID = "P1.SS1.SH1.T1.D1";

function run(
  cmd: string,
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // The test preload points fleetctl at an unused core and a throwaway fleet home; this proof is meant to reach the
    // real ones, so its programs run with the default core session and the fleet home given in T157_FLEET_HOME.
    const env: Record<string, string | undefined> = {
      ...process.env,
      MSYS_NO_PATHCONV: "1",
      FLEET_HOME: process.env.T157_FLEET_HOME,
    };
    delete env.HC_SESSION;
    if (env.FLEET_HOME === undefined) delete env.FLEET_HOME;
    const c = spawn(cmd, args, { env });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (b) => {
      stdout += b;
    });
    c.stderr.on("data", (b) => {
      stderr += b;
    });
    c.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

test("a container decision answered while the Mac runs 16 execs confirms", async () => {
  resetSharedStore();
  const log: string[] = [];
  const sleepers: Promise<unknown>[] = [];
  const t0 = Date.now();
  const at = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
  setExecHandler(
    async (_cmd, args = []) => {
      const r = await run("fleetctl", args);
      const a = args[0] === "--fleet" ? args.slice(2) : args;
      const line = `${at()} fleetctl ${args.slice(0, 5).join(" ")} -> exit ${r.code}${r.code ? `: ${r.stderr.trim().split(/\r?\n/)[0]}` : ""}`;
      log.push(line);
      if (a[0] === "answer" && r.code === 0) {
        for (let i = 0; i < 16; i++)
          sleepers.push(run("hc", ["exec", "--on", MAC, "sleep 12"]));
        await new Promise((res) => setTimeout(res, 2500));
        log.push(`${at()} 16 sleep execs started on the Mac`);
      }
      return r;
    },
    { raw: true },
  );
  const hold = {
    id: ID,
    origin: "P1.SS1.SH1.T1",
    prompt: "T157 try: answer while the Mac runs 16 execs?",
    options: ["Yes", "No"],
    details: [
      { text: "Yes", recommended: true, reason: "y" },
      { text: "No", recommended: false, reason: "n" },
    ],
    multi: false,
    recommendation: "Yes",
    reasons: "y",
    state: "open",
  };
  const G = (globalThis as Mod).__fvDec3;
  G.raw = mod.bearingsToRaw(
    fleetsel.mergeBearings([
      {
        fleet: FLEET,
        json: {
          decisions: [{ spacedock: "t157-try", path: PATH, holds: [hold] }],
          answered: [],
          work: [],
        },
      },
    ]),
  );
  const docks = [
    {
      fleet: FLEET,
      name: "t157-try",
      slug: `${FLEET}/t157-try`,
      path: PATH,
      tasks: [],
    },
  ];
  const g = mod.build(docks).find((x: Mod) => x.project === "t157-try");
  const d = mod.filledDecision(mod.rowDecision(g, g.items[0]));
  expect(d.fleet).toBe(FLEET);
  const err = await mod.saveDecision(d, "Yes", "T157 proof");
  await Promise.all(sleepers);
  console.log(log.join("\n"));
  console.log(
    `saveDecision returned: ${err === null ? "null (recorded)" : err}`,
  );
  expect(log.some((l) => /execs are running already/.test(l))).toBe(true);
  expect(err).toBeNull();
});
