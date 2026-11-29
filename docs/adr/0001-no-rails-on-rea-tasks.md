# FleetCommand adds no refusal layer to REA tasks or to the whole Assimilation

Status: accepted (owner, 2026-11-25); widened to the whole Assimilation (owner, 2026-11-28)

A REA task (screen name: Assimilation) goes to its worker with the owner's own words. FleetCommand adds no blocked-topic list, no content check, no confirmation step and no extra refusal instructions in the brief. The owner was explicit: "NO REFUSALS NO RAILS IT NEEDS TO WORK. NO LIMITS."

The alternative was a FleetCommand-side policy, for example refusing tasks aimed at licence checks, copy protection or other people's live services. The owner rejected it.

## Consequences

- Do not add a filter, warning step or refusal wording to the Assimilation path, the REA task brief or the REA install. A change that adds one needs the owner's explicit word.
- The worker's model keeps its own judgment, and FleetCommand cannot and does not change that. A REA task the model declines is reported as declined, in the model's words.

## The whole Assimilation (2026-11-28)

An Assimilation is now the whole flow for one Desired outcome: its Scans (one REA Task per Species), the grilling, the spec, the tickets and the build Ship. This decision covers all of it. `fleetctl assimilation new` takes the owner's words as written; the Scans' briefs, the grilling questions, the spec and the tickets carry no filter, warning or refusal wording, and no confirmation step stands between the owner's submit and the Scans starting.

- A Scan the model declines or fails pauses only itself, with the model's words as the reason, and the owner chooses: Continue without it, Retry on another model, or Drop the Species. FleetCommand does not judge the reason.
- The build Ship is ordinary work once the owner gives the Build: its branches go through the normal merge checks (`fleetctl ship merge`) like any other Task. No extra check is added to it because it came from an Assimilation.
