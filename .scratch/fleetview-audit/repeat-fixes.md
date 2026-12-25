# Repeat fixes: what was fixed more than once, and why it did not hold (P30.SS1.SH1.T7)

The same failures come back mostly because fixes are proven somewhere other than the owner's window, and accepted without using the screen.

Sources used below:
- **FL:n** is line n of `W:\Code\Github\PRMLLMLibrary\wiki\FAILURE-LOG.md`.
- **plan:n** is line n of `W:\Code\Github\FleetCommand\.fleet\ledger\plan.json`.
- **Commit hashes** are merge results from `.git/logs/refs/heads/main`.
- **chat.md, agents.md, plans.md, machines.md** are today's sibling audits in the `cmd-P30.SS1.SH1.T1` to `T4` copies.

## Summary

| # | Problem | Fixed by | Came back because | How accepted | Evidence |
|---|---|---|---|---|---|
| 1 | Team chat blank | T132 `b85ecf97`, T163 `04c7975b`, T164 `a82b261e`, T176 `16315580`, T231 `cd4bc7e9` | 1 MiB read limit; kept copy lost on restart; live store made chat depend on a project list that never loaded | T132 and T164 tests; T176 module tests; T231 real window | chat.md:40-87; plan:41628, 55568, 60641, 70959 |
| 2 | Pages empty when the live store is slow or down | P26.SS5.SH1.T1, T222 `9a8794ee`, T223 `4b285337`, T224 `f4a3930f`, T225, T226 `eb73105e`, T231 | Each covered one page or one failure; "still loading" was never covered | Hidden window on a throwaway store; T231 real window | machines.md:146; agents.md:121; plan:69154, 69315, 70959 |
| 3 | Decisions not saving | B28 (T33), T75 `00e9b965`, T223 | Other fleet's path lost; the live store later dropped the project path | T33 tests; T75 and T223 real app | plan:19598, 24759, 69315; FL:4216-4220 |
| 4 | Decision counts wrong or rows hidden | B44 (T57), B46 (T59), T68 `1d73e859`, T110 | Saved fleet filter and separate counting | Tests plus some live checks | plan:21303, 21449, 22321, 35567 |
| 5 | PC, Mac and ROG show different things | B9 (T12), B19 (T23), B27 (T32), B47 (T61), T92 `377485b9`, T93 `922c941c`, T107, T110, T112 | Each machine read its own data; fleet filter | Mostly tests; B9 "not tried in the live window" | bugs.json B9, B19, B27; plan:17752, 18180, 19580, 21661 |
| 6 | Dashboard zero or wrong | B6 (T7), B7 (T9), B19, B47, then today | Source changed; loading drawn as 0 | Tests; B19 "not installed" | plan:15787, 16025, 18180; plans.md:89-103 |
| 7 | Antigravity "signed out" | B24 (T28), T96, T185 `4c6893c0`, T229 | T96's file-only sign-in itself caused it | T185 module tests; T229 one Mac dispatch | FL:4226-4231; plan:19232, 64077, 70830 |
| 8 | Agents idle, finished work unseen | Watcher wake tasks and First Mate promises | No wake delivered; rules were only written down | Watcher running, no wake confirmed | FL:1518, 1572, 2225-2229, 2254, 2258 ("roughly 41st time"), 2266 |
| 9 | Stale or repeated alerts | Several stale-alert tasks, T138 `698ad916`, T144 `8f4c0b69` | Each fix covered one case | Tests; live proof deferred | plan:595, 23875, 27734, 43616-43690, 44625 |
| 10 | Slow pages | P8 lookup fix, T109, Plan-page fix, T183, T222, T225 | Still slow today: fleet read 27 s, Decisions 39.8 s | Tests; "live view not tried" once | plan:16897, 35403, 23734, 62877; plans.md:100; agents.md:117 |
| 11 | Machines offline or degraded | T71, T131, T191 | ROG was off or suspended during proof | Tests; "Not proven on the ROG" | plan:22634, 65431; machines.md:120 |
| 12 | "Publish the docs update?" asked again and again | B25 follow-up and later dedup tasks | 40 times in 15 days; 74 copies in the plan | Tests | plan:19659, 37061, 46857, 60564; plans.md:110 |

## Detail on the clearest chains

**Blank chat** (chat.md:81-87)
- A Mac-only fix (`1f47dc00`) came first.
- T132 read a ledger over 1 MiB through a command that stalls on a busy PC.
- T164 kept the last good list, but only in memory.
- T176 added a chat-only file. Its brief required five restarts in the real window (plan:60575), but the recorded acceptance is module tests only (plan:60641).
- On 20 and 21 Dec the live-store pages (`9f9ca9a0`, `9591f750`) broke it again.
- T231 then found that every saved copy over 1 MiB failed (commit `6f97e9b6`). It merged after the sibling audits ran, so their chat and agent findings may be partly fixed. I did not check.

**Decisions saving**
- The live-store merge P26.SS4.SH1.T1 was accepted on "6=6" counts and 72 ms (plan:57156).
- Every "Record decision" then failed (FL:4217-4219).

**The overnight run**
- 28 merges were reported passed, about 4,300 tests each.
- By 08:38 the owner found ten areas broken (FL:4243-4246).

## Common causes (my inference from the evidence)

1. **Proof uses a stand-in, not the owner's window.**
   - The T176 and T164 proofs had no live store joined (chat.md:89).
   - `screen check` does not use the window's connection, and leaves out chat, Mailbox and plan pages (chat.md:33-38; `docs/development.md:1074`).
   - Today it reported no problems while the window was blank (decisions.md row 20; agents.md:117).
2. **Screens are accepted on reading, not on their actions.** Decisions saving is the plain case (FL:4218). Many acceptances read only "Merged on the PC with its module tests passing".
3. **The same data has two or more read paths.** Examples are per-machine reads and the live store; ledger, chat file and memory; and plan status and running agents (plans.md:107-112). Fixing one path leaves the other.
4. **"Not loaded" or "failed" is drawn as empty or zero.** It was fixed page by page, never as one shared state (machines.md:154; plans.md:135; agents.md:139-140).
5. **A 1 MiB limit broke chat or pages at least three times:** T132, T176 and T231.
6. **A workaround replaced the cause.** The sign-in "fix" of 15 Dec created the later false sign-outs (FL:4230).
7. **Written promises did not hold** (FL:4242). T233 now blocks accept and merge without a real-window proof (`docs/development.md:557`). I did not test that gate, or whether its proof exercises buttons and a joined store.

## Limits of this audit

- **Not run:** `git log` and `fleetctl bugs`. I read the reflog, `bugs.json` and `plan.json` directly, so task statuses may be stale.
- **Which later merge broke it:** I could only establish this for rows 1, 2, 3 and 7.
- **Partial coverage:** the list is not exhaustive. `docs/development.md` and the failure log were searched, not read in full. Rows 8 to 12 are less deeply traced than 1 to 7.
- **Task ids:** some older rows name a fix by description because I did not confirm its id.