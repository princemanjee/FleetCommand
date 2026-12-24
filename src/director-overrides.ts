// Timed overrides of the Director's limits (task P27.SS2.SH1.T2).
//
//   [[director.overrides]]
//   target = "claude-code"          # a class, "<class>.<model>", or "<machine>.<limit>"
//   value = "none"                  # a number, or "none": no limit
//   until = "2026-12-24T09:00:00Z"  # a time; the Director removes the override after it
//   why = "release week"
//
// <limit> is min_cloud, min_local, max_cloud, max_local or min_free_gb. The Director uses an override
// until its time, then removes it from the charter file and logs that the normal value applies again.
// The charter file is edited as text so the owner's comments stay. Standard library only.
import { readFileSync, writeFileSync } from "node:fs";
import type {
  DirectorDef,
  DirectorMachineDef,
  DirectorOverrideDef,
} from "./director-charter.ts";
import { parseToml } from "./toml.ts";

export const MACHINE_LIMITS = [
  "min_cloud",
  "min_local",
  "max_cloud",
  "max_local",
  "min_free_gb",
] as const;
export type MachineLimit = (typeof MACHINE_LIMITS)[number];

export type OverrideTarget =
  | { kind: "class"; class: string }
  | { kind: "model"; class: string; model: string }
  | { kind: "machine"; machine: string; limit: MachineLimit };

/** What a target names, or why it names nothing. */
export function parseOverrideTarget(
  target: string,
  classNames: readonly string[],
  machineNames: readonly string[] | undefined,
): OverrideTarget | string {
  if (classNames.includes(target)) return { kind: "class", class: target };
  const last = target.lastIndexOf(".");
  if (last > 0) {
    const limit = target.slice(last + 1) as MachineLimit;
    const machine = target.slice(0, last);
    if (
      (MACHINE_LIMITS as readonly string[]).includes(limit) &&
      (machineNames === undefined || machineNames.includes(machine))
    )
      return { kind: "machine", machine, limit };
  }
  const dot = target.indexOf(".");
  if (
    dot > 0 &&
    dot < target.length - 1 &&
    classNames.includes(target.slice(0, dot))
  )
    return {
      kind: "model",
      class: target.slice(0, dot),
      model: target.slice(dot + 1),
    };
  return `a Ship Class (${classNames.join(", ")}), a "<class>.<model>", or a machine's limit "<machine>.<limit>" (${MACHINE_LIMITS.join(", ")}; machines: ${machineNames?.join(", ") ?? "any"})`;
}

/** The normal and overridden value as words. */
export const valueWords = (v: number | "none") =>
  v === "none" ? "none" : String(v);

const UNIT_MS: Record<string, number> = {
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
};

/** A time as typed: an ISO date-time, or "in 2 minutes" / "in 3 hours" / "in 1 day". NaN if neither. */
export function parseWhen(text: string, now: number): number {
  const rel = /^in\s+(\d+(?:\.\d+)?)\s*([a-z]+)$/i.exec(text.trim());
  if (rel) {
    const unit = UNIT_MS[(rel[2] as string).toLowerCase()];
    return unit === undefined ? Number.NaN : now + Number(rel[1]) * unit;
  }
  return Date.parse(text.trim());
}

/** The definition with every override in force at `now` applied; the input is not changed. */
export function applyOverrides(
  def: DirectorDef,
  now: number,
  classNames: readonly string[],
): DirectorDef {
  const live = (def.overrides ?? []).filter((o) => Date.parse(o.until) > now);
  if (live.length === 0) return def;
  const out: DirectorDef = {
    ...def,
    caps: { ...def.caps },
    model_caps: { ...def.model_caps },
    machines: def.machines.map((m) => ({ ...m })),
  };
  for (const o of live) {
    const t = parseOverrideTarget(
      o.target,
      classNames,
      def.machines.map((m) => m.name),
    );
    if (typeof t === "string") continue;
    if (t.kind === "class") {
      if (o.value === "none") out.caps[t.class] = Number.POSITIVE_INFINITY;
      else out.caps[t.class] = o.value;
    } else if (t.kind === "model") {
      const key = `${t.class}.${t.model}`;
      if (o.value === "none") delete out.model_caps[key];
      else out.model_caps[key] = o.value;
    } else {
      const m = out.machines.find(
        (x) => x.name === t.machine,
      ) as DirectorMachineDef;
      const mutable = m as unknown as Record<string, number | undefined>;
      if (o.value === "none")
        mutable[t.limit] =
          t.limit.startsWith("min_") && t.limit !== "min_free_gb"
            ? 0
            : undefined;
      else mutable[t.limit] = o.value;
      if (mutable[t.limit] === undefined) delete mutable[t.limit];
    }
  }
  out.overrides = live;
  return out;
}

// ---- editing the charter file as text ----

const HEADER = /^\s*\[\[\s*director\.overrides\s*\]\]\s*(#.*)?$/;
const ANY_TABLE = /^\s*\[/;

/** The line ranges [start, end) of each [[director.overrides]] block, in file order. */
function blocks(lines: string[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!HEADER.test(lines[i] as string)) continue;
    let end = i + 1;
    while (end < lines.length && !ANY_TABLE.test(lines[end] as string)) end++;
    // Keep blank lines and comments that follow the block's last key with what comes next.
    while (end > i + 1 && /^\s*(#.*)?$/.test(lines[end - 1] as string)) end--;
    out.push([i, end]);
  }
  return out;
}

const quote = (s: string) => JSON.stringify(s);

/** Add one override at the end of the charter file; returns the new text. */
export function addOverrideText(text: string, o: DirectorOverrideDef): string {
  const body = [
    "[[director.overrides]]",
    `target = ${quote(o.target)}`,
    `value = ${o.value === "none" ? quote("none") : String(o.value)}`,
    `until = ${quote(o.until)}`,
    `why = ${quote(o.why)}`,
  ].join("\n");
  const base = text.replace(/\s+$/, "");
  return `${base}\n\n${body}\n`;
}

/** Remove the override blocks at these 0-based positions (in the file's order); returns the new text. */
export function removeOverridesText(text: string, positions: number[]): string {
  const lines = text.split("\n");
  const all = blocks(lines);
  const drop = new Set<number>();
  for (const p of positions) {
    const b = all[p];
    if (b === undefined) continue;
    for (let i = b[0]; i < b[1]; i++) drop.add(i);
    // the blank line that separated it
    if (b[0] > 0 && (lines[b[0] - 1] as string).trim() === "")
      drop.add(b[0] - 1);
  }
  return lines.filter((_, i) => !drop.has(i)).join("\n");
}

/** The overrides in a charter text as written, in file order, without checking them. */
export function rawOverrides(text: string): DirectorOverrideDef[] {
  const d = parseToml(text).director as { overrides?: unknown } | undefined;
  return Array.isArray(d?.overrides)
    ? (d.overrides as DirectorOverrideDef[])
    : [];
}

export interface ExpiredOverride extends DirectorOverrideDef {
  position: number;
}

/**
 * Remove every override whose time has passed from the charter file at `file`. Returns what was
 * removed, so the caller can log it. Nothing is written when nothing expired.
 */
export function removeExpiredOverrides(
  file: string,
  now: number,
): ExpiredOverride[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  if (!text.includes("director.overrides")) return [];
  const list = rawOverrides(text);
  const expired: ExpiredOverride[] = [];
  list.forEach((o, position) => {
    const t = Date.parse(o.until);
    if (Number.isNaN(t) || t <= now) expired.push({ ...o, position });
  });
  if (expired.length === 0) return [];
  writeFileSync(
    file,
    removeOverridesText(
      text,
      expired.map((e) => e.position),
    ),
  );
  return expired;
}
