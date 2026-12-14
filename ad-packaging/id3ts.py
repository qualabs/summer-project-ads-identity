"""
id3ts.py

The ad's HAND IDs inside its segments: the SVTA2053 payload (CONTRACTS.md
contract 3, the same base64 as the playlist's X-AD-CREATIVE-SIGNALING) as an
ID3 TXXX frame in each MPEG-TS segment, so the IDs travel in the video as well
as in the playlist.

The frame is a PES of its own on ID3_PID, declared in the PMT as timed ID3
metadata (stream type 0x15, as in Apple's "Timed Metadata for HTTP Live
Streaming") and timed with the segment's first video PTS. hls.js parses it
and hands it to the player as metadata samples. Nothing else in the segment
changes: the video and audio packets are copied as they are.

The first PoC (#47) did this with one bare HAND ID in a single TS packet;
the whole payload takes several, so the PES is split here.

  python ad-packaging/id3ts.py <segment.ts> ...    print the payloads a segment carries

read() finds the ID3 stream from the PMT, whatever its PID: it also reads
segments someone else wrote, such as the ones MediaTailor stitches.
"""

import struct
import sys
from pathlib import Path

PKT = 188
ID3_PID = 0x0102
ID3_STREAM_TYPE = 0x15
VIDEO_STREAM_TYPES = (0x1B, 0x24)  # H.264, HEVC
# The TXXX description: the playlist attribute that carries the same payload
DESCRIPTION = "X-AD-CREATIVE-SIGNALING"
# metadata_descriptor: format 'ID3 ' (Apple, Timed Metadata for HLS)
METADATA_DESCRIPTOR = bytes([0x26, 0x0D, 0xFF, 0xFF]) + b"ID3 " + b"\xFF" + b"ID3 " + bytes([0x00, 0x0F])


def crc32_mpeg(data):
    crc = 0xFFFFFFFF
    for b in data:
        crc ^= b << 24
        for _ in range(8):
            crc = ((crc << 1) ^ 0x04C11DB7) if crc & 0x80000000 else (crc << 1)
            crc &= 0xFFFFFFFF
    return crc


# --- ID3 ---------------------------------------------------------------------

def syncsafe(n):
    return bytes([(n >> 21) & 0x7F, (n >> 14) & 0x7F, (n >> 7) & 0x7F, n & 0x7F])


def unsyncsafe(b):
    return (b[0] << 21) | (b[1] << 14) | (b[2] << 7) | b[3]


def build_id3(description, value):
    """An ID3v2.4 tag with one TXXX frame, UTF-8."""
    body = b"\x03" + description.encode() + b"\x00" + value.encode()
    frame = b"TXXX" + syncsafe(len(body)) + b"\x00\x00" + body
    return b"ID3\x04\x00\x00" + syncsafe(len(frame)) + frame


def _txxx(body):
    enc, rest = body[0], body[1:]
    if enc not in (0, 3):  # UTF-16 isn't written by anyone in this chain
        return None
    desc, _, value = rest.partition(b"\x00")
    codec = "utf-8" if enc == 3 else "latin-1"
    return desc.decode(codec), value.rstrip(b"\x00").decode(codec)


def parse_id3(data):
    """The TXXX frames of the ID3 tags in data, as (description, value)."""
    out, i = [], 0
    while data[i:i + 3] == b"ID3" and len(data) >= i + 10:
        version, size = data[i + 3], unsyncsafe(data[i + 6:i + 10])
        j, end = i + 10, min(i + 10 + size, len(data))
        while j + 10 <= end and data[j:j + 4] != b"\x00\x00\x00\x00":
            fid = data[j:j + 4]
            fsize = unsyncsafe(data[j + 4:j + 8]) if version == 4 else struct.unpack(">I", data[j + 4:j + 8])[0]
            if fid == b"TXXX":
                t = _txxx(data[j + 10:j + 10 + fsize])
                if t:
                    out.append(t)
            j += 10 + fsize
        i = end
    return out


# --- TS ----------------------------------------------------------------------

def pid_of(p):
    return ((p[1] & 0x1F) << 8) | p[2]


def payload_offset(p):
    afc = (p[3] >> 4) & 3
    return 4 + (1 + p[4] if afc in (2, 3) else 0)


def packets(data):
    if len(data) % PKT or any(data[i] != 0x47 for i in range(0, len(data), PKT)):
        raise ValueError("not an MPEG-TS stream of 188-byte packets")
    return [data[i:i + PKT] for i in range(0, len(data), PKT)]


def pts_bytes(pts):
    return bytes([
        0x21 | ((pts >> 29) & 0x0E),
        (pts >> 22) & 0xFF, 0x01 | ((pts >> 14) & 0xFE),
        (pts >> 7) & 0xFF, 0x01 | ((pts << 1) & 0xFE),
    ])


def read_pts(b):
    return ((b[0] >> 1) & 7) << 30 | b[1] << 22 | (b[2] >> 1) << 15 | b[3] << 7 | b[4] >> 1


def _section(p):
    """The PSI section a packet starts: (offset in the packet, section bytes up to and with the CRC)."""
    off = payload_offset(p)
    off += 1 + p[off]  # pointer field
    length = ((p[off + 1] & 0x0F) << 8) | p[off + 2]
    if off + 3 + length > PKT:
        raise ValueError("a PSI section longer than one packet")
    return off, p[off:off + 3 + length]


def _pmt_pid(pkts):
    for p in pkts:
        if pid_of(p) == 0 and p[1] & 0x40:
            _, sec = _section(p)
            # the first program (skipping the network PID of program 0)
            for k in range(8, len(sec) - 4, 4):
                if (sec[k] << 8 | sec[k + 1]) != 0:
                    return ((sec[k + 2] & 0x1F) << 8) | sec[k + 3]
    raise ValueError("no PAT in the segment")


def _streams(sec):
    pil = ((sec[10] & 0x0F) << 8) | sec[11]
    i, out = 12 + pil, []
    while i < len(sec) - 4:
        info = ((sec[i + 3] & 0x0F) << 8) | sec[i + 4]
        out.append((sec[i], ((sec[i + 1] & 0x1F) << 8) | sec[i + 2]))
        i += 5 + info
    return out


def pmt_streams(p):
    """The (stream type, PID) a PMT packet declares, and whether its CRC is right."""
    _, sec = _section(p)
    return _streams(sec), crc32_mpeg(sec[:-4]) == struct.unpack(">I", sec[-4:])[0]


def _with_id3_stream(p):
    """The PMT packet with the ID3 stream added, its length and CRC updated."""
    off, sec = _section(p)
    body = bytearray(sec[:-4])
    body += bytes([ID3_STREAM_TYPE, 0xE0 | ID3_PID >> 8, ID3_PID & 0xFF,
                   0xF0, len(METADATA_DESCRIPTOR)]) + METADATA_DESCRIPTOR
    length = len(body) - 3 + 4
    body[1] = (body[1] & 0xF0) | (length >> 8)
    body[2] = length & 0xFF
    head = bytes(p[:4])
    if (p[3] >> 4) & 2:
        # An adaptation field that is only stuffing (no flags) can go: the
        # 0xFF after the section stuffs the packet instead
        if p[4] and p[5]:
            raise ValueError("the PMT packet has an adaptation field with data")
        head = bytes([p[0], p[1], p[2], 0x10 | (p[3] & 0x0F)])
    new = head + b"\x00" + bytes(body) + struct.pack(">I", crc32_mpeg(body))
    if len(new) > PKT:
        raise ValueError("the PMT has no room for the ID3 stream")
    return new + b"\xFF" * (PKT - len(new))


def _first_pts(pkts, pid):
    for p in pkts:
        if pid_of(p) == pid and p[1] & 0x40:
            o = payload_offset(p)
            if p[o:o + 3] == b"\x00\x00\x01" and p[o + 7] & 0x80:
                return read_pts(p[o + 9:o + 14])
    raise ValueError("no video PTS in the segment")


def _pes_packets(pes):
    """
    A PES split into TS packets on ID3_PID; the last one stuffed. The
    continuity counter starts at 0 in every segment, so the first packet sets
    the discontinuity_indicator: a demuxer reading the segments back to back
    must not drop it as a lost packet.
    """
    out, i, cc = [], 0, 0
    while i < len(pes):
        first = i == 0
        chunk = pes[i:i + PKT - 4 - (2 if first else 0)]
        stuff = PKT - 4 - len(chunk)
        if stuff == 1:
            af = b"\x00"
        elif stuff:
            af = bytes([stuff - 1, 0x80 if first else 0x00]) + b"\xFF" * (stuff - 2)
        else:
            af = b""
        flags = 0x30 if af else 0x10
        pusi = 0x40 if first else 0
        out.append(bytes([0x47, pusi | ID3_PID >> 8, ID3_PID & 0xFF, flags | (cc & 0x0F)]) + af + chunk)
        i += len(chunk)
        cc += 1
    return out


def insert(data, payload):
    """
    The segment with payload as a TXXX frame: the PMT declares the ID3
    stream, and its PES follows the first PMT, timed with the first video PTS.
    """
    pkts = packets(data)
    pmt_pid = _pmt_pid(pkts)
    pmts = [p for p in pkts if pid_of(p) == pmt_pid and p[1] & 0x40]
    if not pmts:
        raise ValueError("no PMT in the segment")
    streams, _ = pmt_streams(pmts[0])
    if any(t == ID3_STREAM_TYPE for t, _ in streams):
        raise ValueError("the segment already has an ID3 stream")
    if any(pid == ID3_PID for _, pid in streams) or any(pid_of(p) == ID3_PID for p in pkts):
        raise ValueError(f"PID {ID3_PID:#06x} is already used in the segment")
    video = next((pid for t, pid in streams if t in VIDEO_STREAM_TYPES), None)
    if video is None:
        raise ValueError("no video stream in the PMT")

    id3 = build_id3(DESCRIPTION, payload)
    header = b"\x84\x80\x05" + pts_bytes(_first_pts(pkts, video))
    pes = b"\x00\x00\x01\xBD" + struct.pack(">H", len(header) + len(id3)) + header + id3

    out, placed = [], False
    for p in pkts:
        if pid_of(p) == pmt_pid and p[1] & 0x40:
            out.append(_with_id3_stream(p))
            if not placed:
                out += _pes_packets(pes)
                placed = True
        else:
            out.append(p)
    return b"".join(out)


def insert_file(path, payload):
    path = Path(path)
    path.write_bytes(insert(path.read_bytes(), payload))


def _id3_pes(data):
    """The ID3 PES of a segment, whatever PID the PMT gives it: [(pts, payload bytes)]."""
    pkts = packets(data)
    pmt_pid = _pmt_pid(pkts)
    pmt = next((p for p in pkts if pid_of(p) == pmt_pid and p[1] & 0x40), None)
    if pmt is None:
        return []
    pids = {pid for t, pid in pmt_streams(pmt)[0] if t == ID3_STREAM_TYPE}
    pes, out = {}, []
    for p in pkts:
        pid = pid_of(p)
        if pid not in pids or not (p[3] & 0x10):
            continue
        if p[1] & 0x40 and pes.get(pid):
            out.append(pes[pid])
        if p[1] & 0x40:
            pes[pid] = bytearray()
        if pid in pes:
            pes[pid] += p[payload_offset(p):]
    out += [b for b in pes.values() if b]
    result = []
    for b in out:
        if b[:3] != b"\x00\x00\x01":
            continue
        pts = read_pts(b[9:14]) if b[7] & 0x80 else None
        length = struct.unpack(">H", b[4:6])[0]
        body = bytes(b[9 + b[8]:6 + length] if length else b[9 + b[8]:])
        result.append((pts, body))
    return result


def read(data):
    """The SVTA2053 payloads a segment carries in TXXX frames named DESCRIPTION."""
    return [v for _, body in _id3_pes(data) for d, v in parse_id3(body) if d == DESCRIPTION]


def id3_pts(data):
    """The PTS of the segment's first ID3 PES, or None."""
    pes = _id3_pes(data)
    return pes[0][0] if pes else None


def main():
    for f in sys.argv[1:]:
        found = read(Path(f).read_bytes())
        print(f"{f}: {len(found)} payload(s)")
        for v in found:
            print(f"  {v}")


if __name__ == "__main__":
    main()
