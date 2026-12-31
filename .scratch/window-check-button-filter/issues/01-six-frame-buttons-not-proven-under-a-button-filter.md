# Six frame buttons are "not proven" when `--button` is given

Status: needs-triage

Task: P31.SS1.SH1.T3

## What is seen

`bun src/cli.ts window check --press all --button "<names>"` ends with six items "not proven and not listed" on the frame's
row, and so it fails, though nothing is wrong with the app or with the buttons that were pressed.

## Why

The check never presses these six. Each has a written reason (`skip` in `src/window-check-buttons.ts`), and the check only
makes sure that it saw the button drawn. It sees it in the pictures of other presses. A run with `--button` leaves those
presses out, so the button is drawn in none of its pictures, and the check says "was not on the page". It holds every such
line against the run, whatever `--button` names.

| Button | What it is | Why it is never pressed | The press that shows it, left out by the filter |
| --- | --- | --- | --- |
| `mp-h-vssh` | "Open editor + terminal" on a machine's page | It starts the person's own editor with their files: no picture of it may be taken | The icon "Machines" (`mp-act-vms`), or a machine in the side list (`mp-tr-m:*`) |
| `mp-chat-start-mate` | "Start the First Mate" in the chat | It starts a real agent on the person's account | The button "First Mate" (`mp-h-first-mate`), or "To: First Mate" (`mp-chat-to-first-mate`) |
| `mp-sw-docs` | "Where do I get this?" in the form for a token | It opens the person's own browser | The presses in that form, on Tokens & Access (`field:github.com` and the others) |
| `mp-tab-new` | "New terminal" | It starts a shell of the person, with their files and prompt | The presses of the terminal over the page (`fv-tp-close`, `keys:FvTermPeek`, `fv-termpeek`) |
| `mp-h-vrm-sure` | "Delete?" on a machine's page | The run needs its machine for the lines after it | The × on a machine's page (`mp-h-vrm`), only in the picture after it |
| `mp-tr-p:demo-*` | A made-up project of the tour, in the side list | It is there only during the tour, whose dark cover takes every press | "Tour" at the top left (`mp-tutorial`), only in the picture after it |

## How this was read

- Two runs that pressed the whole frame saw all six drawn and named none of them "not proven": `39eb1467` (Overview,
  `--press all`) and `be190c26` (the whole check), both of 30 Dec 2026.
- The presses in the last column are from the first run's own record: the pictures that hold the button.
- The run on `318f798f` with `--button "mp-mb-ask-*,mp-c-q*"` named all six.

## What it means

They are no faults of the app and need no line in `dev/window-check-known-faults.json`: a whole check does not name them. A
line there would be called "gone" by every whole check.

A page's own row can have the same. With a filter the Plan named `mp-plan-dgo-*` (it starts a real agent; shown by the
presses under "Delegate") and Activity `list:rows` (the runtime makes these rows, so the check cannot name one; shown by the
presses of the page's filters). Their full runs named neither.

## An idea, not done

With `--button`, hold only the lines that the filter names against the run, and say in one line how many were not looked
for. That is a change to the check itself, for a Task of its own.
