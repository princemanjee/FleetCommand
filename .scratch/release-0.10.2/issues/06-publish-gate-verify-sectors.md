# Run every Sector's check before publishing 0.10.2

Status: needs-triage
Type: task

`bun run release:stage` skips `bun run verify:sectors`; `bun run release:publish` runs it as its gate. T94 ran `bun run check` on the PC only (inside the stage). Before the owner publishes, `verify:sectors` must pass on the PC and the Mac (and the ROG once it is back on the tailnet), from `main` after T94 lands.

Done when: `bun run release:publish` has run on the owner's go, or `verify:sectors` has passed on `main` and the owner has the result.
