# What the window check found (task P30.SS2.SH1.T1, 25 Dec 2026)

Every picture of the run of 25 Dec was read edge to edge: header, side list, tiles, counts, chat, status bar, bottom line. This file lists what is wrong. Part 1 is what the check itself turns red. Part 2 is what a person sees in the pictures and the check does not judge yet. Part 3 is what the throwaway fleet causes itself, so nobody takes it for a product fault.

The fleet in every picture is made up: machines `sample-mac` and `sample-pc`, projects `sample-shop`, `sample-docs`, `sample-site`.

## Part 1. Red rows (13 of 34 in the last run)

| Row | What the window shows | Known cause |
| --- | --- | --- |
| Frame | Status bar "CPU –", "RAM –", "Disk –" on the first two pages opened | Not traced. The figures come about 20 s after the window opens |
| Dashboard | Grey bars and no words 3 s after opening. At 10 s: "Dollars wasted …" with "reading the failure log", a "Checking…" line, and "–" under Review and Blocked | Not traced |
| Spacedock: Tasks | "–" under Backlog and Review | Not traced |
| Spacedock: Agents | Each agent's task line ends in a dash where a value belongs | Not traced |
| An agent's page | "No task in progress." for an agent that is working on a task. "Tokens today · 7d" is "–" | Not traced |
| Agents: Templates, Agents: Limits | Side list "AGENTS 6"; `fleetctl` and the status bar say 5 | Not traced |
| Ship's Log | Header "2 waiting on you"; the bottom line says "04 NEED YOU" | Two counts of one thing made in two places |
| Bugs | "0 reported", "No bugs reported yet."; `fleetctl bug list` has 2 | `bugChanges` in `src/livestore-keys.ts` is the only code that writes the store's `bugs` values, and nothing calls it. Ticket C2 |
| Tokens & Access | "0 secrets", "No secrets yet."; `fleetctl secret list` has 4 | With a live store joined, `fetchFleet` in `mods/fleet-view/lib.js` answers with `liveFleetStub()`, which has no `secrets`; `loadSecrets` reads `secrets` from that answer and gets none. Ticket C2 |
| A machine's page | "Network –" | Not traced |
| Some page, different each run | A draw of the side list or the page "began and never ended" or "was cut off" (the red "could not be re-rendered … interrupted" bar) | The interrupted draw of Part 1 of the fix plan. Seen on 2 pages at load 20 and on 8 pages at load 100 |

## Part 2. Seen in the pictures, not judged by the check

- **Templates.** A failing template check names the machine with the computer's own host name (`hostname()` in `src/agent-templates.ts`) and not the fleet's name for the machine. The check now gives its own fleet a stand-in host name so that no picture shows the real one, but the product still prints the host name to any person who looks at this page.
- **Limits.** The page's own text names the owner's machines ("pc", "mac", "rog") as the choices under Machines for a fleet that has neither.
- **Agent's page and side lists.** Every agent says "default" for its model.
- **Spacedock: Machines.** Both machines say "6 agents" (the fleet has 5, one of them on the second machine). "this machine · you are h…" is cut off.
- **A machine's page.** "Agents with access 7"; agent names are cut to "cmd-p1.ss…", so three agents read the same.
- **Agent map.** Chips "All 8" and "sample-shop 6" for 5 agents. Two agents are both shortened to "cmd-p1…t1". Labels lie over each other. A zone label is cut to "REA".
- **Board.** Task ids wrap in the middle ("P1.SS1.SH" / "1.T1.TG1").
- **Tasks.** Six agent chips for four agents, all with "0". Cards say "0%". Two rows read "P1.SS1.SH1.T1 P1.SS1.SH1.T1". The task of a sleeping agent says "waiting".
- **Activity and Ship's Log.** One agent is written two ways ("cmd-p1…" and "cmd-P1…"). Chat lines are listed as "runs". The name a reply goes to is cut off.
- **Projects.** The tiles count 2 and 3 for 3 projects.
- **Decisions.** "Blocks work" stands beside "work continues while these wait".
- **Chat.** The strip beside the chat shows six agent boxes ("P1.1.1 T1" to "P1.2.1 T3") for a fleet with four agents in that project.
- **Services.** The icon strip marks Dashboard as the open page.
- **Settings editor.** Both machines are called "this computer".
- **Frame.** The left column says "SPACES 00" and "CREW 00" on every page.
- **`hostOs()` in `lib.js`.** A Mac whose home folder is not under the users' folder is called "Linux". The check works round it by keeping its folder where a Mac's homes are.
- **Machines, in a short run.** Opened within 20 s of the window starting, the page says 1 machine and "–" for Avg CPU, Avg RAM and Online; minutes later it is right.

## Part 3. Caused by the throwaway fleet, not by the product

- Most built-in templates say "check fails": the skills they name are not in the throwaway home.
- Both services say "not checked": no watcher runs in the throwaway fleet.
- A machine's page shows this computer's real core count, memory and uptime. They are figures, not names.
- "Claude –" and "Codex –" in the status bar: the throwaway fleet has no login. The check does not judge them and says so in the report.
