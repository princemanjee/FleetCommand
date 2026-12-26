// The part of `fleetctl services` that chooses machines (task P27.SS1.SH2.T1):
//
//   choices   which machines can run each service, and why the others cannot
//   set       choose the primary and the backup of a service, and set it up there
//   progress  how far a `set` is (FleetView reads it while one runs)
//   add       put a service into the list, or change how it is made
//   facts, merge, probe, data, read, join, leave -   what one machine's fleetctl asks another's, on standard input
import { spawn } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { listSpacedocks } from "./fleet-home.ts";
import { appendEvent } from "./ledger.ts";
import {
  parseServices,
  probe,
  type Runner,
  type ServiceDef,
  type ServicesFile,
} from "./mac-services.ts";
import { readSecret, storeSecret } from "./secret-store.ts";
import { selfCommand } from "./self-command.ts";
import { hereIn } from "./services.ts";
import {
  type DataDocker,
  type DataRequest,
  dataPart,
} from "./services-data.ts";
import { type FactsRequest, readFacts } from "./services-facts.ts";
import {
  namesHere,
  runHere,
  type ServicesFleet,
  syncList,
} from "./services-fleet.ts";
import { type JoinRequest, joinFleet, leaveFleet } from "./services-join.ts";
import { type ReadRequest, readServicesHere } from "./services-read.ts";
import {
  type Change,
  choices,
  type Plan,
  planChange,
  runSteps,
  type SetupContext,
  type StepNow,
} from "./services-setup.ts";
import {
  mergeLists,
  packet,
  readList,
  stamped,
  takePacket,
  writeList,
} from "./services-store.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const CHOOSE_COMMANDS = [
  "choices",
  "set",
  "progress",
  "add",
  "facts",
  "merge",
  "data",
  "read",
  "join",
  "leave",
];

export const CHOOSE_USAGE = [
  "       fleetctl services choices [--json]   (which machines can run each service, and why not)",
  "       fleetctl services set <name> [--primary <machine>] [--backup <machine>|none] [--dry-run] [--background] [--json]",
  "       fleetctl services progress <name> [--json]",
  "       fleetctl services add <file.json>|-   (one service, or a list of them)",
].join("\n");

export interface ChooseOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  fleetHome: string;
  fleet: () => Promise<ServicesFleet>;
  readStdin?: () => string;
  /** The Docker `data` works with (tests give a made-up one). */
  docker?: DataDocker;
  run: Runner;
  sleep?: (ms: number) => Promise<void>;
  probeWithinMs?: number;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ------------------------------------------------------------ how far a change is

export interface Progress {
  service: string;
  primary: string | null;
  backup: string | null;
  at: string;
  pid: number;
  state: "running" | "done" | "failed";
  why: string;
  steps: StepNow[];
}

const progressPath = (fleetHome: string, name: string) =>
  join(fleetHome, "services", "setup", `${name}.json`);

function writeProgress(fleetHome: string, p: Progress): void {
  const f = progressPath(fleetHome, p.service);
  mkdirSync(join(fleetHome, "services", "setup"), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, JSON.stringify(p));
  renameSync(tmp, f);
}

function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
}

/** The last change of this service from this machine; one whose program ended in the middle is a failed one. */
export function readProgress(
  fleetHome: string,
  name: string,
): Progress | undefined {
  let p: Progress;
  try {
    p = JSON.parse(readFileSync(progressPath(fleetHome, name), "utf8"));
  } catch {
    return undefined;
  }
  if (p.state === "running" && !runs(p.pid)) {
    const stopped = p.steps.find(
      (s) => /^Stop the old one/.test(s.text) && s.state === "done",
    );
    return {
      ...p,
      state: "failed",
      why: `The program that did it ended in the middle, so nothing was put back. Look at the last step, then choose again.${
        stopped
          ? ` The old one is stopped${stopped.text.slice("Stop the old one".length)} and its data is there: start it there with docker start.`
          : ""
      }`,
    };
  }
  return p;
}

// ------------------------------------------------------------ the commands

/** What `args` choose, or a sentence why they choose nothing. */
function changeOf(args: string[]): Change | string {
  const value = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i < 0 ? undefined : (args[i + 1] ?? "");
  };
  const primary = value("--primary");
  const backup = value("--backup");
  for (const [flag, v] of [
    ["--primary", primary],
    ["--backup", backup],
  ] as const)
    if (v === "" || v?.startsWith("--")) return `${flag} needs a machine`;
  if (primary === undefined && backup === undefined)
    return "choose --primary <machine>, --backup <machine>, or both";
  return {
    ...(primary === undefined ? {} : { primary }),
    ...(backup === undefined
      ? {}
      : { backup: backup === "none" ? null : backup }),
  };
}

async function record(
  fleetHome: string,
  file: ServicesFile | undefined,
  data: Record<string, unknown>,
): Promise<void> {
  const name = file?.chat ?? "FleetCommand";
  const sd = listSpacedocks({ fleetHome }).find(
    (s) => s.name === name && s.exists,
  );
  if (sd === undefined) return;
  const who = userInfo().username;
  await appendEvent(sd.path, {
    kind: "service.set",
    actor: who,
    data: { ...data, who },
  });
}

/** Start the same command on its own, so it goes on when the window that asked is closed. */
function inBackground(args: string[], fleetHome: string, name: string): void {
  mkdirSync(join(fleetHome, "services", "setup"), { recursive: true });
  const log = openSync(
    join(fleetHome, "services", "setup", `${name}.log`),
    "w",
  );
  try {
    const [cmd, ...lead] = selfCommand();
    const child = spawn(
      cmd as string,
      [...lead, "services", ...args.filter((a) => a !== "--background")],
      {
        detached: true,
        stdio: ["ignore", log, log],
        windowsHide: true,
        env: { ...process.env, FLEET_HOME: fleetHome },
      },
    );
    writeProgress(fleetHome, {
      service: name,
      primary: null,
      backup: null,
      at: new Date().toISOString(),
      pid: child.pid ?? 0,
      state: "running",
      why: "",
      steps: [],
    });
    child.unref();
  } finally {
    closeSync(log);
  }
}

function planView(p: Plan) {
  return {
    service: p.service,
    together: p.together,
    from: p.from,
    primary: p.to,
    backup: p.backup,
    refused: p.refused ?? null,
    notes: p.notes,
    steps: p.steps.map((s) => s.text),
  };
}

async function runSet(
  args: string[],
  o: ChooseOptions,
  c: SetupContext,
): Promise<number> {
  const name = args[1] as string;
  const json = args.includes("--json");
  const change = changeOf(args) as Change;
  const dry = args.includes("--dry-run");
  const { fleetHome } = c;
  const start = { service: name, at: new Date().toISOString() };
  const see = (
    state: Progress["state"],
    p: Plan,
    steps: StepNow[],
    why = "",
  ) => {
    if (!dry)
      writeProgress(fleetHome, {
        ...start,
        primary: p.to,
        backup: p.backup,
        pid: process.pid,
        state,
        why,
        steps,
      });
  };
  // The newest list first: another machine may have changed it.
  await syncList(fleetHome, c.fleet);
  const plan = await planChange(c, name, change);
  if (dry) {
    if (json) o.out(JSON.stringify(planView(plan)));
    else {
      for (const n of plan.notes) o.out(n);
      for (const [i, s] of plan.steps.entries()) o.out(`${i + 1}. ${s.text}`);
      if (!plan.refused && !plan.steps.length) o.out("nothing to change");
      if (plan.refused) o.err(plan.refused);
      else if (plan.steps.length) o.out("dry run: nothing was changed");
    }
    return plan.refused && !json ? 1 : 0;
  }
  if (plan.refused) {
    see("failed", plan, [], plan.refused);
    o.err(plan.refused);
    return 1;
  }
  // Two changes of one group at once would undo each other's steps.
  const other = plan.together.find((n) => {
    const p = n === name ? undefined : readProgress(fleetHome, n);
    return p?.state === "running";
  });
  if (other !== undefined) {
    const why = `${other} is being set up now, and ${name} moves with it; wait until that is done`;
    see("failed", plan, [], why);
    o.err(why);
    return 1;
  }
  if (!plan.steps.length) {
    see("done", plan, []);
    o.out("nothing to change");
    return 0;
  }
  let shown = 0;
  const r = await runSteps(plan.steps, (now) => {
    see("running", plan, now);
    // Each finished step once; what is put back is said at the end.
    const s = now[shown];
    if (s && s.state !== "waiting" && s.state !== "running") {
      shown++;
      o.out(`${shown}. ${s.text}: ${s.result}`);
    }
  });
  see(r.ok ? "done" : "failed", plan, r.steps, r.why);
  await record(fleetHome, readList(fleetHome), {
    service: name,
    from: plan.from,
    primary: plan.to,
    backup: plan.backup,
    done: r.ok,
    ...(r.ok ? {} : { why: r.why }),
  }).catch((e) => o.err(`it is not in the ledger: ${message(e)}`));
  if (!r.ok) {
    o.err(r.why);
    return 1;
  }
  // The new primary's own check, so every list shows it as it is now.
  if (plan.to !== null && plan.to !== plan.from) {
    await c.fleet.fleetctl(plan.to, ["services", "check", "--json"], {
      timeoutMs: 60_000,
    });
    await syncList(fleetHome, c.fleet);
  }
  o.out(
    `${plan.together.join(", ")} ${plan.together.length > 1 ? "run" : "runs"} on ${plan.to}${plan.backup ? `, its backup is ${plan.backup}` : ""}`,
  );
  return 0;
}

/** One service, or a list of them, from a file or standard input, into the list; one that is there is changed. */
function addServices(text: string, fleetHome: string): string[] {
  const raw = JSON.parse(text) as unknown;
  const rows = Array.isArray(raw)
    ? raw
    : ((raw as { services?: unknown[] })?.services ?? [raw]);
  // A new service is set up nowhere until its machine is chosen.
  const given = parseServices(
    JSON.stringify({
      services: (rows as ServiceDef[]).map((r) =>
        r?.host === undefined && r?.primary === undefined
          ? { ...r, primary: null }
          : r,
      ),
    }),
    "the new service",
    fleetHome,
  ).services;
  const f = readList(fleetHome) ?? { services: [] };
  const by = hereIn(f.machines, { fleetHome });
  const next = given.map((s) => {
    const was = f.services.find((x) => x.name === s.name);
    if (was === undefined) return stamped(s, by);
    // Its machines are changed with `services set`, which also sets it up there.
    const { host: _h, primary: _p, backup: _b, ...rest } = s;
    return stamped(
      {
        ...rest,
        ...(was.primary === null ? { primary: null } : { host: was.host }),
        ...(was.backup ? { backup: was.backup } : {}),
      },
      by,
      was.changed,
    );
  });
  writeList(fleetHome, mergeLists(f, { services: next }));
  return next.map((s) => s.name);
}

/** Runs one of CHOOSE_COMMANDS. */
export async function runChooseCommand(
  args: string[],
  o: ChooseOptions,
): Promise<number> {
  const { fleetHome } = o;
  const json = args.includes("--json");
  const stdin = () => (o.readStdin ?? (() => readFileSync(0, "utf8")))();
  try {
    if (args[0] === "facts") {
      const q = JSON.parse(stdin()) as FactsRequest;
      const run = async (argv: string[], timeoutMs: number) =>
        runHere(argv, { timeoutMs });
      o.out(JSON.stringify(await readFacts(q, fleetHome, run)));
      return 0;
    }
    if (args[0] === "data") {
      const q = JSON.parse(stdin()) as DataRequest;
      o.out(JSON.stringify(await dataPart(q, fleetHome, o.docker)));
      return 0;
    }
    if (args[0] === "read") {
      const q = JSON.parse(stdin()) as ReadRequest;
      const run = o.docker?.run ?? ((a) => runHere(["docker", ...a]));
      const got = await readServicesHere(q, {
        docker: run,
        keep: async (name, value) => {
          const had = await readSecret(name, { fleetHome }).catch(() => null);
          if (had !== value)
            await storeSecret(name, value, { fleetHome, kind: "setting" });
        },
      });
      o.out(JSON.stringify(got));
      return 0;
    }
    if (args[0] === "join" || args[0] === "leave") {
      const q = JSON.parse(stdin()) as JoinRequest;
      const d = { run: o.run, ...(o.sleep ? { sleep: o.sleep } : {}) };
      const did =
        args[0] === "join"
          ? await joinFleet(q, d)
          : leaveFleet(
              q.machines.map((m) => m.name),
              d,
            );
      o.out(JSON.stringify(did));
      return 0;
    }
    if (args[0] === "merge") {
      takePacket(fleetHome, JSON.parse(stdin()));
      o.out(
        JSON.stringify({
          ...(packet(fleetHome) ?? { list: null, checks: [] }),
          names: namesHere(fleetHome),
        }),
      );
      return 0;
    }
    if (args[0] === "progress") {
      const p = args[1] ? readProgress(fleetHome, args[1]) : undefined;
      if (json) o.out(JSON.stringify(p ?? null));
      else if (p === undefined) o.out("nothing was set up from this machine");
      else {
        for (const s of p.steps)
          o.out(`${s.state.padEnd(8)} ${s.text}${s.result && `: ${s.result}`}`);
        o.out(`${p.state}${p.why && `: ${p.why}`}`);
      }
      return 0;
    }
  } catch (e) {
    o.err(message(e));
    return 1;
  }

  if (args[0] === "set") {
    const name = args[1];
    if (!name || name.startsWith("--")) {
      o.err(
        "say which service: fleetctl services set <name> --primary <machine>",
      );
      return 1;
    }
    const change = changeOf(args);
    if (typeof change === "string") {
      o.err(change);
      return 1;
    }
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
      o.err(`no service named ${name} in the list`);
      return 1;
    }
    const now = readProgress(fleetHome, name);
    if (
      !args.includes("--dry-run") &&
      now?.state === "running" &&
      now.pid !== process.pid
    ) {
      o.err(`${name} is being set up now; wait until that is done`);
      return 1;
    }
    if (args.includes("--background")) {
      inBackground(args, fleetHome, name);
      o.out(json ? JSON.stringify({ started: true }) : "started");
      return 0;
    }
  }

  const fleet = await o.fleet();
  try {
    const c: SetupContext = {
      fleetHome,
      fleet,
      ...(o.sleep ? { sleep: o.sleep } : {}),
      ...(o.probeWithinMs === undefined
        ? {}
        : { probeWithinMs: o.probeWithinMs }),
    };
    if (args[0] === "add") {
      if (!args[1]) {
        o.err("say which file: fleetctl services add <file.json>, or - ");
        return 1;
      }
      await syncList(fleetHome, fleet);
      const names = addServices(
        args[1] === "-" ? stdin() : readFileSync(args[1], "utf8"),
        fleetHome,
      );
      const missed = await syncList(fleetHome, fleet);
      o.out(`in the list: ${names.join(", ")}`);
      for (const m of missed) o.out(`${m.name} does not have it yet: ${m.why}`);
      return 0;
    }
    if (args[0] === "set") return await runSet(args, o, c);
    await syncList(fleetHome, fleet);
    const v = await choices(c);
    if (json) o.out(JSON.stringify(v));
    else
      for (const s of v.services) {
        o.out(
          `${s.name}: primary ${s.primary ?? "none"}, backup ${s.backup ?? "none"}`,
        );
        for (const x of s.choices)
          if (x.machine !== s.primary)
            o.out(`  ${x.machine}: ${x.ok ? "can run it" : x.why}`);
      }
    return 0;
  } catch (e) {
    o.err(message(e));
    return 1;
  } finally {
    fleet.close();
  }
}

/** `services probe -`: a service another machine sends, asked on this one. */
export function probeSent(text: string, run: Runner, fleetHome: string) {
  const f = parseServices(
    JSON.stringify({ services: [JSON.parse(text)] }),
    "the service sent",
    fleetHome,
  );
  return probe(f.services[0] as ServiceDef, run);
}
