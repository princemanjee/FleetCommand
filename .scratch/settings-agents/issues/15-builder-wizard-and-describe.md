# 15: FleetView: the builder's step-by-step and describe-the-job ways

**Plan Task:** P27.SS4.SH1.T5

**Feature:** Agent builder

**Agent template:** front-end (claude-code, sonnet)

**Blocked by:** 13 (FleetView: the New agent builder, on one page), plan P27.SS4.SH1.T3; 14 (Agent builder: fleetctl agent template draft, a template drafted from a sentence), plan P27.SS4.SH1.T4

**Owner decisions:** D5 answered: "ALl the above.  Make options that allow users to cre3ate agents using various methods in a flexible way."

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

The rest of the owner's D5 ("ALl the above.  Make options that allow users to cre3ate agents using various methods in a flexible way."), in the frame ticket 13 built: (1) Step by step: Start from, Role and model, Kits and tools, Machines and done, Review and save, with Back and Next, each step checked before Next; (2) Describe the job: a box and a Draft it button that runs fleetctl agent template draft and fills the draft for the user to adjust in either way. All ways share one draft, so switching way keeps every choice made so far.

## Acceptance

- [ ] the same choices made step by step and on one page save the same template
- [ ] Draft it fills the draft; anything dropped is listed; nothing is saved until Save
- [ ] switching between the three ways keeps every choice
- [ ] a herdr-app shot on the Mac and the PC shows each way
- [ ] `bun run check` passes

## Try it

1. Agents > Templates > New agent > Step by step; walk the five steps and save; fleetctl agent template show <slug>
2. New agent > Describe the job; type a job; Draft it; adjust the model on the one-page view; save
3. Start step by step, switch to one page halfway; nothing chosen is lost
