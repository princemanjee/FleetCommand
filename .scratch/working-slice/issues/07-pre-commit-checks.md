# 07: Checks run before every commit

**What to build:** The pre-commit hook runs lint, the format check and the typecheck as well as the existing secrets check, so broken code cannot be committed.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the supervisor, 2026-11-25)

- [ ] A commit with a type error is refused, with the error shown
- [ ] A commit with bad formatting is refused
- [ ] A clean commit still goes through, in under a minute

## Try it (the owner runs these)

1. In a scratch branch, add a line that is a type error and try to commit it: it is refused.
2. Remove the line and commit: it goes through.

## Comments
