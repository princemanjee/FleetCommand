// A tiny option parser for the roster, project and source commands: `--flag value`,
// `--flag=value` and bare switches; everything else is positional.
export interface ParsedArgs {
  positional: string[];
  flags: Map<string, string | true>;
  error?: string;
}

export function parseArgs(
  args: string[],
  valueFlags: readonly string[],
  switches: readonly string[],
): ParsedArgs {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (switches.includes(name)) flags.set(name, true);
    else if (valueFlags.includes(name)) {
      const v = eq === -1 ? args[++i] : a.slice(eq + 1);
      if (v === undefined)
        return { positional, flags, error: `${a} needs a value` };
      flags.set(name, v);
    } else return { positional, flags, error: `unknown option ${a}` };
  }
  return { positional, flags };
}

export function flagString(
  flags: Map<string, string | true>,
  name: string,
): string | undefined {
  const v = flags.get(name);
  return typeof v === "string" ? v : undefined;
}
