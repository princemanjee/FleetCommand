# Proof: 04 lessons (P15.SS3.SH1.T1)

18 Dec 2026, from the PC (`prince-desktop`, Windows) to the Mac (`macstudios-mac-studio`), branch `fleet/cmd/P15.SS3.SH1.T1` at `d393495`.

Kept off the live fleet: the PC used a scratch fleet home (`FLEET_HOME` in the session scratchpad), the Mac a scratch fleet home (`/tmp/p15-mac-home`) and a clone of this branch in `/tmp/p15-lessons` (its `node_modules` linked from the Mac's checkout; the checkout itself was not touched). Every lesson went to a separate Hindsight bank, `fleet-lessons-proof` (`FLEETCTL_HINDSIGHT_BANK`), never the real `fleet-lessons` bank. The bank is kept as evidence; it holds `L-proof-pc1` and `L-proof-pc2`.

## The real Hindsight on the Mac

```
$ ssh macstudios-mac-studio curl -s http://127.0.0.1:8888/health
{"status":"healthy","database":"connected",...}
```

## Add on the PC: retained in Hindsight over the Sector link

The PC's config is the default: sector `macos`, address `http://127.0.0.1:8888`, so the client opened an `ssh -N -L` tunnel to the Mac (resolved from the core's machine list).

```
$ fleetctl lesson add "Docker and containers run on the Mac only" --meaning "Proof lesson P15.SS3.SH1.T1: container work goes to the Mac" --id L-proof-pc1 --json
"hindsight": { "status": "retained", "waiting": 0 }
"mempalace": { "status": "skipped", "reason": "no Memory Alpha hub configured" }
```

The scratch ledger got `memory.lesson`. Read on the Mac directly:

```
$ curl -s http://127.0.0.1:8888/v1/default/banks/fleet-lessons-proof/documents
L-proof-pc1 ['lesson', 'scope:fleet', 'target:fleet'] {"scope": "fleet", "words": "Docker and containers run on the Mac only", "source": "owner", "target": "fleet", ... "lesson_id": "L-proof-pc1"}
```

## Hindsight down: queued, sent when it returns

"Down" was made by pointing the scratch config at port 8899 on the Mac, where nothing listens (`curl` exit 7). The real service was not stopped: other banks (`mempalace`, `scope-recall`) use it.

```
$ fleetctl lesson config set --address http://127.0.0.1:8899
$ fleetctl lesson add "Ask once, on the Decisions page" --id L-proof-pc2
added lesson L-proof-pc2 [fleet/fleet]; hindsight: queued (1 waiting)
$ fleetctl lesson queue
1 waiting
2026-12-18T19:51:44.735Z  retain  fleet-lessons-proof/L-proof-pc2
$ fleetctl lesson flush
sent 0, rejected 0, 1 waiting (Hindsight did not answer: read ECONNRESET)
$ fleetctl lesson config set --address http://127.0.0.1:8888
$ fleetctl lesson flush
sent 1, rejected 0, 0 waiting
```

## The Mac First Mate's wakes

The Mac ran the First Mate's own hooks: `fleetctl wake compact` (its SessionStart hook) and `fleetctl wake hook` (its Stop hook), each after one wake was queued with `enqueueWake`, the watcher's call. The Mac's scratch fleet home had no lesson of its own: every lesson came from Hindsight.

```
== session start: wake compact, rc=0
== first wake
... Lessons (precedents, never permission; the full set, 2): L-proof-pc1 [fleet/fleet] Proof lesson P15.SS3.SH1.T1: container work goes to the Mac | L-proof-pc2 [fleet/fleet] Ask once, on the Decisions page.
== second wake, nothing new
... Run fleetctl recover and fleetctl events to see where things stand.          (no lessons text)
== PC: fleetctl lesson add "Never leave work uncommitted" --id L-proof-pc3
added lesson L-proof-pc3 [fleet/fleet]; hindsight: retained
== third wake
... Lessons changed (precedents, never permission): + L-proof-pc3 [fleet/fleet] Never leave work uncommitted.
== fourth wake, unchanged
... (no lessons text)
== PC: fleetctl lesson rm L-proof-pc3
removed lesson L-proof-pc3; hindsight: deleted
== fifth wake
... Lessons changed (precedents, never permission): - L-proof-pc3.
== wake compact, then sixth wake
... Lessons (precedents, never permission; the full set, 2): L-proof-pc1 ... | L-proof-pc2 ...
```

## Not proved live

- **The MemPalace drawer.** No Memory Alpha hub is set up on any machine: `fleetctl memory status` on the PC and the Mac says archive not adopted, hub none. The PC's port 8765 answers `/healthz` but is MemPalace's sync server, not the `/mcp` hub. So the drawer, filed through the Memory Alpha client as the spec says (the same path guard refusals and reports use), is skipped in the live fleet. It is covered by `test/lessons.test.ts` through the filing seam. Raised as decision `P15.SS3.SH1.T1.D1` (key `p15-lesson-mempalace`).
- **Corrections.** Proved by `test/lessons.test.ts` through the real commands (`hold`, `answer`, `task reject`, `say`) in a scratch repository, not in a live project.
