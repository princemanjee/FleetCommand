# The delta sync (rebuild, stage 3)

How FleetView's data moves between machines. Built in task P30.SS1.SH1.T15 on the [data model](fleetview-data-model.md) of stage 1; the choice and what it rules out are in [ADR 0014](../adr/0014-every-machine-keeps-a-full-copy-and-only-changes-travel.md).

- The **master copy** runs in Docker on the Mac.
- Every machine keeps a **full copy** on its own disk, kept by its watcher. A page reads that copy, never the network.
- Only the changed fields travel. With no connection, changes wait in the machine's copy and go when it is back.

## Setting it up

| Where | Command |
| --- | --- |
| The Mac, once | `fleetctl delta up` starts the container `fleet-delta-store` (port 4310, on this Mac and its Tailscale address only) |
| Each machine, the Mac too | `fleetctl delta join` makes the machine's password, keeps it in `fleetctl secret` as `delta-sync`, and sends the Mac only its SHA-256 |
| Any machine | `fleetctl delta status`, `check`, `get`, `put`, `conflicts` |

The watcher starts the sync within a second of the join, with no restart. It runs in the feeds' own thread and is woken by each ledger and plan write (`src/feeds.ts`). A Linux container on the Mac joins the same way and reads from its host: its address is `host.docker.internal`, over Docker's own network.

## An event

The model's change event, with what merging needs:

```json
{ "type": "task.put", "key": "pc.FleetCommand.P30.SS1.SH1.T15", "set": { "status": "review" },
  "at": 1798036832935, "id": "pc~t64et:8731", "seq": 8663 }
```

- `set` holds only the changed fields and `unset` the fields that are not known any more. `.removed` carries the key alone.
- `at` is the time in the master's clock. `id` is the machine, its copy and a number that only grows. `seq` is the master's own number.
- `owner` marks the owner's own words or answer. `feed` marks a value the watcher read from a record.
- A few entities hold large maps or lists (a project's activity, the tasks and agents of its summary, a day's spend, the spend reads). Their fields travel in parts, with a tab in the name: `days<TAB>2026-12-23`. An answer always travels whole, so two answers are never mixed.

Keys and field names are the ones the live store uses today (`src/livestore-keys.ts`), so a page needs no change. `typeOf` and `bucketOf` in `src/delta-fill.js` turn a page's bucket into the model's entity type and back.

## Merging

1. The newest write of a field wins, field by field. At the same time the greater `id` wins. Every copy uses this rule, so all end the same whatever order events come in.
2. A machine measures how far its clock is from the master's when it connects. Changes that waited with a wrong clock get the right time before they go.
3. Each event says the last change its writer had seen. When a write replaces one it had not seen, and the one that loses is the owner's, the master keeps the owner's value as an `OwnerInput` (`kind` conflict, `status` failed, `error` in plain words). Every machine gets it. `fleetctl delta conflicts` lists them; `--use <id>` puts the owner's value back, `--done <id>` closes one. An `OwnerInput` is never removed.
4. The watcher feeds a machine's copy from its ledgers and plans. A field another machine changed stays changed until the record itself changes. The change is not written back into the other machine's plan.

## Nothing is lost

- A change is on this machine's disk before it is shown or sent. The master confirms one only once it is on the volume.
- What is not confirmed is sent again after a break. The master knows each copy's last number, so nothing is taken twice.
- A master that lost its volume has a new mark. The machines see that and fill it again.
- Every 5 minutes, after each reconnect, and on `fleetctl delta check`, the whole copy is checked: one pair of hashes per entity type goes out (about 400 bytes), and only what differs comes back.

## Files on a machine

`<fleet home>/delta/`:

| File | Holds |
| --- | --- |
| `join.json` | The machine's name and where the master is. No secret |
| `copy/head.json` | Which copy is the current one |
| `copy/copy.<n>.<i>.jsonl` | The whole copy, in parts of about 256 KB |
| `copy/log.<n>.<i>.jsonl` | Every change since, one a line. Folded into a new copy at 16 MB |
| `intake/` | Changes other programs hand to the watcher. They wait when it is not running |
| `state.json` | What `fleetctl delta status` shows |

## The fill for the pages (stage 2)

Stage 2's local copy (`mods/fleet-view/localcopy.js`) takes sources of one shape: `{ name, everyMs, downMs, limitMs, read() }`. `createDeltaSource` in `src/delta-fill.js` makes one over this machine's copy. It is plain JavaScript with no imports, so it can be put in the mod as it is.

```js
import { createDeltaSource } from "./delta-fill.js";

const source = createDeltaSource({
  values: liveValues(),
  readText: (name) => readTextFile(`${home}/delta/copy/${name}`).catch(() => null),
});
createFill({ values: liveValues(), sources: [source], now, sleep, onChange, onState });
```

- The first `read()` takes the whole copy. Each later one reads only the lines added since and sets only the values that moved.
- `read()` resolves with whether a value changed, and fails when the machine has not joined, so the window keeps its values.
- It reads files only. It works with the network, the master and the watcher all down.

## Not in it yet

- The live store runs beside it until this is proven in the owner's window (his answer to Q7). The pages still poll it, each for its own slice (`mods/fleet-view/livestart.js`); the source above goes in the place of that poll's.
- A project's summary (`src/livestore-summary.ts`) is worked out by its own machine from that machine's records, so it does not show a task's field changed on another machine.
- Entities the data model lists as "not in the store" (usage limits, clipboard, services and others) have no feed yet. The sync carries any type; each needs a reader that puts it.

## Checks

- `bun test test/delta-sync.test.ts test/delta-cli.test.ts`: a real master and real copies on this computer.
- `bun dev/t15-delta-proof.ts run <ssh host> <folder of a checkout on the Mac>`, from the PC: the master in Docker on the Mac under its own name, port and volume, this PC's real records, and the three "try it" steps. It removes what it made.
