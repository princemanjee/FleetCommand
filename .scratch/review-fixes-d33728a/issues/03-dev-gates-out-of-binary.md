# 03: Dev gates leave the shipped binary

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Move the five dev gates, the zero-token check and the stand-in harness (decision 7 / D23) into a top-level dev folder with its own entry. The product CLI loads that entry only at run time and only when it exists on disk beside the source. From a source checkout `fleetctl dev ...` works as before; a compiled binary answers dev commands with a source-only message and exits non-zero. Rewire the zero-token script, the Linux smoke script, test imports and the tsconfig/Biome include lists so the dev folder is still type-checked and linted (the Task text names `package.json`, `tsconfig.json` and `biome.json`, which the merge guard protects). Update the `fleetctl dev` sections of the development docs and the help text (mark `dev` source-only). If a computed-path dynamic import still bundles the dev folder, any other method that passes the checks below is allowed.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] From source, `bun src/cli.ts dev gate 1` routes as before
- [ ] A compiled binary answers `fleetctl dev gate 1` with the source-only message and a non-zero exit
- [ ] Searching the compiled binary for `phase 5 gate` finds nothing
- [ ] The report states the binary size before and after
- [ ] The dev folder is type-checked and linted by `bun run check`
- [ ] Migrate, import-firstmate and the no-mistakes gate stay in the product
