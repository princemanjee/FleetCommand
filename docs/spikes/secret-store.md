# Spike: operating-system secret store

Plan task P1.SS2.SH2.T3. Store, read and delete one secret in Windows Credential Manager and in the macOS Keychain from the chosen runtime, without PowerShell.

> Since bug B20 (task P10.SS1.SH1.T24) the Mac no longer uses `Bun.secrets` for the fleet's secrets: the login keychain it writes to is closed to FleetView's core and to SSH. The Mac's values are in FleetCommand's own keychain file; see `docs/development.md`, "The secret store on a Mac". Windows is unchanged.

## Mechanism chosen

Bun's built-in `Bun.secrets` (`set`, `get`, `delete`) in Bun 1.4.2. It talks to Windows Credential Manager on Windows and to the Keychain on macOS, so one mechanism covers both. No package, no foreign-function call and no Rust helper is needed, and D1's last-resort Rust helper is not triggered.

`Bun.secrets` is Bun-only. It is kept behind one module, `spikes/secret-store/secret-store.ts` (`setSecret`, `getSecret`, `removeSecret`). If Node is ever the runtime, only those three bodies change, most likely to a small maintained keyring package; Node itself has no secret store API.

## How to run

One command, unchanged in PowerShell, Git Bash and zsh, from the repository root after `bun install`:

```sh
bun spikes/secret-store/roundtrip.ts
```

It uses a random throwaway service and name, runs set, get, the operating system's own tool, then remove, checks the entry is gone, and prints a final `RESULT` line. On failure it removes the entry and exits non-zero. `bun run check` also runs a test of the same round trip.

To see the entry yourself:

- Windows: `cmdkey /list`, or Credential Manager under Windows Credentials. The entry appears as a Generic credential with target `<service>/<name>`.
- macOS: `security find-generic-password -s <service> -a <name>` (add `-w` to print the value). Keychain Access shows it under the login keychain.

The script runs the matching command itself between set and remove and prints it, without printing the secret.

## Results

| Measurement | Windows 11, Bun 1.4.2 | macOS |
|---|---|---|
| set | about 3 ms (3.1 to 3.7) | _to fill_ |
| get | about 4 ms (3.5 to 4.2) | _to fill_ |
| remove | about 0.6 ms | _to fill_ |
| Entry visible in system tool between set and remove | yes, `cmdkey /list` showed `LegacyGeneric:target=fleetctl-spike/throwaway-<id>` | _to fill_ |
| Left behind after the run | nothing (`cmdkey /list` shows no `fleetctl` entry) | _to fill_ |
| Prompt shown by the operating system | none | _to fill_ |

Three Windows runs were made (two by the script, one earlier probe); all succeeded.

## Notes

- Removing an entry that does not exist returns `false` rather than throwing.
- Setting an existing name replaces its value.
- Windows stores the entry as a Generic credential with the target `<service>/<name>`, persisted for the logged-in user.
- On macOS, the first access to a Keychain item created by another program can prompt; items this tool creates itself should not. That is the thing to watch in the macOS run, and the table above is to be filled from it.
