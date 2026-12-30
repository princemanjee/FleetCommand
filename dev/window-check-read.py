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
import os
import sys

import cv2
import numpy as np
from PIL import Image
from rapidocr_onnxruntime import RapidOCR
from rapidocr_onnxruntime import utils as reader_utils

# Two threads to a reader: several readers run side by side (dev/window-check-read.ts). The package takes no such setting
# in every version (1.2.3 leaves it out without a word, and each reader then took every core), so the limit is put where
# it makes its sessions.
THREADS = 2

# The pieces: this wide and high, one every so many pixels. The lap is wider than most texts are long.
WIDE, HIGH = 1000, 300
STEP_X, STEP_Y = 450, 230
LARGER = 2
# A line that ends this near a cut edge may go on past it: the reader leaves a half letter out, and a piece may end
# in the space between two words. Another piece holds it whole.
EDGE = 24
# A piece whose mean brightness (0 to 255) is below this is a dark one: it is read with its colours turned round.
DARK_BELOW = 110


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


def few_threads():
    options = reader_utils.SessionOptions

    def limited():
        o = options()
        o.intra_op_num_threads = THREADS
        o.inter_op_num_threads = 1
        o.add_session_config_entry("session.intra_op.allow_spinning", "0")
        return o

    reader_utils.SessionOptions = limited
    cv2.setNumThreads(1)


def give_way():
    """Below everything else on the computer: the person using it comes first."""
    try:
        if os.name == "nt":
            import ctypes

            kernel = ctypes.windll.kernel32
            kernel.GetCurrentProcess.restype = ctypes.c_void_p
            kernel.SetPriorityClass(ctypes.c_void_p(kernel.GetCurrentProcess()), 0x4000)
        else:
            os.nice(10)
    except Exception:
        pass


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    give_way()
    few_threads()
    # Every text in the window stands upright: whether a line is upside down is not asked.
    reader = RapidOCR(use_angle_cls=False)
    if len(sys.argv) < 2:
        print("ready")
        return
    files, scale = sys.argv[1:], 1.0
    # A second look: each picture at that many times its size. The boxes and the size given are those of the larger one.
    if len(files) >= 2 and files[0] == "--scale":
        scale, files = float(files[1]), files[2:]
    for file in files:
        try:
            image = Image.open(file).convert("RGB")
            if scale != 1:
                image = image.resize((int(image.width * scale), int(image.height * scale)), Image.LANCZOS)
            width, height = image.size
            lines = []
            for ox, oy, w, h, name in pieces(width, height):
                piece = image.crop((ox, oy, ox + w, oy + h))
                piece = piece.resize((w * LARGER, h * LARGER), Image.LANCZOS)
                # A lower bar for what may be a line of text: a small line beside a large heading was left out.
                pixels = np.array(piece)
                # Light text on a dark ground (the dark mode, the LCARS bars) is misread on Windows: read it turned round.
                if pixels.mean() < DARK_BELOW:
                    pixels = 255 - pixels
                found, _ = reader(pixels[:, :, ::-1], box_thresh=0.3)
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
