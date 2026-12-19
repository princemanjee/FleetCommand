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
