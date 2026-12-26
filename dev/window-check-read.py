"""`fleetctl window check` (task P30.SS2.SH1.T1): reads the text of each picture named on the command line, on Windows and
Linux. One JSON line for each picture, the same shape as the Mac's reader gives (dev/window-check-read.swift): every line
of text with its box, in pixels from the top left, and how sure the reader is. The reader is RapidOCR
(`pip install rapidocr_onnxruntime`), which holds its models itself: nothing leaves this computer.

The picture is read whole ("whole") and in pieces that lap over each other, each enlarged twice ("half"): read whole only,
small texts are left out. src/window-check-proof.ts (mergeRead) drops a line that touches the cut edge of its piece and
joins the readings into one.

With no picture named it only says that the reader is there.
"""
import json
import sys

import numpy as np
from PIL import Image
from rapidocr_onnxruntime import RapidOCR

# The pieces: this wide and high, one every so many pixels. The lap is wider than most texts are long.
WIDE, HIGH = 760, 300
STEP_X, STEP_Y = 380, 200
LARGER = 2
# A line that ends this near a cut edge may go on past it: the reader leaves a half letter out, and a piece may end
# in the space between two words. Another piece holds it whole.
EDGE = 24


def pieces(width, height):
    yield 0, 0, width, height, "whole"
    y = 0
    while True:
        h = min(HIGH, height - y)
        x = 0
        while True:
            w = min(WIDE, width - x)
            yield x, y, w, h, "half"
            if x + w >= width:
                break
            x += STEP_X
        if y + h >= height:
            break
        y += STEP_Y


def joined(found):
    """The reader now and then gives one line in parts ("this machine", "you are", "here"). Parts that stand at one height
    with no more than a space between them are one line. Parts that lie on each other are left as they are: that is two
    texts on each other, which the check looks for."""
    out = []
    for text, sure, x0, y0, x1, y1 in sorted(found, key=lambda f: f[2]):
        for line in out:
            tall = min(line[5] - line[3], y1 - y0)
            level = min(line[5], y1) - max(line[3], y0) > 0.6 * tall
            if level and -0.3 * tall < x0 - line[4] < 0.6 * tall:
                line[0] += " " + text
                line[1] = min(line[1], sure)
                line[3], line[4], line[5] = min(line[3], y0), max(line[4], x1), max(line[5], y1)
                break
        else:
            out.append([text, sure, x0, y0, x1, y1])
    return out


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    # Two threads to a reader: several readers run side by side (dev/window-check-read.ts).
    reader = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    if len(sys.argv) < 2:
        print("ready")
        return
    for file in sys.argv[1:]:
        try:
            image = Image.open(file).convert("RGB")
            width, height = image.size
            lines = []
            for ox, oy, w, h, name in pieces(width, height):
                piece = image.crop((ox, oy, ox + w, oy + h))
                piece = piece.resize((w * LARGER, h * LARGER), Image.LANCZOS)
                found, _ = reader(np.array(piece)[:, :, ::-1])
                boxes = [
                    (
                        text,
                        float(sure),
                        min(p[0] for p in box) / LARGER,
                        min(p[1] for p in box) / LARGER,
                        max(p[0] for p in box) / LARGER,
                        max(p[1] for p in box) / LARGER,
                    )
                    for box, text, sure in found or []
                ]
                for text, sure, x0, y0, x1, y1 in joined(boxes):
                    if (ox > 0 and x0 < EDGE) or (ox + w < width and w - x1 < EDGE):
                        continue
                    lines.append(
                        {
                            "text": text,
                            "x": int(ox + x0),
                            "y": int(oy + y0),
                            "w": int(x1 - x0),
                            "h": int(y1 - y0),
                            "sure": sure,
                            "pass": name,
                            "tx": ox,
                            "ty": oy,
                            "tw": w,
                            "th": h,
                        }
                    )
            print(json.dumps({"file": file, "width": width, "height": height, "lines": lines}))
        except Exception as e:  # one bad picture costs only its own
            print(json.dumps({"file": file, "error": f"not read: {e}"}))
        sys.stdout.flush()


main()
