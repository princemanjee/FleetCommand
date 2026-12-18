// Bug B41: a landing's `sectors:` after-step ran only on the paired Sectors (by default `windows`
// and `macos`), so another machine in the fleet, such as the Windows laptop rog, was never upgraded
// and nothing said so. This runs the command on every other machine herdr-core knows that the paired
// run did not cover: its own fleetctl says its system (`sector here`) and where this repository is
// (`spacedock ls`), and the command runs there in its own shell, a Windows one with the registry
// PATH loaded first (src/windows-path.ts). A machine it cannot run on comes back `skipped` with why,
// so the landing says it was not upgraded instead of passing silently.

import { onThisMachine, remoteShell } from "./fleet-sync.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import type { HcClient } from "./herdr/client.ts";
import {
  readUpdateRun,
  sectorOsFromName,
  updateArgv,
} from "./land-update-guard.ts";
import { execOnSector, listSectors } from "./sector.ts";
import { posixQuote } from "./verify-sectors.ts";
import {
  psFolder,
  psGuardedSteps,
  psQuote,
  WINDOWS_INSTALL_CHECKOUT,
  windowsShellArgv,
} from "./windows-path.ts";

/** herdr-core's longest single exec. */
export const REMOTE_TIMEOUT = 600;

/** Where the Mac and Linux installer clones FleetCommand. */
export const POSIX_INSTALL_CHECKOUT = "~/Documents/GitHub/FleetCommand";

/** Clone `url` into `dir` there and install its packages, unless the checkout is already there. */
export function cloneArgv(os: string, dir: string, url: string): string[] {
  if (os === "Windows") {
    const folder = psFolder(dir);
    return windowsShellArgv(
      `if (Test-Path -LiteralPath (Join-Path ${folder} '.git')) { exit 0 }; ${psGuardedSteps(
        [
          `git clone --quiet ${psQuote(url)} ${folder}`,
          `Set-Location -LiteralPath ${folder}`,
          "bun install",
        ],
      )}; exit 0`,
    );
  }
  const folder = posixQuote(dir);
  return [
    os === "macOS" ? "zsh" : "bash",
    "-lc",
    `export PATH="$HOME/.bun/bin:$PATH"; [ -d ${folder}/.git ] || { git clone --quiet ${posixQuote(url)} ${folder} && cd ${folder} && bun install; }`,
  ];
}

/** One machine's run of a `sectors:` command; `skipped` when it could not be run there. */
export interface SectorRun {
  sector: string;
  code: number;
  output: string;
  skipped?: boolean;
}

function text(b: Uint8Array): string {
  return Buffer.from(b).toString("utf8");
}

function firstLine(s: string): string {
  return s.trim().split(/\r?\n/)[0]?.trim() ?? "";
}

async function fleetctlAnswer(
  client: HcClient,
  machine: string,
  program: string,
  args: string[],
): Promise<string> {
  const r = await execOnSector(client, [program, ...args], {
    on: machine,
    timeout: 60,
  });
  if (r.timedOut) throw new Error(`fleetctl ${args[0]} timed out`);
  if (r.code !== 0)
    throw new Error(
      `fleetctl ${args.join(" ")} exited ${r.code ?? "abnormally"}: ${firstLine(text(r.stderr)) || firstLine(text(r.stdout))}`,
    );
  return text(r.stdout);
}

/**
 * Run `command` on every machine herdr-core knows except `covered` (the paired Sectors' machines,
 * already run), one reached over this machine's loopback, and a short-lived one. `dock` is this
 * repository's spacedock name, looked for on each machine.
 */
export async function runOnOtherMachines(
  client: HcClient,
  o: {
    command: string;
    dock: string;
    covered: readonly string[];
    env?: Record<string, string | undefined>;
    /** Where this repository is cloned from, for a machine that has no copy of it. */
    cloneUrl?: string;
    /**
     * T142: run it as a machine update: only in a checkout on main with nothing uncommitted, else
     * in the machine's clean copy, else not at all and the machine comes back degraded with why.
     */
    guard?: boolean;
  },
): Promise<SectorRun[]> {
  const { machines } = await listSectors(client);
  const out: SectorRun[] = [];
  const skip = (sector: string, why: string) =>
    out.push({ sector, code: 0, output: why, skipped: true });
  for (const m of machines) {
    if (o.covered.includes(m.name) || m.temporary === true) continue;
    if (onThisMachine(m.target)) continue;
    if (m.state !== "connected") {
      skip(m.name, `sector is ${m.state}`);
      continue;
    }
    try {
      const program = await fleetctlOn(
        client,
        m.name,
        remoteProgram(o.env ?? process.env),
      );
      const here = JSON.parse(
        firstLine(
          await fleetctlAnswer(client, m.name, program, [
            "sector",
            "here",
            "--json",
          ]),
        ),
      ) as { os?: string };
      const os = String(here.os ?? "");
      const docks = JSON.parse(
        await fleetctlAnswer(client, m.name, program, [
          "spacedock",
          "ls",
          "--json",
        ]),
      ) as { name?: string; path?: string }[];
      let path = docks.find((d) => d.name === o.dock)?.path;
      // A machine set up by `sector add` has the installer's clone, not a spacedock; one
      // installed from a release has neither, so the clone is made (P2.SS1.SH1.T71).
      if (
        (path === undefined || path === "") &&
        o.dock === "FleetCommand" &&
        (os === "Windows" || o.cloneUrl !== undefined)
      ) {
        path =
          os === "Windows" ? WINDOWS_INSTALL_CHECKOUT : POSIX_INSTALL_CHECKOUT;
        if (o.cloneUrl !== undefined) {
          const c = await execOnSector(
            client,
            cloneArgv(os, path, o.cloneUrl),
            { on: m.name, timeout: REMOTE_TIMEOUT },
          );
          if (c.timedOut || c.code !== 0) {
            out.push({
              sector: m.name,
              code: c.code ?? 124,
              output: `could not clone the repository into ${path}: ${text(c.stdout)}${text(c.stderr)}`,
            });
            continue;
          }
        }
      }
      if (path === undefined || path === "") {
        skip(m.name, `no spacedock named ${o.dock} there`);
        continue;
      }
      const argv =
        o.guard === true
          ? updateArgv(sectorOsFromName(os), path, o.command)
          : remoteShell(os, path, [o.command]);
      const r = await execOnSector(client, argv, {
        on: m.name,
        timeout: REMOTE_TIMEOUT,
      });
      const output = `${text(r.stdout)}${text(r.stderr)}`;
      out.push(
        r.timedOut
          ? {
              sector: m.name,
              code: 124,
              output: `${output}\ntimed out after ${r.ms} ms`,
            }
          : o.guard === true
            ? readUpdateRun(m.name, r.code ?? 1, output)
            : { sector: m.name, code: r.code ?? 1, output },
      );
    } catch (e) {
      skip(m.name, e instanceof Error ? e.message : String(e));
    }
  }
  return out;
}
