"""
Tests for extract_hand.py without c2patool: the c2patool call is replaced
by the JSON it would print, built here with placeholder IDs. What these
don't cover is c2patool itself and a real signed file.

  python -m unittest discover pipeline
"""

import json
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import extract_hand  # noqa: E402

T01 = "10.23/AAAA-0000-0000-0000-0001"
T02 = "10.23/AAAA-0000-0000-0000-0002"
T04 = "10.23/AAAA-0000-0000-0000-0004"
LABEL = "org.hand-id.identity"


def identity(**data):
    return {"label": LABEL, "data": data}


def store(active_assertions, ingredients=(), failures=(), state="Valid"):
    """What c2patool prints for a file whose active manifest is urn:active."""
    manifests = {
        "urn:active": {
            "assertions": list(active_assertions),
            "ingredients": [{"active_manifest": label} for label, _ in ingredients],
            "signature_info": {"issuer": "Test Signer"},
        },
    }
    for label, assertions in ingredients:
        if assertions is not None:  # None: the ingredient's manifest is not in the store
            manifests[label] = {"assertions": assertions}
    return {
        "active_manifest": "urn:active",
        "manifests": manifests,
        "validation_results": {"activeManifest": {"failure": [{"code": c} for c in failures]}},
        "validation_state": state,
    }


def c2patool_prints(obj):
    out = obj if isinstance(obj, str) else json.dumps(obj)
    return mock.patch.object(extract_hand.subprocess, "run",
                             return_value=subprocess.CompletedProcess([], 0, stdout=out))


class NoManifest(unittest.TestCase):
    def test_c2patool_failing_means_no_manifest(self):
        error = subprocess.CalledProcessError(1, ["c2patool"])
        with mock.patch.object(extract_hand.subprocess, "run", side_effect=error), \
                self.assertRaisesRegex(extract_hand.NotTrusted, "no C2PA manifest"):
            extract_hand.extract("ad.mp4")

    def test_output_that_is_not_json_means_no_manifest(self):
        with c2patool_prints("No claim found"), \
                self.assertRaisesRegex(extract_hand.NotTrusted, "no C2PA manifest"):
            extract_hand.extract("ad.mp4")

    def test_c2patool_is_called_on_the_file(self):
        with c2patool_prints(store([identity(humanIdentity=T01, licensedHumanLikeness=T02)])) as run:
            extract_hand.extract("media_src/ad.mp4")
        self.assertEqual(run.call_args.args[0], ["c2patool", "media_src/ad.mp4"])
        # The output read as text, and a failing c2patool raising (not an
        # empty output read as a store)
        self.assertEqual(run.call_args.kwargs, {"capture_output": True, "text": True, "check": True})


class Validation(unittest.TestCase):
    def test_a_serious_failure_is_refused_and_named(self):
        s = store([identity(humanIdentity=T01, licensedHumanLikeness=T02)],
                  failures=["signingCredential.untrusted", "assertion.dataHash.mismatch"])
        with c2patool_prints(s), self.assertRaises(extract_hand.NotTrusted) as e:
            extract_hand.extract("ad.mp4")
        self.assertIn("assertion.dataHash.mismatch", str(e.exception))
        self.assertNotIn("untrusted", str(e.exception))

    def test_the_test_certificate_alone_is_tolerated_and_reported(self):
        s = store([identity(humanIdentity=T01, licensedHumanLikeness=T02)],
                  failures=["signingCredential.untrusted"], state="Invalid")
        with c2patool_prints(s):
            r = extract_hand.extract("ad.mp4")
        self.assertTrue(r["untrusted_cert"])
        self.assertEqual(r["validation_state"], "Invalid")

    def test_no_failure_is_not_an_untrusted_certificate(self):
        with c2patool_prints(store([identity(humanIdentity=T01, licensedHumanLikeness=T02)])):
            r = extract_hand.extract("ad.mp4")
        self.assertFalse(r["untrusted_cert"])


class WhereTheIdsAre(unittest.TestCase):
    def test_in_the_active_manifest(self):
        s = store([{"label": "c2pa.actions", "data": {}},
                   identity(humanIdentity=T01, licensedHumanLikeness=T02, productionEntity=T04)])
        with c2patool_prints(s):
            r = extract_hand.extract("ad.mp4")
        self.assertEqual(r["hand"], {"type01": T01, "type02": T02, "type04": T04})
        self.assertEqual(r["from"], "active manifest")
        self.assertEqual(r["signer"], "Test Signer")
        self.assertEqual(r["validation_state"], "Valid")

    def test_a_missing_type04_is_left_out_not_empty(self):
        with c2patool_prints(store([identity(humanIdentity=T01, licensedHumanLikeness=T02)])):
            r = extract_hand.extract("ad.mp4")
        self.assertEqual(r["hand"], {"type01": T01, "type02": T02})

    def test_in_an_ingredient_of_a_re_signed_file(self):
        s = store([], ingredients=[
            ("urn:missing", None),  # not in the store: skipped
            ("urn:original", [identity(humanIdentity=T01, licensedHumanLikeness=T02)]),
        ])
        with c2patool_prints(s):
            r = extract_hand.extract("ad.mp4")
        self.assertEqual(r["from"], "ingredient level 1")
        self.assertEqual(r["hand"], {"type01": T01, "type02": T02})

    def test_the_active_manifest_wins_over_an_ingredient(self):
        s = store([identity(humanIdentity=T01, licensedHumanLikeness=T02)],
                  ingredients=[("urn:original", [identity(humanIdentity=T01, licensedHumanLikeness=T04)])])
        with c2patool_prints(s):
            r = extract_hand.extract("ad.mp4")
        self.assertEqual(r["from"], "active manifest")
        self.assertEqual(r["hand"]["type02"], T02)


class Refused(unittest.TestCase):
    def test_no_identity_assertion(self):
        s = store([{"label": "c2pa.actions", "data": {}}],
                  ingredients=[("urn:original", [{"label": "c2pa.actions", "data": {}}])])
        with c2patool_prints(s), \
                self.assertRaisesRegex(extract_hand.NotTrusted, "does not carry the org.hand-id.identity"):
            extract_hand.extract("ad.mp4")

    def test_an_assertion_without_type01_or_type02(self):
        for data in ({"licensedHumanLikeness": T02}, {"humanIdentity": T01}, {"productionEntity": T04}):
            with self.subTest(data=data), c2patool_prints(store([identity(**data)])), \
                    self.assertRaisesRegex(extract_hand.NotTrusted, "Type 01 and Type 02"):
                extract_hand.extract("ad.mp4")


if __name__ == "__main__":
    unittest.main()
