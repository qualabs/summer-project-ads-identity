"""
Tests for demo_ads.py: which lists of demo ads it takes and which it refuses.

  python -m unittest discover pipeline
"""

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demo_ads  # noqa: E402

LEGIT = {"changed": None}


class Read(unittest.TestCase):
    def test_each_name_with_the_type_changed_in_order(self):
        ids = {"demo_ads": {"legit": LEGIT, "tampered": {"changed": "type04"}, "other-1": {"changed": "type01"}}}
        self.assertEqual(list(demo_ads.read(ids).items()),
                         [("legit", None), ("tampered", "type04"), ("other-1", "type01")])

    def test_the_repository_s_own_list(self):
        # Terraform reads this list without checking it: this is its check
        ids = json.loads((Path(__file__).resolve().parent.parent / "ids.json").read_text(encoding="utf-8"))
        self.assertIsNone(demo_ads.read(ids)["legit"])

    def test_no_list(self):
        for ids in ({}, {"demo_ads": None}, {"demo_ads": ["legit"]}, {"demo_ads": {}}):
            with self.subTest(ids), self.assertRaises(ValueError):
                demo_ads.read(ids)

    def test_the_legit_ad_is_there_and_unchanged(self):
        for ads in ({"tampered": {"changed": "type04"}}, {"legit": {"changed": "type04"}}):
            with self.subTest(ads), self.assertRaisesRegex(ValueError, "legit"):
                demo_ads.read({"demo_ads": ads})

    def test_names_that_cannot_be_an_ad(self):
        # default and content are folders of their own in out/ad and out/bridge
        for name in ("default", "content", "", "../x", "a/b", "a b", "Legit", "x\n", "x" * 65):
            with self.subTest(name), self.assertRaisesRegex(ValueError, "name"):
                demo_ads.read({"demo_ads": {"legit": LEGIT, name: LEGIT}})

    def test_an_entry_says_which_type_is_changed(self):
        for entry in ({}, {"changed": "type03"}, {"changed": ["type04"]}, {"change": "type04"},
                      {"changed": "type04", "to": "x"}, None, "type04"):
            with self.subTest(entry), self.assertRaisesRegex(ValueError, "other"):
                demo_ads.read({"demo_ads": {"legit": LEGIT, "other": entry}})


if __name__ == "__main__":
    unittest.main()
