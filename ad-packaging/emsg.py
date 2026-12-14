"""
emsg.py

The SSAI experiment of the IDs inside the segments (#166). MediaTailor takes
the ad's MP4 from the VAST, not its HLS segments, and ffmpeg can't put timed
ID3 into an MP4. The standard place for it is an emsg box in a fragmented
MP4 (AOM, "Carriage of ID3 Timed Metadata in CMAF": scheme
https://aomedia.org/emsg/ID3, the message is the ID3 tag). This writes one
before every fragment, with the same TXXX frame as id3ts.py, so we can see
whether MediaTailor keeps it when it transcodes the ad.

  python ad-packaging/emsg.py <ad.mp4> <out.mp4> <base64 payload>   write it
  python ad-packaging/emsg.py <file.mp4>                            print the payloads it carries

The MP4 is remuxed with ffmpeg (-c copy), never re-encoded: one fragment per
keyframe, which package_ad.py places every 4 s.
"""

import struct
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import id3ts  # noqa: E402

SCHEME = "https://aomedia.org/emsg/ID3"
UNKNOWN_DURATION = 0xFFFFFFFF


def boxes(data, start=0, end=None):
    """The boxes between start and end: [(type, offset, size)]."""
    end = len(data) if end is None else end
    out, i = [], start
    while i + 8 <= end:
        size, name = struct.unpack(">I4s", data[i:i + 8])
        if size == 1:
            size = struct.unpack(">Q", data[i + 8:i + 16])[0]
        elif size == 0:
            size = end - i
        if size < 8:
            raise ValueError(f"a box of size {size} at {i}")
        out.append((name.decode("latin-1"), i, size))
        i += size
    return out


def _header(data, offset):
    """Where a box's content starts (after its size, type and any largesize)."""
    return offset + (16 if struct.unpack(">I", data[offset:offset + 4])[0] == 1 else 8)


def _child(data, offset, size, name):
    return next(((o, s) for n, o, s in boxes(data, _header(data, offset), offset + size) if n == name), None)


def build_emsg(payload, presentation_time, timescale, scheme=SCHEME, event_id=0):
    """A version 1 emsg whose message is the ID3 tag id3ts.py writes in the TS segments."""
    body = (struct.pack(">B3xIQII", 1, timescale, presentation_time, UNKNOWN_DURATION, event_id)
            + scheme.encode() + b"\x00" + b"\x00"  # scheme, then an empty value
            + id3ts.build_id3(id3ts.DESCRIPTION, payload))
    return struct.pack(">I4s", 8 + len(body), b"emsg") + body


def _parse_emsg(box):
    """(scheme, presentation time, message) of an emsg box, version 0 or 1."""
    version, i = box[8], 12
    if version == 1:
        _, time, _, _ = struct.unpack(">IQII", box[i:i + 20])
        i += 20
    else:
        time = None
    scheme_end = box.index(b"\x00", i)
    scheme = box[i:scheme_end].decode()
    value_end = box.index(b"\x00", scheme_end + 1)
    if version == 0:
        _, time, _, _ = struct.unpack(">IIII", box[value_end + 1:value_end + 17])
        value_end += 16
    return scheme, time, box[value_end + 1:]


def read(data):
    """The payloads in top-level emsg boxes of our scheme: [(presentation time, payload)]."""
    out = []
    for name, offset, size in boxes(data):
        if name != "emsg":
            continue
        scheme, time, message = _parse_emsg(data[offset:offset + size])
        if scheme == SCHEME:
            out += [(time, v) for d, v in id3ts.parse_id3(message) if d == id3ts.DESCRIPTION]
    return out


def _video_track(data):
    """(track ID, timescale) of the video track in the moov."""
    moov = next(((o, s) for n, o, s in boxes(data) if n == "moov"), None)
    if not moov:
        raise ValueError("no moov")
    for name, o, s in boxes(data, _header(data, moov[0]), moov[0] + moov[1]):
        if name != "trak":
            continue
        tkhd = _child(data, o, s, "tkhd")
        mdia = _child(data, o, s, "mdia")
        hdlr = mdia and _child(data, *mdia, "hdlr")
        mdhd = mdia and _child(data, *mdia, "mdhd")
        if not (tkhd and hdlr and mdhd):
            continue
        h = _header(data, hdlr[0])
        if data[h + 8:h + 12] != b"vide":
            continue
        t, m = _header(data, tkhd[0]), _header(data, mdhd[0])
        track = struct.unpack(">I", data[t + (20 if data[t] == 1 else 12):][:4])[0]
        timescale = struct.unpack(">I", data[m + (20 if data[m] == 1 else 12):][:4])[0]
        return track, timescale
    raise ValueError("no video track")


def _decode_time(data, offset, size, track):
    """The baseMediaDecodeTime of the track's traf in one moof."""
    for name, o, s in boxes(data, _header(data, offset), offset + size):
        if name != "traf":
            continue
        tfhd, tfdt = _child(data, o, s, "tfhd"), _child(data, o, s, "tfdt")
        if not (tfhd and tfdt):
            continue
        if struct.unpack(">I", data[_header(data, tfhd[0]) + 4:][:4])[0] != track:
            continue
        d = _header(data, tfdt[0])
        return struct.unpack(">Q" if data[d] == 1 else ">I", data[d + 4:d + (12 if data[d] == 1 else 8)])[0]
    raise ValueError("a fragment without the video track")


def with_emsg(data, payload):
    """A fragmented MP4 with an emsg before every moof, at that fragment's video time."""
    track, timescale = _video_track(data)
    out, n = bytearray(), 0
    for name, offset, size in boxes(data):
        if name == "moof":
            out += build_emsg(payload, _decode_time(data, offset, size, track), timescale, event_id=n)
            n += 1
        out += data[offset:offset + size]
    if not n:
        raise ValueError("not a fragmented MP4")
    return bytes(out)


def write(src, dst, payload):
    """src remuxed to a fragmented MP4 (one fragment per keyframe), with the payload in emsg boxes."""
    with tempfile.TemporaryDirectory() as tmp:
        frag = Path(tmp) / "frag.mp4"
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-map", "0", "-c", "copy",
                        # +skip_trailer: no mfra index, whose absolute moof
                        # offsets the inserted emsg boxes would make wrong
                        "-movflags", "frag_keyframe+empty_moov+default_base_moof+skip_trailer", str(frag)],
                       check=True)
        Path(dst).parent.mkdir(parents=True, exist_ok=True)
        Path(dst).write_bytes(with_emsg(frag.read_bytes(), payload))


def main():
    if len(sys.argv) == 4:
        write(sys.argv[1], sys.argv[2], sys.argv[3])
        print(f"→ {sys.argv[2]}  ({len(read(Path(sys.argv[2]).read_bytes()))} emsg)")
        return
    for f in sys.argv[1:]:
        found = read(Path(f).read_bytes())
        print(f"{f}: {len(found)} payload(s)")
        for t, v in found:
            print(f"  {t}: {v}")


if __name__ == "__main__":
    main()
