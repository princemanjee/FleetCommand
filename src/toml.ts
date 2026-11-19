// The one place TOML is parsed. It uses a small package that runs unchanged on Bun and
// Node, so no Bun-only API is needed and the Node fallback stays a drop-in.
import { parse } from "smol-toml";

export type TomlTable = { [key: string]: unknown };

/** Thrown when the text is not valid TOML; the message says where. */
export class TomlSyntaxError extends Error {}

export function parseToml(text: string): TomlTable {
  try {
    return parse(text) as TomlTable;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    // The package appends a source excerpt on later lines; the first line is enough.
    throw new TomlSyntaxError(message.split("\n")[0] ?? message);
  }
}
