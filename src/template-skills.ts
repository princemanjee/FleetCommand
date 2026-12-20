// A template's skills are wanted, not required (task P10.SS1.SH1.T177). Built-in templates name
// plugin skills (`plugin:skill`) that only some machines have, so a dispatch must not be refused
// for one: it installs the plugin when this machine knows a marketplace that has it, and else
// starts without the skill and says which one was missing. Only a skill the Task itself names
// is required (src/dispatch.ts). `fleetctl lint skills` and `fleetctl agent template check`
// still flag every missing skill (checkTemplate).

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { joinPath, type Platform } from "./paths.ts";
import {
  isValidSkillName,
  type MissingSkill,
  parsePluginSkillName,
  resolveTemplateSkills,
  type SkillsLibraryOptions,
} from "./skills.ts";

/** Set to `1` to never install a plugin at dispatch (the skill is then only noted as missing). */
export const NO_PLUGIN_INSTALL_ENV = "FLEET_NO_PLUGIN_INSTALL";

/** Installs `plugin` from `marketplace` on this machine; says whether it worked. */
export type PluginInstaller = (
  plugin: string,
  marketplace: string,
) => { ok: boolean; detail: string };

/** What a template's skills came to on this machine. */
export interface WantedSkills {
  /** Skills not on this machine: the run starts without them. */
  missing: MissingSkill[];
  /** Plugins installed for this run, as `plugin@marketplace`. */
  installed: string[];
  /** Plugins whose install was tried and failed, with why. */
  installFailed: string[];
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * The marketplace this machine knows that lists `plugin`: each entry of
 * `~/.claude/plugins/known_marketplaces.json`, read from its install folder's
 * `.claude-plugin/marketplace.json`. Undefined when none lists it.
 */
export function findPluginMarketplace(
  plugin: string,
  opts: { home?: string; platform?: Platform } = {},
): string | undefined {
  const platform = opts.platform ?? (process.platform as Platform);
  const home = opts.home ?? homedir();
  const p = { platform, home };
  const known = readJson(
    joinPath(p, home, ".claude", "plugins", "known_marketplaces.json"),
  );
  if (known === null || typeof known !== "object") return undefined;
  for (const [name, entry] of Object.entries(
    known as Record<string, unknown>,
  )) {
    const loc =
      entry !== null && typeof entry === "object"
        ? (entry as { installLocation?: unknown }).installLocation
        : undefined;
    const dir =
      typeof loc === "string"
        ? loc
        : joinPath(p, home, ".claude", "plugins", "marketplaces", name);
    const manifest = readJson(
      joinPath(p, dir, ".claude-plugin", "marketplace.json"),
    ) as { plugins?: unknown } | undefined;
    const plugins = Array.isArray(manifest?.plugins) ? manifest.plugins : [];
    if (
      plugins.some(
        (x) =>
          x !== null &&
          typeof x === "object" &&
          (x as { name?: unknown }).name === plugin,
      )
    )
      return name;
  }
  return undefined;
}

/**
 * The installer dispatch uses: `claude plugin install <plugin>@<marketplace> --scope user`. It
 * never passes `-y`, so a plugin that installs by running a marketplace-declared command is
 * refused by claude and the skill stays missing.
 */
export const claudePluginInstaller: PluginInstaller = (plugin, marketplace) => {
  const r = spawnSync(
    "claude",
    ["plugin", "install", `${plugin}@${marketplace}`, "--scope", "user"],
    { encoding: "utf8", windowsHide: true, timeout: 180_000 },
  );
  const text = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().replace(/\s+/g, " ");
  if (r.error !== undefined)
    return { ok: false, detail: `claude could not be run: ${r.error.message}` };
  if (r.status !== 0)
    return {
      ok: false,
      detail: `claude plugin install exited ${r.status}${text === "" ? "" : `: ${text.slice(0, 300)}`}`,
    };
  return { ok: true, detail: text };
};

/** Whether a template skill name is well formed (a malformed one is the template's own fault). */
export function isWellFormedSkillName(
  name: string,
  platform: Platform = process.platform as Platform,
): boolean {
  return name.includes(":")
    ? parsePluginSkillName(name, platform) !== undefined
    : isValidSkillName(name, platform);
}

/**
 * Look up a template's skills on this machine. A missing `plugin:skill` is installed first when
 * a known marketplace lists the plugin (unless `install` is false or FLEET_NO_PLUGIN_INSTALL=1),
 * then looked up again. What is still missing is returned, never thrown.
 */
export function settleTemplateSkills(
  names: readonly string[],
  slug: string,
  opts: SkillsLibraryOptions & { install?: PluginInstaller | false } = {},
): WantedSkills {
  const refs = names.map((name) => ({
    name,
    sources: [`template ${slug}`],
  }));
  const installed: string[] = [];
  const installFailed: string[] = [];
  let { missing } = resolveTemplateSkills(refs, opts);
  const env = opts.env ?? process.env;
  const installer =
    opts.install === false || env[NO_PLUGIN_INSTALL_ENV] === "1"
      ? undefined
      : (opts.install ?? claudePluginInstaller);
  if (installer !== undefined) {
    const plugins = [
      ...new Set(
        missing
          .map((m) => parsePluginSkillName(m.name, opts.platform)?.plugin)
          .filter((x): x is string => x !== undefined),
      ),
    ];
    let tried = false;
    for (const plugin of plugins) {
      const market = findPluginMarketplace(plugin, opts);
      if (market === undefined) continue;
      tried = true;
      const r = installer(plugin, market);
      if (r.ok) installed.push(`${plugin}@${market}`);
      else installFailed.push(`${plugin}@${market}: ${r.detail}`);
    }
    if (tried) missing = resolveTemplateSkills(refs, opts).missing;
  }
  // In the template's own order (the lookup does library names before plugin names).
  missing.sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name));
  return { missing, installed, installFailed };
}

/** The warning a dispatch prints for a template's missing skills. */
export function missingSkillsWarning(
  slug: string,
  w: Pick<WantedSkills, "missing" | "installFailed">,
): string | undefined {
  if (w.missing.length === 0) return undefined;
  const why =
    w.installFailed.length > 0
      ? ` (plugin install failed: ${w.installFailed.join("; ")})`
      : "";
  return `template ${slug}: started without ${w.missing.map((m) => m.name).join(", ")}, not on this machine${why}; fleetctl lint skills lists it`;
}
