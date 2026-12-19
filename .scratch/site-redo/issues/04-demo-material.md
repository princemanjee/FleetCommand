# 04: Demo material: the replayed terminal session and the recorded FleetView video, both from one real run

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**Plan Task:** P24.SS2.SH1.T2

**What to build:** Owner, D8: 'A replayed terminal session; An interactive sample fleet; A recorded video of FleetView' (the sample fleet is its own Task). Replayed run: record one real fleetctl session (a bug filed, its fix Task dispatched, a decision answered, the check passing, the merge) on a scratch Spacedock, save it as timed lines in assets/demo/run.json with a small player script that types it into a Terminal window, showing everything at once under reduced motion or without JavaScript. Video: a short screen recording of FleetView during the same real run, muted, with captions, saved small enough for the site (assets/demo/fleetview.mp4 plus a poster image and a captions file); it never autoplays under reduced motion, and without JavaScript the poster and captions text show. Nothing in either shows a machine name, a home path, a key or a cost; anything that does is re-recorded. Close every window and process the recording starts.

**Blocked by:** 01 (Copy the Hyperreal 3D and Terminal design systems into the site by a rerunnable script)

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] Every line of run.json comes from the recording; the run's source is named in assets/demo/SOURCE.md
- [ ] With prefers-reduced-motion the whole session shows at once and the video does not autoplay
- [ ] The video is muted, has captions and a poster, and shows no machine name, home path, key or cost
- [ ] The video and the replay come from the same real run
- [ ] `bun run check` passes

## Try it

1. Open assets/demo/player.html (the test page) in Chrome and watch the run type out, then play the video with captions on
2. Turn on reduced motion in the operating system, reload, and see the whole run at once and the video still
3. Watch the video through and look for private details

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS2.SH1.T2.TG1 | Record a real session on a scratch Spacedock and write run.json | Mac · Claude Code · Sonnet |
| P24.SS2.SH1.T2.TG2 | Replay player with reduced-motion and no-script fallbacks | Mac · Claude Code · Sonnet |
| P24.SS2.SH1.T2.TG3 | Record, trim and caption the FleetView video of the same run | Mac · Claude Code · Sonnet |
