// P2.SS1.SH1.T71: doctor names every fleet member whose fleetctl or FleetView is not the build
// this machine runs, so a machine a landing did not reach is seen. Read only.
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import { onThisMachine } from "./fleet-sync.ts";
import type { HcClient } from "./herdr/client.ts";
import { readUiManifest, UI_MANIFEST_FILE } from "./install.ts";
import { join } from "node:path";
import { execOnSector, listSectors } from "./sector.ts";

export interface Build {
  /** `fleetctl --version`, for example `0.7.3 (30e510a 2026-12-05)`. */
  version?: string;
  /** The digest of the installed FleetView mod. */
  ui?: string;
}

export interface MemberLine {
  name: string;
  ok: boolean;
  line: string;
}

/** The FleetView digest `install ui` recorded in a Herdr home. */
export function installedUiDigest(herdrHome: string): string | undefined {
  return readUiManifest(join(herdrHome, UI_MANIFEST_FILE))["mods/fleet-view"];
}

/** The version and commit; the day a machine built the same commit says nothing. */
function commitOf(version: string): string {
  return version.replace(/ \d{4}-\d{2}-\d{2}\)$/, ")");
}

async function memberBuild(
  client: HcClient,
  machine: string,
  env: Record<string, string | undefined>,
): Promise<Build> {
  const program = await fleetctlOn(client, machine, remoteProgram(env));
  const ask = async (args: string[]): Promise<string> => {
    const r = await execOnSector(client, [program, ...args], {
      on: machine,
      timeout: 30,
    });
    if (r.timedOut || r.code !== 0)
      throw new Error(`fleetctl ${args.join(" ")} did not answer`);
    return Buffer.from(r.stdout).toString("utf8").trim();
  };
  const here = JSON.parse(await ask(["sector", "here", "--json"])) as Build;
  return {
    version: here.version ?? (await ask(["--version"])),
    ui: here.ui,
  };
}

/** One line per member: same build, different build, or why it was not checked. */
export async function memberBuildLines(
  client: HcClient,
  mine: Build,
  env: Record<string, string | undefined> = process.env,
): Promise<MemberLine[]> {
  const { machines } = await listSectors(client);
  const out: MemberLine[] = [];
  for (const m of machines) {
    // Containers on this machine, and members reached only through another machine, are not asked.
    if (m.temporary === true || onThisMachine(m.target)) continue;
    if (String(m.state) === "through") continue;
    const name = `sector ${m.name}`;
    const unchecked = (why: string) =>
      out.push({ name, ok: false, line: `${name}: build not checked, ${why}` });
    if (m.state !== "connected") {
      unchecked(`it is ${m.state} at ${m.target}`);
      continue;
    }
    try {
      const theirs = await memberBuild(client, m.name, env);
      const differs: string[] = [];
      if (
        mine.version !== undefined &&
        commitOf(theirs.version ?? "") !== commitOf(mine.version)
      )
        differs.push(`fleetctl ${theirs.version}, here ${mine.version}`);
      if (
        mine.ui !== undefined &&
        theirs.ui !== undefined &&
        theirs.ui !== mine.ui
      )
        differs.push(
          `FleetView ${theirs.ui.slice(0, 7)}, here ${mine.ui.slice(0, 7)}`,
        );
      out.push(
        differs.length === 0
          ? { name, ok: true, line: `${name}: same build, ${theirs.version}` }
          : {
              name,
              ok: false,
              line: `${name}: different build: ${differs.join("; ")}`,
            },
      );
    } catch (e) {
      unchecked(e instanceof Error ? e.message : String(e));
    }
  }
  return out;
}
