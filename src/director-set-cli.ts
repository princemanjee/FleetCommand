// `fleetctl director set ...` and `fleetctl director show [--json]` (task P27.SS2.SH1.T3).
// The charter file is the first registered spacedock's that has a [director] (what the Director
// itself reads), or the file named by `--file <path>`. Standard library only.
import { existsSync, readFileSync } from "node:fs";
import {
  CharterError,
  charterFile,
  loadCharter,
  parseCharter,
} from "./charter.ts";
import {
  type DirectorEdit,
  DirectorEditError,
  editCharterFile,
  type MachineSet,
} from "./director-set.ts";
import { readRefusedRoutes, turnRouteOn } from "./empty-done.ts";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import { parseToml } from "./toml.ts";

export const DIRECTOR_SET_USAGE = [
  "Usage: fleetctl director set cap <class|class.model> <n>      (<class.model> none takes a model's cap away)",
  "       fleetctl director set machine <name> [--min-cloud <n>] [--max-cloud <n>] [--min-local <n>] [--max-local <n>] [--min-free-gb <n>] [--local-allowed [true|false]] [--degraded <why> | --not-degraded]",
  "       fleetctl director set order <name,name,...>",
  "       fleetctl director set primary <name>",
  "       fleetctl director set wait <minutes>      (how long a Task may wait for a machine before the Orchestrator is asked)",
  "       fleetctl director show [--json]      (all take --file <ops.toml> to name the charter)",
].join("\n");

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  fleetHome?: string;
}

const COUNT_FLAGS: Record<string, keyof MachineSet> = {
  "--min-cloud": "min_cloud",
  "--max-cloud": "max_cloud",
  "--min-local": "min_local",
  "--max-local": "max_local",
};

class Usage extends Error {}

const whole = (s: string | undefined, what: string): number => {
  if (s === undefined || !/^\d+$/.test(s))
    throw new Usage(
      `${what} wants a whole number, 0 or more, not "${s ?? ""}"`,
    );
  return Number(s);
};

function parseEdit(args: string[]): DirectorEdit {
  const [what, ...r] = args;
  if (what === "cap") {
    if (r.length !== 2) throw new Usage("cap wants <class|class.model> <n>");
    return {
      kind: "cap",
      target: r[0] as string,
      value: r[1] === "none" ? null : whole(r[1], "the cap"),
    };
  }
  if (what === "primary") {
    if (r.length !== 1) throw new Usage("primary wants one machine name");
    return { kind: "primary", name: r[0] as string };
  }
  if (what === "wait") {
    if (r.length !== 1) throw new Usage("wait wants <minutes>");
    return { kind: "wait", minutes: whole(r[0], "the wait") };
  }
  if (what === "order") {
    if (r.length !== 1) throw new Usage("order wants name,name,...");
    return {
      kind: "order",
      names: (r[0] as string).split(",").map((n) => n.trim()),
    };
  }
  if (what === "machine") {
    const name = r[0];
    if (name === undefined || name.startsWith("--"))
      throw new Usage("machine wants a name first");
    const set: MachineSet = {};
    for (let i = 1; i < r.length; i++) {
      const f = r[i] as string;
      const key = COUNT_FLAGS[f];
      if (key !== undefined)
        (set as Record<string, number>)[key] = whole(r[++i], f);
      else if (f === "--min-free-gb") {
        const v = r[++i];
        if (v === undefined || !/^\d+(\.\d+)?$/.test(v))
          throw new Usage(
            `--min-free-gb wants gigabytes, 0 or more, not "${v ?? ""}"`,
          );
        set.min_free_gb = Number(v);
      } else if (f === "--local-allowed") {
        const v = r[i + 1];
        if (v === "true" || v === "false") {
          set.local_allowed = v === "true";
          i++;
        } else set.local_allowed = true;
      } else if (f === "--degraded") {
        const v = r[++i];
        if (v === undefined || v.trim() === "")
          throw new Usage("--degraded wants why the machine is degraded");
        set.degraded = v.trim();
      } else if (f === "--not-degraded") set.degraded = null;
      else throw new Usage(`unknown option ${f}`);
    }
    const asked = r.includes("--degraded") && r.includes("--not-degraded");
    if (asked)
      throw new Usage("--degraded and --not-degraded cannot go together");
    if (Object.keys(set).length === 0)
      throw new Usage("machine wants at least one option to change");
    return { kind: "machine", name, set };
  }
  throw new Usage(`unknown thing to set: ${what ?? "(none)"}`);
}

/** `--file <path>` out of the args; the rest, in order. */
function takeFile(args: string[]): { file?: string; rest: string[] } {
  const i = args.indexOf("--file");
  if (i < 0) return { rest: args };
  const file = args[i + 1];
  if (file === undefined) throw new Usage("--file wants a path");
  return { file, rest: [...args.slice(0, i), ...args.slice(i + 2)] };
}

/** The charter file to read or edit: `--file`, else the first registered spacedock with a [director]. */
function resolveFile(file: string | undefined, home: string): string {
  if (file !== undefined) return file;
  for (const s of listSpacedocks({ fleetHome: home })) {
    if (!s.exists) continue;
    try {
      if (loadCharter(s.path).charter.director !== undefined)
        return charterFile(s.path);
    } catch {
      // not a readable charter: the next spacedock
    }
  }
  throw new DirectorEditError(
    "no registered spacedock has a [director] table; name the charter with --file <ops.toml>",
  );
}

function describeEdit(e: DirectorEdit): string {
  if (e.kind === "cap")
    return `${e.target} ${e.value === null ? "has no cap" : `cap is ${e.value}`}`;
  if (e.kind === "primary") return `primary machine is ${e.name}`;
  if (e.kind === "wait")
    return `a Task may wait ${e.minutes} minute${e.minutes === 1 ? "" : "s"} for a machine before the Orchestrator is asked`;
  if (e.kind === "order") return `spawn order is ${e.names.join(", ")}`;
  return `machine ${e.name}: ${Object.entries(e.set)
    .map(([k, v]) => (v === null ? "not degraded" : `${k} = ${v}`))
    .join(", ")}`;
}

export async function runDirectorSet(args: string[], o: Io): Promise<number> {
  try {
    const { file, rest } = takeFile(args);
    const edit = parseEdit(rest);
    const path = resolveFile(file, o.fleetHome ?? getFleetHome());
    if (!existsSync(path))
      throw new DirectorEditError(`no charter file at ${path}`);
    const r = editCharterFile(path, edit);
    o.out(
      r.changed
        ? `${path}: ${describeEdit(edit)}`
        : `${path}: already so, ${describeEdit(edit)}; nothing written`,
    );
    return 0;
  } catch (e) {
    if (e instanceof Usage) {
      o.err(`fleetctl director set: ${e.message}`);
      o.err(DIRECTOR_SET_USAGE);
    } else if (e instanceof CharterError) {
      o.err(
        "fleetctl director set: the charter check refuses that; the file is unchanged:",
      );
      for (const p of e.problems) o.err(`  ${p}`);
    } else if (e instanceof DirectorEditError) {
      o.err(`fleetctl director set: ${e.message}`);
    } else throw e;
    return 1;
  }
}

/**
 * `fleetctl director route on <route>` (task P10.SS1.SH1.T189): the owner turns a route that was turned off after
 * an empty done report back on for build work. The route is the key `director show` prints.
 */
export function runDirectorRoute(args: string[], o: Io): number {
  if (args[0] !== "on" || args.length !== 2) {
    o.err("Usage: fleetctl director route on <route>");
    return 1;
  }
  try {
    const r = turnRouteOn(o.fleetHome ?? getFleetHome(), args[1] as string);
    o.out(
      `route ${r.key}: on for build work again (${r.refusals} empty done report${r.refusals === 1 ? "" : "s"} so far)`,
    );
    return 0;
  } catch (e) {
    o.err(`fleetctl director route: ${(e as Error).message}`);
    return 1;
  }
}

/** What `director show --json` prints of one charter file; undefined when it has no [director] table. */
export function directorView(path: string, fleetHome: string) {
  const text = readFileSync(path, "utf8");
  const d = parseCharter(text).director;
  if (d === undefined) return undefined;
  const raw = (parseToml(text).director as { overrides?: unknown }).overrides;
  return {
    file: path,
    start: d.start,
    classes: d.classes,
    caps: d.caps,
    model_caps: d.model_caps,
    primary: d.primary ?? null,
    fallback: d.fallback ?? null,
    login_check_minutes: d.login_check_minutes,
    director_wait_minutes: d.director_wait_minutes,
    prepare_wait_minutes: d.prepare_wait_minutes,
    machines: d.machines,
    overrides: Array.isArray(raw) ? raw : [],
    // Routes with empty done reports (task P10.SS1.SH1.T189); an off one gets no new build Task.
    refused_routes: readRefusedRoutes(fleetHome),
  };
}

export async function runDirectorShow(args: string[], o: Io): Promise<number> {
  try {
    const { file, rest } = takeFile(args);
    const json = rest.includes("--json");
    const extra = rest.find((a) => a !== "--json");
    if (extra !== undefined) throw new Usage(`unknown option ${extra}`);
    const path = resolveFile(file, o.fleetHome ?? getFleetHome());
    if (!existsSync(path))
      throw new DirectorEditError(`no charter file at ${path}`);
    const view = directorView(path, o.fleetHome ?? getFleetHome());
    if (view === undefined)
      throw new DirectorEditError(`${path} has no [director] table`);
    if (json) o.out(JSON.stringify(view, null, 2));
    else {
      o.out(`charter: ${path}`);
      o.out(`primary machine: ${view.primary ?? "none"}`);
      for (const [k, v] of Object.entries(view.caps)) o.out(`cap ${k}: ${v}`);
      for (const [k, v] of Object.entries(view.model_caps))
        o.out(`cap ${k}: ${v}`);
      for (const m of view.machines)
        o.out(
          `machine ${m.name}: ${Object.entries(m)
            .filter(([k]) => k !== "name")
            .map(([k, v]) => `${k}=${v}`)
            .join(" ")}`,
        );
      o.out(`overrides: ${view.overrides.length}`);
      for (const r of view.refused_routes) {
        const count = `${r.refusals} empty done report${r.refusals === 1 ? "" : "s"}`;
        const last =
          r.last === undefined ? "" : `, last ${r.last.task} at ${r.last.at}`;
        o.out(
          r.off
            ? `route ${r.key}: off for build work (${count}${last}); turn it back on with fleetctl director route on ${r.key}`
            : `route ${r.key}: on (${count}${last}; turned back on ${r.turned_on_at ?? ""})`,
        );
      }
    }
    return 0;
  } catch (e) {
    if (e instanceof Usage) {
      o.err(`fleetctl director show: ${e.message}`);
      o.err(DIRECTOR_SET_USAGE);
    } else if (e instanceof CharterError || e instanceof DirectorEditError) {
      o.err(`fleetctl director show: ${e.message}`);
    } else throw e;
    return 1;
  }
}
