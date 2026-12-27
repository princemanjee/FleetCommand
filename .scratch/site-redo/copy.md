# Home page copy (draft for the owner's approval)

Plan Task: P24.SS2.SH1.T3. Ticket: `.scratch/site-redo/issues/08-home-copy.md`. Spec: `.scratch/site-redo/spec.md`.

Status: draft. Held on the Decisions page for the owner's approval (his taste: wording). Nothing here is published.

## How to read this draft

- The words a visitor reads are the plain paragraphs, headings, buttons and captions below.
- **Proof** after a line is the manual section that shows the claim is true of FleetCommand today. Proof lines are for review only and are not printed on the page; the page links the same sections where a section says "Read more".
- Words in `{{ ... }}` are filled at publish from recorded data (`_data/savings.yml`, written by `scripts/savings-estimates.ts`; `_data/fleet_numbers.yml`, written by `scripts/fleet-numbers.ts`). No number is typed into this copy. A figure the data does not record is left off the page, not filled in.
- Proof links point at the manual files in this repository (`docs/manuals/<manual>/README.md#<heading>`), so they open on GitHub and pass the repository's link check. On the built page the same sections are at the site's docs paths (`/docs/manuals/<manual>/#<heading>`), as in `_data/features.yml`.
- Rules kept: long page, about nine sections (D6); plain words first, Starfleet names as flavour (D5); one main call to action, the one-line installer (D9); counts only, no money (D13); tokens, hours and percentages, no dollar totals (D15); sentence case; no emoji or arrows; no hype.

The page, top to bottom:

1. Hero
2. Story one: one bug from report to merge
3. Story two: the five areas side by side
4. Features (three tabs)
5. Savings and productivity
6. Story three: your machines, your models, your costs
7. Story four: how it works (the chain of command)
8. Numbers
9. Works with
10. Install
11. Questions

---

## Main menu

Product · Features · Savings · Docs · GitHub · **Install**

(The Install button scrolls to the Install section and copies nothing by itself.)

---

## 1. Hero

### Run a fleet of AI coding agents on your own machines

FleetCommand plans the work, starts an agent on each task in its own copy of your repository, checks the result before it merges, and brings you only what needs a person.

Proof: [What FleetCommand does](../../docs/manuals/quick-start/README.md#what-fleetcommand-does); [one supervisor, the First Mate](../../docs/manuals/instructions/README.md#2-chain-of-command); [the merge guard](../../docs/manuals/instructions/README.md#the-merge-guard); [what needs the owner](../../docs/manuals/instructions/README.md#3-what-needs-the-owner)

Coding, devops, bug tracking, agents and orchestration, in one tool.

**Install on a Mac or Linux**

```sh
curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh
```

[Copy]

Windows: `irm https://cv.princerehman.com/FleetCommand/install.ps1 | iex`

Proof: [Install in one line](../../docs/manuals/installation/README.md#install-in-one-line)

Smaller links: See it on GitHub · Read the Quick Start · Watch a run

Terminal window caption: A real `fleetctl` session, replayed. Nothing in it is typed for the page.

Proof: spec, "The replayed run" (every line comes from the recording; ticket 04)

---

## 2. One bug, from report to merge

*Told by the replayed terminal session and the FleetView video of the same real run. Each step is a short panel tagged with its area.*

### One bug, followed from the report to the merged fix

Someone used to file the bug, open a ticket, find a free person, watch the work, push it, review it and merge it. Here is the same bug with FleetCommand. You file it, and you accept the fix. The steps in between run on their own.

Proof: [How do I report a bug?](../../docs/manuals/faq/README.md#how-do-i-report-a-bug); [How does a task go from idea to merged?](../../docs/manuals/faq/README.md#how-does-a-task-go-from-idea-to-merged)

**Step 1. The bug is filed.** Bug tracking.
One command, or the Report a bug button, records the bug and makes its fix task in the same step.
Proof: [How do I report a bug?](../../docs/manuals/faq/README.md#how-do-i-report-a-bug)

**Step 2. The supervisor starts an agent.** Orchestration.
The supervisor (the First Mate) dispatches the fix task. Nobody has to pick it up by hand.
Proof: [one supervisor, the First Mate](../../docs/manuals/instructions/README.md#2-chain-of-command); [Decision authority matrix: steer, retry or re-dispatch](../../docs/manuals/instructions/README.md#decision-authority-matrix)

**Step 3. The agent works in its own copy.** Agents and coding.
The agent gets the task and a copy of the repository on its own branch (a Berth). Your main branch is not touched.
Proof: [Berths](../../docs/manuals/technical/README.md#9-berths); [Does an agent ever touch my main checkout?](../../docs/manuals/faq/README.md#does-an-agent-ever-touch-my-main-checkout)

**Step 4. The work is saved as it moves.** Coding.
Every report the agent makes pushes its branch, so a stopped agent loses nothing it committed.
Proof: [Can an agent's work be lost if it stops?](../../docs/manuals/faq/README.md#can-an-agents-work-be-lost-if-it-stops)

**Step 5. The check runs before the merge.** DevOps.
The merge guard runs the repository's check on the merged result. If it fails, nothing is merged and the message says why.
Proof: [The merge guard](../../docs/manuals/instructions/README.md#the-merge-guard)

**Step 6. The fix is accepted, merged and the bug closes.** Bug tracking.
An agent cannot accept its own work. You, or the supervisor for checked work, accept it; it merges, and the bug closes when its fix task is done.
Proof: [Can an agent accept its own work?](../../docs/manuals/faq/README.md#can-an-agent-accept-its-own-work); [Decision authority matrix](../../docs/manuals/instructions/README.md#decision-authority-matrix); [How do I report a bug?](../../docs/manuals/faq/README.md#how-do-i-report-a-bug)

**Every step is on the record.** The Ship's Log keeps each report, message and order, so you can read back exactly what happened.
Proof: [Ship's Log](../../docs/manuals/user/README.md#20-ships-log)

Video caption: FleetView during the same run. Muted, with captions.

What still came to a person in this story: filing the bug, and accepting the fix.

---

## 3. The five areas, side by side

*Told by five cards, each with its own small demo and a link to its manual section.*

### Five jobs, usually spread over many tools

**Coding**
Agents build each task in an isolated copy of your repository, so work in progress never touches your main branch.
Proof: [Berths](../../docs/manuals/technical/README.md#9-berths)
Read more: Berths

**DevOps**
Your Mac, Windows and Linux machines working together, with guards on merges, disks and dangerous commands.
Proof: [Sectors](../../docs/manuals/technical/README.md#sectors); [the merge guard](../../docs/manuals/instructions/README.md#the-merge-guard); [disk guard and command guard](../../docs/glossary.md)
Read more: Sectors

**Bug tracking**
A bug becomes a fix task the moment it is filed, and its state is read from that task.
Proof: [How do I report a bug?](../../docs/manuals/faq/README.md#how-do-i-report-a-bug)
Read more: Reporting a bug

**Agents**
Run Claude Code, Codex, Antigravity, OpenCode, Perplexity in Chrome or a local model, and send any of them a message while it works.
Proof: [Dispatch a worker with each Ship Class](../../docs/manuals/how-to/README.md#3-dispatch-a-worker-with-each-ship-class); [How do I tell a running agent something?](../../docs/manuals/faq/README.md#how-do-i-tell-a-running-agent-something)
Read more: Agent programs

**Orchestration**
One supervisor plans, dispatches, nudges and reviews, and brings to you only what needs a person.
Proof: [Chain of command](../../docs/manuals/instructions/README.md#2-chain-of-command); [What needs the owner](../../docs/manuals/instructions/README.md#3-what-needs-the-owner)
Read more: How the supervisor works

(The card lines are the area openings in `_data/features.yml`, so the cards and the Features tab say the same thing, with two changes to approve: DevOps drops "One fleet across" because each machine runs its own fleet ([Is each machine its own fleet?](../../docs/manuals/faq/README.md#is-each-machine-its-own-fleet)), and Agents drops Gemini CLI (note 3). If approved, `_data/features.yml` takes the same words.)

---

## 4. Features

### Find what FleetCommand does for you

Every feature here ships today and links to the manual page that shows it. Pick the view that fits how you look at your work.

Tab lines (one line under each tab's name):

- **By job**: What each role used to do by hand, what FleetCommand does now, and what is still yours.
- **By the five areas**: Coding, devops, bug tracking, agents and orchestration, with who each feature helps.
- **By team size**: What matters for one person, a small team or an organisation.

The tab contents come from `_data/features.yml`: each feature's title, its one line and its manual link, under each job, area and team size it fits. Each group opens with its line from that file. The group openings, as they will read:

**By job**

- Developers: Someone used to start each agent, answer its questions and push its work by hand. Now agents work in their own copies, ask once on the Decisions page, and every report pushes the branch. Review and acceptance still come to you.
- DevOps and platform: Someone used to keep each machine set up, guard the merge and restart stopped agents. Now the installers, the merge guard and the watcher do it across Mac, Windows and Linux. Anything irreversible still comes to you.
- QA and bug triage: Someone used to file each bug, make the fix ticket and chase it. Now one command files the bug and makes its fix task, the supervisor dispatches it, and the Ship's Log records every step. Accepting the fix is still yours.
- Leads and project managers: Someone used to plan the work, dispatch it, nudge stalled agents and collect the open questions. Now the supervisor plans, dispatches and nudges, and the Decisions page holds every question with options and a recommendation. Money, risk and direction are still yours.
- Finance and cost owners: Someone used to watch the spend and stop a runaway. Now spend and tokens are counted by day and project, a budget shield holds a sprint that runs out, and a change check skips passes when nothing changed. Raising a budget is still yours.
- Executives and stakeholders: Someone used to ask for a status round. Now one screen shows every project and machine, and decisions are recorded with their answer. Product direction and money are still yours.

**By the five areas**: the five card lines in section 3.

**By team size**

- Solo developer: One person and a few agents on one or two machines. Install in one line, add a task, and review what comes back.
- Small team: Several people sharing a plan, a few machines and a Decisions page, with the merge guard keeping main working.
- Organisation: Many projects and machines on your own hardware, with spend, shields, recorded decisions and one screen over all of it.

Proof: each feature's `manual` link in `_data/features.yml`, checked by `test/site-features.test.ts`; the fact-check note `.scratch/site-redo/feature-fact-check.md` lists the code behind each one.

Two wording changes from `_data/features.yml`, for the owner to approve or drop: "the First Mate dispatches it" reads "the supervisor dispatches it" (D5, plain words first), and the leads line's "Taste, money and direction" reads "Money, risk and direction" (taste is the owner's own rule, not something FleetCommand enforces; see the note at the end). If approved, the same change goes into `_data/features.yml` so the page and the file match.

---

## 5. Savings and productivity

### What it saved on a real fleet

These figures come from one working FleetCommand fleet, computed at each publish from what it records: its agents' token logs and its event ledger. Each one is an estimate, and each shows how it was worked out, so you can judge it yourself. No figure is typed by hand, and none is in money.

Proof: `scripts/savings-estimates.ts` (reads only `fleetctl usage` and the ledger; writes `Estimate` and a basis line on every entry; refuses to write without them); [Spend](../../docs/manuals/user/README.md#21-spend); [the change check](../../docs/glossary.md)

Each figure shows as: the title, the value with its unit, the label **Estimate**, and its basis line, printed as written by the script (`basis_line`: method, source, period, sample size). A figure appears only when the data behind it is recorded.

The figures, by id, as the script names them:

| Id | Title on the page | Unit | What it says, in a line under the number |
| --- | --- | --- | --- |
| `tokens-not-spent-by-skips` | Tokens the change check kept from being spent | tokens | When nothing has changed, the supervisor's timed pass is skipped at no token cost. |
| `unattended-agent-hours` | Hours agents worked with no person holding them up | hours | Time from a task's start to its done report, less any time it waited on a person. |
| `share-time-waiting-on-a-person` | Share of agent time spent waiting on a person | percent | The part of an agent's working time spent waiting for an answer, a block or a pause to clear. |
| `share-merged-without-redo` | Share of tasks merged without a redo | percent | Merged tasks that needed only one start. |
| `tokens-recorded` | Tokens the fleet's agents used | tokens | All the work above, counted in tokens. |

Each row renders as, for example:

> **{{ figure.title }}**
> {{ figure.value }} {{ figure.unit }}
> {{ figure.basis_line }}

The `basis_line` already begins with the word "Estimate." so the label and the basis always travel together.

### Estimate it for your team

Enter your team size and the agent hours you expect in a week. The calculator applies ratios measured on the same fleet, and shows each ratio with its basis. Results are in tokens, hours and percentages.

Fields: Team size (people) · Agent hours a week

The ratios it applies, by id:

| Id | Shown as |
| --- | --- |
| `tokens-per-task` | Median tokens one task takes |
| `unattended-hours-per-task` | Unattended agent hours per task |
| `tokens-not-spent-per-skipped-pass` | Tokens not spent each time a supervisor pass is skipped |
| `share-time-waiting-on-a-person` | Share of agent time spent waiting on a person |
| `share-merged-without-redo` | Share of tasks merged without a redo |

Under the calculator: These are one fleet's ratios, not a promise. Your tasks, models and habits will give different numbers.

Without JavaScript: the ratios show as a table with their basis lines.

Proof: `scripts/savings-estimates.ts`, `buildSavings` (the ratio ids, titles and `per` units)

Note for the calculator ticket: the script's ratios are per task and per supervisor pass. It records no ratio per person or per agent hour, so turning "team size" and "agent hours a week" into tasks needs a step the data does not give yet (for example tasks per agent hour). The copy above makes no claim about that step; the calculator ticket should add a recorded ratio for it or ask how the fields map.

---

## 6. Your machines, your models, your costs

*Told by the interactive sample fleet. Every name, path and figure in it is sample data, labelled on screen.*

### Your machines, your models, your costs

Click through a sample fleet: a plan, the agents working it, and the machines and models they run on. A Mac, a PC and a Linux machine work together, and each can command the others. Some agents use cloud models, some a local model on the machine itself.

Proof: [Sectors](../../docs/manuals/technical/README.md#sectors); [Linux machines](../../docs/manuals/technical/README.md#linux-machines); [Agent map](../../docs/manuals/user/README.md#18-agent-map); [Plan](../../docs/manuals/user/README.md#8-plan)

**Your machines.** Agents run where your code is, on hardware you own. Run a command on another machine, or check both pass before a merge.
Proof: [How do I run a command on the other machine?](../../docs/manuals/faq/README.md#how-do-i-run-a-command-on-the-other-machine); [How do I check both machines pass the tests?](../../docs/manuals/faq/README.md#how-do-i-check-both-machines-pass-the-tests)

**Your models.** Pick the agent program and the model for each task: a strong model for hard work, a cheaper one for routine work, a local model for simple work.
Proof: [Dispatch a worker with each Ship Class](../../docs/manuals/how-to/README.md#3-dispatch-a-worker-with-each-ship-class) (`--class`, `--model`); [OpenCode and oMLX](../../docs/manuals/how-to/README.md#opencode-opencode-and-omlx-via-opencode)

**Your costs.** Every task's tokens are counted by day, project and agent program. A sprint can carry a budget shield that holds it when it runs out, until you raise it. Local models use no shield.
Proof: [Spend](../../docs/manuals/user/README.md#21-spend); [Core, class and budget guardrails](../../docs/manuals/instructions/README.md#core-class-and-budget-guardrails)

Sample fleet labels: costs show as tokens and as a share of the sample fleet's total, never in money.

On-screen tag: Sample data.

What used to need a person here: deciding which machine has room, which model to spend on, and when to stop a sprint that runs over. The shield holds the sprint; raising the budget is still yours.

---

## 7. How it works

*Story four: the chain of command, in plain words, with the Starfleet names beside them.*

### One supervisor, many agents, and you

FleetCommand runs like a well-run crew. Orders go down one rank at a time and reports come back up the same way, so each agent holds only its own job.

Proof: [Chain of command](../../docs/manuals/instructions/README.md#2-chain-of-command)

**You, the owner** (Fleet Admiral). You set the work and the standing orders, answer what needs you, and accept what is done.
Proof: [Ranks and scoped context](../../docs/manuals/instructions/README.md#ranks-and-scoped-context); [The owner's standing orders](../../docs/manuals/instructions/README.md#the-owners-standing-orders)

**The supervisor** (First Mate). One per machine. It plans, starts agents, nudges or restarts one that has stopped, reviews finished work and talks to you. It never edits your code itself.
Proof: [Ranks and scoped context](../../docs/manuals/instructions/README.md#ranks-and-scoped-context); [Decision authority matrix](../../docs/manuals/instructions/README.md#decision-authority-matrix); [Prime directives](../../docs/manuals/instructions/README.md#prime-directives)

**Leads for big pieces of work** (Admiral for an epic, Captain for a sprint). They hold the plan for their part and pass orders on.
Proof: [Ranks and scoped context](../../docs/manuals/instructions/README.md#ranks-and-scoped-context)

**Agents** (Commanders). One per task, each in its own copy of the repository (a Berth), on its own branch.
Proof: [Ranks and scoped context](../../docs/manuals/instructions/README.md#ranks-and-scoped-context); [Berths](../../docs/manuals/technical/README.md#9-berths)

**Helpers** (Fighters). An agent can start a helper for one narrow job inside its own copy.
Proof: [Ranks and scoped context](../../docs/manuals/instructions/README.md#ranks-and-scoped-context)

**The watcher** keeps it all moving: it pushes work that has not been pushed, tells an agent to commit, and wakes the supervisor when something needs it.
Proof: [Never lose work](../../docs/manuals/instructions/README.md#never-lose-work); [How decisions and holds work](../../docs/manuals/instructions/README.md#how-decisions-and-holds-work)

#### What used to need a person, and who handles it now

| A person used to | Now |
| --- | --- |
| Start each agent and give it its task | The supervisor dispatches it with its instructions |
| Watch for an agent that stopped, and restart it | The supervisor nudges, retries or starts it again |
| Answer every question as it came up | The supervisor answers routine ones; the rest go to the Decisions page once, with options and a recommendation |
| Remember to push the work | Every report pushes the branch; the watcher pushes anything missed every five minutes |
| Run the checks before merging | The merge guard runs the check on the merged result and refuses a failure |
| Keep an eye on the spend | Tokens are counted per day and project; a budget shield holds a sprint that runs out |

Proof: [Decision authority matrix](../../docs/manuals/instructions/README.md#decision-authority-matrix); [How decisions and holds work](../../docs/manuals/instructions/README.md#how-decisions-and-holds-work); [Never lose work](../../docs/manuals/instructions/README.md#never-lose-work); [The merge guard](../../docs/manuals/instructions/README.md#the-merge-guard); [Spend](../../docs/manuals/user/README.md#21-spend); [Core, class and budget guardrails](../../docs/manuals/instructions/README.md#core-class-and-budget-guardrails)

#### What still comes to you

FleetCommand takes the routine guidance off people. It does not take the person out. These always wait for you:

- spending money, or raising a sprint's budget;
- credentials, keys and sign-ins;
- anything destructive or irreversible, such as throwing work away;
- landing a sprint on your main branch, and merging a pull request;
- skipping the merge guard;
- decisions about the shape of the whole project.

Each one is asked once, on the Decisions page, with the facts, two to four options and a recommendation. Your answer is recorded beside the question.

Proof: [Decision authority matrix](../../docs/manuals/instructions/README.md#decision-authority-matrix); [Escalation format](../../docs/manuals/instructions/README.md#escalation-format); [Decisions](../../docs/manuals/user/README.md#11-decisions)

The Starfleet names are on the screens; the commands and docs use the plain words. Both mean the same thing.
Proof: [What do the Starfleet words mean?](../../docs/manuals/faq/README.md#what-do-the-starfleet-words-mean)

---

## 8. Numbers

### From one working fleet

Counted at the last publish. Counts only.

- {{ site.data.fleet_numbers.tasks_done }} tasks done
- {{ site.data.fleet_numbers.merges }} merges
- {{ site.data.fleet_numbers.agents_run }} agents run
- {{ site.data.fleet_numbers.machines }} machines

Proof: `scripts/fleet-numbers.ts` (writes only these four counts; no cost, no token spend, no machine name)

---

## 9. Works with

### Works with the agents and machines you already have

**Agent programs**: Claude Code, Codex, Antigravity, OpenCode, Perplexity in Chrome, Pi, and local models through OpenCode.
Proof: [Ship Class overview](../../docs/manuals/how-to/README.md#ship-class-overview); [Which agent programs can work a task?](../../docs/manuals/faq/README.md#which-agent-programs-can-work-a-task); Pi: `docs/development.md`, "Pi through OmniRoute"

**Machines**: macOS (Apple silicon and Intel), Windows (x64 and ARM) and Linux (Ubuntu, Debian, Fedora, Rocky Linux and Arch).
Proof: [What you need](../../docs/manuals/quick-start/README.md#what-you-need); [Install in one line](../../docs/manuals/installation/README.md#install-in-one-line)

---

## 10. Install

### Install in one line

Open a terminal as the user who will run your agents, and run the line for your system.

**Mac and Linux**

```sh
curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh
```

**Windows, in PowerShell**

```powershell
irm https://cv.princerehman.com/FleetCommand/install.ps1 | iex
```

**Windows, in Command Prompt** (if security software blocks the PowerShell line)

```cmd
curl.exe -fsSLo install.cmd https://cv.princerehman.com/FleetCommand/install.cmd && install.cmd && del install.cmd
```

It installs FleetCommand, FleetView and the agent programs, skips anything already there, and checks the download against the release's checksums. It never signs in for you and never stores a key: it ends with a list of what is left to sign in to. Running it again is how you update or repair a machine.

Proof: [Install in one line](../../docs/manuals/installation/README.md#install-in-one-line)

Next: Read the Quick Start · See it on GitHub · Watch a run

---

## 11. Questions

**Is it free?**
Yes. FleetCommand is under the MIT licence.
Proof: `LICENSE` (MIT)

**What does it run on?**
macOS, Windows and Linux. Your machines work together: run a command, start an agent or check the tests on another one from where you sit.
Proof: [What you need](../../docs/manuals/quick-start/README.md#what-you-need); [Install in one line](../../docs/manuals/installation/README.md#install-in-one-line); [Sectors](../../docs/manuals/technical/README.md#sectors); [How do I run a command on the other machine?](../../docs/manuals/faq/README.md#how-do-i-run-a-command-on-the-other-machine)

**Does it need a cloud service?**
Not one of ours. FleetCommand, its checks and its builds run on your own machines. The agent programs use your own accounts with their makers, and local models need no account at all.
Proof: [Is anything built or tested on GitHub?](../../docs/manuals/faq/README.md#is-anything-built-or-tested-on-github); [What you need](../../docs/manuals/quick-start/README.md#what-you-need); [OpenCode and oMLX](../../docs/manuals/how-to/README.md#opencode-opencode-and-omlx-via-opencode)

**Which models can I use?**
The models your agent programs offer, chosen per task, and local models through OpenCode.
Proof: [Dispatch a worker with each Ship Class](../../docs/manuals/how-to/README.md#3-dispatch-a-worker-with-each-ship-class)

**Will an agent change my main branch?**
No. Each agent works in its own copy on its own branch, and work reaches main only through the merge guard.
Proof: [Does an agent ever touch my main checkout?](../../docs/manuals/faq/README.md#does-an-agent-ever-touch-my-main-checkout); [The merge guard](../../docs/manuals/instructions/README.md#the-merge-guard)

**Can an agent accept its own work?**
No. Only you or the supervisor can accept a task, and the accept command is refused from inside an agent's copy.
Proof: [Can an agent accept its own work?](../../docs/manuals/faq/README.md#can-an-agent-accept-its-own-work)

---

## Footer

FleetCommand · MIT licence · Docs · GitHub · About · Creator

---

## Notes for the review (not page copy)

1. **Open source wording.** The licence is MIT, but the repository is not public yet (decision D6: "will become a public repository"). The Questions answer says "free" and "MIT licence" and does not say "open source"; once the repository is public, "Is it free and open source?" can return.
2. **Linux.** The installation manual says the Mac line installs on Linux; the technical manual's "Linux machines" section still says the one-line installer does not download the Linux binaries yet, and `fleetctl sector add` does not add a Linux machine. The copy claims only that Linux installs with the line and joins a fleet as a Sector (both in the manuals). The two manuals disagree on the installer and should be brought into line before publish.
3. **Gemini CLI** is left out of "Works with": the how-to manual lists it as set aside (Gemini CLI 0.56 blocks individual Google sign-in). `_data/features.yml` still names it in the agents area opening and in "Your choice of agent program and model"; the card in section 3 drops it.
4. **Pi** is in the Ship Classes (`src/adapters.ts`) and documented only in `docs/development.md`, not in a manual. It stays in "Works with" with that proof; drop it if a manual link is required.
5. **Taste.** The owner's own rule sends his taste (look, wording, product direction) to him; FleetCommand's manuals do not list taste as something the product enforces, so "What still comes to you" lists only the manual's items.
6. **Story one's run** is not recorded yet (ticket 04). The step panels are written to the documented flow; the replay and video captions must match the real run once it is recorded, and any step the run does not show is cut, not kept.
7. **Calculator inputs**: see the note under section 5.
