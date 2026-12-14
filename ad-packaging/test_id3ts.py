"""
Tests for id3ts.py: the SVTA2053 payload as an ID3 frame inside an MPEG-TS
segment.

  python -m unittest discover ad-packaging

The ffmpeg tests encode a second of testsrc; they are skipped without ffmpeg.
"""

import base64
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import id3ts  # noqa: E402

# A payload as long as the real one (an Ad-ID, three HAND IDs, an EIDR), with
# placeholder IDs: it doesn't fit in one TS packet.
PAYLOAD = base64.b64encode(json.dumps({"version": 1, "identifiers": [
    {"scheme": "urn:smpte:ul:060E2B34.01040101.01200900.00000000", "value": "QLAB0000001H"},
    {"scheme": "urn:hand-id:type01", "value": "10.23/AAAA-AAAA-AAAA-AAAA-0001"},
    {"scheme": "urn:hand-id:type02", "value": "10.23/AAAA-AAAA-AAAA-AAAA-0002"},
    {"scheme": "urn:hand-id:type04", "value": "10.23/AAAA-AAAA-AAAA-AAAA-0004"},
    {"scheme": "urn:eidr", "value": "10.5240/AAAA-AAAA-AAAA-AAAA-AAAA-A"},
]}).encode()).decode()

VIDEO_PID = 0x100
PMT_PID = 0x1000


def packet(pid, payload, pusi=False, cc=0):
    """One TS packet, stuffed to 188 bytes with an adaptation field."""
    stuff = id3ts.PKT - 4 - len(payload)
    if stuff:
        af = bytes([stuff - 1]) + ((b"\x00" + b"\xFF" * (stuff - 2)) if stuff > 1 else b"")
        flags = 0x30
    else:
        af, flags = b"", 0x10
    return bytes([0x47, (0x40 if pusi else 0) | pid >> 8, pid & 0xFF, flags | cc]) + af + payload


def section(table_id, body):
    """A PSI section with its length and CRC, after a pointer field."""
    sec = bytes([table_id, 0xB0 | (len(body) + 4) >> 8, (len(body) + 4) & 0xFF]) + body
    return b"\x00" + sec + id3ts.crc32_mpeg(sec).to_bytes(4, "big")


def tiny_ts(pts=900000, extra=b""):
    """PAT, PMT with one H.264 stream (and extra stream entries), and one video packet starting a PES at pts."""
    pat = section(0x00, b"\x00\x01\xC1\x00\x00" + b"\x00\x01" + bytes([0xE0 | PMT_PID >> 8, PMT_PID & 0xFF]))
    pmt = section(0x02, b"\x00\x01\xC1\x00\x00" + bytes([0xE0 | VIDEO_PID >> 8, VIDEO_PID & 0xFF, 0xF0, 0x00])
                  + bytes([0x1B, 0xE0 | VIDEO_PID >> 8, VIDEO_PID & 0xFF, 0xF0, 0x00]) + extra)
    pes = b"\x00\x00\x01\xE0\x00\x00\x84\x80\x05" + id3ts.pts_bytes(pts) + b"\x00\x00\x00\x01\x09\xF0"
    return packet(0, pat, pusi=True) + packet(PMT_PID, pmt, pusi=True) + packet(VIDEO_PID, pes, pusi=True)


class Id3Frame(unittest.TestCase):
    def test_txxx_round_trip(self):
        frame = id3ts.build_id3(id3ts.DESCRIPTION, PAYLOAD)
        self.assertEqual(id3ts.parse_id3(frame), [(id3ts.DESCRIPTION, PAYLOAD)])

    def test_description_is_the_daterange_attribute(self):
        self.assertEqual(id3ts.DESCRIPTION, "X-AD-CREATIVE-SIGNALING")

    def test_not_id3(self):
        self.assertEqual(id3ts.parse_id3(b"XYZ\x04\x00\x00\x00\x00\x00\x00"), [])


class InsertIntoSegment(unittest.TestCase):
    def test_payload_reads_back(self):
        out = id3ts.insert(tiny_ts(), PAYLOAD)
        self.assertEqual(id3ts.read(out), [PAYLOAD])

    def test_spans_several_packets_with_continuity(self):
        out = id3ts.insert(tiny_ts(), PAYLOAD)
        pkts = [out[i:i + id3ts.PKT] for i in range(0, len(out), id3ts.PKT)]
        ours = [p for p in pkts if id3ts.pid_of(p) == id3ts.ID3_PID]
        self.assertGreater(len(ours), 1)
        self.assertTrue(ours[0][1] & 0x40)
        self.assertFalse(any(p[1] & 0x40 for p in ours[1:]))
        self.assertEqual([p[3] & 0x0F for p in ours], list(range(len(ours))))
        self.assertTrue(all(len(p) == id3ts.PKT for p in pkts))

    def test_timed_with_the_first_video_pts(self):
        out = id3ts.insert(tiny_ts(pts=123456), PAYLOAD)
        self.assertEqual(id3ts.id3_pts(out), 123456)

    def test_pmt_declares_the_id3_stream_with_a_valid_crc(self):
        out = id3ts.insert(tiny_ts(), PAYLOAD)
        pmt = next(out[i:i + id3ts.PKT] for i in range(0, len(out), id3ts.PKT)
                   if id3ts.pid_of(out[i:i + id3ts.PKT]) == PMT_PID)
        streams, crc_ok = id3ts.pmt_streams(pmt)
        self.assertIn((0x15, id3ts.ID3_PID), streams)
        self.assertIn((0x1B, VIDEO_PID), streams)
        self.assertTrue(crc_ok)

    def test_first_packet_marks_a_discontinuity(self):
        # Its continuity counter starts again in every segment: a strict
        # demuxer reading them back to back must not drop that packet
        out = id3ts.insert(tiny_ts(), PAYLOAD)
        pkts = [out[i:i + id3ts.PKT] for i in range(0, len(out), id3ts.PKT)]
        ours = [p for p in pkts if id3ts.pid_of(p) == id3ts.ID3_PID]
        self.assertTrue(ours[0][3] & 0x20)        # adaptation field present
        self.assertTrue(ours[0][5] & 0x80)        # discontinuity_indicator
        self.assertFalse(any(p[3] & 0x20 and p[5] & 0x80 for p in ours[1:]))

    def test_a_pid_already_in_use_is_refused(self):
        # ffmpeg numbers streams 0x100, 0x101, 0x102...: a third one (a
        # second AAC here) takes the PID the ID3 stream would use
        third = bytes([0x0F, 0xE0 | id3ts.ID3_PID >> 8, id3ts.ID3_PID & 0xFF, 0xF0, 0x00])
        with self.assertRaises(ValueError):
            id3ts.insert(tiny_ts(extra=third), PAYLOAD)

    def test_twice_is_refused(self):
        with self.assertRaises(ValueError):
            id3ts.insert(id3ts.insert(tiny_ts(), PAYLOAD), PAYLOAD)

    def test_not_ts_is_refused(self):
        with self.assertRaises(ValueError):
            id3ts.insert(b"\x00" * id3ts.PKT, PAYLOAD)


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs ffmpeg and ffprobe")
class RealSegment(unittest.TestCase):
    """A segment cut by ffmpeg the way package_ad.py cuts the ad's."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        subprocess.run([
            "ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=1",
            "-c:v", "libx264", "-f", "hls", "-hls_time", "4", "-hls_playlist_type", "vod",
            "-hls_segment_filename", str(self.tmp / "seg_%03d.ts"), str(self.tmp / "index.m3u8"),
        ], check=True)
        self.seg = self.tmp / "seg_000.ts"

    def test_ffprobe_sees_a_timed_id3_stream(self):
        id3ts.insert_file(self.seg, PAYLOAD)
        probe = json.loads(subprocess.run(
            ["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(self.seg)],
            check=True, capture_output=True, text=True).stdout)
        self.assertIn("timed_id3", [s.get("codec_name") for s in probe["streams"]])

    def test_video_is_untouched(self):
        def frames():
            return subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-count_packets",
                                   "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", str(self.seg)],
                                  check=True, capture_output=True, text=True).stdout.strip()
        before = frames()
        id3ts.insert_file(self.seg, PAYLOAD)
        self.assertEqual(frames(), before)
        self.assertEqual(id3ts.read(self.seg.read_bytes()), [PAYLOAD])


if __name__ == "__main__":
    unittest.main()
