# 09: REA lines only on request

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Print the REA lines only with `--rea`, or when the Spacedock's plan holds an Assimilation. Keep the `rea` object in `--json` output (check which FleetView screens read it first).

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] No REA lines by default
- [ ] `--rea` brings them back
- [ ] A plan with an Assimilation shows them without the flag
- [ ] `--json` still carries `rea`
