// The one place TOML is parsed. It uses a small package that runs unchanged on Bun and
// Node, so no Bun-only API is needed and the Node fallback stays a drop-in.
import { parse, stringify } from "smol-toml";

export type TomlTable = { [key: string]: unknown };

/** Thrown when the text is not valid TOML; the message says where. */
export class TomlSyntaxError extends Error {}

export function parseToml(text: string): TomlTable {
  try {
    return parse(text) as TomlTable;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    // The package appends a source excerpt on later lines; the first line is enough.
    let detail = (message.split("\n")[0] ?? message).replace(
      /^Invalid TOML document: /,
      "",
    );
    // The package names the line; a bare `not valid TOML` tells the user nothing
    // about where, so the line leads the message (B24r).
    const src = e as { line?: unknown };
    if (typeof src.line === "number") detail = `line ${src.line}: ${detail}`;
    throw new TomlSyntaxError(detail);
  }
}

/** Write a table as TOML text with LF endings and a final newline. */
export function stringifyToml(table: TomlTable): string {
  return `${stringify(table).replace(/\r\n/g, "\n").trimEnd()}\n`;
}
