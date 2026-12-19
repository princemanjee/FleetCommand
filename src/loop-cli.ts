// `fleetctl loop add|list|rm` (task P19.SS1.SH1.T1). Adding or removing a loop is for the owner, or the
// First Mate on his order: from a Commander's terminal or isolated copy it is refused.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { LoopDef, ShipClass } from "./charter.ts";
import { SHIP_CLASSES } from "./charter.ts";
import { ScheduleError } from "./loop-schedule.ts";
import { addLoop, listLoops, removeLoop } from "./loops.ts";
import { assertNotAgent, type PlanCommandOptions } from "./plan-command.ts";
import { findRepoRoot } from "./plan-store.ts";

export const LOOP_USAGE = `Usage: fleetctl loop add "<schedule>" "<Task template>" [--id NAME] [--class C] [--model M] [--budget USD] [--root DIR]
       fleetctl loop add "<schedule>" --workflow FILE [--id NAME] [--budget USD] [--root DIR]
       fleetctl loop list [--json] [--root DIR]
       fleetctl loop rm <id> [--root DIR]
  <schedule> is "every 5 minutes" (also hours, days) or a five-field cron line (UTC). --budget is the most the
  loop's runs may spend in 24 hours; a loop over it is held. --workflow names a workflow script (relative to
  the repository) as the template: each run is a run of that workflow, with --budget as its budget too.
  Only the owner, or the First Mate on his order, adds loops.`;

export type LoopCommandOptions = Pick<
  PlanCommandOptions,
  "out" | "err" | "home" | "env" | "callerRole" | "cwd" | "platform"
>;

const VALUE_FLAGS = ["id", "class", "model", "budget", "root", "workflow"];

export async function runLoopCommand(
  args: string[],
  o: LoopCommandOptions,
): Promise<number> {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") json = true;
    else if (a.startsWith("--")) {
      const key = a.slice(2);
      const v = args[++i];
      if (!VALUE_FLAGS.includes(key) || v === undefined) {
        o.err(
          VALUE_FLAGS.includes(key)
            ? `option ${a} needs a value`
            : `unknown option ${a}`,
        );
        o.err(LOOP_USAGE);
        return 1;
      }
      flags.set(key, v);
    } else positional.push(a);
  }
  const verb = positional.shift();
  const cwd = o.cwd ?? process.cwd();
  try {
    const root = findRepoRoot(flags.get("root") ?? cwd, { home: o.home });
    if (verb === "list" && positional.length === 0) {
      const loops = listLoops(root, { home: o.home });
      if (json) o.out(JSON.stringify(loops, null, 2));
      else if (loops.length === 0) o.out("no loops");
      else
        for (const l of loops)
          o.out(
            `${l.id}  ${l.schedule}  ${l.ship_class ?? "default class"}  ${l.model ?? "default model"}  ${l.budget_usd === undefined ? "no budget" : `$${l.budget_usd}/day`}  ${l.workflow === undefined ? l.task.split("\n")[0] : `workflow ${l.workflow}`}`,
          );
      return 0;
    }
    const workflow = flags.get("workflow");
    if (
      verb === "add" &&
      positional.length === (workflow === undefined ? 2 : 1)
    ) {
      await assertNotAgent(
        "add loops",
        cwd,
        (o.platform ?? process.platform) as "win32" | "linux" | "darwin",
        {
          out: o.out,
          err: o.err,
          home: o.home,
          env: o.env,
          callerRole: o.callerRole,
        },
      );
      const [schedule, task = ""] = positional as [string, string?];
      if (workflow !== undefined) {
        const file = resolve(root, workflow);
        if (!existsSync(file))
          throw new Error(`--workflow: no script at ${file}`);
        const { readWorkflowMeta } = await import("./workflow-sandbox.ts");
        await readWorkflowMeta(readFileSync(file, "utf8"));
      }
      const cls = flags.get("class");
      if (
        cls !== undefined &&
        !(SHIP_CLASSES as readonly string[]).includes(cls)
      )
        throw new Error(`--class: expected one of ${SHIP_CLASSES.join(", ")}`);
      const budget = flags.get("budget");
      if (budget !== undefined && !(Number(budget) > 0))
        throw new Error("--budget: expected a positive number of dollars");
      const existing = listLoops(root, { home: o.home });
      let id = flags.get("id");
      if (id === undefined) {
        let n = existing.length + 1;
        while (existing.some((l) => l.id === `loop-${n}`)) n++;
        id = `loop-${n}`;
      }
      const def: LoopDef = {
        id,
        schedule,
        task,
        ...(workflow === undefined ? {} : { workflow }),
        ...(cls === undefined ? {} : { ship_class: cls as ShipClass }),
        ...(flags.get("model") === undefined
          ? {}
          : { model: flags.get("model") as string }),
        ...(budget === undefined ? {} : { budget_usd: Number(budget) }),
      };
      addLoop(root, def);
      o.out(`added loop ${id}: ${schedule}`);
      return 0;
    }
    if (verb === "rm" && positional.length === 1) {
      await assertNotAgent(
        "add loops",
        cwd,
        (o.platform ?? process.platform) as "win32" | "linux" | "darwin",
        {
          out: o.out,
          err: o.err,
          home: o.home,
          env: o.env,
          callerRole: o.callerRole,
        },
      );
      if (!removeLoop(root, positional[0] as string))
        throw new Error(`no loop named ${positional[0]}`);
      o.out(`removed loop ${positional[0]}`);
      return 0;
    }
    o.err(LOOP_USAGE);
    return 1;
  } catch (e) {
    o.err(
      `fleetctl loop ${verb ?? ""}: ${e instanceof ScheduleError ? `schedule: ${e.message}` : (e as Error).message}`,
    );
    return 1;
  }
}
