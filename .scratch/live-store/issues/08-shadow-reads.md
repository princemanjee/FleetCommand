# 08: Shadow: the live connection fills memory while pages still read today's way; a check compares the two

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** The window's live connection (decisions D3, D9, D10). **Sprint:** Live client and shadow reads.

**Plan Task:** P26.SS3.SH1.T2

**What to build:** Every page still draws from today's reads while the live connection fills memory beside them. A comparison (fleetctl screen check --here --compare-live, with the headless host given a WebSocket stand-in that reaches the real store) draws each page from both and lists every count or row that differs. Run on the Mac, the PC and the ROG until no difference remains; fix differences in the feed's key mapping.

**Priority:** urgent

**Blocked by:** 07 (The window's live client: connect over WebSocket, read its pages' keys, follow changes, save the last values)

**Status:** ready (D1-D7 answered 19 Dec; P26.SS1.SH1.T2 and T3 wait on D9, P26.SS5.SH1.T1 on D8 and D10)

**Spec:** .scratch/live-store/spec.md

- [ ] screen check --here --compare-live on each machine lists 0 differences for every page
- [ ] Pages on screen are unchanged (shadow only)
- [ ] bun test of the fleet-view store layer covers live values, last.json values and neither
- [ ] `bun run check` passes

## Try it

1. On the Mac: fleetctl screen check --here --compare-live --json and see differences: []
2. The same on the PC and the ROG through fleetctl exec --on <machine>

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS3.SH1.T2.TG1 | Headless host's WebSocket stand-in and the live values in the store layer's shadow path, with tests | Mac · Claude Code · Sonnet |
| P26.SS3.SH1.T2.TG2 | screen check --compare-live and its test | Mac · Claude Code · Sonnet |
| P26.SS3.SH1.T2.TG3 | Run the comparison on the three machines, fix differences in the key mapping | Mac · Claude Code · Opus |
