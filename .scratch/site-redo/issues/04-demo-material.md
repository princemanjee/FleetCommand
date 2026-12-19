# 04: Demo material: the replayed run recorded from a real session, and the screenshots chosen

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**Plan Task:** P24.SS2.SH1.T2

**What to build:** For what D8 chose. Replayed run: record one real fleetctl session (a bug filed, its fix Task dispatched, a decision answered, the check passing, the merge) on a scratch Spacedock, save it as timed lines in assets/demo/run.json with a small player script that types it into a Terminal window, showing everything at once under reduced motion or without JavaScript. Screenshots: choose four to six from docs/manuals/*/img/, each with alt text; retake or crop any that shows a machine name, a path or a cost. Video or a sample fleet, only if D8 chose them.

**Blocked by:** 01 (Copy the Hyperreal 3D and Terminal design systems into the site by a rerunnable script), the owner's decision P10.SS1.SH1.T159.D8

**Status:** needs-info (waits on the owner's decisions)

**Spec:** .scratch/site-redo/spec.md

- [ ] Every line of run.json comes from the recording; the recording's source is named in assets/demo/SOURCE.md
- [ ] With prefers-reduced-motion the whole session shows at once
- [ ] No chosen picture shows a machine name, a home path, a key or a cost
- [ ] Every picture has alt text
- [ ] `bun run check` passes

## Try it

1. Open assets/demo/player.html (the test page) in Chrome and watch the run type out
2. Turn on reduced motion in the operating system, reload, and see the whole run at once
3. Open each chosen screenshot and look for private details

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS2.SH1.T2.TG1 | Record a real session on a scratch Spacedock and write run.json | Mac · Claude Code · Sonnet |
| P24.SS2.SH1.T2.TG2 | Replay player with reduced-motion and no-script fallbacks | Mac · Claude Code · Sonnet |
| P24.SS2.SH1.T2.TG3 | Choose, crop and caption the screenshots | Mac · Antigravity · Gemini Neon |
