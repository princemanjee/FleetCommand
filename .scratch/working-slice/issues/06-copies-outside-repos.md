# 06: Agents' copies live outside other repos

**What to build:** Every isolated copy an agent works in, and every scratch or test copy, is made in a folder that is not inside another repo, so an agent there never loads a parent repo's contract. When a registered repo itself sits inside another repo (as FleetCommand sits inside firstmate's folder on the owner's PC), its agents' isolated copies are made outside that parent instead of under the repo's own `.fleet/` folder, using the per-repo override that decision D3 already allows. Widened on 2026-11-24 by the owner's choice (a) at the ticket-03 review: Claude Code reads `CLAUDE.md` in every folder above the one it starts in.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the supervisor, 2026-11-25)

- [ ] Every scratch or test copy the code makes is outside any other git repository
- [ ] A test fails if a copy would be made inside another repository
- [ ] For a repo that sits inside another repo, a started agent's isolated copy is outside the parent repo
- [ ] An agent started in such a copy is told only the agent contract, never a parent repo's contract

## Try it (the owner runs these)

1. Start an agent on a scratch task in FleetCommand on this PC, and ask it "what is your role here?": it says it is an agent working one task, and never that it is the first mate.
2. Run the slice's end-to-end check and note the folder it reports for its scratch repo: it is not inside any of your repos.

## Comments
