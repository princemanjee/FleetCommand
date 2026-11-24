# 10: Done is refused without your acceptance

**What to build:** A task cannot become done unless it carries the owner's acceptance. The refusal holds through every way a task's state can be set: the done command, setting the status, importing a plan, and anything an agent runs.

**Blocked by:** 09

**Status:** ready-for-agent

- [ ] Every path that can set a task to done refuses without an acceptance record, and says so in plain words
- [ ] With an acceptance record, done works
- [ ] Tests cover each path

## Try it (the owner runs these)

1. Try to mark a scratch task done without accepting it: it is refused and tells you to accept it first.
2. Accept it, then mark it done: it works.

## Comments
