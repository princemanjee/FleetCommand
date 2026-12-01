# 15: Install from a release

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** Add a download path to both new-machine installers for people without Bun, keeping the clone path for contributors. Put 'Download' first in the README's Install section and the Installation Guide; add `CHANGELOG.md` with a 0.1.0 entry. Report how `fleetctl upgrade` and `fleetctl sync` should behave for a release install, without changing them.

**Blocked by:** 14

**Status:** ready-for-agent

- [ ] Both installers offer download and clone
- [ ] README and Installation Guide lead with Download
- [ ] CHANGELOG has a 0.1.0 entry
- [ ] The upgrade/sync report exists; those commands are unchanged
