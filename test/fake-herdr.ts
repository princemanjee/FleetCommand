// A fake herdr TUI CLI for tests (task P20.SS3.SH1.T1): logs each call's argv, answers
// `--help` for a supported command, and can fail, hang or hang once through env variables.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const SCRIPT = `#!/bin/sh
log="\${FAKE_HERDR_LOG:-}"
if [ -n "$log" ]; then
  {
    printf 'CALL\\n'
    for a in "$@"; do printf '%s\\n' "$a"; done
  } >> "$log"
fi
if [ -n "$FAKE_HERDR_NO_COMMAND" ]; then
  printf 'herdr: unrecognized subcommand\\n' >&2
  exit 2
fi
for a in "$@"; do
  if [ "$a" = "--help" ]; then exit 0; fi
done
if [ -n "$FAKE_HERDR_HANG" ]; then exec sleep 600; fi
if [ -n "$FAKE_HERDR_HANG_ONCE" ] && [ ! -f "$FAKE_HERDR_HANG_ONCE" ]; then
  : > "$FAKE_HERDR_HANG_ONCE"
  exec sleep 1
fi
exit 0
`;

export interface FakeHerdr {
  bin: string;
  log: string;
  /** The environment Herdr sets for a pane, with this fake binary and its log. */
  env: Record<string, string>;
  /** Every call logged (including `--help` probes), one argv array each. */
  calls(): string[][];
  /** `pane report-agent` calls other than the `--help` probe. */
  reports(): string[][];
  /** `pane release-agent` calls. */
  releases(): string[][];
}

export function fakeHerdr(dir: string): FakeHerdr {
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, "herdr");
  const log = join(dir, "calls.log");
  writeFileSync(bin, SCRIPT);
  chmodSync(bin, 0o755);
  const calls = (): string[][] => {
    if (!existsSync(log)) return [];
    const out: string[][] = [];
    let current: string[] | undefined;
    for (const line of readFileSync(log, "utf8").split("\n")) {
      if (line === "CALL") {
        current = [];
        out.push(current);
        continue;
      }
      if (current !== undefined && line !== "") current.push(line);
    }
    return out;
  };
  return {
    bin,
    log,
    env: {
      HERDR_ENV: "1",
      HERDR_PANE_ID: "w1:p2",
      HERDR_BIN_PATH: bin,
      HERDR_SOCKET_PATH: join(dir, "herdr.sock"),
      FAKE_HERDR_LOG: log,
    },
    calls,
    reports: () =>
      calls().filter(
        (c) =>
          c[0] === "pane" && c[1] === "report-agent" && !c.includes("--help"),
      ),
    releases: () =>
      calls().filter((c) => c[0] === "pane" && c[1] === "release-agent"),
  };
}
