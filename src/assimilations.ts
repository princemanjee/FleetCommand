// Assimilations on the map (REA ticket 05). An Assimilation is a REA task (plan task with kind "rea").
// `fleetctl screen assimilations [--here] [--json]` is the one readout both the map's Borg sector and
// an Assimilation's own screen draw from, so the screen and fleetctl agree on every state:
//   status   the plan's own status word, exactly as `task list` shows it
//   state    "running" | "waiting" | "blocked" | "report in"   (what the cube means)
//   lit      true while the Assimilation runs, false once its report is in (the cube is dimmed)
//   report   the findings report text, or null: the screen then says "no report yet"
// `--here` reads only this machine's fleet. Without it, the other fleets are read too, through the
// same command in each. FleetCommand adds no filter, refusal or confirmation here (docs/adr/0001).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listSpacedocks } from "./fleet-home.ts";
import { type PlanItem, readPlan } from "./plan-store.ts";
import {
  makeRunner,
  REA_VERSION,
  type Runner,
  reaInstalledVersion,
} from "./rea.ts";

export type AssimilationState = "running" | "waiting" | "blocked" | "report in";

export interface Assimilation {
  fleet: string;
  project: string;
  id: string;
  title: string;
  program: string;
  feature: string;
  machine: string | null;
  status: string;
  state: AssimilationState;
  lit: boolean;
  report: string | null;
  reportPath: string | null;
}

/** The words the sector says about itself, before and after REA is installed on this machine. */
export const SECTOR_PLANNED = "Planned · coming later";
export const SECTOR_READY = "Assimilations";

const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** The folders `.scratch/assimilations/<name>/` a task's report may sit in: its title, its id, its number. */
export function reportNames(item: PlanItem): string[] {
  const names = [slug(item.title), slug(item.id)];
  if (item.ref !== undefined) names.push(String(item.ref));
  return names.filter((n, i) => n !== "" && names.indexOf(n) === i);
}

/** The state of an Assimilation: a report in (or done) dims the cube; every other status runs or waits. */
export function stateOf(status: string, reported: boolean): AssimilationState {
  if (reported || status === "done") return "report in";
  if (status === "blocked") return "blocked";
  if (status === "doing" || status === "review") return "running";
  return "waiting";
}

export function readReport(
  root: string,
  item: PlanItem,
): { path: string; text: string } | null {
  for (const name of reportNames(item)) {
    const path = join(root, ".scratch", "assimilations", name, "report.md");
    if (existsSync(path)) return { path, text: readFileSync(path, "utf8") };
  }
  return null;
}

/** Every Assimilation of this fleet's registered spacedocks. */
export function assimilationsHere(fleet: string): Assimilation[] {
  const out: Assimilation[] = [];
  for (const sd of listSpacedocks()) {
    let plan: ReturnType<typeof readPlan>;
    try {
      plan = readPlan(sd.path);
    } catch {
      continue;
    }
    for (const item of plan?.items ?? []) {
      if (item.kind !== "rea") continue;
      const rep = readReport(sd.path, item);
      const state = stateOf(item.status, rep !== null);
      out.push({
        fleet,
        project: sd.name,
        id: item.id,
        title: item.title,
        program: item.program ?? "",
        feature: item.feature ?? "",
        machine: item.machine ?? null,
        status: item.status,
        state,
        lit: state !== "report in",
        report: rep?.text ?? null,
        reportPath: rep?.path ?? null,
      });
    }
  }
  return out;
}

export interface Captured {
  code: number;
  stdout: string;
  stderr: string;
}

export interface AssimilationsIo {
  out: (line: string) => void;
  err: (line: string) => void;
  /** This machine's fleet name. */
  fleet?: string;
  /** How REA's programs are run; tests pass fakes. */
  rea?: Runner;
  /** The other fleets: their names, and a way to run fleetctl in one. */
  others?: () => Promise<{
    names: string[];
    run: (fleet: string, args: string[]) => Promise<Captured>;
  } | null>;
}

export const ASSIMILATIONS_USAGE =
  "Usage: fleetctl screen assimilations [--here] [--json]";

/** `fleetctl screen assimilations ...` */
export async function runScreenAssimilations(
  args: string[],
  io: AssimilationsIo,
): Promise<number> {
  let here = false;
  for (const a of args) {
    if (a === "--json") continue;
    if (a === "--here") here = true;
    else {
      io.err(ASSIMILATIONS_USAGE);
      return 1;
    }
  }
  const fleet = io.fleet ?? "local";
  // Task P10.SS1.SH1.T109: the other machines are asked first, so their answers come while this one reads its own;
  // and only `rea --version` runs here (the page shows whether REA is installed and which version). The full
  // reaStatus (the toolchain, `rea mcp doctor`) blocked this program for 3 s on the Mac and 8 s on the ROG.
  const othersAsked = !here && io.others ? io.others() : null;
  const installedVersion = reaInstalledVersion(io.rea ?? makeRunner());
  const items = assimilationsHere(fleet);
  const unreachable: { fleet: string; err: string }[] = [];
  // Task P10.SS1.SH1.T93: the sector reads the same on every machine: ready once REA is installed on any of them.
  let readyElsewhere = false;
  if (othersAsked) {
    const o = await othersAsked;
    if (o)
      for (const name of o.names) {
        const r = await o.run(name, [
          "screen",
          "assimilations",
          "--here",
          "--json",
        ]);
        try {
          if (r.code !== 0)
            throw new Error(r.stderr.trim() || "fleetctl failed");
          const j = JSON.parse(r.stdout) as {
            assimilations?: Assimilation[];
            rea?: { installed?: boolean };
          };
          if (j.rea?.installed) readyElsewhere = true;
          items.push(
            ...(j.assimilations ?? []).map((a) => ({
              ...a,
              fleet: !a.fleet || a.fleet === "local" ? name : a.fleet,
            })),
          );
        } catch (e) {
          unreachable.push({
            fleet: name,
            err: e instanceof Error ? e.message : String(e),
          });
        }
      }
  }
  const installed = installedVersion !== null;
  io.out(
    JSON.stringify({
      rea: { installed, version: installedVersion, pinned: REA_VERSION },
      sector: {
        place: "REA",
        meaning: installed || readyElsewhere ? SECTOR_READY : SECTOR_PLANNED,
      },
      assimilations: items,
      unreachable,
    }),
  );
  return 0;
}
