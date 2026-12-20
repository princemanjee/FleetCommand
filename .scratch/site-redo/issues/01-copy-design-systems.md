# 01: Copy the Hyperreal 3D and Terminal design systems into the site by a rerunnable script

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** Foundations: the design systems copied in, and the site check. **Sprint:** Foundations.

**Plan Task:** P24.SS1.SH1.T1

**What to build:** scripts/vendor-design-systems.ts reads the two zips from a path given on the command line and copies tokens.css, components/bundle.css and components/bundle.js of each into assets/ds/hyperreal/ and assets/ds/terminal/, React 18 UMD into assets/ds/vendor/, and writes assets/ds/SOURCE.md (zip, date, each file's hash). It also writes a rescoped copy of each system's tokens under a wrapper class (ds-terminal, ds-hyperreal) for pages that hold both (spec, Implementation Decisions). It checks the shipped Hyperreal files against the owner's 225 degree shadow and extrusion angle and 135 degree gradient angle and, on a difference, holds a decision instead of changing anything. The zips are never unzipped into the Design Systems repository.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] Running the script twice gives the same files and the same SOURCE.md
- [ ] A zip missing an expected file is refused with its name
- [ ] The rescoped tokens set no custom property on :root
- [ ] No file under assets/ds/ names a CDN
- [ ] The angle check's result is recorded in the ticket's comments, with a decision held if it differs
- [ ] `bun run check` passes

## Try it

1. On the PC run: bun scripts/vendor-design-systems.ts --zips "W:\Code\Github\Design Systems" and see assets/ds/hyperreal, assets/ds/terminal, assets/ds/vendor and assets/ds/SOURCE.md appear
2. Run it again; git status shows no change
3. Open assets/ds/SOURCE.md and see both zips named with each file's hash

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS1.SH1.T1.TG1 | Copy script, rescoped tokens and SOURCE.md, with tests | PC · Claude Code · Sonnet |
| P24.SS1.SH1.T1.TG2 | Angle check against the owner's 225 and 135 degree preferences | PC · Claude Code · Haiku |

## Comments

**Angle check (19 Dec 2026, `Hyperreal 3D.zip`, files dated 2026-11-22): no difference, no decision held.** Angles are read on the screen, degrees clockwise from the right (right 0, down 90, left 180, up 270).

- Extrusion: `components/bundle.css` pulls each slab's side faces by `--d` up and to the left (`top` and `left` of `::before` are `calc(var(--d) * -1)`), so the extrusion runs 225°. Owner's 225°: matches.
- Shadow: all 72 layers of the six material shadows in `tokens.css` have positive x and y offsets, so cast shadows fall about 63° (down and to the right), the far side of the 225° axis, as light from the upper left gives. Owner's 225° shadow and extrusion: matches on that axis.
- Gradient: every diagonal gradient (`linear-gradient(135deg, ...)` in `bundle.css` and `bundle.js`) is 135°. Owner's 135°: matches.

Reading chosen: 225° names the extrusion axis (up and to the left), and the cast shadow is the same axis the other way. If the owner means a shadow that points to 225° itself, that is a different reading and would need a decision; nothing was changed. Rerun `bun scripts/vendor-design-systems.ts --zips <folder>` to recheck; it exits 2 and lists the difference if a future zip changes.
