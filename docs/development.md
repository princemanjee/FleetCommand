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
