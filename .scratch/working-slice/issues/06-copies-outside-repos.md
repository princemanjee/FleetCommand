# 06: Test copies live outside other repos

**What to build:** Every place that makes a scratch or test copy of a repo for an agent makes it in a folder that is not inside another repo, so an agent there never loads a parent repo's contract.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Every scratch or test copy the code makes is outside any other git repository
- [ ] A test fails if a copy would be made inside another repository

## Try it (the owner runs these)

1. Run the slice's end-to-end check and note the folder it reports for its scratch repo: it is not inside any of your repos.

## Comments
