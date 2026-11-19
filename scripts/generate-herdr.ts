// Regenerate src/herdr/types.ts from the committed herdr-core schema snapshot
// (src/herdr/schema.json — the output of the read-only `hc schema`, the hc version
// it came from recorded in its `info.version`). Run with: bun run generate:herdr
//
// The snapshot is the source of truth: the request and result types for every
// method, the method table and the protocol generation constant all come from it,
// so updating the snapshot and rerunning this script re-derives the client. The
// output is deterministic; a rerun on an unchanged snapshot writes nothing.
// Standard library only.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA_FILE = join(ROOT, "src", "herdr", "schema.json");
const OUTPUT_FILE = join(ROOT, "src", "herdr", "types.ts");

function fail(message: string): never {
  console.error(`generate-herdr: ${message}`);
  process.exit(1);
}

// -- The shape of the parts of the snapshot this generator reads. -------------

interface SchemaObject {
  $ref?: string;
  type?: string | string[];
  enum?: readonly unknown[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: JsonSchema;
  anyOf?: JsonSchema[];
  description?: string;
  minItems?: number;
  maxItems?: number;
}

type JsonSchema = SchemaObject | boolean;

interface SnapshotParam {
  name: string;
  required?: boolean;
  description?: string;
  schema: JsonSchema;
}

interface SnapshotMethod {
  name: string;
  description?: string;
  params: SnapshotParam[];
  result: { schema: { $ref?: string } };
  errors?: { code: number; message: string; data?: { kind?: string } }[];
}

interface Snapshot {
  openrpc: string;
  info: { title: string; version: string; description: string };
  methods: SnapshotMethod[];
  components: { schemas: Record<string, SchemaObject> };
}

// -- Read and validate the snapshot. ------------------------------------------

const text = readFileSync(SCHEMA_FILE, "utf8");
let doc: unknown;
try {
  doc = JSON.parse(text);
} catch (e) {
  fail(`${SCHEMA_FILE} is not valid JSON: ${e}`);
}
const schema = doc as Snapshot;

if (typeof schema.openrpc !== "string" || !schema.openrpc.startsWith("1."))
  fail(
    `expected an OpenRPC 1.x document, got openrpc: ${JSON.stringify(schema.openrpc)}`,
  );
if (schema.info?.title !== "herdr-core")
  fail("not a herdr-core schema (info.title is not 'herdr-core')");
if (typeof schema.info.version !== "string" || schema.info.version === "")
  fail("the snapshot records no hc version (info.version)");
if (!Array.isArray(schema.methods) || schema.methods.length === 0)
  fail("the schema lists no methods");
const generationMatch = /Protocol generation (\d+)/.exec(
  schema.info.description ?? "",
);
if (generationMatch === null)
  fail(
    "no protocol generation recorded in the schema's info.description; expected 'Protocol generation <n>'",
  );
const GENERATION = Number(generationMatch[1]);

const seen = new Set<string>();
for (const m of schema.methods) {
  if (typeof m.name !== "string" || m.name === "") fail("a method has no name");
  if (seen.has(m.name)) fail(`duplicate method ${m.name}`);
  seen.add(m.name);
  if (!Array.isArray(m.params)) fail(`${m.name}: params is not a list`);
  if (typeof m.result?.schema?.$ref !== "string")
    fail(`${m.name}: the result is not a named schema reference`);
}

// -- JSON Schema to TypeScript. -----------------------------------------------

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function keyOf(name: string): string {
  return IDENT.test(name) ? name : JSON.stringify(name);
}

/** One line of prose for a doc comment: newlines folded, comment-closing sequences escaped. */
function commentOf(description: string | undefined): string {
  if (description === undefined || description.trim() === "") return "";
  const one = description
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .join(" ")
    .replace(/\*\//g, "*\\/");
  return `/** ${one} */`;
}

function isObject(s: unknown): s is SchemaObject {
  return typeof s === "object" && s !== null && !Array.isArray(s);
}

/** One line of a generated object: an optional doc comment, then the member. */
function memberLine(
  description: string | undefined,
  name: string,
  optional: boolean,
  type: string,
): string {
  const c = commentOf(description);
  const prefix = c === "" ? "" : `${c}\n  `;
  return `  ${prefix}${keyOf(name)}${optional ? "?" : ""}: ${type};`;
}

/** A $ref to one of the snapshot's own component schemas, or null. */
function localRef(s: SchemaObject): string | null {
  const m = /^#\/components\/schemas\/([A-Za-z0-9_$]+)$/.exec(s.$ref ?? "");
  const name = m?.[1];
  return name === undefined ? null : name;
}

function tupleOrArray(items: JsonSchema | undefined, s: SchemaObject): string {
  const t = items === undefined ? "unknown" : typeOf(items);
  if (
    typeof s.minItems === "number" &&
    s.minItems === s.maxItems &&
    s.minItems >= 1
  ) {
    const elements: string[] = [];
    for (let i = 0; i < s.minItems; i++) elements.push(t);
    return `[${elements.join(", ")}]`;
  }
  return `${t}[]`;
}

function objectOf(s: SchemaObject): string {
  // A map: an object whose members are all keys of one type.
  if (
    (s.properties === undefined || Object.keys(s.properties).length === 0) &&
    s.additionalProperties !== undefined
  ) {
    return `Record<string, ${typeOf(s.additionalProperties)}>`;
  }
  const required = new Set(s.required ?? []);
  const lines: string[] = [];
  for (const [name, ps] of Object.entries(s.properties ?? {}))
    lines.push(
      memberLine(
        isObject(ps) ? ps.description : undefined,
        name,
        !required.has(name),
        typeOf(ps),
      ),
    );
  if (s.additionalProperties !== undefined && s.properties !== undefined)
    lines.push(`  [key: string]: ${typeOf(s.additionalProperties)};`);
  return `{ ${lines.join("\n")} }`;
}

function baseType(t: string, s: SchemaObject): string {
  switch (t) {
    case "string":
      return "string";
    case "boolean":
      return "boolean";
    case "integer":
    case "number":
      return "number";
    case "null":
      return "null";
    case "array":
      return tupleOrArray(s.items, s);
    case "object":
      return objectOf(s);
    default:
      return "unknown";
  }
}

/** Map one (validated) JSON Schema fragment to a TypeScript type. */
function typeOf(raw: JsonSchema | undefined | null): string {
  // `true` and an empty object both mean "any JSON value" (doc.get's value).
  if (raw === true || raw === null || raw === undefined) return "unknown";
  if (!isObject(raw) || Object.keys(raw).length === 0) return "unknown";
  const s = raw;
  if (s.$ref !== undefined) {
    const name = localRef(s);
    return name === null ? "unknown" : name; // an external $ref: the type is upstream's
  }
  if (s.enum !== undefined)
    return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  if (Array.isArray(s.type))
    return s.type.map((t) => baseType(t, s)).join(" | ");
  if (typeof s.type === "string") return baseType(s.type, s);
  if (s.anyOf !== undefined) return s.anyOf.map((a) => typeOf(a)).join(" | ");
  return "unknown";
}

// -- Emit the files. ------------------------------------------------------------

function bodyOf(s: SchemaObject): string {
  const required = new Set(s.required ?? []);
  const lines: string[] = [];
  for (const [name, ps] of Object.entries(s.properties ?? {}))
    lines.push(
      memberLine(
        isObject(ps) ? ps.description : undefined,
        name,
        !required.has(name),
        typeOf(ps),
      ),
    );
  if (s.additionalProperties !== undefined && s.properties !== undefined)
    lines.push(`  [key: string]: ${typeOf(s.additionalProperties)};`);
  return lines.join("\n");
}

const parts: string[] = [];

parts.push(
  [
    "// Generated from src/herdr/schema.json by scripts/generate-herdr.ts; do not edit by hand.",
    `// Snapshot: herdr-core ${schema.info.version} (OpenRPC ${schema.openrpc}), protocol generation ${GENERATION}, ${schema.methods.length} methods.`,
    `// Rerun 'bun run generate:herdr' after updating the snapshot.`,
    "",
  ].join("\n"),
);

parts.push(
  [
    "/// The protocol generation this client speaks; the core reports its own in the `hello` result,",
    "/// which the client refuses when it is another (see `checkGeneration` in client.ts).",
    `export const PROTOCOL_GENERATION: number = ${GENERATION};`,
    "",
  ].join("\n"),
);

// Component types, in the snapshot's order.
for (const [name, s] of Object.entries(schema.components.schemas)) {
  const c = commentOf(s.description);
  const head = c === "" ? "" : `${c}\n`;
  if (s.enum !== undefined) {
    parts.push(
      `${head}export type ${name} = ${s.enum
        .map((v) => JSON.stringify(v))
        .join(" | ")};\n`,
    );
    continue;
  }
  if (
    s.type === "object" ||
    (Array.isArray(s.type) && s.type.includes("object"))
  ) {
    parts.push(`${head}export interface ${name} {\n${bodyOf(s)}\n}\n`);
    continue;
  }
  parts.push(`${head}export type ${name} = ${typeOf(s)};\n`);
}

// Request types: one per method, in the snapshot's order.
for (const m of schema.methods) {
  const base = baseName(m.name);
  const c = commentOf(m.description);
  const head = c === "" ? "" : `${c}\n`;
  if (m.params.length === 0) {
    parts.push(`${head}export type ${base}Request = Record<string, never>;\n`);
    continue;
  }
  const required = new Set(
    m.params.filter((p) => p.required).map((p) => p.name),
  );
  const lines = m.params.map((p) =>
    memberLine(
      p.description ?? (isObject(p.schema) ? p.schema.description : undefined),
      p.name,
      !required.has(p.name),
      typeOf(p.schema),
    ),
  );
  parts.push(
    `${head}export interface ${base}Request {\n${lines.join("\n")}\n}\n`,
  );
}

// Result aliases: one per method, naming the schema the core answers with. When
// the alias name is the component's own name (hello -> HelloResult), the component
// is already the method's result type, so there is no alias to write.
for (const m of schema.methods) {
  const base = baseName(m.name);
  const ref = m.result.schema.$ref as string;
  const local = localRef({ $ref: ref });
  if (local !== null && `${base}Result` !== local)
    parts.push(`export type ${base}Result = ${local};\n`);
  else if (local === null)
    parts.push(
      `export type ${base}Result = unknown; // external $ref in the schema: ${ref}\n`,
    );
}

// The method table.
parts.push(
  [
    "/// The JSON-RPC method names this client knows, from the snapshot's method list.",
    "export const HC_METHOD_NAMES = [",
    ...schema.methods.map((m) => `  ${JSON.stringify(m.name)},`),
    "] as const;",
    "",
    "export type HcMethodName = (typeof HC_METHOD_NAMES)[number];",
    "",
    "/** One method of the API this client speaks. */",
    "export interface HcMethodMeta {",
    "  /** The JSON-RPC method name. */",
    "  name: HcMethodName;",
    "  /** The param names a request must carry. */",
    "  required: string[];",
    "  /** The stable error kinds (`data.kind`) the core can answer this method with. */",
    "  errorKinds: string[];",
    "}",
    "",
    "export const HC_METHODS: readonly HcMethodMeta[] = [",
    ...schema.methods.map((m) => {
      const required = m.params.filter((p) => p.required).map((p) => p.name);
      const kinds = (m.errors ?? [])
        .map((e) => e.data?.kind)
        .filter((k): k is string => typeof k === "string");
      return `  { name: ${JSON.stringify(m.name)} as HcMethodName, required: [${required
        .map((n) => JSON.stringify(n))
        .join(
          ", ",
        )}], errorKinds: [${kinds.map((k) => JSON.stringify(k)).join(", ")}] },`;
    }),
    "];",
    "",
  ].join("\n"),
);

// The request and result type of each method, keyed by method name.
parts.push(
  [
    "/** The request type of each method. */",
    "export interface HcMethodRequest {",
    ...schema.methods.map(
      (m) => `  ${keyOf(m.name)}: ${baseName(m.name)}Request;`,
    ),
    "}",
    "",
    "/** The result type of each method. */",
    "export interface HcMethodResult {",
    ...schema.methods.map(
      (m) => `  ${keyOf(m.name)}: ${baseName(m.name)}Result;`,
    ),
    "}",
    "",
  ].join("\n"),
);

function baseName(method: string): string {
  return method
    .split(".")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
}

const output = `${parts.join("")}\n`;
let existing: string | null = null;
try {
  existing = readFileSync(OUTPUT_FILE, "utf8");
} catch {
  existing = null;
}
if (existing === output) {
  console.log(
    `generate-herdr: ${OUTPUT_FILE} unchanged (${schema.methods.length} methods, protocol generation ${GENERATION})`,
  );
  process.exit(0);
}
writeFileSync(OUTPUT_FILE, output);
console.log(
  `generate-herdr: wrote ${OUTPUT_FILE} (${schema.methods.length} methods, protocol generation ${GENERATION}, herdr-core ${schema.info.version})`,
);
