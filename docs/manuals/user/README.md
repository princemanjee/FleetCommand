# FleetCommand User Manual

This manual walks through every screen of FleetView, the FleetCommand window.
It says what each screen shows, what each control does, and how to reach it.
It is for the owner (the Fleet Admiral) and anyone else who drives the window.

Words such as Spacedock, Commander and First Mate are defined in [the Glossary](../../glossary.md).
How the parts work underneath is in the [Technical Manual](../technical/README.md).
How to install FleetCommand is in the [Installation Manual](../installation/README.md).

Each screen has a Mac screenshot taken from the real window. The fleet in it is made up: its projects, tasks, decisions, spend and machines.
Home-folder paths are greyed out in four of them (Dashboard, Topology, Settings and Editor).
Windows differences sit under the heading "On Windows (PC)" in each section.
The Windows screenshots were taken on a PC in the LCARS frame (`fleet-view-lcars` layout), dark theme, with the same made-up fleet.

## Contents

1. [The window at a glance](#1-the-window-at-a-glance)
2. [The activity bar (sidebar pages)](#2-the-activity-bar-sidebar-pages)
3. [The header and the First Mate button](#3-the-header-and-the-first-mate-button)
4. [The status bar](#4-the-status-bar)
5. [Dashboard](#5-dashboard)
6. [Spacedocks](#6-spacedocks)
7. [Tasks](#7-tasks)
8. [Plan](#8-plan)
9. [Epics](#9-epics)
10. [Activity](#10-activity)
11. [Decisions](#11-decisions)
12. [Mailbox](#12-mailbox)
13. [Clipboard](#13-clipboard)
14. [Artifacts](#14-artifacts)
15. [Tokens and Access](#15-tokens-and-access)
16. [Machines](#16-machines)
17. [Agents](#17-agents)
18. [Agent map](#18-agent-map)
19. [Topology](#19-topology)
20. [Ship's Log](#20-ships-log)
21. [Spend](#21-spend)
22. [Editor](#22-editor)
23. [Settings](#23-settings)
24. [Chat](#24-chat)
25. [The command palette and keys](#25-the-command-palette-and-keys)
26. [Assimilations](#26-assimilations)
27. [Bugs](#27-bugs)
28. [On a Mac](#28-on-a-mac)
29. [On Windows (PC)](#29-on-windows-pc)
30. [Index](#index)

## 1. The window at a glance

FleetView is a mod that runs inside the Herdr desktop app (`herdr-app`).
The window has five parts.

```mermaid
flowchart LR
  subgraph Window["FleetView window"]
    direction LR
    Rail["Activity bar<br/>one icon per page"]
    Explorer["Explorer<br/>Spacedocks, Machines<br/>or Agents tree"]
    subgraph Middle[" "]
      direction TB
      Header["Header<br/>breadcrumb, actions,<br/>First Mate button"]
      Page["The page"]
      Status["Status bar"]
    end
    Chat["Chat column"]
  end
  Rail --> Explorer --> Middle --> Chat
```

- The **activity bar** is the thin column of icons on the far left. Each icon opens one page.
- The **explorer** is the tree beside it. It shows only on pages that need it (Spacedocks, Machines, Agents).
- The **header** runs across the top. It shows where you are and holds the page's buttons.
- The **page** fills the middle.
- The **chat column** sits on the right. On most pages it is folded to a narrow strip; a click on the strip opens it.
- The **status bar** runs along the bottom.

Each page decides which side columns it shows.
The table lists them as the code sets them (`toolbar.js`, `MODES`).

| Page | Explorer | Chat column |
| --- | --- | --- |
| Dashboard, Tasks, Mailbox, Clipboard, Artifacts, Decisions, Ship's Log, Tokens & Access, Agent map, Topology, Settings | folded to the rail | folded to its strip |
| Spacedocks | open | open |
| Machines | open | folded to its strip |
| Agents | open | open |

If you show or hide a column by hand, FleetView remembers that for the page.
When the window is narrow, the chat folds first, then the explorer, so the page keeps at least 420 pixels.

The **Fleet** picker on Decisions, Topology, Spend and Ship's Log picks one fleet or All fleets.
A choice of one fleet lasts only for this app session.
When FleetView opens again, a saved choice of one fleet reads as **All fleets**.

## 2. The activity bar (sidebar pages)

The activity bar lists every page.
The lit icon is the page you are on.
A number on an icon counts items that wait for you.

![The activity bar on the Mac, on the Dashboard](img/mac-dashboard.png)

From top to bottom:

| Icon | Page | Key |
| --- | --- | --- |
| Starfleet insignia | (the logo) | — |
| Check box | [Tasks](#7-tasks) | — |
| Blue cross | [Dashboard](#5-dashboard) | Ctrl+Shift+D |
| Rocket | [Projects](#projects) | — |
| Layers | [Spacedocks](#6-spacedocks) | Ctrl+Shift+E |
| Server | [Machines](#16-machines) | Ctrl+Shift+H |
| Bot | [Agents](#17-agents) | Ctrl+Shift+G |
| Inbox | [Mailbox](#12-mailbox) | Ctrl+Shift+M |
| Paper clip | [Clipboard](#13-clipboard) | G then C |
| Page | [Artifacts](#14-artifacts) | — |
| Warning sign | [Decisions](#11-decisions) | — |
| Ship's Log badge | [Ship's Log](#20-ships-log) | — |
| Key | [Tokens & Access](#15-tokens-and-access) | Ctrl+Shift+A |
| Green cube | [Assimilations](#26-assimilations) | — |
| Small craft | [Bugs](#27-bugs) | — |
| Map emblem | [Agent map](#18-agent-map) | — |
| Layers | [Fleet topology](#19-topology) | — |
| Gear (at the bottom) | [Settings](#23-settings) | Ctrl+, |

Some icons keep their own colour (blue, gold, red, green, yellow) whether lit or not.
The Decisions icon turns yellow when decisions wait and an agent in that spacedock still works.
It turns red when decisions wait and nothing in that spacedock works.

[Spend](#21-spend) and [Editor](#22-editor) have no icon of their own.
Open Spend from the Dashboard's spend tile or from the command palette.
Open the Editor from a machine's page.

```mermaid
flowchart TD
  Rail[Activity bar] --> Tasks
  Rail --> Dashboard
  Rail --> Spacedocks
  Rail --> Machines
  Rail --> Agents
  Rail --> Mailbox
  Rail --> Clipboard
  Rail --> Artifacts
  Rail --> Decisions
  Rail --> ShipsLog["Ship's Log"]
  Rail --> Tokens["Tokens & Access"]
  Rail --> Assim[Assimilations]
  Rail --> Bugs
  Rail --> Map["Agent map"]
  Rail --> Topology
  Rail --> Settings
  Dashboard -->|Spend tile| Spend
  Spacedocks --> Overview & SDTasks["Tasks tab"] & Plan & Epics & Activity
  Machines --> Editor
```

### On Windows (PC)

The activity bar is the same on Windows.

![The activity bar on the PC, in the LCARS frame](img/pc-dashboard.png)

## 3. The header and the First Mate button

The header runs across the top of every page.
On the left is the breadcrumb: the page, then the spacedock, machine or agent, then the tab.
A green dot and a count (for example "7 working") show how many agents work there.

![The header buttons on a spacedock page](img/mac-first-mate-button.png)

On a spacedock page the buttons are, from left to right:

| Button | What it does |
| --- | --- |
| Pause (two bars) | Pauses the spacedock. It turns into Play, which resumes it. |
| Check box | Opens the New task form. |
| Bot | Opens the Add agent form. |
| Three dots | Spacedock actions. The `.` key opens the same list. |
| Grid / terminal pair | Switches the middle between the page (Workspace) and the terminals. Ctrl+` does the same. |
| Vulcan salute | Shows the First Mate's terminal. If no First Mate runs, it offers to start one. |
| First Mate · *machine* | Talks to that machine's First Mate in the chat. |

On a machine page the header shows Open editor + terminal (Alt+2) and Edit machine instead.

### The First Mate button

The First Mate button is on every page, at the top right.
It reads "First Mate · *machine name*".
There is one button for each machine that has a First Mate.

- **Click it** to talk to that First Mate. The chat column opens, also where it is folded, and the First Mate is put in the composer.
- **Right-click it** (on another machine's button) to show that First Mate's terminal.
- When no First Mate runs on a machine, the button says so in its tooltip.

The Vulcan salute button beside it opens the First Mate's terminal itself.

### On Windows (PC)

The header is the same on Windows.
The window's own close, minimise and maximise buttons are drawn by Herdr.

![The header and First Mate button on the PC, at the top right](img/pc-explorer-agents.png)

In the LCARS frame the frame's own MIN, RESTORE and CLOSE buttons sit at the top right, in place of the Windows title bar.

## 4. The status bar

The status bar is a thin strip along the bottom.
It shows, from left to right:

- the spacedock and git branch the window is on;
- how many agents work, and how many agents there are;
- how many agents wait for orders;
- this computer's CPU, RAM and disk use (read every 5 seconds);
- how many machines are online (read every 15 seconds);
- the usage left on Claude and Codex. Enter on one refreshes it, or logs in when you are signed out.

F6 moves the keyboard into the status bar. The arrow keys move along it and Enter runs an entry.

### On Windows (PC)

A Windows machine has no `sh`.
FleetView reads a Windows machine's figures by asking its `fleetctl stats --json` instead.

![The status bar on the PC, along the bottom of the Dashboard](img/pc-dashboard.png)

Until Codex is signed in on the PC, the sidebar foot shows "Codex: login needed" with **Log In**, and the status bar shows "Codex log in".

## 5. Dashboard

The Dashboard is the fleet on one page.
Open it with the blue cross, or Ctrl+Shift+D.

![Dashboard on the Mac](img/mac-dashboard.png)

From top to bottom:

1. **Spend tiles.** Spent today, this week, this month, and since the first record. A "~" means the figure is an estimate from session logs. Click to open [Spend](#21-spend).
   They count every machine that can be reached, whatever **Fleet** is picked on another page, so the PC and the Mac show the same money.
2. **Duplicate clones.** Shown only when a spacedock has a stray clone on disk. It names the registered folder and each stray one. Nothing is removed for you; removing a clone needs your word each time.
3. **Stat tiles,** each with a small chart:
   - Agents working
   - Needs you (blocked, in review, asking, open decisions)
   - Blocked · waiting on you
   - Tasks done · 7 days
   - Open tasks
   - Machines online (click to open [Machines](#16-machines))
   - Spend today
   - Dollars wasted: the total of every "Est. cost" line in the owner's failure log, the number of failures and the newest one's date and amount (see below)
   - Tokens today (Claude, Codex and Gemini together)
4. **Needs you list.** One list grouped by state: Needs you, Working, Ready, Done · 7 days.
5. **Charts.** Activity by project, tokens per day and task throughput. Click a project's name on the Activity chart to show that project alone, on its own scale. Click it again, or **All projects**, to see every project again.
6. **A short board** across all projects, then the machines heat grid and rate limits.

The page fills in as data arrives. A slow read shows a partly filled page, never a blank one.

### Projects

The Projects page answers "where are we on all projects?".
Open it with the rocket in the activity bar, or **Projects** in the command palette.

It has one card for every registered project on every machine this one knows. A project kept on two machines has two cards, each named with its machine.
Four counts sit at the top: projects waiting on you, projects with a Commander working, projects waiting on something else, and idle projects.
A project can work and wait on you at the same time, so it can count twice.
Cards that wait on you come first, then working, waiting and idle ones.

Each card shows:

- **State**, in plain words:
  - **Waiting on you**: a decision is open, or a Task is ready for your sign-off. These are listed by name in an amber box. **Open Decisions** goes to the Decisions page.
  - **Working**: a Commander is live on a Task. The Task is named under **Working on**.
  - **Waiting**: something else holds the project up. This can be a blocked Task and its reason, or a Commander that paused and what it asked for. It can also be a Commander that stopped responding and what it last said, or a Task in progress with no Commander on it.
  - **Idle**: nothing running, nothing held.
- **Progress**: Tasks done against all Tasks in the plan, as a bar and a number.
- **Ship**: the Ship being worked on, with its own bar and count.
- **Next**: the next Task that is ready to start, by priority. Every Task it waits for is done. When nothing is ready, the card says how many Tasks wait on others.
- **Changed**: when the project last changed.

Long text wraps and is never cut off. Click a card to open its project.
Right after the window opens, a card can say "Reading its plan…" until its plan arrives.
The page reads again every 15 seconds while it is open.

### Dollars wasted

The **Dollars wasted** tile adds up what went wrong.
It reads the owner's failure log through `fleetctl waste --json`.
Each entry in the log carries an "Est. cost" line, and the tile sums them.

![The Dollars wasted tile, what needs you and the Activity chart on the PC](img/pc-dollars-wasted.png)

- Click the tile to open **Failures**: every failure, newest first, with a search box. Every word you type must match the date, project, title, part or text.
- Click a failure to open its detail: date, project, title, Est. cost and basis, what happened, the cause and the cost.
- The palette has **Failures and dollars wasted**.
- The tile reads the log again as soon as the file changes. Otherwise it reads it every 5 minutes.
- The fleet setting `failure_log` names the file. Unset on Windows, it is the path built into `src/waste.ts` (`DEFAULT_FAILURE_LOG_PC`). A machine with no failure log of its own shows the log of the machine that has one, and the tile says "log on" and that machine's name. It reads that log again every minute. Only when no machine has a log does the tile say there is no failure log on this machine.

Keys on the Dashboard list: J and K (or the arrows) move, Enter opens, → shows actions, A approves, Esc clears.

### On Windows (PC)

The Dashboard is the same on Windows.

![Dashboard on the PC](img/pc-dashboard.png)

## 6. Spacedocks

A spacedock is a git repository commissioned for FleetCommand.
Open the Spacedocks page with the layers icon, or Ctrl+Shift+E.

![A spacedock's Overview on the Mac, with the chat column open](img/mac-spacedocks.png)

### The explorer

The explorer lists every spacedock, grouped by fleet ("This fleet", then each other machine).

- The **Filter** box narrows the list. Ctrl+F also filters it.
- **+** commissions a new spacedock.
- Each row may say "has the work" or "1 stray clone" or "also on This fleet".
- The **Tour** button beside the logo starts a short guided tour on demo data.
- On a machine whose fleet has a FleetCommand checkout, FleetCommand itself is listed as a spacedock, even when nobody commissioned it.
- The spacedock name keeps its width in the explorer. A long status text gives way first; its whole text is in the tooltip.

### The tabs

A spacedock has these tabs. Alt+1 to Alt+7 jump to the first seven.

| Tab | What it shows |
| --- | --- |
| Overview | Spend tiles, a strip of counts (Agents, Open tasks, In progress, Blocked, Completed, Needs you), today's events, the agents and recent activity. |
| Agents | A sortable table of every agent, with Start, Stop, Restart, Set risk and Auto-restart for the selected rows. |
| Tasks | The spacedock's tasks. See [Tasks](#7-tasks). |
| Epics | The epics and their progress. See [Epics](#9-epics). |
| Machines | The machines this spacedock may use. |
| Activity | Every agent's runs. See [Activity](#10-activity). |
| Plan | The plan tree and the task board. See [Plan](#8-plan). |
| Board | The tactical board: each Planet with its Space Stations and Ships. |
| Pull requests | The spacedock's open pull requests. |

The **Needs you** count on the Overview opens the [Mailbox](#12-mailbox).

### Demo mode

The command palette's **Turn demo on** shows sample data, and **Turn demo off** ends it.
Demo mode writes nothing to disk.

- The Tasks page shows only the demo project's agents and tasks, and reads nothing from `fleetctl`.
- The demo plan shows on Artifacts.
- The demo spacedock's Plan and Board tabs come from the demo's own tasks.
- On an agent's page, Start, risk, Auto-restart and machine access change only the demo data.

### On Windows (PC)

The Spacedocks page is the same on Windows.

![A spacedock's Overview on the PC](img/pc-project-overview.png)

The other spacedock tabs on the PC:

- ![Agents tab on the PC](img/pc-project-agents.png)
- ![Machines tab on the PC](img/pc-project-machines.png)
- ![Board tab on the PC](img/pc-project-board.png)
- ![Pull requests tab on the PC](img/pc-project-prs.png)
- ![A spacedock's Settings tab on the PC](img/pc-project-settings.png)

On the PC its own spacedock is `local:FleetCommand`. The Mac's copy shows as `my-mac:FleetCommand`.

## 7. Tasks

There are two task screens: the fleet-wide **Tasks** page and a spacedock's **Tasks** tab.

### The Tasks page

Open it with the check-box icon at the top of the activity bar.
It lists every running agent and then every spacedock's tasks, each with its state in plain words.

![The Tasks page on the Mac](img/mac-tasks-page.png)

- **Running agents** come first: task id, title, agent name, machine and state.
- Then one block per spacedock: **Tasks in** *name*.
- Click an agent to open its terminal.
- The page reads `fleetctl` again every few seconds while it is on screen.
- If `fleetctl` cannot be read, the page says why instead of showing a list.
- A spacedock with no plan yet says **No plan yet**, not a failure. Click **Start a plan** under it to run `fleetctl plan init` there.
- In demo mode the page shows only the demo project's agents and tasks, and reads nothing from `fleetctl`.

### A spacedock's Tasks tab

![A spacedock's Tasks tab on the Mac](img/mac-spacedock-tasks.png)

- **Board** and **By agent** switch between columns by state and one lane per agent.
- **Search tasks or #id** finds a task. The `/` key jumps to it.
- **Blocked**, **Waiting** and **High+** are filters. Each shows its count.
- **Agent** picks one agent's tasks.
- **New Task** opens the New task form.
- The columns are Backlog, To Do, In Progress, Review and Done.
- Each card shows the title, its epic, its number, its agent and how far it has got.

```mermaid
stateDiagram-v2
  [*] --> Backlog
  Backlog --> ToDo: planned
  ToDo --> InProgress: an agent starts
  InProgress --> Blocked: waits on you
  Blocked --> InProgress: you decide
  InProgress --> Review: agent reports done
  Review --> Done: owner or First Mate accepts
  Done --> [*]
```

### On Windows (PC)

The task screens are the same on Windows.
The Tasks page also lists the other machine's spacedocks and their tasks.

![The Tasks page on the PC](img/pc-tasks.png)

![A spacedock's Tasks tab on the PC](img/pc-project-tasks.png)

## 8. Plan

The Plan tab shows a spacedock's build plan.
Open a spacedock, then the **Plan** tab.

![The Plan tab on the Mac](img/mac-plan.png)

- The top line counts the plan: Planets, Space Stations, Ships and Tasks.
- **Refresh** reads the plan again.
- The **tree** shows each Planet, its Space Stations and its Ships, each with a bar and "done" count. Click the arrow to open a level.
- Under the tree is **Board: every task**, with the columns Backlog, To Do, In Progress, Review and Blocked.
- Click a task to open its workspace. It has four tabs: **Chat**, **Diff**, **Terminal** and **Merge**.

The plan's levels are Planet (epic), Space Station (feature), Ship (sprint), Task and Target (work item).

### On Windows (PC)

The Plan tab is the same on Windows.

![The Plan tab on the PC](img/pc-project-plan.png)

## 9. Epics

The Epics tab lists a spacedock's epics.
Open a spacedock, then **Epics** (Alt+4).

![The Epics tab on the Mac](img/mac-epics.png)

- The top line counts the open epics.
- **New Epic** adds one.
- Each row shows the epic's number and name, its lead, its plan state and a progress bar.
- Click the arrow to open the epic's branches.

### On Windows (PC)

The Epics tab is the same on Windows.

![The Epics tab on the PC](img/pc-project-epics.png)

## 10. Activity

The Activity tab shows what every agent did, as runs.
A run is one session of one agent.
A run splits when the agent switches task, or after 30 minutes of quiet.
Open a spacedock, then **Activity**, or click **Open full activity** on the Overview.

![The Activity tab on the Mac](img/mac-activity.png)

- **Runs** and **Steps** switch between one row per run and every step.
- **Agent** picks one agent.
- Runs are grouped by day ("Today", then earlier days).
- Each run shows its first line, the agent, its state (running or ended), and small counts of edits and commands.
- Click a run to open its key steps: prompts, commits, tests, errors, messages and task changes.

### On Windows (PC)

The Activity tab is the same on Windows.

![The Activity tab on the PC](img/pc-project-activity.png)

## 11. Decisions

Decisions lists what waits on you, by spacedock.
Open it with the warning-sign icon.

![Decisions on the Mac](img/mac-decisions.png)

- **Fleet** picks This fleet, another machine's fleet, or All fleets.
- The spacedock chips pick one spacedock. Each shows its count.
- Each spacedock heading says how many wait and how many you decided.
  "Red alert · work is stopped waiting on you" means nothing in that spacedock is working.
- **From the plan** marks a blocked plan task with no decision of its own.
- **Open task**, on a **From the plan** row, opens the task.
- **Decide** opens the decision form. Pick an option, or type your own words, or both. FleetView sends it with `fleetctl answer`.
- The dialog closes only once the decision's spacedock no longer lists it as open. If it still does, the dialog stays open and says why, and gives the `fleetctl answer` command to run by hand.
- Once the answer is confirmed, the row shows **Decided** with your words, and it no longer counts as waiting, even before the list catches up. Deciding a row twice does not make a second decision, and a decision covers only its own task's row.
- A decision that belongs to another fleet is recorded on that fleet, whichever fleet the page shows.
- Open decisions written in `.scratch/` specs or `docs/adr/` are held for you by `fleetctl bearings`, which this page reads, so they appear here with nobody holding them by hand. A decision already held by hand is not held twice.
- **The manuals changed: publish the docs update?** appears when merged work changes the manuals. With `[docs] auto_publish = true`, the manuals publish by themselves and it appears only when that publish failed. There is only ever one, listing every merged manual change since the last publish. A new question offers three choices: **Publish this and later changes** (recommended, a yes that lasts), **Publish this once**, and **Not now**. Only an answer to such a question lasts; an answer given before this counts once. Your answer holds until you change it: after **Publish this and later changes**, later manuals changes publish with no new question; after **Not now**, nothing is published and you are not asked again. To change it, tell the First Mate (`fleetctl hold docs-answer publish|not-now|ask`). A First Mate's own answer does not hold. An answer you type in your own words stops publishing until the First Mate, who is told your words, sets which you meant. A deferred question stops publishing until it is answered. A stop given while the Mac builds holds back the push; a machine with GitHub access pushes by itself as soon as it has built, so a stop given during that build is too late. Publishing runs where Docker answers. Under the answer, the decision shows whether the publish is running, published or failed. If the build machine cannot push, the machine that took the answer pushes the staged commit over ssh, and the decision says where it pushed.
- A long **Why** scrolls inside its own box, so the drop-down, the text box and **Record decision** stay in view.
- An Assimilation's grilling rounds wait here too. They are the same decisions as on the Assimilation's Grilling tab; answer them in either place.

```mermaid
sequenceDiagram
  participant A as Agent
  participant F as fleetctl
  participant D as Decisions page
  participant O as You
  A->>F: report needs-decision (options)
  F->>D: shows it under its spacedock
  O->>D: Decide: an option or your words
  D->>F: fleetctl answer
  F->>A: the answer reaches the agent
```

### On Windows (PC)

The Decisions page is the same on Windows.

![Decisions on the PC](img/pc-decisions.png)

## 12. Mailbox

The Mailbox holds everything that waits for you across all spacedocks.
Open it with the inbox icon, or Ctrl+Shift+M.

![The Mailbox on the Mac](img/mac-mailbox.png)

- **Open**, **Snoozed** and **Done** are the three lists.
- Items are grouped by importance: Approvals, Questions, Blocked, Review, Messages, Reports.
- One key per action: **A** approve, **X** reject, **R** reply, **E** done, **S** snooze, Enter open.
- Snooze offers fixed choices: 1 hour, This evening, Tomorrow 9:00, Next week. The item comes back then.
- A snoozed item counts nowhere until it comes back.
- The tick at the end of a row marks it done.
- The **bell** turns notifications on or off.

Done marks and snoozes are kept in `mailbox.json` in the fleet home.

### On Windows (PC)

The Mailbox is the same on Windows.

![The Mailbox on the PC](img/pc-mailbox.png)

## 13. Clipboard

The Clipboard holds your own notes, prompts and snippets.
Open it with the paper-clip icon, or press G then C.

![The Clipboard on the Mac](img/mac-clipboard.png)

- **New snippet** (or the **+** in the header) adds one.
- In the list, **E** edits a snippet.
- Snippets are kept in `clipboard.json` in the fleet home, outside the layout folder. Sharing the layout never shares your notes.

### On Windows (PC)

The Clipboard is the same on Windows.

![The Clipboard on the PC](img/pc-clipboard.png)

## 14. Artifacts

Artifacts are the plans and reports that agents wrote.
Open them with the page icon.

![Artifacts on the Mac, showing a plan's map](img/mac-artifacts.png)

- The left column lists each spacedock's plan first, then the reports.
- Each plan has three views: **Plan**, **Breakdown** (with its item count) and **Map**.
- The map draws the plan as a star system: the Planet in the middle, its Space Stations around it.
  The legend explains each ship: Epic, Feature not finished, Feature finished, Target not reached, Work item still open, Under attack, Blocked: waiting on you, Destroyed (done).
- An Epic, Feature or Ship shows the status `fleetctl plan list` gives it: Done when every child is done, or when the plan marks it done.
  One marked done reopens only when a Task under it is added or started after it was finished.
- "This is *name*'s plan" marks a spacedock's own plan.
- **Convert** turns a report's breakdown into a spacedock's plan.

### On Windows (PC)

The Artifacts page is the same on Windows.

![Artifacts on the PC, showing a plan's breakdown](img/pc-artifacts.png)

## 15. Tokens and Access

Tokens & Access lists the secrets your agents may use.
Open it with the key icon, or Ctrl+Shift+A.

![Tokens & Access on the Mac](img/mac-tokens-access.png)

- **Add a secret** (or the **+** in the header) starts the secret wizard.
- Each secret shows its name and its expiry. The expiry is amber under 14 days and red once expired.
- The list shows names, never values, until you ask. Values live in the operating system's secret store, never in a file.
- **Show** (the eye on a secret's line) puts the value on the line. It hides again after 30 seconds, when you press the eye again, or when you open another page.
- **Copy** puts the value on the clipboard and clears the clipboard 30 seconds later, if it still holds that value. Nothing you copied since is touched.
- Both read the value from the machine that holds it, so a Mac secret is read through the Mac. A secret whose store holds no value says **no value stored**, with a **Remove** button.
- **Edit** shows the stored value in the value box, hidden as dots, with an eye to show it. Save sets the value again only when you changed it.
- The value is never put in a log, a report, an event, a toast or an error message.
- A new secret is saved on the fleets you tick under **Save on fleets** (every fleet is ticked at first). Each fleet keeps its own copy in its own machine's secret store.
- After Save the form says which fleets saved the secret and which refused it, and why. When a fleet refused, the form stays open: press Save again to try only the fleets that refused.
- When the Mac refuses with `User interaction is not allowed. (code: -25308)`, the Mac keychain is locked and macOS will not ask for its password from the session fleetctl runs in. At the Mac, unlock the login keychain (Keychain Access, or `security unlock-keychain` in Terminal), then press Save again.

From a terminal, `fleetctl secret` does the same work.

### On Windows (PC)

The page is the same on Windows.
The secret store is the Windows one.

![Tokens & Access on the PC](img/pc-tokens.png)

## 16. Machines

The Machines page shows each computer in the fleet.
Open it with the server icon, or Ctrl+Shift+H.

![A machine's Overview on the Mac](img/mac-machines.png)

- The explorer lists **All machines**, then each machine with its CPU use.
- A machine has five tabs: **Overview**, **Services**, **Editor**, **Access** and **Settings**.
- Open a machine's arrow in the explorer to list **Overview**, **Services**, **Editor** and **Access**.
- **Settings** is not in that list. Press F6 until the header has the keyboard, then 5.
- **Overview** shows CPU, memory, disk and network, then the machine's details: OS, address, connection, sudo, uptime and description. On the right are its projects and the agents with access.
- **Services** lists the services hosted on the machine.
- **Editor** opens the machine's files. See [Editor](#22-editor).
- **Access** shows how the machine is connected, which spacedocks it is attached to and which agents may use it.
- **Settings** sets the machine's place in the spawn order and how many agents may run on it.

The machine's actions (the `.` key, or the palette) include Open, Editor, Terminal under editor, Access and, for another machine, Delete.
Delete removes the machine from the fleet. The server itself is untouched.

### On Windows (PC)

The page is the same on Windows.
A Windows machine's figures come from its own `fleetctl stats --json`.

![The Machines explorer on the PC](img/pc-explorer-machines.png)

![The PC's own machine page](img/pc-machine-windows.png)

On the PC in the picture this machine is called `pc-desk` (Windows, "this machine"). The Mac shows as `my-mac`.

## 17. Agents

The Agents page lists every agent, grouped by spacedock, then loose agents.
Open it with the bot icon, or Ctrl+Shift+G.

![An agent's page on the Mac](img/mac-agents.png)

Each row shows the agent's name, its machine badge and a state dot.
Click an agent to open its page:

- **Stop** (or Start), **Assign Task** and **Chat** at the top.
- **Start** on an agent with a Task runs `fleetctl dispatch` for that Task, so the agent gets its own Berth and brief.
- An agent with no Task gets one first, in the spacedock's standing **Ad hoc Ship**. The Task's title is the first line of your first chat message (or the goal on the New agent form), and its description is the whole message. With no message, the agent's own instructions are used. With neither, nothing starts and FleetView says the agent has no Task.
- **Restart** reuses the agent's open Ad hoc Task while its Berth is in use, rather than adding another.
- **Risk:** Careful, Balanced or Autonomous.
- **Auto-restart:** On restarts the agent while work is open.
- **Model**, **Machines**, **Tokens today · 7d** and **Last active**.
- **Now:** the task in progress.
- **Machine access:** which machines the agent may reach, and whether it may use sudo there.
- **Recent activity:** its last runs. **All runs** opens its full activity.

### On Windows (PC)

The page is the same on Windows.

![The Agents explorer on the PC, with the First Mate open](img/pc-explorer-agents.png)

Agents on the PC carry a **PC** badge; agents on the Mac carry a **Mac** badge.

## 18. Agent map

The Agent map draws every agent as a ship on a sector map.
Where a ship sits says what it is doing.
Open it with the map emblem.

![The Agent map on the Mac](img/mac-agent-map.png)

| Sector | Means |
| --- | --- |
| Neutral Zone | working |
| Federation Space | waiting for your orders |
| Ion Nebula | blocked |
| Spacedock | finished |
| Mothball Yard | stood down |
| REA (the Borg area) | Assimilations: each Assimilation is a Borg cube, each Species a Borg sphere |

- The chips at the top left pick All, one spacedock on one machine, or Loose agents.
- The counts at the top right sum each state. **−** and **+** zoom (60 % to 260 %).
- Click a ship for a card with its task, a small board and actions: Chat, Assign task, Open, Start, Stop.
- Drag a ship to the Mothball Yard to stop it, or to the Neutral Zone to start it.
- In the REA area a cube or sphere is lit while it works and dimmed while it waits or after it stopped. The REA box opens [Assimilations](#26-assimilations).
- **Legend** at the bottom right explains the ships.

The map holds still. A ship moves only when its state, the fleet or the window changes.

### On Windows (PC)

The map is the same on Windows.

![The Agent map on the PC](img/pc-agent-map.png)

![The REA area on the PC: Borg cubes for Assimilations, spheres for their Species](img/pc-map-borg.png)

## 19. Topology

Fleet topology shows each fleet as a tree: its First Mate, its spacedocks, their Ships, and each Ship's Captain, Commanders and Fighters.
Open it with the lower layers icon.

![Fleet topology on the Mac](img/mac-topology.png)

- **Fleet** picks This fleet, another machine's fleet, or All fleets.
- Each fleet's line counts its spacedocks, ships, captains, commanders and fighters.
- A coloured dot shows each agent's state.
- A Ship's verification line names every paired machine with its result: Windows and macOS, and any other paired machine, such as a Linux one.
- A spacedock with a stray clone is marked in amber.
- Click an agent to open its terminal. Another machine's agent opens read-only.

```mermaid
flowchart TD
  FA["Fleet Admiral (you)"] --> O[Orchestrator]
  O --> D[Director]
  D --> FM1["First Mate · Mac"]
  D --> FM2["First Mate · PC"]
  FM1 --> A[Admiral]
  A --> Co[Commodore]
  Co --> C[Captain]
  C --> Cm[Commander]
  Cm --> F[Fighter]
```

### On Windows (PC)

The page is the same on Windows.

![Fleet topology on the PC](img/pc-topology.png)

## 20. Ship's Log

The Ship's Log is one screen of the talk between agents, by rank.
Open it with the Ship's Log icon.

![Ship's Log on the Mac](img/mac-ships-log.png)

- The left column, **Chain of command**, lists the agents that have spoken, by rank.
- **Fleet Admiral (all)** shows the whole log.
- By default the log shows every spacedock across every reachable fleet. The **Fleet** picker narrows it to This fleet, another machine's fleet, or All fleets. The **Spacedock** picker narrows it to one spacedock, or **All spacedocks**.
- The heading over the conversation says **Everything in the fleet** only when every fleet and spacedock is shown with no errors. Otherwise it names the fleet, spacedock or agent in view.
- The right side shows the selected agent's lines, newest first: its reports up, its messages, its orders, and the supervisor log (every check, nudge, retry, hand-off and skip from the First Mate, alongside automatic restarts, nudges and give-ups from the watcher, each with its reason).
- The **Reply** field sends to the selected agent. On the Fleet Admiral row it sends to whoever wrote to you last. FleetView sends it with `fleetctl shipslog send`, which also types it into the agent's terminal.

### On Windows (PC)

The page is the same on Windows.

![Ship's Log on the PC](img/pc-ships-log.png)

## 21. Spend

Spend shows what the fleet costs.
Open it from the Dashboard's spend tiles, or the palette entry **Spend and usage**.

![Spend on the Mac](img/mac-spend.png)

- **Fleet** picks This fleet, another machine's fleet, or All fleets.
- The tiles show spend today, this week, this month and since the first record. On this page they follow the **Fleet** picked here. The Dashboard and the status line always show every machine.
- When spend cannot be read, a banner says why: the service is down, the read is not authorised, or something else. It says what to run to fix it.
- **Spend today** explains the estimate: it is at list price, not what was paid.
- **Claude Code and Codex** shows each tool's tokens today, and marks the part that did not pass through StarFleet Command.
- **Since** *date* lists spend by source since the first record.
- When StarFleet Command answers, bars split spend by spacedock, Ship, rank and task, and each Ship's shield shows as a ring.

From a terminal, `fleetctl spend` prints the same totals.

### On Windows (PC)

The page is the same on Windows.

![Spend on the PC](img/pc-spend.png)

Until Codex is signed in on the PC, Spend says it cannot read Codex usage.

## 22. Editor

The Editor edits a machine's files.
Open a machine, then the **Editor** tab, or the header's **Open editor + terminal**.

![The Editor on the Mac, running Neovim](img/mac-editor.png)

- The bar above the editor shows the machine, the folder breadcrumb and the git branch.
- **Files** shows the file tree.
- **Search** searches in files.
- **Commands** lists the editor's commands.
- **Terminal** opens the machine's shell under the editor.

The default editor is an IDE-style Neovim.
Its start screen lists Find file (Ctrl+P), Search in files (Ctrl+Alt+F), File tree (Ctrl+B), Source control, Commands (Ctrl+Alt+P), New file (Ctrl+N) and Quit.
It edits another machine's files over SSH; nothing is installed on that machine.
To pick another editor for a machine, see [Settings](#23-settings).
A terminal editor runs in this pane. An app editor (such as VS Code) opens as its own window.

### On a Mac

Neovim talks to FleetView through a short socket file in `/tmp`.

### On Windows (PC)

Neovim talks to FleetView through a named pipe.
Where no terminal editor is installed on a machine, Settings says so ("No terminal editor was found").

No PC screenshot of the Editor was taken yet.

## 23. Settings

There are two Settings screens.

### FleetView Settings

The gear at the bottom of the activity bar opens FleetView's own Settings page.
The palette calls it **Bridge settings**.

![FleetView Settings on the Mac](img/mac-settings.png)

- **Appearance:** System, Light or Dark.
- **Bridge colours:** None, Nightdrive or LCARS. Every panel works with any choice.
- **LCARS frame:** Off or On.
- **Editor:** which editor each machine's Editor tab opens. The choices are those found on the machine, such as Automatic (Neovim), Neovim, Trae, Antigravity, Vim, nano, vi or Custom….
- **Berth sandbox:** On or Off. On, a Commander started from now on can write only inside its Berth, the repository's git folder, the ledger, the temp folders and its harness's own folders. Off, Commanders start as before. On Windows the setting cannot be turned on until an administrator runs `fleetctl sandbox setup --apply` once; until then the card says why. The same setting is `fleetctl sandbox on` or `off`.
- **Agent command (fleetctl):** where `fleetctl` is, where its data is, where the secret list is, and that secret values live in the operating system's secret store.

### Herdr Settings

Ctrl+, (or the palette entry **Settings**) opens the Herdr app's own Settings.

![Herdr Settings on the Mac](img/mac-herdr-settings.png)

Its sections are Look, Keyboard, Machines, Alerts, Updates and Privacy.
Under **Look**, pick the **fleet-view** layout (or **fleet-view-lcars**) and the theme.
**Send feedback** drafts feedback about Herdr for you to review and send.

### On Windows (PC)

Both Settings screens are the same on Windows.
The Agent command card shows the Windows paths.

![The Herdr Settings dialog on the PC](img/pc-settings.png)

The PC pictures do not include FleetView's own Settings page.

## 24. Chat

The chat column is on the right of every page, and beside a terminal.
It is open on the Spacedocks and Agents pages, and folded to a strip on the others.
It is your conversation with the First Mate, the Director and the Orchestrator, with their answers to you.
Every other agent has a box of its own: click its icon in the strip.

To open it:

- Click the strip, or its **<** button (Open the chat).
- Click the arrows in the strip (Open the chat full width), or run **Toggle chat full width** from the command palette, to get it over the whole page.
- Click the First Mate button in the header.

FleetView remembers for each page whether the chat was open, and keeps the full width over a restart.

![The chat column on the Mac](img/mac-chat.png)

- The tab at the top names who you talk to, for example "→ First Mate · *machine*". Its **×** stops talking to the First Mate. The terminal button beside it shows the First Mate's terminal.
- The buttons over the composer (**To**) say who gets your line: the First Mate, the Orchestrator, or the team of the open spacedock. One click changes it.
- What you type in the First Mate's or the Orchestrator's own terminal is in the chat too, with the answer.
- What the First Mate and the Orchestrator say to each other is in the Orchestrator's box, not in the main chat.
- Your line shows at once, with its state under it. One that could not be delivered says so and is sent again until it lands.
- While the chat is open, notices stand beside it and not over the box.
- **>** (Collapse panel) folds the column to its strip. The arrows (Expand to full width) widen it; press again to restore.
- Messages show who wrote, to whom, and when.
- The composer at the bottom sends your message. Enter or Ctrl+Enter sends.
- Type **@** to ask one agent.
- What you send is typed into the agent's terminal. The line under the composer says where it goes and which screen you were on.
- When an agent asks you a question, quick answers appear: **A** approve, **R** reject, **W** wait.

On an agent's page the chat is that agent's alone.

### On Windows (PC)

The chat is the same on Windows.

The PC pictures show the First Mate's terminal rather than the chat column; see the [header](#3-the-header-and-the-first-mate-button) picture.

## 25. The command palette and keys

Ctrl+K (or F1) opens the command palette.
Type to find any spacedock, task, agent, machine, secret or page, or to run an action.
↑ and ↓ move, Enter runs, → or Tab shows a row's actions, Esc closes.
Ctrl+/ opens the full keyboard sheet.

| Keys | What they do |
| --- | --- |
| Ctrl+K, F1 | Command palette |
| F6, Shift+F6 | Next or previous zone: activity bar, explorer, header, page, chat, status bar |
| Ctrl+J | Next waiting agent |
| Alt+1 to Alt+7 | Spacedock tabs (on a machine: Alt+1 to Alt+3) |
| Ctrl+Shift+↑ / ↓ | Previous or next spacedock |
| Ctrl+Shift+E | Spacedocks and the explorer |
| Ctrl+Shift+H | Machines and the explorer |
| Ctrl+Shift+G | Agents and the explorer |
| Ctrl+Shift+B | Show or hide the explorer |
| Ctrl+` | Workspace ↔ Terminals |
| Ctrl+Shift+D | Dashboard |
| Ctrl+Shift+M | Mailbox |
| Ctrl+Shift+A | Tokens & Access |
| Ctrl+, | Herdr Settings |
| Ctrl+F | Search the page, or filter the explorer |
| Ctrl+/ | The keyboard sheet |
| G then D, M, T, S, C | Dashboard, Mailbox, Tokens, Settings, Clipboard |

The palette also runs **Start tutorial**, **New project**, **New agent**, **New task**, **Add machine**, **Add secret** and the three **Bridge colours**.

## 26. Assimilations

An Assimilation studies one or more programs and turns what it learns into work for one of your projects.
Each program it studies is a **Species**: one program at one path on one machine.
Open Assimilations with the green cube on the activity bar, the palette (**Assimilations**), or the REA box on the Agent map.

![The Assimilations list on the PC](img/pc-assimilations.png)

The list shows every Assimilation on both machines with its stage:
Scanning, Grilling, Spec, Tickets, Awaiting build, Building, Done (or Stopped).

```mermaid
flowchart LR
  New[New Assimilation] --> Scan["Scanning<br/>one Scan per Species"]
  Scan --> Grill["Grilling<br/>rounds of questions"]
  Grill --> Spec --> Tickets --> Wait["Awaiting build"]
  Wait -->|you press Build| Build[Building] --> Done
  Scan -->|no Desired outcome| Done
```

### Start one

Click **New Assimilation** (or the header's **+**, or the palette's **New Assimilation**). The form asks for:

- **Species**: one row per program, its path and its machine. Add and remove rows.
- **What to understand**: what you want learned from the programs.
- **Desired outcome**: what your project should do in the end. Leave it blank to stop after the findings.
- **Project**: an existing project, or a new one by name.

FleetView runs `fleetctl assimilation new` on the machine that holds the project. Your words go as you wrote them.

### One Assimilation's page

Click an Assimilation to open its page. Its header shows the stages, What to understand and the Desired outcome, with **Build** and **Stop**.

- **One tab per Species.** The program, its machine, its Scan's state and its findings report. A Scan runs the REA tools on the program and writes `docs/assimilations/<assimilation>/findings-<species>.md`; it changes nothing on that machine.
- A paused Scan offers three choices: **Continue without it**, **Retry on another model**, or **Drop the Species**.
- **Grilling.** Each round's questions, each with a drop-down (the recommended answer first) and a text box for your own words. **Accept all** takes every recommendation; **Send answers** sends the round. The same rounds wait on the [Decisions](#11-decisions) page.
- **Spec.** The specification written after the last round.
- **Tickets.** The tickets made from the spec. **Edit** changes a ticket's title; **Drop** removes it.
- **Build** starts the build Ship. Nothing is built until you press it.
- **Stop** stops the Assimilation.

![One Species tab on the PC: the program, its Scan and its findings](img/pc-assimilation-species.png)

![The Grilling tab on the PC: a round waiting on you and an answered round](img/pc-assimilation-grilling.png)

![The Tickets tab on the PC](img/pc-assimilation-tickets.png)

**Sample data.** The palette's **Assimilations: sample data on** shows a built-in sample set under a banner that says so; nothing you do there is sent. **Show the real ones** (or **Assimilations: sample data off**) goes back.

A machine whose `fleetctl` has no `assimilation` command yet is named in a banner.

### On Windows (PC)

The Assimilations view is the same on Windows. The pictures above were taken on the PC.

## 27. Bugs

Bugs is where you report a fault in one of your projects.
Each bug becomes, at once, a fix Task in that project's **Bugs** Ship, and the First Mate dispatches it on the normal path.
Open Bugs with the small craft on the activity bar, or the palette (**Bugs**, **Report a bug**).

![The Bugs view](img/pc-bugs-list.png)

- **Report a bug** (or the header's **+**) opens the form: the project (from either machine), a title, what happens, what should happen, the steps, the severity (Critical, High, Normal, Low) and an optional screenshot path. **Report bug** sends it.
- The list shows every bug on both machines, newest first. Filter by **Project** and by **State** (Open, Fixing, Closed).
- Each row shows the bug's id (B1, B2, ... in its project), its severity, its Task id and that Task's live status. Click the Task to open it.
- A bug is **Open** while its Task waits, **Fixing** while the Task is worked or in review, and **Closed** once the Task is done. Nothing else closes it.
- A critical bug's Task is urgent.

![The Report a bug form](img/pc-bugs-form.png)

### On Windows (PC)

The Bugs view is the same on Windows.

## 28. On a Mac

- FleetView keys use **Ctrl**, not Cmd, on the Mac too (for example Ctrl+K).
- Cmd+A selects a whole terminal's screen and history.
- `fleetctl`'s data lives under `~/Library/Application Support/FleetCommand`. The Settings page's Agent command card shows the exact paths.
- The Editor's Neovim uses a socket file in `/tmp`.
- If a page says macOS does not let FleetView read a folder, the message names the setting. Turn on that folder for Herdr under **System Settings > Privacy & Security > Files and Folders**. The message says "not a folder" only when the folder is missing.
- The screenshots are from the Mac, except Assimilations, Bugs and Dollars wasted, which were taken on the PC; those screens are the same on the Mac.

## 29. On Windows (PC)

- The keys are the same as on the Mac.
- A Windows machine has no `sh`. FleetView reads its figures through its `fleetctl stats --json`.
- The Editor's Neovim uses a named pipe.
- The Agent command card on the Settings page shows the Windows paths.
- This machine is called `windows`; the Mac shows as `my-mac`. Agents carry a **PC** or **Mac** badge.
- The PC's spacedock is `local:FleetCommand`, in `C:\Code\FleetCommand`. Commanders' isolated copies sit under its `.fleet\spacedock\cmd-<task>`; each is a Herdr tab in the FleetCommand space.
- The First Mate's folder is `.fleet\home\first-mate` in that spacedock, so its terminal header shows that path.
- Herdr gives Windows no default key for select all; Ctrl+A stays with the shell.
- The LCARS frame draws its own MIN, RESTORE and CLOSE buttons in place of the Windows title bar.
- Until Codex is signed in on the PC, the sidebar foot shows "Codex: login needed" with **Log In**.
- To take your own picture: `herdr-app shot "$env:TEMP\fleetview.png"` in PowerShell. Close any dialog first.
- The PC screenshots are in the LCARS frame, dark theme.

## Index

- Activity bar: [The activity bar (sidebar pages)](#2-the-activity-bar-sidebar-pages)
- Activity tab: [Activity](#10-activity)
- Agent map: [Agent map](#18-agent-map)
- Ad hoc Ship: [Agents](#17-agents)
- Agents: [Agents](#17-agents)
- Alt+1 to Alt+7: [The command palette and keys](#25-the-command-palette-and-keys)
- Appearance: [Settings](#23-settings)
- Artifacts: [Artifacts](#14-artifacts)
- Assimilation: [Assimilations](#26-assimilations), [Agent map](#18-agent-map)
- Berth sandbox: [Settings](#23-settings)
- Borg cube, Borg sphere: [Agent map](#18-agent-map), [Assimilations](#26-assimilations)
- Build: [Assimilations](#26-assimilations)
- Bugs: [Bugs](#27-bugs)
- Auto-restart: [Agents](#17-agents)
- Board tab: [Spacedocks](#6-spacedocks)
- Bridge colours: [Settings](#23-settings)
- Chain of command: [Topology](#19-topology), [Ship's Log](#20-ships-log)
- Chat: [Chat](#24-chat)
- Clipboard: [Clipboard](#13-clipboard)
- Command palette: [The command palette and keys](#25-the-command-palette-and-keys)
- Dashboard: [Dashboard](#5-dashboard)
- Decide: [Decisions](#11-decisions)
- Decided: [Decisions](#11-decisions)
- Decisions: [Decisions](#11-decisions)
- Demo mode: [Spacedocks](#6-spacedocks)
- Docs update: [Decisions](#11-decisions)
- Dollars wasted: [Dashboard](#5-dashboard)
- Duplicate clones: [Dashboard](#5-dashboard)
- Failures: [Dashboard](#5-dashboard)
- Editor: [Editor](#22-editor)
- Epics: [Epics](#9-epics)
- Grilling: [Assimilations](#26-assimilations), [Decisions](#11-decisions)
- Explorer: [Spacedocks](#6-spacedocks), [The window at a glance](#1-the-window-at-a-glance)
- First Mate button: [The header and the First Mate button](#3-the-header-and-the-first-mate-button)
- Fleet topology: [Topology](#19-topology)
- Header: [The header and the First Mate button](#3-the-header-and-the-first-mate-button)
- Herdr Settings: [Settings](#23-settings)
- Keys: [The command palette and keys](#25-the-command-palette-and-keys)
- LCARS: [Settings](#23-settings)
- Machines: [Machines](#16-machines)
- Mailbox: [Mailbox](#12-mailbox)
- Neovim: [Editor](#22-editor)
- New task: [The header and the First Mate button](#3-the-header-and-the-first-mate-button), [Tasks](#7-tasks)
- No plan yet: [Tasks](#7-tasks)
- On a Mac: [On a Mac](#28-on-a-mac)
- On Windows (PC): [On Windows (PC)](#29-on-windows-pc)
- Pause spacedock: [The header and the First Mate button](#3-the-header-and-the-first-mate-button)
- Plan: [Plan](#8-plan)
- Project filter (Activity chart): [Dashboard](#5-dashboard)
- Privacy (macOS folders): [On a Mac](#28-on-a-mac)
- Pull requests: [Spacedocks](#6-spacedocks)
- Report a bug: [Bugs](#27-bugs)
- Risk: [Agents](#17-agents)
- Secrets: [Tokens & Access](#15-tokens-and-access)
- Settings: [Settings](#23-settings)
- Ship's Log: [Ship's Log](#20-ships-log)
- Scan: [Assimilations](#26-assimilations)
- Snooze: [Mailbox](#12-mailbox)
- Species: [Assimilations](#26-assimilations)
- Spacedocks: [Spacedocks](#6-spacedocks)
- Spend: [Spend](#21-spend)
- Start a plan: [Tasks](#7-tasks)
- Status bar: [The status bar](#4-the-status-bar)
- Tasks: [Tasks](#7-tasks)
- Tokens & Access: [Tokens & Access](#15-tokens-and-access)
- Topology: [Topology](#19-topology)
- Tour: [Spacedocks](#6-spacedocks)
- PC badge: [Agents](#17-agents), [On Windows (PC)](#29-on-windows-pc)
- Vulcan salute: [The header and the First Mate button](#3-the-header-and-the-first-mate-button)
- Workspace ↔ Terminals: [The header and the First Mate button](#3-the-header-and-the-first-mate-button)
