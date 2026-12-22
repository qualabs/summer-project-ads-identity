"""
Tests for svta2053.py: the SVTA2053 payload the bridge writes (CONTRACTS.md
contract 3). Pure functions, nothing to install.

  python -m unittest discover pipeline
"""

import base64
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import svta2053  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
IDS = json.loads((ROOT / "ids.json").read_text(encoding="utf-8"))
SCHEMES = IDS["svta2053"]["schemes"]
AD_ID = IDS["ad_id"]["id"]
# Placeholders only: real HAND IDs come from the C2PA manifest, never from here
HAND = {
    "type04": "10.23/AAAA-0000-0000-0000-0004",
    "type01": "10.23/AAAA-0000-0000-0000-0001",
    "type02": "10.23/AAAA-0000-0000-0000-0002",
}


def b64(obj):
    return base64.b64encode(json.dumps(obj).encode()).decode()


class PayloadFor(unittest.TestCase):
    def test_version_1_with_the_ad_id_first_and_the_types_in_order(self):
        p = svta2053.payload_for(AD_ID, HAND, SCHEMES)
        self.assertEqual(p["version"], 1)
        self.assertEqual(p["identifiers"], [
            {"scheme": SCHEMES["ad_id"], "value": AD_ID},
            {"scheme": SCHEMES["type01"], "value": HAND["type01"]},
            {"scheme": SCHEMES["type02"], "value": HAND["type02"]},
            {"scheme": SCHEMES["type04"], "value": HAND["type04"]},
        ])

    def test_no_ad_id_leaves_it_out(self):
        p = svta2053.payload_for(None, {"type02": HAND["type02"]}, SCHEMES)
        self.assertEqual(p["identifiers"], [{"scheme": SCHEMES["type02"], "value": HAND["type02"]}])

    def test_a_type_with_no_scheme_in_ids_json_is_refused(self):
        with self.assertRaisesRegex(ValueError, "type03"):
            svta2053.payload_for(AD_ID, {"type03": "10.23/AAAA-0000-0000-0000-0003"}, SCHEMES)


class Decode(unittest.TestCase):
    def test_a_version_1_payload_is_read(self):
        p = {"version": 1, "identifiers": [{"scheme": SCHEMES["type02"], "value": HAND["type02"]}]}
        self.assertEqual(svta2053.decode(b64(p)), p)

    def test_another_version_is_refused(self):
        for version in (0, 2, None):
            with self.subTest(version=version), self.assertRaisesRegex(ValueError, "unsupported version"):
                svta2053.decode(b64({"version": version, "identifiers": []}))

    def test_an_identifier_without_scheme_or_value_is_refused(self):
        for ident in ({"value": HAND["type02"]}, {"scheme": SCHEMES["type02"]},
                      {"scheme": "", "value": HAND["type02"]}):
            with self.subTest(ident=ident), self.assertRaisesRegex(ValueError, "without scheme/value"):
                svta2053.decode(b64({"version": 1, "identifiers": [ident]}))


class EncodeChecked(unittest.TestCase):
    def test_the_payload_round_trips(self):
        p = svta2053.payload_for(AD_ID, HAND, SCHEMES)
        self.assertEqual(svta2053.decode(svta2053.encode_checked(p)), p)

    def test_a_payload_that_does_not_round_trip_stops(self):
        # A tuple comes back from JSON as a list: what was meant to go out is
        # not what the player would read.
        p = {"version": 1, "identifiers": ({"scheme": SCHEMES["type02"], "value": HAND["type02"]},)}
        # An exception, not SystemExit: the bridge's main() removes its outputs
        with self.assertRaisesRegex(ValueError, "does not round-trip"):
            svta2053.encode_checked(p)


class DaterangeLine(unittest.TestCase):
    def test_the_line_has_the_class_the_dates_and_the_signal(self):
        line = svta2053.daterange_line("ad-1", "2026-01-01T00:01:00.000Z", 78.0833, "QUJD",
                                       IDS["svta2053"]["class"])
        self.assertEqual(
            line,
            '#EXT-X-DATERANGE:ID="ad-1",CLASS="urn:svta:advertising-wg:ad-creative-signaling",'
            'START-DATE="2026-01-01T00:01:00.000Z",DURATION=78.083,'
            'X-AD-CREATIVE-SIGNALING="QUJD"',
        )

    def test_the_class_comes_from_whoever_calls(self):
        # ids.json's svta2053.class, the one production uses: no default here
        with self.assertRaises(TypeError):
            svta2053.daterange_line("ad-1", "2026-01-01T00:01:00.000Z", 78.0833, "QUJD")


if __name__ == "__main__":
    unittest.main()
