// `fleetctl project proposal show|set|approve` (spec parts 4.4 and 4.5). Wired in by
// src/project-cli.ts.
import { refuseAgent } from "./agent-guard.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { normalizePath, type Platform } from "./paths.ts";
import { type HomePullResult, pullFromHome } from "./plan-home.ts";
import type { ProjectIo } from "./project-cli.ts";
import { completeApproval } from "./project-new-plan.ts";
import type { Proposal, ProposalEntry } from "./project-proposal.ts";
import { approveProposal } from "./project-proposal-approve.ts";
import {
  type Change,
  ChangeError,
  changeProposal,
  readProposal,
  type StoredProposal,
} from "./project-proposal-store.ts";

const USAGE = `Usage: fleetctl project proposal show <name> [--json]
       fleetctl project proposal set <name> rename <number> <title>
       fleetctl project proposal set <name> drop <number>
       fleetctl project proposal set <name> move <number> <to number>
       fleetctl project proposal set <name> merge <number> <into number>
       fleetctl project proposal set <name> split <number> <new title> [--take <number> ...]
       fleetctl project proposal set <name> add area <title> --feature <title> --left|--done <work>
       fleetctl project proposal set <name> add feature <area number> <title> --left|--done <work>
       fleetctl project proposal set <name> add left|done <feature number> <title>
           (add also takes --from <source> ..., --unsure <why>, and --date YYYY-MM-DD for done work)
       fleetctl project proposal approve <name>
A number is the one show prints: 2 is an area, 2.1 a feature, 2.1.d1 done work, 2.1.l1 work left.`;

const FLAGS = [
  "--take",
  "--from",
  "--unsure",
  "--date",
  "--feature",
  "--left",
  "--done",
];

class UsageError extends Error {}

function parse(args: string[]) {
  const words: string[] = [];
  const flags = new Map<string, string[]>();
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") json = true;
    else if (FLAGS.includes(a)) {
      const value = args[++i];
      if (value === undefined) throw new UsageError(`${a} needs a value`);
      flags.set(a, [...(flags.get(a) ?? []), value]);
    } else if (a.startsWith("--")) throw new UsageError(`unknown option ${a}`);
    else words.push(a);
  }
  return { words, flags, json };
}

/** The folder of the project with this name, or at this path. */
function projectRoot(name: string): string {
  const all = listSpacedocks();
  let hits = all.filter((s) => s.name === name);
  if (hits.length === 0) {
    const path = normalizePath(name, {
      platform: process.platform as Platform,
    });
    hits = all.filter((s) => s.path === path);
  }
  if (hits.length > 1)
    throw new ChangeError(
      `${name} is ambiguous: name one by its path: ${hits.map((h) => h.path).join(", ")}`,
    );
  const s = hits[0];
  if (s === undefined) throw new ChangeError(`no project named ${name}`);
  return s.path;
}

const line = (number: string, e: ProposalEntry, note = ""): string =>
  `${number} ${e.title}${note}  [from: ${e.from.join(", ")}]${e.sure ? "" : `  (not sure: ${e.why})`}`;

const NOTE = { there: "", new: " (not there yet)", gone: " (removed since)" };

/** The three lists, each entry under the number `set` takes. */
function lists(p: Proposal): string[] {
  const there: string[] = [];
  const done: string[] = [];
  const left: string[] = [];
  p.areas.forEach((area, i) => {
    there.push(`  ${line(`${i + 1}`, area)}`);
    area.features.forEach((f, k) => {
      const at = `${i + 1}.${k + 1}`;
      there.push(`    ${line(at, f, NOTE[f.state])}`);
      f.done.forEach((w, n) => {
        done.push(`  ${line(`${at}.d${n + 1}`, w, ` (${w.date})`)}`);
      });
      f.left.forEach((w, n) => {
        left.push(`  ${line(`${at}.l${n + 1}`, w)}`);
      });
    });
  });
  const none = ["  nothing"];
  return [
    "What is there",
    ...there,
    "What is done",
    ...(done.length > 0 ? done : none),
    "What is left",
    ...(left.length > 0 ? left : none),
  ];
}

function show(stored: StoredProposal, json: boolean, io: ProjectIo): void {
  if (json) io.out(JSON.stringify(stored.proposal, null, 2));
  else for (const l of lists(stored.proposal)) io.out(l);
  // Kept off stdout under --json, which is the proposal and nothing else.
  if (stored.alsoChanged.length > 0)
    (json ? io.err : io.out)(
      `note: this proposal was also changed on ${stored.alsoChanged.join(", ")}, and that change is not in the one shown`,
    );
}

/** Gate 2: the owner's word that the proposal is the plan. Nothing in it starts before his `task authorize`. */
async function approve(
  root: string,
  io: ProjectIo,
  pull: (root: string) => Promise<HomePullResult>,
): Promise<void> {
  await refuseAgent("approves a proposal", {
    ...(io.cwd === undefined ? {} : { cwd: io.cwd }),
    ...(io.home === undefined ? {} : { home: io.home }),
  });
  // Not the plan home: the home's plan first, so the new ids are free there too.
  const pulled = await pull(root);
  if (pulled.state === "timed-out" || pulled.state === "failed")
    throw new ChangeError(pulled.line);
  const others = readProposal(root)?.alsoChanged ?? [];
  const r = await approveProposal(root, {
    actor: (process.env.FLEET_AGENT ?? "").trim() || "owner",
  });
  // Also when nothing changed: an approval cut short here is finished by approving again.
  await completeApproval(root, {
    err: (l) => io.err(`fleetctl project proposal: ${l}`),
  });
  if (!r.changed) {
    io.out("this proposal is already in the plan: nothing changed");
    return;
  }
  const { epic, feature, task } = r.added;
  io.out(
    `approved: the proposal is in the plan. Added: Planets ${epic}, Space Stations ${feature}, Missions ${task}`,
  );
  for (const d of r.differ)
    io.out(
      `note: ${d.id} "${d.title}" is ${d.plan} in the plan and not in the proposal: left as it is`,
    );
  if (others.length > 0)
    io.out(
      `note: the proposal was also changed on ${others.join(", ")}, and that change was not approved`,
    );
  io.out(
    "nothing new starts before the owner's go: fleetctl task authorize <a Planet, Space Station, Ship or Mission>",
  );
}

/** The change the words after `set <name>` ask for. */
function changeOf(words: string[], flags: Map<string, string[]>): Change {
  const [op, ...rest] = words;
  const one = (flag: string) => flags.get(flag)?.at(-1);
  const takes = (n: number, ...allowed: string[]) => {
    if (rest.length !== n) throw new UsageError(`${op} takes ${n} words`);
    const odd = [...flags.keys()].find((f) => !allowed.includes(f));
    if (odd !== undefined) throw new UsageError(`${op} does not take ${odd}`);
    return rest as [string, string, string];
  };
  if (op === "rename") {
    const [ref, title] = takes(2);
    return { op, ref, title };
  }
  if (op === "drop") return { op, ref: takes(1)[0] };
  if (op === "move") {
    const [ref, to] = takes(2);
    return { op, ref, to };
  }
  if (op === "merge") {
    const [ref, into] = takes(2);
    return { op, ref, into };
  }
  if (op === "split") {
    const [ref, title] = takes(2, "--take");
    return { op, ref, title, take: flags.get("--take") ?? [] };
  }
  if (op !== "add") throw new UsageError("");
  const kind = rest[0];
  if (
    kind !== "area" &&
    kind !== "feature" &&
    kind !== "done" &&
    kind !== "left"
  )
    throw new UsageError("add takes area, feature, done or left");
  const allowed = ["--from", "--unsure"];
  if (kind === "area") allowed.push("--feature", "--left", "--done", "--date");
  if (kind === "feature") allowed.push("--left", "--done", "--date");
  if (kind === "done") allowed.push("--date");
  const got = takes(kind === "area" ? 2 : 3, ...allowed);
  const date = one("--date");
  const finished = one("--done");
  const open = one("--left");
  const unsure = one("--unsure");
  const feature = one("--feature");
  const title = finished ?? open;
  return {
    op,
    kind,
    ...(kind === "area" ? { title: got[1] } : { to: got[1], title: got[2] }),
    // Nobody is named as the source unless an agent is known or it is said.
    from: flags.get("--from") ?? [
      `added by ${process.env.FLEET_COMMANDER_TASK || "not known"}`,
    ],
    ...(unsure === undefined ? {} : { unsure }),
    ...(date === undefined ? {} : { date }),
    ...(feature === undefined ? {} : { feature }),
    ...(title === undefined
      ? {}
      : {
          work: {
            title,
            ...(finished === undefined ? {} : { date: date ?? "" }),
          },
        }),
  } as Change;
}

export async function runProjectProposal(
  args: string[],
  io: ProjectIo,
  o: { pull?: (root: string) => Promise<HomePullResult> } = {},
): Promise<number> {
  const [verb, ...rest] = args;
  try {
    const { words, flags, json } = parse(rest);
    const [name, ...change] = words;
    if (
      (verb !== "show" && verb !== "set" && verb !== "approve") ||
      name === undefined
    )
      throw new UsageError("");
    const root = projectRoot(name);
    if (readProposal(root) === undefined)
      throw new ChangeError(`${name} has no proposal`);
    if (verb === "approve") {
      if (change.length > 0 || flags.size > 0 || json)
        throw new UsageError("approve takes the project and nothing else");
      await approve(root, io, o.pull ?? pullFromHome);
      return 0;
    }
    if (verb === "set") {
      await changeProposal(root, changeOf(change, flags));
      io.out("ok");
      return 0;
    }
    if (change.length > 0 || flags.size > 0) throw new UsageError("");
    show(readProposal(root) as StoredProposal, json, io);
    return 0;
  } catch (e) {
    if (e instanceof UsageError) {
      if (e.message !== "") io.err(`fleetctl project proposal: ${e.message}`);
      io.err(USAGE);
      return 1;
    }
    io.err(`fleetctl project proposal: ${(e as Error).message}`);
    return 1;
  }
}
