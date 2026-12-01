# 13: Unsigned macOS binary report (scout)

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Report only, no code change. Report what a downloaded, unsigned macOS `fleetctl` binary does on a clean Mac (Gatekeeper, quarantine) and what FleetCommand's existing Mac signing code already covers, with the options for decision 5 (ad hoc signature; paid Developer ID with notarization). Say plainly which parts were checked on a Mac and which come from documentation. Write it under `.scratch/review-fixes-d33728a/`.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The report states behaviour, sources and what was not verified
- [ ] Decision 5's options and costs are laid out, unchosen
- [ ] No source file changes
