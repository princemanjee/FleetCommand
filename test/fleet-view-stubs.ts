import { mock } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { joinPath, type Platform } from "../src/paths.ts";

// Stand-ins for the three modules the Herdr app provides to a mod (gpui-kit, gpui-base, herdr). The
// names each fleet-view file imports from them are read from the source, so a module can be loaded
// under test whatever it imports. Every name is a chainable no-op unless the caller overrides it.
const platform = { platform: process.platform as Platform };
export const modDir = joinPath(
  platform,
  import.meta.dir,
  "..",
  "mods",
  "fleet-view",
);

// biome-ignore lint/suspicious/noExplicitAny: a proxy that stands for any gpui value
export const chain: any = new Proxy(function chainStub() {}, {
  get: (_t, key) => {
    if (key === Symbol.toPrimitive) return () => "";
    if (key === "then") return undefined;
    return chain;
  },
  apply: () => chain,
  construct: () => chain,
});

export function importedNames(): Record<string, string[]> {
  const out: Record<string, Set<string>> = {};
  const re =
    /import\s*\{([^}]*)\}\s*from\s*"(gpui-kit|gpui-base|herdr|websocket)"/g;
  for (const f of readdirSync(modDir).filter((n) => n.endsWith(".js"))) {
    const src = readFileSync(joinPath(platform, modDir, f), "utf8");
    for (const m of src.matchAll(re)) {
      const spec = m[2] as string;
      const set = out[spec] ?? new Set<string>();
      for (const part of (m[1] as string).split(",")) {
        const name = part.trim().split(/\s+as\s+/)[0];
        if (name) set.add(name);
      }
      out[spec] = set;
    }
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
}

export function installStubs(
  overrides: Partial<
    Record<
      "gpui-kit" | "gpui-base" | "herdr" | "websocket",
      Record<string, unknown>
    >
  > = {},
): void {
  const names = importedNames();
  for (const spec of ["gpui-kit", "gpui-base", "herdr", "websocket"] as const) {
    const base: Record<string, unknown> = {};
    for (const n of names[spec] ?? []) base[n] = chain;
    const exports = { ...base, ...(overrides[spec] ?? {}) };
    mock.module(spec, () => exports);
  }
}
