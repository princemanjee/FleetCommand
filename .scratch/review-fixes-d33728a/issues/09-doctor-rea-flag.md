# 09: REA lines only on request

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Print the REA lines only with `--rea`, or when the Spacedock's plan holds an Assimilation. Keep the `rea` object in `--json` output (check which FleetView screens read it first).

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] No REA lines by default
- [x] `--rea` brings them back
- [x] A plan with an Assimilation shows them without the flag
- [x] `--json` still carries `rea`
