# 08: `doctor` reports the essentials first

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** `fleetctl doctor` prints an essentials section first, one line each with `ok` or what is missing and how to fix it: herdr-core found and running (reuse the core status check), herdr-app found, the installed `fleetctl` and its version, the git version, each Ship Class program on PATH by name, the watcher (reuse watch status). Sign-in is shown only where it can be checked without starting an agent program, otherwise `sign-in: not checked`. Exit 1 for a missing core, a missing app or no Ship Class program at all; one missing optional program is information only (D21). The machine checks run from any folder; outside a Spacedock, one line says so with the `fleetctl commission` hint. Update Quick Start step 2 and the Support Guide.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] With the core stopped, the first lines say so and how to start it, exit 1
- [ ] One line per Ship Class program, found or missing
- [ ] One missing optional program leaves exit 0
- [ ] No agent program is launched
- [ ] Tests use stand-in runners only, never the real machine
- [ ] Docs updated
