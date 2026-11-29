# Spike: cross-compile and first-run trust

Plan task 24. Question: can each system build the other's binary, does it run there, and what does each operating system do on first run of an unsigned binary?

Setup: Windows 11 (x64) and macOS 26.6 (Apple silicon, arm64), Bun 1.4.2 on both, same commit. `bun run release` on each system built `dist/fleetctl-windows-x64.exe` and `dist/fleetctl-macos-arm64`.

## Result

| Build on | Artifact | Run on | Output |
| --- | --- | --- | --- |
| Windows | `fleetctl-macos-arm64` | macOS | `0.1.0`, exit 0 |
| Windows | `fleetctl-windows-x64.exe` | Windows | `0.1.0`, exit 0 |
| macOS | `fleetctl-windows-x64.exe` | Windows | `0.1.0`, exit 0 |
| macOS | `fleetctl-macos-arm64` | macOS | `0.1.0`, exit 0 |

Cross-compiling works both ways from the one `bun run release`, with no extra toolchain. The two systems produced **byte-identical** artifacts (same SHA-256 for each file), so "built on the other system" and "built here" are the same file. Compare with `bun spikes/cross-compile/hashes.ts` on each system after `bun run release`.

## What each system did on first run

### macOS (Apple silicon)

- A file copied over the herdr-core channel carries **no quarantine mark** (`xattr -l` empty). Run as-is it printed `0.1.0` with nothing shown. `spctl --assess` still says `rejected`, because Gatekeeper's policy rejects code that is not notarized; that only matters when the quarantine mark is present.
- The copy arrived without the execute bit; `./fleetctl-macos-arm64` failed with `Permission denied` (exit 126) until `chmod +x`. Anything that ships the binary must set it.
- Bun signs the output itself: `codesign -dv` shows `Signature=adhoc`, `flags=adhoc,linker-signed`, no team identifier. Apple silicon refuses to run an unsigned arm64 binary, so this ad hoc signature is what lets it run at all. It is not a trust signature.
- To see what a downloaded copy does, a `com.apple.quarantine` mark was added by hand (`0083;...;Safari;...`). The run then **hung with no output and no exit** (killed after 15 s); `syspolicyd` was busy evaluating it. With the mark removed (`xattr -d com.apple.quarantine`) it ran at once. This was over a remote, non-interactive session, so a Gatekeeper prompt, if one was raised, could not be seen; and a hand-written mark is not the same as one a browser or `curl` writes. Treat it as "a quarantined, un-notarized binary does not simply run", not as the exact user-visible message.

### Windows

- A file copied over the channel has no `Zone.Identifier` stream (no mark of the web). It ran silently: `0.1.0`, exit 0. `Get-AuthenticodeSignature` says `NotSigned`. Defender raised nothing.
- With a `Zone.Identifier` (`ZoneId=3`, the Internet zone) added by hand, running from PowerShell, and through `Start-Process`, still ran silently. SmartScreen's "Windows protected your PC" screen is shown for files opened from Explorer or the shell; a program started from a terminal does not trigger it, and this session had no way to start one from Explorer. **Not observed.**

## Is code signing required?

- **Running on the Fleet Admiral's own machines (the use now planned): no.** Binaries made on the machine, or copied over herdr-core / scp / a shared folder, carry no mark, run silently, and need no signing or notarization. On macOS the linker's ad hoc signature, which `bun build --compile` adds, is enough.
- **Handing the binaries to anyone else by download (the public release): yes, in practice.** macOS Gatekeeper blocks a quarantined, un-notarized binary (needs a Developer ID signature and notarization, paid Apple Developer account). Windows SmartScreen warns on a downloaded unsigned `.exe` (needs a code-signing certificate; reputation builds with use). Users can still override both, and `curl`/`gh release download` on macOS do not set the quarantine mark, but a browser download does.

## Not yet known

- The exact Gatekeeper dialog or message for a browser-downloaded copy (needs a real browser download and a person at the Mac).
- Whether SmartScreen blocks, warns or passes the `.exe` when double-clicked from Explorer after a real download.
- Intel Macs (only arm64 is built) and Windows on ARM (only x64 is built).
- Whether Defender or other antivirus flags a Bun-compiled executable on other machines; none did here.
- The cost, process and lead time of Developer ID notarization and a Windows certificate.

## Method notes

The Mac was used only inside a folder made for the spike and removed afterwards. Files moved in 6 MB base64 pieces because the channel accepts at most 8 MB per write; hashes were checked on both ends.
