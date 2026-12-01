# 10: Ship Class approvals ADR (scout)

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Report only, no code change. Write an ADR in `docs/adr/` that says, for each Ship Class (claude-code, codex, antigravity, opencode, gemini, perplexity), how command approvals are answered when nobody is at the keyboard and what, if anything, stops a write outside the Berth. Record plainly that the Berth is a convention, not an operating-system boundary, and lay out the options for decision 3 (none, keep the convention; a sandbox wrapper on macOS first; both systems) without choosing.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The ADR covers all six Ship Classes, with sources in the code or the harness docs
- [ ] It records that the Berth is not enforced by the operating system
- [ ] Decision 3's options are laid out, unchosen
- [ ] No source file changes
