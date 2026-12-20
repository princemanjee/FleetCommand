# Proof: terminal bridge (P22.SS2.SH1.T1, ticket 24)

Run from the Mac Studio berth `.fleet/spacedock/cmd-P22.SS2.SH1.T1`, 19 Dec 2026.
Everything below used a temporary fleet home or a private herdr-core session; the real
fleet home and the core in use were not touched.

## Proven automatically

| Acceptance item | Cover | Result |
| --- | --- | --- |
| A test viewer connects, types a command and reads its output | `test/term-bridge.test.ts` (real localhost WebSocket server + `test/fixtures/term-viewer.ts`); `test/term-bridge-core.test.ts` (private herdr-core, kept shell with no argv, `echo BRIDGE-OK` typed by the viewer) | **PASS** |
| After the viewer drops and reconnects, it receives the output it missed | `test/term-bridge.test.ts`: first viewer receives `first`, drops, two more polls run, second viewer reconnects with `?offset=<bytes>`, gets `missed-1`/`missed-2` and no duplicate `first`; core integration reconnects with offset and runs a second command | **PASS** |
| A look-only viewer cannot type or resize | `test/term-bridge.test.ts`: look-only viewer sends `INPUT`, `ctrl+c` and `RESIZE`; `send`, `keys` and the injected `resize` hook receive nothing while output and PING still arrive. `test/term-cli.test.ts`: `term serve --look-only` drops typing and `RESIZE` | **PASS** |
| A wrong or missing token is refused; the server listens on localhost only | `test/term-bridge.test.ts`: HTTP `/` with missing, empty or wrong `?token=` is 401; WebSocket with missing/wrong token refuses to connect; `hostname: "0.0.0.0"` is refused before listening; server binds `127.0.0.1`. `test/term-cli.test.ts`: running `term serve` refuses a wrong token | **PASS** |
| Up to 1 MiB replay | `test/term-bridge.test.ts`: 1 MiB + 4 input bytes gives `HELLO.offset` 4 and exactly 1 MiB of replay; an offset past the end is pinned to the end | **PASS** |
| `term open` keeps a shell in the Berth with `fleet.role=shell` | `test/term-cli.test.ts` fake core: `terminal.run` receives `cwd`, `keep: true`, `labels: {"fleet.role": "shell", "fleet.task": <task>}`, `no_parent`, `outlive_parent`, `no_notify`, and no `argv` or `line`. `test/term-bridge-core.test.ts`: private core accepts those exact fields and starts a live shell | **PASS** |
| Shell terminals stay out of agent lists | `test/screen-terminals.test.ts`: `fleet.role=shell` is not an agent terminal even with a working status or a shell-looking name | **PASS** |
| Other Sectors through the same SSH forward as previews | `test/term-cli.test.ts`: `term serve --on pc --remote-port <n> --token <t>` runs `previewSshArgv("pc", localPort, remotePort, "ssh")` through the real detached forward fixture (`test/fixtures/fake-ssh-forward.ts`), and an HTTP request on the local port reaches the remote stand-in bridge | **PASS** |
| `bun run check` | `check:plain-words`, `biome lint`, `biome format`, `tsc --noEmit`, full `bun test`, `fleetctl --version` | **PASS** |

Commands run:

```
bun test test/term-bridge.test.ts test/term-cli.test.ts test/term-bridge-core.test.ts test/screen-terminals.test.ts test/agents-lint.test.ts
bun run check
```

The private-core test skips itself when `hc` is not on `PATH`; with the Mac's
`~/.local/bin/hc` present it ran in about 3 s.

## Mac to PC leg

The PC leg was **not run live from this berth**: no PC Sector is configured in this
isolated check-out (`~/.ssh/config` has no PC host block), and the proof must leave
the PC's real core and fleet home untouched.

The same path is proven end to end on loopback with the real ssh fixture above. To
run it live from the Mac against the PC:

1. On the PC, in the Task's Berth, run `fleetctl term open <task> --shell --json`.
2. On the PC, run `fleetctl term serve --json`; note `port` and `token` (or name the
   shell with `--terminal <address>`).
3. On the Mac, run
   `fleetctl term serve --on <pc-sector> --remote-port <pc-port> --token <token> --json`.
   This starts the same `ssh -N -L 127.0.0.1:<localPort>:127.0.0.1:<pc-port>` forward
   that `fleetctl preview` uses (no prompt, `ExitOnForwardFailure=yes`, detached).
4. Connect the test viewer:
   `bun test/fixtures/term-viewer.ts "ws://127.0.0.1:<localPort>/?token=<token>" --send "echo hello" --timeout 5000`.
   Type `echo hello`, disconnect, connect again with `--offset <n>` and see the
   output produced while disconnected. Add `--look-only` on the PC's
   `fleetctl term serve` to confirm the viewer cannot type or resize.

## Clean-up

The private herdr-core was stopped and its state folder and temp shell folder were
deleted by the test's `afterAll`. The detached fake-ssh process was ended and its
temp fleet home removed. No real terminal, core or fleet home was changed.
