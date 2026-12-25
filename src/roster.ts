// The agent roster (plan task 66): the named agents of this fleet, kept in the fleet home's
// `agents.json` (role, Ship Class, risk, lead, autorestart, card). `agent join|set|list|rm|lead|card`.
// Terminals stay with `agent ls|launch|close`. Standard library only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { flagString, parseArgs } from "./args.ts";
import { getFleetHome } from "./fleet-home.ts";
import { joinPath, type Platform } from "./paths.ts";
import { parseSkillNames, SkillError } from "./skills.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const ROSTER_USAGE = `Usage: fleetctl agent join <name> [--role R] [--class C] [--risk LEVEL] [--machines a,b] [--sudo a,b] [--json]
       fleetctl agent set <name> [--risk LEVEL] [--lead on|off] [--autorestart on|off] [--desc TEXT] [--machines a,b] [--sudo a,b] [--json]
       fleetctl agent list [--json]
       fleetctl agent rm <name>
       fleetctl agent lead [<name>] [--json]
       fleetctl agent card [<name>] [--skills a,b] [--desc TEXT] [--template SLUG|none] [--json]`;

export const RISK_LEVELS = ["low", "medium", "high"] as const;

export interface RosterAgent {
  name: string;
  role: string | null;
  class: string | null;
  risk: string;
  lead: boolean;
  autorestart: boolean;
  desc: string;
  skills: string[];
  /** The agent template a Task assigned to this card is built from, unless the Task names its own (task P23.SS1.SH1.T5). */
  template?: string;
  /** Machines the agent may use; empty means every machine of its spacedock (FleetView's Machine access). */
  machines?: string[];
  /** Machines where it may use sudo. */
  sudo?: string[];
  joined_at: string;
}

export class RosterError extends Error {}

function rosterFile(fleetHome?: string): string {
  return joinPath(
    { platform: process.platform as Platform },
    fleetHome ?? getFleetHome(),
    "agents.json",
  );
}

export function readRoster(fleetHome?: string): RosterAgent[] {
  const file = rosterFile(fleetHome);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? (parsed as RosterAgent[]) : [];
  } catch {
    return [];
  }
}

function writeRoster(list: RosterAgent[]): void {
  mkdirSync(getFleetHome(), { recursive: true });
  refuseRealWrite(rosterFile(), "the real fleet home");
  writeFileSync(rosterFile(), `${JSON.stringify(list, null, 2)}\n`);
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function need(list: RosterAgent[], name: string): RosterAgent {
  const a = list.find((x) => x.name === name);
  if (!a) throw new RosterError(`no agent named ${name}`);
  return a;
}

function onOff(flag: string, v: string): boolean {
  if (v === "on") return true;
  if (v === "off") return false;
  throw new RosterError(`--${flag} takes on or off, got ${v}`);
}

// `--machines a,b` / `--sudo a,b`: a comma list; an empty value clears it (machines: every machine).
function names(v: string): string[] {
  return [
    ...new Set(
      v
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== ""),
    ),
  ];
}

function risk(v: string): string {
  if (!(RISK_LEVELS as readonly string[]).includes(v))
    throw new RosterError(`--risk takes ${RISK_LEVELS.join(", ")}, got ${v}`);
  return v;
}

export function joinAgent(
  name: string,
  o: {
    role?: string;
    class?: string;
    risk?: string;
    machines?: string;
    sudo?: string;
  } = {},
): RosterAgent {
  if (!NAME.test(name)) throw new RosterError(`invalid agent name: ${name}`);
  const list = readRoster();
  if (list.some((a) => a.name === name))
    throw new RosterError(`agent ${name} already joined`);
  const agent: RosterAgent = {
    name,
    role: o.role ?? null,
    class: o.class ?? null,
    risk: o.risk !== undefined ? risk(o.risk) : "medium",
    lead: false,
    autorestart: false,
    desc: "",
    skills: [],
    machines: o.machines !== undefined ? names(o.machines) : [],
    sudo: o.sudo !== undefined ? names(o.sudo) : [],
    joined_at: new Date().toISOString(),
  };
  list.push(agent);
  writeRoster(list);
  return agent;
}

export function setLead(list: RosterAgent[], name: string): void {
  for (const a of list) a.lead = a.name === name;
}

export function runRosterCommand(
  sub: string,
  args: string[],
  io: { out: (l: string) => void; err: (l: string) => void },
): number {
  const { out, err } = io;
  const p = parseArgs(
    args,
    [
      "role",
      "class",
      "risk",
      "lead",
      "autorestart",
      "desc",
      "skills",
      "template",
      "machines",
      "sudo",
    ],
    ["json"],
  );
  if (p.error) {
    err(`fleetctl agent ${sub}: ${p.error}`);
    return 1;
  }
  const json = p.flags.has("json");
  const name = p.positional[0];
  const fail = (m: string) => {
    err(`fleetctl agent ${sub}: ${m}`);
    return 1;
  };
  try {
    switch (sub) {
      case "join": {
        if (name === undefined || p.positional.length !== 1)
          return fail("a name is needed");
        const a = joinAgent(name, {
          role: flagString(p.flags, "role"),
          class: flagString(p.flags, "class"),
          risk: flagString(p.flags, "risk"),
          machines: flagString(p.flags, "machines"),
          sudo: flagString(p.flags, "sudo"),
        });
        out(json ? JSON.stringify(a, null, 2) : a.name);
        return 0;
      }
      case "set": {
        if (name === undefined || p.positional.length !== 1)
          return fail("a name is needed");
        const list = readRoster();
        const a = need(list, name);
        const r = flagString(p.flags, "risk");
        const l = flagString(p.flags, "lead");
        const ar = flagString(p.flags, "autorestart");
        const d = flagString(p.flags, "desc");
        const m = flagString(p.flags, "machines");
        const su = flagString(p.flags, "sudo");
        if (r !== undefined) a.risk = risk(r);
        if (m !== undefined) a.machines = names(m);
        if (su !== undefined) a.sudo = names(su);
        if (ar !== undefined) a.autorestart = onOff("autorestart", ar);
        if (d !== undefined) a.desc = d;
        if (l !== undefined) {
          if (onOff("lead", l)) setLead(list, name);
          else a.lead = false;
        }
        writeRoster(list);
        out(json ? JSON.stringify(a, null, 2) : "ok");
        return 0;
      }
      case "list": {
        const list = readRoster();
        if (json) out(JSON.stringify(list, null, 2));
        else if (list.length === 0) out("no agents joined");
        else
          for (const a of list)
            out(
              `${a.name.padEnd(16)} ${(a.role ?? "-").padEnd(12)} ${(a.class ?? "-").padEnd(10)} risk=${a.risk}${a.lead ? " lead" : ""}`,
            );
        return 0;
      }
      case "rm":
      case "remove": {
        if (name === undefined || p.positional.length !== 1)
          return fail("a name is needed");
        const list = readRoster();
        need(list, name);
        writeRoster(list.filter((a) => a.name !== name));
        out(`removed ${name}`);
        return 0;
      }
      case "lead": {
        const list = readRoster();
        if (name !== undefined) {
          need(list, name);
          setLead(list, name);
          writeRoster(list);
        }
        const lead = list.find((a) => a.lead) ?? null;
        if (json) out(JSON.stringify({ lead: lead?.name ?? null }, null, 2));
        else out(lead ? lead.name : "no lead");
        return 0;
      }
      case "card": {
        const list = readRoster();
        const skills = flagString(p.flags, "skills");
        const d = flagString(p.flags, "desc");
        const tpl = flagString(p.flags, "template");
        if (
          name !== undefined &&
          (skills !== undefined || d !== undefined || tpl !== undefined)
        ) {
          const a = need(list, name);
          if (tpl !== undefined) {
            if (tpl === "none") delete a.template;
            else if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(tpl))
              throw new RosterError(
                `--template: not an agent template slug: "${tpl}" (fleetctl agent template list)`,
              );
            else a.template = tpl;
          }
          if (skills !== undefined) {
            try {
              a.skills = parseSkillNames(skills);
            } catch (e) {
              if (e instanceof SkillError) throw new RosterError(e.message);
              throw e;
            }
          }
          if (d !== undefined) a.desc = d;
          writeRoster(list);
        }
        const shown = name === undefined ? list : [need(list, name)];
        const cards = shown.map((a) => ({
          name: a.name,
          role: a.role,
          skills: a.skills,
          desc: a.desc,
          ...(a.template === undefined ? {} : { template: a.template }),
        }));
        if (json)
          out(JSON.stringify(name === undefined ? cards : cards[0], null, 2));
        else if (cards.length === 0) out("no agents joined");
        else
          for (const c of cards)
            out(
              `${c.name}: skills ${c.skills.length ? c.skills.join(", ") : "(none)"}${"template" in c ? ` | template ${c.template}` : ""}${c.desc ? ` | ${c.desc}` : ""}`,
            );
        return 0;
      }
    }
  } catch (e) {
    if (e instanceof RosterError) return fail(e.message);
    throw e;
  }
  err(ROSTER_USAGE);
  return 1;
}
