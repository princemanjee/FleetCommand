# 35: Tests and checks that open windows wait while the owner is working

**What to build:** Some tests and checks open a real Herdr window, take screenshots, or move the mouse or focus. While the owner is using the computer, these never start on their own. Before such a step, FleetCommand checks when the owner last used the keyboard or mouse (Windows: GetLastInputInfo; macOS: the HID idle time). If he was active in the last few minutes, the step waits, and a small always-on-top pop-up (like the pause and resume pop-up used before) says what wants to run, with "Run now" and "Later" buttons. If he says nothing, it runs once he has been idle for the set time. Tests that open no window and move nothing run as before.

**Blocked by:** None (can start immediately)

**Status:** ready-for-review

- [x] Every test and check that opens a window, takes a screenshot or moves the mouse or focus goes through one shared "wait for the owner" step
- [x] While the owner is active, that step holds and shows the pop-up; "Run now" runs it, "Later" holds it until he is idle
- [x] With no one at the computer, the steps run without asking
- [x] A setting turns the wait off for unattended machines, and the same command works on the PC and the Mac
- [x] A test covers the wait using a stand-in for the idle time, without opening a window

## Try it (the owner runs these)

1. While typing in another app, start the full test suite: a pop-up asks before any Herdr window opens.
2. Press "Later" and leave the computer alone: the window tests run after the idle time.
