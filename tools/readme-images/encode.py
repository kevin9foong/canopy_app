"""Joins frames into an animated WebP, or saves one frame as a still one.

    python3 encode.py FRAMES.json OUT.webp WIDTH QUALITY

FRAMES.json holds one item for each frame: a picture, its time on screen in
milliseconds, and whether to draw it whole. The encoder skips a small change
of colour, so a slow fade leaves marks. A frame that is drawn whole has none.
"""

import io
import json
import struct
import sys

from PIL import Image


def chunks(data):
    at = 12
    while at < len(data):
        size = struct.unpack("<I", data[at + 4 : at + 8])[0]
        yield data[at : at + 4], data[at : at + 8 + size + size % 2]
        at += 8 + size + size % 2


def small(number):
    return struct.pack("<I", number)[:3]


def chunk(name, data):
    return name + struct.pack("<I", len(data)) + data + b"\0" * (len(data) % 2)


def still(picture, quality):
    out = io.BytesIO()
    picture.save(out, "WEBP", quality=quality, method=6)
    return out.getvalue()


def encode(frames, quality):
    """The frames as chunks of an animation. The first one is drawn whole."""
    picture, duration = frames[0]
    if len(frames) == 1:
        # Pillow does not save one frame as an animation.
        parts = chunks(still(picture, quality))
        image = b"".join(data for name, data in parts if name != b"VP8X")
        place = small(0) * 2 + small(picture.width - 1) + small(picture.height - 1)
        # 2: put the frame in place of what is there, with no blending.
        return chunk(b"ANMF", place + small(duration) + b"\2" + image)
    out = io.BytesIO()
    picture.save(
        out,
        "WEBP",
        save_all=True,
        append_images=[picture for picture, _ in frames[1:]],
        duration=[duration for _, duration in frames],
        quality=quality,
        method=4,
        # Without these, the encoder adds whole frames where it likes.
        kmin=998,
        kmax=999,
    )
    moves = [data for name, data in chunks(out.getvalue()) if name == b"ANMF"]
    # Frames that look the same come out as one picture, not as an animation.
    return b"".join(moves) or encode([(picture, sum(t for _, t in frames))], quality)


source, target, width, quality = sys.argv[1:]
width, quality = int(width), int(quality)
parts = []
for path, duration, whole in json.load(open(source)):
    picture = Image.open(path)
    height = round(picture.height * width / picture.width)
    if picture.width != width:
        picture = picture.resize((width, height), Image.LANCZOS)
    if whole or not parts:
        parts.append([])
    elif picture.tobytes() == parts[-1][-1][0].tobytes():
        duration += parts[-1].pop()[1]
    parts[-1].append((picture, round(duration)))

if len(parts) == 1 and len(parts[0]) == 1:
    data = still(picture, quality)
else:
    # 0x12: the file has an animation, and some of it can be transparent.
    size = small(width - 1) + small(height - 1)
    body = chunk(b"VP8X", b"\x12\0\0\0" + size)
    body += chunk(b"ANIM", bytes(6))
    body += b"".join(encode(part, quality) for part in parts)
    data = chunk(b"RIFF", b"WEBP" + body)
with open(target, "wb") as out:
    out.write(data)
