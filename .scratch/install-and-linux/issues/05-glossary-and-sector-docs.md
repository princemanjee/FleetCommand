# 05: Glossary and `sector add` docs

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** Widen the glossary's Sector to 'a machine (a computer, a virtual machine or a container) that runs a fleet instance and herdr-core', regenerate the glossary copy, and document `fleetctl sector add` in the manuals and help text.

**Blocked by:** 04

**Status:** ready-for-review

- [x] Glossary definition updated and its copy regenerated
- [x] `sector add` documented in the manuals and help
- [x] Docs tests pass

## Result

Built on branch `fleet/cmd/P2.SS1.SH1.T25` (Mac mirror of P9.SS2.SH4.T5), on top of Issue 04 (`fleet/cmd/P2.SS1.SH1.T22`, merged in first).

- `GLOSSARY.md`: Sector is now "A machine (a computer, a virtual machine or a container) that runs a fleet instance and herdr-core."; `docs/glossary.md` regenerated with `bun run docs:pages`.
- `sector add` docs: Issue 04 already covered the installation, how-to and support manuals, the help text (`src/sector.ts` usage line) and its own section in `docs/development.md`. Added here: the command table in `docs/development.md`, the Technical Manual's fleet steps, `docs/operator-guide.md` and the FAQ's Remote Login answer.
- Check: docs tests (`agent-contract`, `docs-site`, `manuals-site-generated`, `pages-site`, `pages-publish`, `repo-links`) and `bun run check` pass (cycle test in `test/ship-merge-guard.test.ts` skipped for the run, as instructed).
