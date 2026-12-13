# Bring REA (rea-tool) into the assimilation tools (P4.SS1.SH1.T19)

Fleet Admiral, 12 Dec: "keep rea-tool and integrate it into fleet commands assimilation tools".

## What is already there

FleetCommand already installs upstream's `rea-agents` npm package at one pinned version (`src/rea.ts`),
checks its MCP server in `fleetctl doctor`, gives a REA task's worker `rea mcp` for one launch, and tracks
the analysis programs (Ghidra, JADX, ...) in `src/rea-programs.ts`. What it lacks:

1. It does not know about the owner's **rea-tool** clone (morluto/rea, newer than the pin, with the
   `unblob` and `wakaru` submodules). Doctor cannot say it is there or whether it is built.
2. Where an Assimilation inspects a program, the Scan brief says only "do the REA analysis". It does not
   say which of REA's analyses fit the artifact (an `.asar`, a `.apk`, a firmware image, a .NET `.dll`...).

## What this adds

- `src/rea-tool.ts` (new, pure + injectable):
  - `findReaTool()` detects a clone: `FLEETCTL_REA_TOOL`, else `~/Code/GitHub/rea-tool`,
    `~/Code/Github/rea-tool`, `W:\Code\Github\rea-tool`. It reads only `package.json` (name must be
    `rea-agents`), `LICENSE`, whether `dist/` is built and whether the `unblob` / `wakaru` submodules
    are checked out. It runs nothing and writes nothing in the clone.
  - `classifyArtifact(path)` and `reaAnalysesFor(path)`: from the file name, which REA command suits it
    (`rea inspect-artifact`, `analyze-javascript-application`, `inspect-managed-members`, `analyze
    --provider ...`, firmware via Unblob/Binwalk, bundle recovery via Wakaru, ...).
- Doctor (`--rea`): a "REA checkout" line (path, version, licence, built, submodules) beside the
  existing REA lines; absent clone is information, never a failure.
- Scan brief: a Scan's brief lists the analyses REA offers for its Species' path, as hints.
  No filter or refusal wording is added (ADR 0001).
- `fleetctl assimilation tools [--json] [<path>...]`: shows REA's state and the analyses offered per path.

## What it does not do

- No REA code or docs are copied into FleetCommand; only command names are referenced. REA is MIT
  (Copyright 2026 morluto); `THIRD_PARTY` mention is added to docs with its link and licence.
- Nothing is pushed to REA's upstream; the clone is only read.
- The pinned `rea-agents` install and `rea mcp` launch are unchanged.

## Try it

1. `bun test test/rea-tool.test.ts`
2. `FLEETCTL_REA_TOOL=<your rea-tool folder> bun run fleetctl doctor --rea` shows the checkout line.
3. `bun run fleetctl assimilation tools /path/app.asar /path/firmware.bin`
