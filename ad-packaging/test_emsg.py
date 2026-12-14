"""
Tests for emsg.py: the SVTA2053 payload as ID3 in emsg boxes of a fragmented
MP4 (the SSAI experiment, ad-packaging/README.md).

  python -m unittest discover ad-packaging

The ffmpeg tests encode two seconds of testsrc; they are skipped without
ffmpeg.
"""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import emsg  # noqa: E402
import id3ts  # noqa: E402
from test_id3ts import PAYLOAD  # noqa: E402


class Box(unittest.TestCase):
    def test_emsg_round_trip(self):
        box = emsg.build_emsg(PAYLOAD, presentation_time=90000, timescale=90000)
        self.assertEqual(box[4:8], b"emsg")
        self.assertEqual(int.from_bytes(box[:4], "big"), len(box))
        found = emsg.read(box)
        self.assertEqual(found, [(90000, PAYLOAD)])

    def test_scheme_is_aom_id3(self):
        self.assertEqual(emsg.SCHEME, "https://aomedia.org/emsg/ID3")
        self.assertIn(emsg.SCHEME.encode() + b"\x00", emsg.build_emsg(PAYLOAD, 0, 1000))

    def test_the_message_is_the_id3_tag(self):
        box = emsg.build_emsg(PAYLOAD, 0, 1000)
        self.assertTrue(box.endswith(id3ts.build_id3(id3ts.DESCRIPTION, PAYLOAD)))

    def test_other_schemes_are_ignored(self):
        box = emsg.build_emsg(PAYLOAD, 0, 1000, scheme="urn:example:other")
        self.assertEqual(emsg.read(box), [])


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs ffmpeg and ffprobe")
class RealMp4(unittest.TestCase):
    """An MP4 encoded the way package_ad.py encodes ad.mp4: a keyframe every second here."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.src = self.tmp / "ad.mp4"
        subprocess.run([
            "ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=2",
            "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-g", "25", "-c:a", "aac",
            "-movflags", "+faststart", str(self.src),
        ], check=True)
        self.out = self.tmp / "ad_emsg.mp4"

    def test_one_emsg_before_every_fragment(self):
        emsg.write(self.src, self.out, PAYLOAD)
        data = self.out.read_bytes()
        names = [name for name, _, _ in emsg.boxes(data)]
        self.assertEqual(names.count("emsg"), names.count("moof"))
        self.assertGreater(names.count("moof"), 1)
        for i, name in enumerate(names):
            if name == "moof":
                self.assertEqual(names[i - 1], "emsg")

    def test_every_emsg_carries_the_payload_at_its_fragment_time(self):
        emsg.write(self.src, self.out, PAYLOAD)
        found = emsg.read(self.out.read_bytes())
        self.assertTrue(all(p == PAYLOAD for _, p in found))
        times = [t for t, _ in found]
        self.assertEqual(times[0], 0)
        self.assertEqual(times, sorted(times))
        self.assertEqual(len(set(times)), len(times))

    def test_each_emsg_time_is_its_fragments_video_decode_time(self):
        emsg.write(self.src, self.out, PAYLOAD)
        data = self.out.read_bytes()
        track, _ = emsg._video_track(data)
        tfdts = [emsg._decode_time(data, o, s, track) for n, o, s in emsg.boxes(data) if n == "moof"]
        self.assertEqual([t for t, _ in emsg.read(data)], tfdts)

    def test_no_index_with_stale_offsets(self):
        # mfra/tfra hold absolute moof offsets, which the inserted emsg shift
        emsg.write(self.src, self.out, PAYLOAD)
        self.assertNotIn("mfra", [n for n, _, _ in emsg.boxes(self.out.read_bytes())])

    def test_the_destination_folder_is_created(self):
        dst = self.tmp / "id3test" / "ad.mp4"
        emsg.write(self.src, dst, PAYLOAD)
        self.assertTrue(dst.is_file())

    def test_the_media_still_plays(self):
        emsg.write(self.src, self.out, PAYLOAD)

        def frames(f):
            return subprocess.run(["ffprobe", "-v", "error", "-count_packets", "-show_entries",
                                   "stream=codec_type,nb_read_packets", "-of", "json", str(f)],
                                  check=True, capture_output=True, text=True).stdout
        self.assertEqual(json.loads(frames(self.out)), json.loads(frames(self.src)))


if __name__ == "__main__":
    unittest.main()
