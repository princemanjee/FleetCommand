# Spike: herdr-core JSON-RPC on macOS

Plan task 23. From a Bun (TypeScript) script, call the read-only JSON-RPC method `server.status` on herdr-core by two routes and print the core version from each. Repeats a run that already succeeded on Windows, with the same script.

## What was run

One command, unchanged, from the repository root after `bun install`:

```sh
bun spikes/hc-rpc/status.ts
```

Both routes send the same one JSON-RPC 2.0 line, `{"jsonrpc":"2.0","id":1,"method":"server.status"}\n`, and read one line of JSON back:

- Route 1 spawns `hc connect` as a child process — the `hc` program is resolved through PATH, falling back to `~/.local/bin/hc` — writes the line to its standard input, and reads the response line from its standard output.
- Route 2 connects directly to the Unix socket herdr-core listens on (via `node:net`) and sends the same line, with no `hc` in between.

The script prints one line per route and exits non-zero if a route that was attempted fails. Every call made to herdr-core is the read-only `server.status` method.

## Result, macOS

Exact output of `bun spikes/hc-rpc/status.ts` on this machine (macOS, Bun 1.4.2, herdr-core 0.1.21):

```
runtime: bun 1.4.2 darwin
via `hc connect` child : ok version=0.1.21 live=1 (100 ms)
via direct socket      : ok version=0.1.21 live=1 (22 ms)
```

## Windows comparison

The same script on Windows 11, Bun 1.4.2:

```
runtime: bun 1.4.2 win32
via `hc connect` child : ok version=0.1.21 live=2 (85 ms)
via direct socket      : ok version=0.1.21 live=2 (13 ms)
```

The version matches on both systems. The child route is consistently slower (it pays for the process spawn); the direct socket route is several times faster. `live` is the number of live terminals on the core, so it differs between machines and moments.

## Where the socket was, and how it was found

Discovery used read-only commands only:

- `hc --help` — no socket mentioned. Notes that settings live at `~/.config/herdr-core/config.toml` (absent on this machine).
- `hc server status` — returns the core status as JSON, without a socket path.
- `hc schema` — the API as JSON Schema, without a socket path.
- `~/.herdr/` — does not exist.
- `find ~/.local/state/herdr-core -type s` — found the sockets: `~/.local/state/herdr-core/default/default.sock` and `~/.local/state/herdr-core/default/default.holder.cc6f3682.sock`.

The macOS branch of the script does this discovery itself at run time: it scans `~/.local/state/herdr-core/*/` for `*.sock` files, skipping the per-holder sockets (named `*.holder.*.sock`). The Windows branch reads the named pipe path from `FLEET_HC_SOCKET` and prints `skipped: no socket path known on this system` when it is unset.

On this machine `~/.local/bin/hc` is a symlink to `~/.local/share/herdr-core/current/Contents/MacOS/herdr-core`, so `hc` and the running `herdr-core` are the same binary.

## Surprising things

- The state lives at `~/.local/state/herdr-core/<core>/` (XDG-style), not `~/.herdr/`, and none of `hc --help`, `hc server status` or `hc schema` reveals the socket path. Discovery meant listing the state directory.
- There are two sockets per core. `default.sock` speaks the JSON-RPC protocol — its reply to `server.status` is the same status object as via `hc connect`. The per-holder socket accepted a connection but did not answer the same request.
- `server.status` returns the full core status (core id and name, uptime, live and finished terminal counts, holder information), not just the version. The script prints only `version` and `live`.
- Running `hc connect` under a home that has no core makes herdr start a new core in that home, observed while testing the failure path with a throwaway home: a second core with a new id came up listening on that home's socket, and stopped again with `hc server stop` run under the same home. On a machine where a core already runs under the home (this one), the call is genuinely read-only.
- The failure path was verified as well: with the state directory blocked, the script printed `failed: no socket found under ~/.local/state/herdr-core` for the direct route and exited non-zero.
