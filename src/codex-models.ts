// Codex's own model list (task P10.SS1.SH1.T147). `codex debug models` prints Codex's model
// catalog as JSON: `{ "models": [{ "slug", "visibility": "list" | "hide", ... }] }`, possibly
// after warning lines. The models a user can pick are the ones with visibility `list`.
// Standard library only.

/** The slugs of the models Codex lists (visibility `list`), in catalog order. Throws on a catalog it cannot read. */
export function codexListedModels(output: string): string[] {
  const start = output.indexOf("{");
  if (start < 0) throw new Error("no JSON model catalog in Codex's output");
  const catalog = JSON.parse(output.slice(start)) as {
    models?: { slug?: unknown; visibility?: unknown }[];
  };
  if (!Array.isArray(catalog.models))
    throw new Error("Codex's model catalog has no models list");
  return catalog.models
    .filter((m) => m.visibility === "list" && typeof m.slug === "string")
    .map((m) => m.slug as string);
}
