// REA's own checkout ("rea-tool", the owner's clone of morluto/rea) and the analyses REA offers for an
// artifact (plan task P4.SS1.SH1.T19). FleetCommand vendors none of REA: this file only finds a clone,
// reads its package.json, and names REA's own commands. REA is MIT-licensed (see its LICENSE); nothing
// here writes to the clone or to REA's upstream. No refusal or filter layer (docs/adr/0001).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const REA_UPSTREAM = "https://github.com/morluto/rea";
/** Submodules of a REA clone that matter to assimilation: firmware unpacking and JS bundle recovery. */
export const REA_SUBMODULES = ["unblob", "wakaru"] as const;
export type ReaSubmodule = (typeof REA_SUBMODULES)[number];

export interface ReaTool {
  path: string;
  version: string | null;
  license: string | null;
  /** `dist/` exists: the clone has been built and can run. */
  built: boolean;
  /** Each submodule: checked out (its folder is not empty) or not. */
  submodules: Record<ReaSubmodule, boolean>;
}

export interface FindOptions {
  env?: Record<string, string | undefined>;
  home?: string;
  platform?: string;
}

/** Where a rea-tool clone may be, most specific first. */
export function reaToolCandidates(o: FindOptions = {}): string[] {
  const env = o.env ?? process.env;
  const home = o.home ?? homedir();
  const out: string[] = [];
  // FLEETCTL_NO_REA_TOOL=1 turns the look-up off (the test preload sets it).
  if (env.FLEETCTL_NO_REA_TOOL === "1") return out;
  const set = env.FLEETCTL_REA_TOOL;
  if (set !== undefined && set.trim() !== "") out.push(set.trim());
  out.push(join(home, "Code", "GitHub", "rea-tool"));
  out.push(join(home, "Code", "Github", "rea-tool"));
  if ((o.platform ?? process.platform) === "win32")
    out.push("W:\\Code\\Github\\rea-tool");
  return out;
}

function nonEmptyDir(p: string): boolean {
  try {
    return readdirSync(p).length > 0;
  } catch {
    return false;
  }
}

/** Read one folder as a REA clone; null when it is not one (no package.json named rea-agents). */
export function readReaTool(dir: string): ReaTool | null {
  let pkg: { name?: unknown; version?: unknown; license?: unknown };
  try {
    pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch {
    return null;
  }
  if (pkg.name !== "rea-agents") return null;
  const sub = (n: string): boolean => nonEmptyDir(join(dir, "third_party", n));
  return {
    path: dir,
    version: typeof pkg.version === "string" ? pkg.version : null,
    license:
      typeof pkg.license === "string"
        ? pkg.license
        : existsSync(join(dir, "LICENSE"))
          ? "see LICENSE"
          : null,
    built: existsSync(join(dir, "dist")),
    submodules: { unblob: sub("unblob"), wakaru: sub("wakaru") },
  };
}

/** The first candidate folder that is a REA clone, or null. Reads only; runs nothing. */
export function findReaTool(o: FindOptions = {}): ReaTool | null {
  for (const c of reaToolCandidates(o)) {
    const t = readReaTool(c);
    if (t !== null) return t;
  }
  return null;
}

/** Doctor's lines for the clone; one line, plus one naming what a clone lacks. */
export function reaToolLines(t: ReaTool | null): string[] {
  if (t === null)
    return [
      `REA checkout: none found (optional; set FLEETCTL_REA_TOOL to a clone of ${REA_UPSTREAM})`,
    ];
  const lines = [
    `REA checkout: ${t.path} (rea-agents ${t.version ?? "?"}, licence ${t.license ?? "unknown"}, ${t.built ? "built" : "not built"})`,
  ];
  const missing = REA_SUBMODULES.filter((s) => !t.submodules[s]);
  if (missing.length > 0)
    lines.push(
      `REA checkout: submodule${missing.length > 1 ? "s" : ""} ${missing.join(", ")} not checked out (git submodule update --init third_party/<name> in the clone)`,
    );
  return lines;
}

// ---------------------------------------------------------------------------
// The analyses REA offers, by what the artifact is.

export interface ReaAnalysis {
  id: string;
  /** Plain words for what it tells you. */
  what: string;
  /** REA's own command with the path in place: a hint in a Scan's brief, and what `assimilation rea` runs. */
  command: string;
  /** The same command as arguments after `rea`, for running it without a shell (src/rea-run.ts). */
  args: string[];
  /** A word in angle brackets the caller must fill in first (e.g. a new output folder); not run as is. */
  needs?: string;
}

/** One analysis: its command line is its arguments after `rea`, with the path as given. */
function analysis(
  id: string,
  what: string,
  args: string[],
  needs?: string,
): ReaAnalysis {
  return {
    id,
    what,
    command: `rea ${args.join(" ")}`,
    args,
    ...(needs === undefined ? {} : { needs }),
  };
}

export type ArtifactKind =
  | "javascript-app"
  | "managed"
  | "android"
  | "firmware"
  | "js-bundle"
  | "native"
  | "web"
  | "unknown";

const EXT: [RegExp, ArtifactKind][] = [
  [/\.asar$/i, "javascript-app"],
  [/\.(dll|exe)$/i, "native"],
  [/\.(apk|aab|dex|jar|xapk)$/i, "android"],
  [
    /\.(bin|img|trx|squashfs|ubi|chk|fw|rom|iso|zip|tar|tgz|gz|cpio)$/i,
    "firmware",
  ],
  [/\.(js|mjs|cjs)$/i, "js-bundle"],
  [/\.(app|dylib|so|o|a|macho|elf)$/i, "native"],
];

/** What an artifact is, from its name alone (the path may be on another machine). */
export function classifyArtifact(path: string): ArtifactKind {
  const p = path.trim();
  if (/^https?:\/\//i.test(p)) return "web";
  const clean = p.replace(/[\\/]+$/, "");
  for (const [re, kind] of EXT) if (re.test(clean)) return kind;
  const last = clean.split(/[\\/]/).pop() ?? "";
  // A folder or a bare program name: an app folder is the JavaScript/Electron lane's input.
  if (last !== "" && !last.includes(".")) return "javascript-app";
  return "unknown";
}

export function reaAnalysesFor(path: string): ReaAnalysis[] {
  const p = path.trim();
  const inspect = analysis(
    "inspect-artifact",
    "REA picks the right lane for the artifact and returns its evidence",
    ["inspect-artifact", p, "--json"],
  );
  switch (classifyArtifact(p)) {
    case "javascript-app":
      return [
        analysis(
          "analyze-javascript-application",
          "modules, imports and Electron boundaries of an app folder or ASAR",
          ["analyze-javascript-application", p, "--json"],
        ),
        inspect,
      ];
    case "js-bundle":
      return [
        analysis(
          "recover-javascript-sources",
          "readable modules from a minified bundle (REA runs Wakaru for this; the output folder must not exist yet)",
          ["recover-javascript-sources", p, "<new-output-folder>", "--json"],
          "<new-output-folder>",
        ),
        inspect,
      ];
    case "android":
      return [
        analysis(
          "inspect-android",
          "decompiled classes and resources (JADX, apktool)",
          ["inspect-artifact", p, "--json"],
        ),
      ];
    case "firmware":
      return [
        analysis(
          "inspect-firmware",
          "regions and nested contents of an image (Binwalk to inspect, Unblob to extract)",
          ["inspect-artifact", p, "--json"],
        ),
      ];
    case "native":
      return [
        analysis(
          "analyze-native",
          "functions, strings, decompilation and cross-references (Ghidra, Hopper or IDA)",
          ["analyze", p, "--provider", "ghidra", "--json"],
        ),
        analysis("inspect-managed", "for a .NET assembly: types and members", [
          "inspect-managed-members",
          p,
          "--json",
        ]),
        inspect,
      ];
    case "web":
      return [
        analysis("analyze-web", "a website's bundles and behaviour", [
          "analyze-web-bundle",
          p,
          "--json",
        ]),
      ];
    default:
      return [inspect];
  }
}

/** Brief lines for a Scan: what REA offers for this program. Pure, so the brief stays reproducible. */
export function reaOfferLines(path: string): string[] {
  const as = reaAnalysesFor(path);
  return [
    `  REA offers these analyses for ${path} (your choice; \`rea --help\` lists the rest):`,
    ...as.map((a) => `    - ${a.id}: ${a.what}. ${a.command}`),
  ];
}
