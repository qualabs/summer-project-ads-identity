"""
Tests for bridge.py without c2patool or ffprobe: the C2PA read and the
duration are replaced, so these check what the bridge writes from them and
that an untrusted file leaves nothing behind (a missing bridge output means
the ad is not served).

  python -m unittest discover pipeline
"""

import base64
import hashlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bridge  # noqa: E402
import extract_hand  # noqa: E402

IDS = json.loads((bridge.ROOT / "ids.json").read_text(encoding="utf-8"))
CFG = IDS["svta2053"]
AD_ID = IDS["ad_id"]["id"]
HAND = {"type01": "10.23/AAAA-0000-0000-0000-0001",
        "type02": "10.23/AAAA-0000-0000-0000-0002",
        "type04": "10.23/AAAA-0000-0000-0000-0004"}
C2PA = {"hand": HAND, "from": "active manifest", "signer": "Test Signer",
        "untrusted_cert": True, "validation_state": "Invalid"}


class Run(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.video = Path(tmp.name) / "signed_ad.mp4"
        self.video.write_bytes(b"not a real video")
        for patch in (mock.patch.object(bridge.extract_hand, "extract", return_value=C2PA),
                      mock.patch.object(bridge, "duration", return_value=78.083)):
            patch.start()
            self.addCleanup(patch.stop)

    def test_hand_ids_json_carries_the_ids_and_where_they_came_from(self):
        hand_ids, _ = bridge.run(self.video, AD_ID, CFG)
        self.assertEqual(hand_ids["ad_id"], AD_ID)
        self.assertEqual(hand_ids["hand"], HAND)
        source = hand_ids["source"]
        self.assertEqual(source["file"], "signed_ad.mp4")
        self.assertEqual(source["sha256"], hashlib.sha256(b"not a real video").hexdigest())
        self.assertEqual(source["duration"], 78.083)
        self.assertEqual(source["c2pa"], {"validation_state": "Invalid", "signer": "Test Signer",
                                          "untrusted_cert": True, "hand_ids_from": "active manifest"})

    def test_svta2053_json_carries_the_payload_and_its_daterange_attributes(self):
        _, svta = bridge.run(self.video, AD_ID, CFG)
        payload = json.loads(base64.b64decode(svta["base64"]))
        self.assertEqual(payload, svta["payload"])
        self.assertEqual(payload["identifiers"][0], {"scheme": CFG["schemes"]["ad_id"], "value": AD_ID})
        self.assertEqual({i["value"] for i in payload["identifiers"][1:]}, set(HAND.values()))
        self.assertEqual(svta["daterange_attributes"],
                         {"CLASS": CFG["class"], "X-AD-CREATIVE-SIGNALING": svta["base64"], "DURATION": 78.083})
        self.assertEqual(svta["source"]["sha256"], hashlib.sha256(b"not a real video").hexdigest())

    def test_the_programme_s_eidr_goes_in_the_payload(self):
        eidr = IDS["content"]["eidr"]
        hand_ids, svta = bridge.run(self.video, AD_ID, CFG, eidr)
        self.assertEqual(svta["payload"]["identifiers"][-1], {"scheme": CFG["schemes"]["eidr"], "value": eidr})
        self.assertNotIn("eidr", hand_ids)  # hand_ids.json is about the ad only

    def test_without_an_eidr_the_payload_has_none(self):
        _, svta = bridge.run(self.video, AD_ID, CFG)
        self.assertNotIn(CFG["schemes"]["eidr"], [i["scheme"] for i in svta["payload"]["identifiers"]])

    def test_an_untrusted_file_raises_before_anything_is_built(self):
        bridge.extract_hand.extract.side_effect = extract_hand.NotTrusted("invalid manifest")
        with self.assertRaises(extract_hand.NotTrusted):
            bridge.run(self.video, AD_ID, CFG)


class Duration(unittest.TestCase):
    def ffprobe_prints(self, out):
        return mock.patch.object(bridge.subprocess, "run",
                                 return_value=subprocess.CompletedProcess([], 0, stdout=out))

    def test_ffprobe_duration_rounded_to_the_millisecond(self):
        with self.ffprobe_prints("78.083333\n") as run:
            self.assertEqual(bridge.duration("ad.mp4"), 78.083)
        self.assertEqual(run.call_args.args[0][0], "ffprobe")
        self.assertEqual(run.call_args.args[0][-1], "ad.mp4")
        self.assertEqual(run.call_args.kwargs, {"capture_output": True, "text": True})

    def test_no_duration_is_none(self):
        with self.ffprobe_prints(""):
            self.assertIsNone(bridge.duration("ad.mp4"))


class Outputs(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name) / "bridge"

    def test_write_then_clear(self):
        nested = self.out / "deeper"  # its parent does not exist yet
        bridge.write(nested, {"a": 1}, {"b": "ñ"})
        bridge.write(nested, {"a": 1}, {"b": "ñ"})  # the folder exists by now
        self.out = nested
        self.assertEqual(json.loads((self.out / "hand_ids.json").read_text(encoding="utf-8")), {"a": 1})
        self.assertIn('"ñ"', (self.out / "svta2053.json").read_text(encoding="utf-8"))  # not escaped
        bridge.clear(self.out)
        self.assertEqual(list(self.out.iterdir()), [])
        bridge.clear(self.out)  # nothing left to remove: no error

    def main(self, run):
        stdout = io.TextIOWrapper(io.BytesIO(), encoding="utf-8")
        argv = ["bridge.py", "signed_ad.mp4", "--out", str(self.out)]
        try:
            with mock.patch.object(sys, "argv", argv), mock.patch.object(sys, "stdout", stdout), \
                    mock.patch.object(bridge, "run", **run) as self.run_mock:
                bridge.main()
        finally:
            stdout.flush()
            self.printed = stdout.buffer.getvalue().decode("utf-8")

    def test_an_untrusted_file_exits_2_and_removes_the_previous_output(self):
        bridge.write(self.out, {"stale": True}, {"stale": True})
        with self.assertRaises(SystemExit) as e:
            self.main({"side_effect": extract_hand.NotTrusted("invalid manifest")})
        self.assertEqual(e.exception.code, 2)
        self.assertFalse((self.out / "hand_ids.json").exists())
        self.assertFalse((self.out / "svta2053.json").exists())

    def test_a_trusted_file_writes_both_outputs(self):
        self.main({"return_value": ({"ad_id": AD_ID, "hand": HAND,
                                     "source": {"c2pa": {"validation_state": "Valid", "signer": "Test Signer",
                                                         "untrusted_cert": False}}},
                                    {"base64": "QUJD"})})
        self.assertEqual(json.loads((self.out / "hand_ids.json").read_text(encoding="utf-8"))["hand"], HAND)
        self.assertEqual(json.loads((self.out / "svta2053.json").read_text(encoding="utf-8")), {"base64": "QUJD"})
        # run gets ids.json's EIDR
        self.assertEqual(self.run_mock.call_args.args[3], IDS["content"]["eidr"])
        # It says which file goes where
        lines = self.printed.splitlines()
        self.assertIn("hand_ids.json", next(line for line in lines if "ad server" in line))
        self.assertIn("svta2053.json", next(line for line in lines if "DATERANGE" in line))


if __name__ == "__main__":
    unittest.main()
