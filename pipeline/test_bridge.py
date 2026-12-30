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
import tools  # noqa: E402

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
        self.store = {"active_manifest": "m"}
        for patch in (mock.patch.object(bridge.extract_hand, "read_store", return_value=self.store),
                      mock.patch.object(bridge.extract_hand, "extract_from", return_value=C2PA),
                      mock.patch.object(bridge, "duration", return_value=78.083)):
            patch.start()
            self.addCleanup(patch.stop)

    def test_hand_ids_json_carries_the_ids_and_where_they_came_from(self):
        hand_ids, _, _ = bridge.run(self.video, AD_ID, CFG)
        self.assertEqual(hand_ids["ad_id"], AD_ID)
        self.assertEqual(hand_ids["hand"], HAND)
        source = hand_ids["source"]
        self.assertEqual(source["file"], "signed_ad.mp4")
        self.assertEqual(source["sha256"], hashlib.sha256(b"not a real video").hexdigest())
        self.assertEqual(source["duration"], 78.083)
        self.assertEqual(source["c2pa"], {"validation_state": "Invalid", "signer": "Test Signer",
                                          "untrusted_cert": True, "hand_ids_from": "active manifest"})

    def test_svta2053_json_carries_the_payload_and_its_daterange_attributes(self):
        _, svta, _ = bridge.run(self.video, AD_ID, CFG)
        payload = json.loads(base64.b64decode(svta["base64"]))
        self.assertEqual(payload, svta["payload"])
        self.assertEqual(payload["identifiers"][0], {"scheme": CFG["schemes"]["ad_id"], "value": AD_ID})
        self.assertEqual({i["value"] for i in payload["identifiers"][1:]}, set(HAND.values()))
        self.assertEqual(svta["daterange_attributes"],
                         {"CLASS": CFG["class"], "X-AD-CREATIVE-SIGNALING": svta["base64"], "DURATION": 78.083})
        self.assertEqual(svta["source"]["sha256"], hashlib.sha256(b"not a real video").hexdigest())

    def test_the_payload_carries_no_eidr(self):
        # The programme's EIDR is where the ad is placed, not the ad: whoever
        # places it writes it (the ad server, the SGAI content playlist)
        hand_ids, svta, _ = bridge.run(self.video, AD_ID, CFG)
        self.assertNotIn(CFG["schemes"]["eidr"], [i["scheme"] for i in svta["payload"]["identifiers"]])
        self.assertNotIn("eidr", hand_ids)

    def test_reads_the_store_once_and_returns_it(self):
        # package_ad.py reads the soft binding from it, with no second c2patool run
        *_, store = bridge.run(self.video, AD_ID, CFG)
        self.assertIs(store, self.store)
        bridge.extract_hand.read_store.assert_called_once_with(self.video)
        bridge.extract_hand.extract_from.assert_called_once_with(self.store)

    def test_an_untrusted_file_raises_before_anything_is_built(self):
        bridge.extract_hand.extract_from.side_effect = extract_hand.NotTrusted("invalid manifest")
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

    def test_no_ffprobe_is_a_failure(self):
        with mock.patch.object(bridge.subprocess, "run", side_effect=FileNotFoundError("ffprobe")), \
                self.assertRaises(tools.Failed) as e:
            bridge.duration("ad.mp4")
        self.assertEqual(str(e.exception), "ffprobe is not on the PATH")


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

    def test_a_signer_outside_our_root_ca_exits_2_and_removes_the_previous_output(self):
        from test_extract_hand import T01, T02, c2patool_prints, identity, store
        bridge.write(self.out, {"stale": True}, {"stale": True})
        other_ca = store([identity(humanIdentity=T01, licensedHumanLikeness=T02)],
                         failures=["signingCredential.untrusted"])
        with c2patool_prints(other_ca), self.assertRaises(SystemExit) as e:
            self.main({"wraps": bridge.run})
        self.assertEqual(e.exception.code, 2)
        self.assertEqual(list(self.out.iterdir()), [])
        self.assertIn("root CA", self.printed)

    def test_a_missing_tool_or_a_bad_payload_exits_1_and_removes_the_previous_output(self):
        for error in (tools.Failed("c2patool is not on the PATH"),
                      ValueError("SVTA2053 payload does not round-trip")):
            with self.subTest(error=str(error)):
                bridge.write(self.out, {"stale": True}, {"stale": True})
                with self.assertRaises(SystemExit) as e:
                    self.main({"side_effect": error})
                self.assertEqual(e.exception.code, 1)
                self.assertEqual(list(self.out.iterdir()), [])
                self.assertIn(str(error), self.printed)

    def test_any_other_failure_removes_the_previous_output_too(self):
        bridge.write(self.out, {"stale": True}, {"stale": True})
        with self.assertRaisesRegex(RuntimeError, "unexpected"):
            self.main({"side_effect": RuntimeError("unexpected")})
        self.assertEqual(list(self.out.iterdir()), [])

    def test_a_trusted_file_writes_both_outputs(self):
        self.main({"return_value": ({"ad_id": AD_ID, "hand": HAND,
                                     "source": {"c2pa": {"validation_state": "Valid", "signer": "Test Signer",
                                                         "untrusted_cert": False}}},
                                    {"base64": "QUJD"}, {})})
        self.assertEqual(json.loads((self.out / "hand_ids.json").read_text(encoding="utf-8"))["hand"], HAND)
        self.assertEqual(json.loads((self.out / "svta2053.json").read_text(encoding="utf-8")), {"base64": "QUJD"})
        # run gets no EIDR: the ad's outputs don't carry the programme's
        self.assertEqual(len(self.run_mock.call_args.args), 3)
        # It says which file goes where
        lines = self.printed.splitlines()
        self.assertIn("hand_ids.json", next(line for line in lines if "ad server" in line))
        self.assertIn("svta2053.json", next(line for line in lines if "DATERANGE" in line))


# The programme's mezzanine (--content)
EIDR = "10.5240/AAAA-AAAA-AAAA-AAAA-AAAA-C"  # placeholder, not the programme's
CAST = [{"type01": "10.23/AAAA-0000-0000-0000-0001"}, {"type01": "10.23/AAAA-0000-0000-0000-0011"}]
CONTENT_C2PA = {"eidr": EIDR, "cast": CAST, "from": "active manifest", "signer": "Test Signer",
                "untrusted_cert": True, "validation_state": "Valid"}


class RunContent(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.video = Path(tmp.name) / "signed_programme.mov"
        self.video.write_bytes(b"not a real programme")
        for patch in (mock.patch.object(bridge.extract_hand, "extract_content", return_value=CONTENT_C2PA),
                      mock.patch.object(bridge.extract_hand, "extract", side_effect=AssertionError("an ad's read")),
                      mock.patch.object(bridge, "duration", return_value=734.167)):
            patch.start()
            self.addCleanup(patch.stop)

    def test_content_ids_carry_the_eidr_the_cast_and_where_they_came_from(self):
        c = bridge.run_content(self.video)
        self.assertEqual(c["eidr"], EIDR)
        self.assertEqual(c["cast"], CAST)
        self.assertEqual(c["resolver"], "https://doi.org/")
        self.assertEqual(c["source"]["file"], "signed_programme.mov")
        self.assertEqual(c["source"]["sha256"], hashlib.sha256(b"not a real programme").hexdigest())
        self.assertEqual(c["source"]["duration"], 734.167)
        self.assertEqual(c["source"]["c2pa"], {"validation_state": "Valid", "signer": "Test Signer",
                                               "untrusted_cert": True, "ids_from": "active manifest"})

    def test_no_ad_id_and_no_svta2053(self):
        # The programme is not an ad: nothing for the ad server's VAST or the ad's playlist
        self.assertEqual(set(bridge.run_content(self.video)), {"eidr", "cast", "resolver", "source"})

    def test_an_untrusted_programme_raises(self):
        bridge.extract_hand.extract_content.side_effect = extract_hand.NotTrusted("invalid manifest")
        with self.assertRaises(extract_hand.NotTrusted):
            bridge.run_content(self.video)


class ContentOutput(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name) / "bridge" / "content"

    def main(self, run, *extra):
        stdout = io.TextIOWrapper(io.BytesIO(), encoding="utf-8")
        argv = ["bridge.py", "--content", "signed_programme.mov", *extra]
        try:
            with mock.patch.object(sys, "argv", argv), mock.patch.object(sys, "stdout", stdout), \
                    mock.patch.object(bridge, "run_content", **run) as self.run_mock, \
                    mock.patch.object(bridge, "run", side_effect=AssertionError("an ad's run")):
                bridge.main()
        finally:
            stdout.flush()
            self.printed = stdout.buffer.getvalue().decode("utf-8")

    def content_ids(self):
        return {"eidr": EIDR, "cast": CAST,
                "source": {"c2pa": {"validation_state": "Valid", "signer": "Test Signer", "untrusted_cert": False}}}

    def test_a_trusted_programme_writes_content_ids_json(self):
        self.main({"return_value": self.content_ids()}, "--out", str(self.out))
        self.assertEqual(self.run_mock.call_args.args, ("signed_programme.mov",))
        written = json.loads((self.out / "content_ids.json").read_text(encoding="utf-8"))
        self.assertEqual((written["eidr"], written["cast"]), (EIDR, CAST))
        self.assertIn(EIDR, self.printed)
        self.assertIn("content_ids.json", next(line for line in self.printed.splitlines() if "places the ad" in line))

    def test_the_default_output_is_out_bridge_content(self):
        with mock.patch.object(bridge, "write_content") as write:
            self.main({"return_value": self.content_ids()})
        self.assertEqual(write.call_args.args[0], bridge.ROOT / "out" / "bridge" / "content")

    def test_an_untrusted_programme_exits_2_and_removes_only_the_previous_content_ids(self):
        # Same folder as an ad's outputs: those are not the content's to remove
        bridge.write(self.out, {"ad": True}, {"ad": True})
        bridge.write_content(self.out, {"stale": True})
        with self.assertRaises(SystemExit) as e:
            self.main({"side_effect": extract_hand.NotTrusted("invalid manifest")}, "--out", str(self.out))
        self.assertEqual(e.exception.code, 2)
        self.assertFalse((self.out / "content_ids.json").exists())
        self.assertTrue((self.out / "hand_ids.json").exists())
        self.assertTrue((self.out / "svta2053.json").exists())

    def test_a_missing_tool_exits_1_and_removes_the_previous_content_ids(self):
        bridge.write_content(self.out, {"stale": True})
        with self.assertRaises(SystemExit) as e:
            self.main({"side_effect": tools.Failed("c2patool is not on the PATH")}, "--out", str(self.out))
        self.assertEqual(e.exception.code, 1)
        self.assertEqual(list(self.out.iterdir()), [])
        self.assertIn("c2patool is not on the PATH", self.printed)

    def test_any_other_failure_removes_the_previous_content_ids_too(self):
        bridge.write_content(self.out, {"stale": True})
        with self.assertRaisesRegex(RuntimeError, "unexpected"):
            self.main({"side_effect": RuntimeError("unexpected")}, "--out", str(self.out))
        self.assertEqual(list(self.out.iterdir()), [])

    def test_a_programme_signed_outside_our_root_ca_exits_2_and_removes_the_previous_one(self):
        # Someone else's EIDR and cast would choose the ads
        from test_extract_hand import T01, c2patool_prints, cast, programme, store
        bridge.write_content(self.out, {"stale": True})
        other_ca = store([programme(), cast(T01)], failures=["signingCredential.untrusted"])
        with c2patool_prints(other_ca), self.assertRaises(SystemExit) as e:
            self.main({"wraps": bridge.run_content}, "--out", str(self.out))
        self.assertEqual(e.exception.code, 2)
        self.assertEqual(list(self.out.iterdir()), [])
        self.assertIn("root CA", self.printed)

    def test_write_content_then_clear(self):
        bridge.write_content(self.out, {"cast": ["ñ"]})  # the folder doesn't exist yet
        self.assertIn('"ñ"', (self.out / "content_ids.json").read_text(encoding="utf-8"))  # not escaped
        bridge.clear_content(self.out)
        self.assertEqual(list(self.out.iterdir()), [])
        bridge.clear_content(self.out)  # nothing left to remove: no error

    def test_a_refused_programme_leaves_its_folder(self):
        # Also on a first run: the empty folder tells infra/upload.sh that the
        # bridge refused the programme, so it removes the deployed content_ids.json
        with self.assertRaises(SystemExit):
            self.main({"side_effect": extract_hand.NotTrusted("invalid manifest")}, "--out", str(self.out))
        self.assertTrue(self.out.is_dir())
        self.assertEqual(list(self.out.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
