// Hooks in the `.claude/settings.json` of a folder FleetCommand starts an agent in: the First Mate's (src/hq.ts) and the
// Orchestrator's (src/orchestrator.ts).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { joinPath, type Platform, stripBom } from "./paths.ts";
import { refuseRealWrite } from "./test-guard.ts";

/**
 * Puts each `[event, command]` in the folder's settings as a hook, keeping every other setting and hook, and adding
 * nothing a second time. True when something was added.
 */
export function addHooks(
  dir: string,
  want: readonly (readonly [event: string, command: string])[],
): boolean {
  const p = { platform: process.platform as Platform };
  const folder = joinPath(p, dir, ".claude");
  const file = joinPath(p, folder, "settings.json");
  let settings: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(stripBom(readFileSync(file, "utf8")));
      if (parsed !== null && typeof parsed === "object") settings = parsed;
    } catch {
      // unreadable settings are replaced
    }
  }
  const hooks = { ...((settings.hooks ?? {}) as Record<string, unknown>) };
  let changed = false;
  for (const [event, command] of want) {
    const list = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    const has = list.some((g) =>
      ((g as { hooks?: { command?: string }[] }).hooks ?? []).some(
        (h) => h.command === command,
      ),
    );
    if (has) continue;
    list.push({ hooks: [{ type: "command", command }] });
    hooks[event] = list;
    changed = true;
  }
  if (!changed) return false;
  settings.hooks = hooks;
  mkdirSync(folder, { recursive: true });
  refuseRealWrite(file, "the real fleet home");
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  return true;
}
