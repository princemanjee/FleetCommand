# A Sector is named by its herdr-core machine name, and the merge guard's Sectors are a list in the fleet settings

Status: accepted. Decided by the supervisor on 2026-12-02 for plan Tasks P9.SS2.SH4.T15 (PC) and P2.SS1.SH1.T29 (Mac), from gaps G1 and G2 of the Linux parity inventory (`.scratch/install-and-linux/10-linux-parity-inventory-report.md`).

## What was wrong

FleetCommand knew exactly two Sectors, `windows` and `macos`, and found the one it ran on from the operating system (`sectorOf` in `src/verify-sectors.ts`). On any other system, such as a Linux machine joined with `fleetctl sector add`, this machine had no Sector at all:

- The merge guard (`src/pr-verify.ts`) wrote `not-run` for both Sectors (`unsupported local platform linux`), so `fleetctl pr merge` could never pass, and `bun run verify:sectors` refused to start (G1).
- Memory Alpha (`src/memory-alpha.ts`) had no local Sector, so `designate` crashed, `isDesignatedHere` was never true and the hub refused to start; the Subspace Conduits that need Memory Alpha went with it (G2).

## Decision

1. **A Sector is named by its herdr-core machine name**: the name the other machines' herdr-core gives it (`hc machine ls`, `fleetctl sector ls`). `fleetctl exec --on <sector>` and the merge guard's remote run use that name.
2. **This machine's own Sector name** is the fleet setting `sector` in the fleet home's `settings.json`. herdr-core's machine list never holds the machine it runs on, so the name cannot be read from the core. When the setting is unset it is `windows` on Windows and `macos` on macOS, exactly as before; on any other system it is the fleet's `name` setting, else the host name.
3. **The Sectors the merge guard needs** are the fleet setting `paired_sectors`, a list of Sector names. Unset, it is `["windows", "macos"]`, so nothing changes for a fleet that has not set it. `fleetctl pr merge` needs a recorded pass on the head commit from every Sector in the list. The verifier runs the check here when this machine is in the list, and on every other Sector in the list through herdr-core.
4. **How to reach each paired Sector** stays in the untracked `.verify-sectors.json`. The old form (`machine` and `remotePath`) still names the one other Sector when there is exactly one. The new form has a `sectors` map from Sector name to `remotePath`, an optional `machine` (default: the Sector name) and an optional `os` (`windows`, `macos` or `linux`; default: `windows` for the Sector named `windows`, `macos` for `macos`, else `linux`). A top-level `remotePath` is the default for every Sector. The check runs in PowerShell on a Windows Sector, in `zsh -lc` on a Mac and in `sh -lc` on Linux.
5. **Memory Alpha** may be designated on this machine's own Sector, on any Sector in `paired_sectors`, or on `windows` and `macos`, without a running core. Any other name must still be in the core's machine list (B25r).

## What it rules out

- Deriving the Sector from the operating system alone. Two Linux Sectors in one fleet would collide, and the name would not match what `hc exec --on` needs.
- A fixed pair of Sectors in the code. `SECTORS` in `src/pr-verify.ts` and `BUILTIN_SECTORS` in `src/memory-alpha.ts` are now the default list, not the only names.

## Consequences

- A Linux Sector works with no setting at all for Memory Alpha (its Sector name is its host name). To take part in the merge guard it must be in `paired_sectors`, for example `["fc-ubuntu", "macos"]`, and the machines that verify must be able to reach it.
- Ledger records (`pr.verify`) and a plan item's stored `verification` may carry any valid Sector name, not only `windows` and `macos`.
- Code: `src/sector-names.ts` holds the names and the defaults; `src/verify-sectors.ts`, `src/pr-verify.ts`, `src/memory-alpha.ts` and their users read them from there.
