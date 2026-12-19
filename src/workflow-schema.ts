// Schema checking for workflow call results (task P21.SS4.SH1.T1, work item TG3).
//
// A small subset of JSON Schema, enough to say what shape an agent's result
// must have: type (one or a list), properties, required, items, enum,
// additionalProperties: false, minItems, maxItems, minLength. Unknown keywords
// are ignored. It returns the list of problems, empty when the value fits.

export type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  additionalProperties?: boolean;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
};

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number")
    return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function typeMatches(want: string, got: string): boolean {
  return want === got || (want === "number" && got === "integer");
}

export function checkSchema(
  value: unknown,
  schema: JsonSchema,
  path = "result",
): string[] {
  const problems: string[] = [];
  const got = typeOf(value);
  if (schema.type !== undefined) {
    const wants = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!wants.some((w) => typeMatches(w, got))) {
      problems.push(`${path} should be ${wants.join(" or ")}, got ${got}`);
      return problems;
    }
  }
  if (schema.enum !== undefined) {
    const json = JSON.stringify(value);
    if (!schema.enum.some((e) => JSON.stringify(e) === json)) {
      problems.push(`${path} should be one of ${JSON.stringify(schema.enum)}`);
    }
  }
  if (
    got === "string" &&
    schema.minLength !== undefined &&
    (value as string).length < schema.minLength
  ) {
    problems.push(`${path} should be at least ${schema.minLength} characters`);
  }
  if (got === "array") {
    const list = value as unknown[];
    if (schema.minItems !== undefined && list.length < schema.minItems) {
      problems.push(`${path} should have at least ${schema.minItems} items`);
    }
    if (schema.maxItems !== undefined && list.length > schema.maxItems) {
      problems.push(`${path} should have at most ${schema.maxItems} items`);
    }
    if (schema.items) {
      list.forEach((item, i) => {
        problems.push(
          ...checkSchema(item, schema.items as JsonSchema, `${path}[${i}]`),
        );
      });
    }
  }
  if (got === "object") {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!(key in obj)) problems.push(`${path}.${key} is missing`);
    }
    const props = schema.properties ?? {};
    for (const [key, sub] of Object.entries(props)) {
      if (key in obj)
        problems.push(...checkSchema(obj[key], sub, `${path}.${key}`));
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!(key in props)) problems.push(`${path}.${key} is not allowed`);
      }
    }
  }
  return problems;
}
