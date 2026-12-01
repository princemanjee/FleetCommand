# 14: Release publish script with dry run

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Add a `release:publish` script (the Task names `package.json`): refuse unless the tree is clean and on `main`; run the check and the Sector verification; build and verify; pack one archive per included system (binary plus the UI folders) for macOS and Windows only (D22); write a SHA-256 checksum file; create the annotated tag from `package.json`'s version; create the GitHub release as a pre-release. `--dry-run` prints each command and changes nothing.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Refuses an unclean tree and any branch other than `main`
- [ ] Steps run in order; only macOS and Windows are packed
- [ ] The dry run creates no tag and never calls `gh`
- [ ] Tested with a stand-in runner; the test creates no tag and calls no `gh`
