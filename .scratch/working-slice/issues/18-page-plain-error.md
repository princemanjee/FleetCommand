# 18: The page shows a plain error instead of an empty list

**What to build:** When the page cannot read `fleetctl`, it says so in plain words and names what is missing, so "nothing is running" and "something is broken" never look the same.

**Blocked by:** 17

**Status:** ready-for-agent

- [ ] With `fleetctl` unreadable, the page shows an error naming the cause, not an empty list
- [ ] When `fleetctl` is back, the page recovers without a reload
- [ ] Tested against the stand-in Herdr

## Try it (the owner runs these)

1. Rename `fleetctl` for a moment: the page says it cannot find it.
2. Put it back: the page shows the tasks again.

## Comments
