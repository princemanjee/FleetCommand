# Where the demo material comes from

The typed session (`run.json`) and the FleetView video (`fleetview.mp4`) are two records of **one real run**, made at
the same time on a scratch Spacedock. Nothing in them is written by hand or staged.

## The run

`scripts/record-demo.ts` makes a scratch Spacedock: a tiny "shop" repo with a cart function that ignores the quantity
of an item, its own fleet home and its own private herdr-core. The owner's fleet, windows and cores are never touched.
It then runs the real `fleetctl` commands in order:

1. `fleetctl bug add` files a bug, and the fix Task is made at once
2. `fleetctl dispatch` sends the fix Task to a real Claude Code agent (Haiku)
3. the agent stops to ask a question (an old cart item with no quantity: count it as 1 or as 0?) and
   `fleetctl answer` answers it
4. `fleetctl berth diff` shows the work, and the check (`bun test`) passes in the agent's berth
5. `fleetctl task accept` and `fleetctl ship merge` accept and merge it, and `fleetctl bug show` shows the bug closed

If the merge is refused, the script stops: a run that did not merge is not published.

## The files

| File | What it is |
| --- | --- |
| `run.json` | Every line the commands printed, each with its time in milliseconds from the first command (`t`) and the matching time in the video (`v`). The page's own copy of the session is built from it by `scripts/demo-static.ts`. |
| `fleetview.mp4` | A muted screen recording of a FleetView window (the Bugs page, then the waiting decision), shot during the same run. Quiet stretches are cut short, so the video runs shorter than the session. |
| `poster.jpg` | One frame of the video, shown before it plays and when scripts are off. |
| `captions.vtt` | One caption for each step of the run. The page also lists them as text. |
| `player.html`, `player.js`, `demo.css` | The test page and the small player. |

## What stays out

- The FleetView window is cropped to the page content. The side list, header and status bar, which name this machine
  and its folders, are never in a frame.
- Every cropped frame is read with `tesseract`. A frame is kept only if it shows the page it was meant to show, and the
  text read from it is scanned for the machine name, the user name, the home folder, keys and money. Any hit stops the
  script.
- `run.json` is scanned the same way. The scratch Spacedock is under a temporary folder, so no home path appears.
- `test/demo-material.test.ts` checks the files again on every `bun run check`.

## Make it again

```
bun scripts/record-demo.ts        # writes run.json, fleetview.mp4, poster.jpg and captions.vtt here
bun scripts/demo-static.ts        # puts the same session and captions into player.html for the no-script view
```

It needs `bun`, `ffmpeg`, `tesseract`, the Claude Code CLI, and the FleetView app (`herdr-app`) installed. A run takes
about two minutes. The recording settings (frame
size, crops, how long a still stretch may last) are at the top of the script.
