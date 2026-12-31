# Run sheet template

For a long run of steps that cannot be undone, such as rewriting history or deleting the only other
copy of something. Copy the part under "The sheet", fill it in, and have it read before the first
step runs.

## Three fixed rules

No sheet changes or drops these.

1. There is one rehearsal at full size and over the real connection. Every item the real run will
   touch is in it, and it reaches each machine and service the way the real run will. A rehearsal on
   local copies or on a sample is practice and does not count.
2. The sheet never switches off what restarts the supervisor during read-only steps. Counting,
   listing, checking and comparing change nothing, so whatever restarts the supervisor stays on.
   Only a step that changes something may need it off; that step says so and turns it on again.
3. 'prepared' is a state of its own and never 'done'. A written sheet, proved copies and a passed
   rehearsal make a run 'prepared'. It is 'done' only when the real steps have run and their results
   were read.

## States

| State | Means |
|---|---|
| planned | The sheet is being written. |
| prepared | Written, copies proved, rehearsal passed. Nothing real has changed. |
| running | A real step has started. |
| stopped | A step failed or was refused. The sheet says what has changed so far. |
| undone | The old state was restored and checked. |
| done | Every real step ran and every result was read. |

## The sheet

- **What it changes, and why:**
- **State:** planned
- **The owner's approval** (their words and the date):
- **Machines and services needed**, each checked reachable:
- **How long everyone else must stop**, measured in the rehearsal:
- **Last point where the old state can be restored:**

### Rehearsal

- **Date, and how much it covered** (number of items, out of how many):
- **Connection used** (the same as the real run, or say what differs):
- **Time taken, and what failed:**

### Steps

| # | Step | Changes something? | Restarting the supervisor | Proof it worked | How to go back |
|---|---|---|---|---|---|
| 1 | | no | on | | nothing to restore |

### If a step fails or is refused

Stop, set the state to 'stopped', and report it. Do not look for a way round a refusal.

## Example: removing large old files from a repo's history

This example is made up. Some large files that are no longer used make a repo slow to copy. Removing
them means replacing its history on the hosting service and on every machine that holds a copy.

- **What it changes:** every branch and tag gets new history. Once work starts again and is pushed,
  the old history cannot be brought back.
- **State after the rehearsal:** 'prepared'. The backups are proved and no real history has changed.
  Reporting that as 'done' would be false.
- **Rehearsal:** the first try ran on local copies only, and that was not enough: it left out the
  real push to the hosting service and the other machines. It was run again under rule 1.
- **How long everyone else must stop:** first given as 30 minutes. The rehearsal took longer, so the
  longer time was told before a date was chosen.
- **Machines needed:** every machine with a copy must take the new history in the same run, or the
  old files can come back from it. One machine was offline, so the run waited.

How its steps are filled in:

| # | Step | Changes something? | Restarting the supervisor | Proof it worked | How to go back |
|---|---|---|---|---|---|
| 1 | List every copy of the repo | no | on | the list, with a count | nothing to restore |
| 2 | Back up each copy and open each backup | no | on | backups opened, out of copies found | nothing to restore |
| 3 | Replace the history on the hosting service | yes | off until step 4 ends | branches and tags read back | push the saved history |
| 4 | Move every copy to the new history | yes | off, then on again | each copy reads the new history | the backup of that copy |
