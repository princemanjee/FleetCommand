# 02: Test preload stops importing a dev gate (process-tree helpers)

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Move the process-tree helpers (`sampleParents`, `isDescendant`) out of the phase 3 dev gate into a module that both the gate and the test preload import. No behaviour change. This is a prefactor for 03.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The test preload imports no dev gate
- [ ] The phase 3 gate and the preload share the new module
- [ ] `bun run check` passes; the preload-dependent tests pass
