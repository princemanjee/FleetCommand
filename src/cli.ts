#!/usr/bin/env bun
import { homedir } from "node:os";
import { CharterError, loadCharter } from "./charter.ts";
import { berthMain } from "./berth-cli.ts";
import { CommissionError, commission } from "./commission.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { getVersion } from "./version.ts";

/** Run the command line and return the process exit code. */
export function main(
  args: string[],
  out: (line: string) => void = console.log,
  err: (line: string) => void = console.error,
): number {
  if (args.includes("--version") || args.includes("-v")) {
    out(getVersion());
    return 0;
  }
  if (args[0] === "berth") return berthMain(args.slice(1), out, err);
  if (args[0] === "commission") {
    if (args.length > 2) {
      err("Usage: fleetctl commission [path]");
      return 1;
    }
    try {
      const { root, changes } = commission(args[1] ?? ".");
      if (changes.length === 0)
        out(`no changes: ${root} is already commissioned`);
      else for (const c of changes) out(c);
      return 0;
    } catch (e) {
      if (e instanceof CommissionError) {
        err(`fleetctl commission: ${e.message}`);
        return 1;
      }
      throw e;
    }
  }
  if (args[0] === "charter") {
    if (args[1] !== "check" || args.length > 3) {
      err("Usage: fleetctl charter check [path]");
      return 1;
    }
    try {
      const { file } = loadCharter(args[2] ?? ".", { home: homedir() });
      out(`charter ok: ${file}`);
      return 0;
    } catch (e) {
      if (e instanceof CharterError) {
        for (const problem of e.problems)
          err(`fleetctl charter check: ${problem}`);
        return 1;
      }
      throw e;
    }
  }
  if (args[0] === "spacedock") {
    const sub = args[1];
    if (sub === "ls" || sub === "list") {
      const rest = args.slice(2);
      const isJson = rest.includes("--json");
      const list = listSpacedocks();
      if (isJson) {
        out(JSON.stringify(list, null, 2));
      } else {
        if (list.length === 0) {
          out("no spacedocks registered");
        } else {
          for (const s of list) {
            const flag = s.exists ? "" : " (missing)";
            out(`${s.name.padEnd(20)} ${s.path}${flag}`);
          }
        }
      }
      return 0;
    }
    err("Usage: fleetctl spacedock ls [--json]");
    return 1;
  }
  out(
    "Usage: fleetctl --version | commission [path] | charter check [path] | spacedock ls [--json] | berth get|return|ls",
  );
  return args.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
