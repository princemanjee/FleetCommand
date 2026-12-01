# 04: Charter can name extra guarded files

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Add a `guarded` key to the charter's `[verify]` table: a list of repository-relative names or globs. Strings only, no absolute paths, no `..`; an empty list is allowed. The list always adds to the built-in and ecosystem defaults and never replaces them (D19). A merge whose branch changes a listed file is refused unless the Task text names it, with today's refusal wording and the merge-refused record. Document the key in Technical Manual section 6 and the merge guard text in section 9.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] A change to a charter-listed file is refused at `fleetctl ship merge` when the Task does not name it
- [x] The same change merges when the Task names it
- [x] A charter list does not switch off any default
- [x] Absolute paths, `..` and non-strings are charter errors
- [x] TypeScript merge-guard behaviour is unchanged
- [x] Docs updated
