# Development

FleetCommand's `fleetctl` is TypeScript on Bun (decision D1). Install Bun, then run `bun install` once.

| Task | Command |
| --- | --- |
| Run | `bun run fleetctl --version` |
| Test | `bun run test` |
| Lint | `bun run lint` |
| Format | `bun run format` |

`bun run check` runs lint, the format check, the type check, the tests and `fleetctl --version` in one go. It is the same command in PowerShell, Git Bash and zsh.

Standard APIs are used wherever one exists, so Node stays a drop-in fallback; keep any Bun-only API behind one small module.

Line endings are LF everywhere (`.gitattributes`).

## Release binaries

`bun run release` builds one single-file executable per supported system into `dist/` (ignored by git), using `bun build --compile`:

| Artifact | Target |
| --- | --- |
| `dist/fleetctl-windows-x64.exe` | Windows x64 |
| `dist/fleetctl-macos-arm64` | macOS arm64 |

Both build from any of the three systems with the one command. The version is imported from `package.json` when the code is bundled, so the binary embeds it and reads nothing from disk at run time. The artifacts need no Bun or Node on the machine that runs them.

`bun run release:verify` runs the artifact for the current system with `--version` and checks that it prints the `package.json` version. To check a build end to end, run `bun run release && bun run release:verify`; it is the same command in PowerShell, Git Bash and zsh.

## Verifying both Sectors

Hosted: `.github/workflows/check.yml` runs `bun install --frozen-lockfile` and `bun run check` on a Windows and a macOS runner for every push and pull request.

Local: `bun run verify:sectors` runs `bun install && bun run check` here and, through herdr-core (`hc exec --on`), on the paired Sector, then prints one `windows: pass|fail` line and one `macos: pass|fail` line and exits non-zero if either fails. It detects which side it is on, so the same command works from either Sector. Give it the paired machine (name from `hc machine ls`) and the repository path there with `--machine` and `--remote-path`, or copy `verify-sectors.example.json` to the untracked `.verify-sectors.json`. The paired Sector needs a copy of this repository and Bun.

## Commission

`fleetctl commission [path]` (default `.`) creates `.fleet/` at the root of the git repository containing `path`: the charter `ops.toml`, the `ships/`, `spacedock/` and `ledger/` folders, and `palace/` with only a pointer to Memory Alpha. It adds `/.fleet/` to the repository's exclude file, found with `git rev-parse --git-path info/exclude`, so it is right in a linked worktree. A second run changes nothing and says so. It refuses, with a non-zero exit, a path outside a git repository.

The check runs it against throwaway repositories in a temporary directory, the same command in PowerShell and zsh: `bun test test/commission.test.ts`.
