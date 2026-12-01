# 01: Product code stops depending on a dev gate (self-command helper)

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Move the shared self-command helper out of the phase 1 dev gate into a small product module, and point the watch CLI, the product CLI and the tests that use it at the new module. No behaviour change. This is a prefactor for 03.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] No product source file imports the self-command helper from a dev gate
- [ ] Every former importer (product and tests) uses the new module
- [ ] `bun run check` passes with no new lint warnings
- [ ] Existing tests that cover the helper pass unchanged
