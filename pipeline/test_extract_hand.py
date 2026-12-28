"""
Tests for extract_hand.py without c2patool: the c2patool call is replaced
by the JSON it would print, built here with placeholder IDs. What these
don't cover is c2patool itself and a real signed file.

  python -m unittest discover pipeline
"""

import json
import subprocess
import sys
import tempfile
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

    def test_a_missing_c2patool_is_a_failure_not_an_untrusted_file(self):
        with mock.patch.object(extract_hand.subprocess, "run", side_effect=FileNotFoundError("c2patool")), \
                self.assertRaises(extract_hand.Failed) as e:
            extract_hand.extract("ad.mp4")
        self.assertEqual(str(e.exception), "c2patool is not on the PATH")

    def test_c2patool_is_called_on_the_file_with_the_player_s_trust_anchors(self):
        seen = {}

        def run(cmd, **kwargs):
            # The settings file only lives while c2patool runs
            seen["settings"] = json.loads(Path(cmd[cmd.index("--settings") + 1]).read_text(encoding="utf-8"))
            seen["cmd"], seen["kwargs"] = cmd, kwargs
            return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps(
                store([identity(humanIdentity=T01, licensedHumanLikeness=T02)])))
        with mock.patch.object(extract_hand.subprocess, "run", side_effect=run):
            extract_hand.extract("media_src/ad.mp4")
        self.assertEqual(seen["cmd"][:2], ["c2patool", "media_src/ad.mp4"])
        self.assertEqual(seen["settings"], {"verify": {"verify_trust": True},
                                            "trust": {"trust_anchors": player_root_ca()}})
        # The output read as text, and a failing c2patool raising (not an
        # empty output read as a store)
        self.assertEqual(seen["kwargs"], {"capture_output": True, "text": True, "check": True})


def player_root_ca():
    """The PEM in player/trustanchors.js, read here without extract_hand."""
    js = (Path(__file__).resolve().parent.parent / "player" / "trustanchors.js").read_text(encoding="utf-8")
    begin, end = "-----BEGIN CERTIFICATE-----", "-----END CERTIFICATE-----"
    return js[js.index(begin):js.index(end) + len(end)] + "\n"


class TrustAnchors(unittest.TestCase):
    def test_the_player_s_root_ca_and_nothing_else(self):
        # One copy: what the player trusts is what the bridge trusts
        self.assertEqual(extract_hand.trust_anchors(), player_root_ca())

    def test_no_certificate_means_nothing_is_trusted(self):
        with tempfile.TemporaryDirectory() as tmp:
            js = Path(tmp) / "trustanchors.js"
            js.write_text("export const TRUST_ANCHORS = ``;\n", encoding="utf-8")
            with self.assertRaisesRegex(extract_hand.NotTrusted, "no certificate"):
                extract_hand.trust_anchors(js)


class Validation(unittest.TestCase):
    def test_a_serious_failure_is_refused_and_named(self):
        s = store([identity(humanIdentity=T01, licensedHumanLikeness=T02)],
                  failures=["assertion.dataHash.mismatch"])
        with c2patool_prints(s), self.assertRaises(extract_hand.NotTrusted) as e:
            extract_hand.extract("ad.mp4")
        self.assertIn("assertion.dataHash.mismatch", str(e.exception))

    def test_a_signer_outside_our_root_ca_is_refused(self):
        # What c2patool reports, given our root CA, for any other signer: the
        # c2patool test certificate, another CA, one that copies our CA's names
        s = store([identity(humanIdentity=T01, licensedHumanLikeness=T02)],
                  failures=["signingCredential.untrusted"], state="Invalid")
        with c2patool_prints(s), self.assertRaises(extract_hand.NotTrusted) as e:
            extract_hand.extract("ad.mp4")
        self.assertIn("signingCredential.untrusted", str(e.exception))
        self.assertIn("root CA", str(e.exception))

    def test_no_failure_is_not_an_untrusted_certificate(self):
        with c2patool_prints(store([identity(humanIdentity=T01, licensedHumanLikeness=T02)])):
            r = extract_hand.extract("ad.mp4")
        self.assertFalse(r["untrusted_cert"])
        self.assertEqual(r["accepted"], [])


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

    def test_an_empty_identity_assertion_is_refused_as_incomplete(self):
        with c2patool_prints(store([identity()])), \
                self.assertRaisesRegex(extract_hand.NotTrusted, "Type 01 and Type 02"):
            extract_hand.extract("ad.mp4")

    def test_a_programme_manifest_is_not_an_ad(self):
        with c2patool_prints(store([programme(), cast(T01)])), \
                self.assertRaisesRegex(extract_hand.NotTrusted, "does not carry the org.hand-id.identity"):
            extract_hand.extract("ad.mp4")


# The programme's mezzanine: its EIDR and its cast
EIDR = "10.5240/AAAA-AAAA-AAAA-AAAA-AAAA-C"  # placeholder, not the programme's


def programme(eidr=EIDR):
    return {"label": "org.qualabs.programme", "data": {"eidr": eidr}}


def cast(*type01):
    return {"label": "org.hand-id.cast", "data": {"cast": [{"humanIdentity": t} for t in type01]}}


class Content(unittest.TestCase):
    def test_c2patool_is_called_on_the_file(self):
        with c2patool_prints(store([programme()])) as run:
            extract_hand.extract_content("media_src/programme.mov")
        # With the same trust anchors as an ad (read_store is one for both)
        self.assertEqual(run.call_args.args[0][:3], ["c2patool", "media_src/programme.mov", "--settings"])

    def test_the_eidr_and_the_cast_in_order(self):
        with c2patool_prints(store([{"label": "c2pa.actions", "data": {}}, programme(), cast(T01, T04, T02)])):
            r = extract_hand.extract_content("programme.mov")
        self.assertEqual(r["eidr"], EIDR)
        self.assertEqual(r["cast"], [{"type01": T01}, {"type01": T04}, {"type01": T02}])
        self.assertEqual(r["from"], "active manifest")
        self.assertEqual(r["signer"], "Test Signer")
        self.assertFalse(r["untrusted_cert"])

    def test_no_cast_is_an_empty_list(self):
        for assertions in ([programme()], [programme(), cast()]):
            with self.subTest(assertions=assertions), c2patool_prints(store(assertions)):
                self.assertEqual(extract_hand.extract_content("programme.mov")["cast"], [])

    def test_in_an_ingredient_with_the_cast_of_the_same_manifest(self):
        s = store([cast(T04)], ingredients=[("urn:original", [programme(), cast(T01)])])
        with c2patool_prints(s):
            r = extract_hand.extract_content("programme.mov")
        self.assertEqual(r["from"], "ingredient level 1")
        self.assertEqual(r["cast"], [{"type01": T01}])

    def test_the_same_validation_as_an_ad(self):
        bad = store([programme(), cast(T01)], failures=["assertion.bmffHash.mismatch"])
        with c2patool_prints(bad), self.assertRaisesRegex(extract_hand.NotTrusted, "bmffHash.mismatch"):
            extract_hand.extract_content("programme.mov")
        untrusted = store([programme()], failures=["signingCredential.untrusted"])
        with c2patool_prints(untrusted), self.assertRaisesRegex(extract_hand.NotTrusted, "root CA"):
            extract_hand.extract_content("programme.mov")

    def test_no_programme_assertion_is_refused(self):
        # An ad's manifest, or a cast alone: no EIDR, nothing to place the ad with
        for assertions in ([identity(humanIdentity=T01, licensedHumanLikeness=T02)], [cast(T01)]):
            with self.subTest(assertions=assertions), c2patool_prints(store(assertions)), \
                    self.assertRaisesRegex(extract_hand.NotTrusted, "org.qualabs.programme"):
                extract_hand.extract_content("programme.mov")

    def test_something_that_is_not_an_eidr_is_refused(self):
        for data in ({}, {"eidr": None}, {"eidr": 5}, {"eidr": "10.5240/AAAA"}, {"eidr": T01},
                     {"eidr": "10.5240/aaaa-AAAA-AAAA-AAAA-AAAA-C"}, {"eidr": EIDR + '",X-RESTRICT="NONE'},
                     {"eidr": EIDR + "\n"}, []):
            s = store([{"label": "org.qualabs.programme", "data": data}])
            with self.subTest(data=data), c2patool_prints(s), \
                    self.assertRaisesRegex(extract_hand.NotTrusted, "does not carry an EIDR"):
                extract_hand.extract_content("programme.mov")

    def test_a_cast_that_is_not_a_list_of_type01_is_refused(self):
        for data in ({}, [], {"cast": T01}, {"cast": [T01]}, {"cast": [{"licensedHumanLikeness": T02}]},
                     {"cast": [{"humanIdentity": ""}]}, {"cast": [{"humanIdentity": 1}]}):
            s = store([programme(), {"label": "org.hand-id.cast", "data": data}])
            with self.subTest(data=data), c2patool_prints(s), \
                    self.assertRaisesRegex(extract_hand.NotTrusted, "list of humanIdentity"):
                extract_hand.extract_content("programme.mov")


if __name__ == "__main__":
    unittest.main()
