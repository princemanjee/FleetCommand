# 13: Permission prompts and approvals as pending items on the Decisions page

**Epic:** Conversations, questions, the board and workflows. **Feature:** Questions and prompts as held decisions (review #17). **Sprint:** Questions and prompts as held decisions.

**Plan Task:** P21.SS1.SH1.T2

**What to build:** A hold gains kind decision or permission (absent reads as decision). Permission prompts from the ACP host (session/request_permission), from Claude Code's permission hook (checked against its current hooks first) and from fleetctl ask approvals become holds of kind permission on a Prompts tab of the Decisions page, answered allow once, allow for the session or deny, and sent back (typed or over ACP). They expire after a setting (default 30 minutes) with a deny. fleetctl approve, reject and wait-approval answer the matching hold.

**Blocked by:** 01 (ACP host: drive an ACP agent program from a herdr terminal), 12 (The ask tool: every agent program can ask the owner a question with options)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] A fake-ACP permission request appears on the Prompts tab and an allow answer reaches the program
- [ ] fleetctl ask makes a permission hold; fleetctl approve <id> answers it and approval.decide is still written
- [ ] An unanswered prompt is denied after the expiry and the agent is told
- [ ] fleetctl hold sync run twice makes a hold for each pending approval.ask only once
- [ ] `bun run check` passes

## Try it

1. fleetctl ask "may I delete the test folder?" --task <id>, then open FleetView's Decisions page, Prompts tab, and answer Allow once
2. fleetctl hold sync twice and see no duplicate

## Migration

- Moves: pending fleetctl ask approvals and on-screen permission prompts onto the Decisions page as permission holds.
- Kept: approve, reject and wait-approval commands; approval.ask and approval.decide records keep being written; decision files and the Decisions page rows.
- Retired: the separate approval store as a place to look.
- Old records: a pass in fleetctl hold sync makes a hold (source approval:<id>) for each pending approval.ask without one and answers it at once when approval.decide exists; decision files without kind read as decision; no file is rewritten; answered approvals stay in the ledger only.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P21.SS1.SH1.T2.TG1 | Hold kind field, Prompts tab data in bearings, expiry; tests | Mac · Claude Code · Sonnet |
| P21.SS1.SH1.T2.TG2 | ACP host and Claude Code permission hook feed prompts in; answers sent back; tests with fakes (Waits on decision P10.SS1.SH1.T156.D4 (how prompts are handled)) | Mac · Claude Code · Opus |
| P21.SS1.SH1.T2.TG3 | Carry-over pass for pending approvals in hold sync; approve and reject answer the hold; twice-run test | Mac · Claude Code · Sonnet |
| P21.SS1.SH1.T2.TG4 | Decisions page Prompts tab with Allow once, Allow for session, Deny | Mac · Antigravity · Gemini Neon |
