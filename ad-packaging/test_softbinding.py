"""
Tests for softbinding.py, recover.py and sign_mezzanine.py with no media and
no tools: c2patool, node and the repository are replaced.

  python -m unittest discover ad-packaging
"""

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import recover  # noqa: E402
import sign_mezzanine  # noqa: E402
import softbinding  # noqa: E402
from recover import extract_hand  # noqa: E402

HAND = {"humanIdentity": "10.23/AAAA-AAAA-AAAA-AAAA-0001", "licensedHumanLikeness": "10.23/AAAA-AAAA-AAAA-AAAA-0002",
        "productionEntity": "10.23/AAAA-AAAA-AAAA-AAAA-0004"}


def store(soft=None, failure=(), extra=()):
    """A c2patool report shaped like the signed mezzanine's (placeholder IDs),
    its signer issued by our root CA."""
    assertions = [{"label": "c2pa.actions.v2", "data": {"actions": [{"action": "c2pa.created"}]}},
                  {"label": "org.hand-id.identity", "data": HAND}, *extra]
    if soft:
        assertions.append({"label": "c2pa.soft-binding", "data": soft})
    return {"active_manifest": "urn:c2pa:1",
            "manifests": {"urn:c2pa:1": {"assertions": assertions, "signature_info": {"issuer": "Qualabs"}}},
            "validation_state": "Valid",
            "validation_results": {"activeManifest": {"failure": [{"code": c} for c in failure]}}}


def ours(value="P6nB"):
    return {"alg": softbinding.ALG, "blocks": [{"scope": {}, "value": value}]}


class Ids(unittest.TestCase):
    def test_value_is_the_three_bytes_in_base64(self):
        self.assertEqual(softbinding.to_value("3fa9c1"), "P6nB")
        self.assertEqual(softbinding.from_value("P6nB"), "3fa9c1")
        self.assertEqual(softbinding.from_value(softbinding.to_value("000000")), "000000")

    def test_only_six_lowercase_hex_digits(self):
        for bad in ("3FA9C1", "3fa9c", "3fa9c10", "zzzzzz", "", None, 0x3fa9c1):
            with self.assertRaises(ValueError):
                softbinding.check_id(bad)

    def test_only_three_bytes_of_base64(self):
        for bad in ("P6nBAA==", "P6", "not base64!", None):
            with self.assertRaises(ValueError):
                softbinding.from_value(bad)

    def test_a_random_id_is_never_000000(self):
        from unittest import mock
        with mock.patch.object(softbinding.secrets, "randbits", side_effect=[0, 0, 5]):
            self.assertEqual(softbinding.new_id(), "000005")

    def test_random_ids_are_ids(self):
        for _ in range(20):
            softbinding.check_id(softbinding.new_id())

    def test_the_repository_is_indexed_by_the_id(self):
        self.assertEqual(softbinding.repo_path(Path("out/c2pa"), "3fa9c1"), Path("out/c2pa/watermark/3fa9c1.c2pa"))
        with self.assertRaises(ValueError):
            softbinding.repo_path(Path("out/c2pa"), "../../x")

    def test_the_assertion_for_the_producer_manifest(self):
        self.assertEqual(softbinding.assertion("3fa9c1"), {"label": "c2pa.soft-binding", "data": ours()})


class WatermarkId(unittest.TestCase):
    def test_the_active_manifest_soft_binding(self):
        self.assertEqual(softbinding.watermark_id(store(ours())), "3fa9c1")

    def test_none_without_one_or_with_another_algorithm(self):
        self.assertIsNone(softbinding.watermark_id(store()))
        self.assertIsNone(softbinding.watermark_id(store({**ours(), "alg": "com.example.other"})))

    def test_an_ingredient_soft_binding_is_not_this_files(self):
        s = store()
        s["manifests"]["urn:c2pa:0"] = {"assertions": [{"label": "c2pa.soft-binding", "data": ours()}]}
        self.assertIsNone(softbinding.watermark_id(s))

    def test_malformed_ones_fail(self):
        for soft in ({**ours(), "blocks": []}, {**ours(), "blocks": [{"scope": {}, "value": "P6nB"}] * 2},
                     ours("P6nBAA=="), {**ours(), "blocks": "P6nB"}, {**ours(), "blocks": ["P6nB"]}):
            with self.assertRaises(ValueError):
                softbinding.watermark_id(store(soft))
        two = store(ours(), extra=[{"label": "c2pa.soft-binding__1", "data": ours()}])
        with self.assertRaises(ValueError):
            softbinding.watermark_id(two)

    def test_assertions_of_other_shapes_are_not_ours(self):
        odd = store(ours(), extra=[{"label": 5, "data": {}}, {"label": "c2pa.soft-binding__1", "data": []}, "text"])
        self.assertEqual(softbinding.watermark_id(odd), "3fa9c1")


class Recover(unittest.TestCase):
    def run_recover(self, read, the_store, files=None):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "c2pa"
            for wm_id in files if files is not None else ["3fa9c1"]:
                softbinding.repo_path(repo, wm_id).parent.mkdir(parents=True, exist_ok=True)
                softbinding.repo_path(repo, wm_id).write_bytes(b"signed store")
            seen = []

            def read_store(path):
                seen.append(Path(path).read_bytes())
                return the_store
            r = recover.recover(["seg_000.ts"], repo, read=lambda inputs: read, read_store=read_store)
            self.assertEqual(seen, [b"signed store"])
            return r

    def test_from_the_picture_to_the_hand_ids(self):
        r = self.run_recover({"id": "3fa9c1", "ok": True, "strength": 1.2, "frames": 96},
                             store(ours(), failure=("assertion.bmffHash.mismatch",)))
        self.assertEqual(r["hand"], {"type01": HAND["humanIdentity"], "type02": HAND["licensedHumanLikeness"],
                                     "type04": HAND["productionEntity"]})
        self.assertEqual(r["watermark"]["id"], "3fa9c1")
        self.assertTrue(r["manifest"].endswith("3fa9c1.c2pa"))
        self.assertEqual(r["accepted"], ["assertion.bmffHash.mismatch"])

    def test_no_watermark(self):
        with self.assertRaisesRegex(recover.NotFound, "no watermark"):
            self.run_recover({"id": None, "ok": False, "strength": 0.5, "frames": 96}, store(ours()))

    def test_no_manifest_for_the_id(self):
        with self.assertRaisesRegex(recover.NotFound, "no manifest for watermark 3fa9c1"):
            recover.recover(["x.ts"], Path(tempfile.gettempdir()) / "no-such-repo",
                            read=lambda inputs: {"id": "3fa9c1"}, read_store=lambda p: store(ours()))

    def test_a_manifest_bound_to_another_id_is_not_this_ads(self):
        with self.assertRaisesRegex(extract_hand.NotTrusted, "binds to 0000ab"):
            self.run_recover({"id": "3fa9c1"}, store(ours(softbinding.to_value("0000ab"))))
        with self.assertRaisesRegex(extract_hand.NotTrusted, "binds to no watermark"):
            self.run_recover({"id": "3fa9c1"}, store())

    def test_a_manifest_signed_outside_our_root_ca_is_refused(self):
        # As the bridge and the player: another signer under the same watermark ID
        with self.assertRaisesRegex(extract_hand.NotTrusted, "root CA"):
            self.run_recover({"id": "3fa9c1"}, store(ours(), failure=(
                "signingCredential.untrusted", "assertion.bmffHash.mismatch")))

    def test_any_other_validation_failure_is_untrusted(self):
        with self.assertRaisesRegex(extract_hand.NotTrusted, "claimSignature.mismatch"):
            self.run_recover({"id": "3fa9c1"}, store(ours(), failure=("claimSignature.mismatch",)))

    def test_the_url_of_a_deployed_repository(self):
        class Response:
            def __init__(self, body):
                self.body = body
            def __enter__(self):
                return self
            def __exit__(self, *a):
                return False
            def read(self):
                return self.body
        urls = []

        def urlopen(url, timeout=None):
            urls.append((url, timeout))
            return Response(b"signed store")
        with tempfile.TemporaryDirectory() as tmp:
            dst = Path(tmp) / "m.c2pa"
            where = recover.fetch_manifest("https://example.cloudfront.net/c2pa/", "3fa9c1", dst, urlopen=urlopen)
            self.assertEqual(dst.read_bytes(), b"signed store")
        self.assertEqual(urls, [("https://example.cloudfront.net/c2pa/watermark/3fa9c1.c2pa", 30)])
        self.assertEqual(where, urls[0][0])

    def test_an_unreachable_repository_or_unreadable_video_is_a_failure_not_a_traceback(self):
        import subprocess
        import urllib.error

        def unreachable(url, timeout=None):
            raise urllib.error.URLError("no route")
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(recover.Failed) as e:
            recover.fetch_manifest("https://example.cloudfront.net/c2pa", "3fa9c1", Path(tmp) / "m.c2pa", urlopen=unreachable)
        self.assertIn("no route", str(e.exception))

        def broken(cmd, **kwargs):
            raise subprocess.CalledProcessError(1, cmd, stderr="ffmpeg exited with 69\n")
        with self.assertRaises(recover.Failed) as e:
            recover.read_watermark(["copy.mp4"], run=broken)
        self.assertIn("ffmpeg exited with 69", str(e.exception))

    def test_a_missing_tool_or_an_unreadable_answer_is_a_failure_not_a_traceback(self):
        import subprocess

        def no_node(cmd, **kwargs):
            raise FileNotFoundError(cmd[0])
        with self.assertRaises(recover.Failed) as e:
            recover.read_watermark(["copy.mp4"], run=no_node)
        self.assertEqual(str(e.exception), "node is not on the PATH")

        def not_json(cmd, **kwargs):
            return subprocess.CompletedProcess(cmd, 0, stdout="Warning: something\n")
        with self.assertRaisesRegex(recover.Failed, "copy.mp4.*not JSON"):
            recover.read_watermark(["copy.mp4"], run=not_json)

    def test_recover_and_sign_mezzanine_fail_the_same_way(self):
        self.assertIs(recover.Failed, sign_mezzanine.Failed)

    def test_only_403_and_404_mean_no_manifest(self):
        import urllib.error

        def answers(code):
            def urlopen(url, timeout=None):
                raise urllib.error.HTTPError(url, code, "", {}, None)
            return urlopen
        with tempfile.TemporaryDirectory() as tmp:
            dst = Path(tmp) / "m.c2pa"
            for code in (403, 404):  # CloudFront in front of S3 answers 403 for a missing key
                with self.assertRaisesRegex(recover.NotFound, f"no manifest for watermark 3fa9c1 .*{code}"):
                    recover.fetch_manifest("https://example.cloudfront.net/c2pa", "3fa9c1", dst, urlopen=answers(code))
            for code in (500, 503):
                with self.assertRaisesRegex(recover.Failed, f"HTTP {code}"):
                    recover.fetch_manifest("https://example.cloudfront.net/c2pa", "3fa9c1", dst, urlopen=answers(code))


class SignMezzanine(unittest.TestCase):
    PRODUCER = {"alg": "es256", "sign_cert": "public/signer_chain.pem", "private_key": "private/signer.key",
                "assertions": [{"label": "c2pa.actions", "data": {"actions": [{"action": "c2pa.created"}]}},
                               {"label": "org.hand-id.identity", "data": HAND}]}

    def test_adds_the_action_and_the_soft_binding(self):
        base = Path(tempfile.gettempdir()) / "ca"
        m = sign_mezzanine.with_watermark(self.PRODUCER, "3fa9c1", base)
        self.assertEqual([a["action"] for a in m["assertions"][0]["data"]["actions"]],
                         ["c2pa.created", "c2pa.watermarked"])
        self.assertEqual(m["assertions"][-1], softbinding.assertion("3fa9c1"))
        self.assertEqual(Path(m["private_key"]), (base / "private/signer.key").resolve())
        # the producer's manifest itself is not changed
        self.assertEqual(len(self.PRODUCER["assertions"]), 2)
        self.assertEqual(self.PRODUCER["sign_cert"], "public/signer_chain.pem")

    def test_an_actions_assertion_when_there_is_none(self):
        m = sign_mezzanine.with_watermark({**self.PRODUCER, "assertions": []}, "3fa9c1", Path("."))
        self.assertEqual(m["assertions"][0], {"label": "c2pa.actions", "data": {"actions": [{"action": "c2pa.watermarked"}]}})

    def test_refuses_a_second_soft_binding_or_no_key(self):
        with self.assertRaisesRegex(ValueError, "already has a soft binding"):
            sign_mezzanine.with_watermark({**self.PRODUCER, "assertions": [softbinding.assertion("000001")]},
                                          "3fa9c1", Path("."))
        with self.assertRaisesRegex(ValueError, "no private_key"):
            sign_mezzanine.with_watermark({k: v for k, v in self.PRODUCER.items() if k != "private_key"},
                                          "3fa9c1", Path("."))

    def producer_folder(self, tmp, key_inside=None):
        ca = Path(tmp) / "producer"
        ca.mkdir()
        m = dict(self.PRODUCER)
        if key_inside:
            m["private_key"] = str(key_inside)
        (ca / "manifest.json").write_text(json.dumps(m), encoding="utf-8")
        return ca / "manifest.json"

    def test_the_manifest_and_the_key_stay_outside_the_repository(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            inside = repo / "manifest.json"
            inside.write_text(json.dumps(self.PRODUCER), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "manifest .* is inside the repository"):
                sign_mezzanine.sign("u.mp4", inside, Path(tmp) / "s.mp4", "3fa9c1", roots={repo.resolve()})
            manifest = self.producer_folder(tmp, key_inside=repo / "signer.key")
            with self.assertRaisesRegex(ValueError, "private key is inside the repository"):
                sign_mezzanine.sign("u.mp4", manifest, Path(tmp) / "s.mp4", "3fa9c1", roots={repo.resolve()})

    def test_watermarks_then_signs_then_checks_the_binding(self):
        with tempfile.TemporaryDirectory() as tmp:
            manifest = self.producer_folder(tmp)
            signed = Path(tmp) / "signed.mp4"
            calls, written = [], {}

            def run(cmd, **kwargs):
                calls.append([Path(c).name if i in (1, 2) and cmd[0] == "node" else c for i, c in enumerate(cmd)])
                if cmd[0] == "c2patool":
                    written.update(json.loads(cmd[cmd.index("-c") + 1]))
                    written["cwd"] = kwargs.get("cwd")
                    Path(cmd[cmd.index("-o") + 1]).write_bytes(b"signed")
            r = sign_mezzanine.sign("u.mp4", manifest, signed, "3fa9c1", run=run,
                                    read_store=lambda p: store(ours()), roots={Path(tmp) / "repo"})
            self.assertTrue(signed.exists())
        self.assertEqual(calls[0][0], "node")
        self.assertEqual(calls[0][1:4], ["wmtool.mjs", "embed", "u.mp4"])
        self.assertEqual(calls[0][-1], "3fa9c1")
        self.assertEqual(calls[1][0], "c2patool")
        self.assertNotIn("-m", calls[1])
        self.assertEqual(written["assertions"][-1], softbinding.assertion("3fa9c1"))
        # from the producer's folder, so its other relative paths (a thumbnail) still resolve
        self.assertEqual(Path(written["cwd"]).resolve(), manifest.parent.resolve())
        self.assertEqual(r["watermark"], "3fa9c1")
        self.assertEqual(r["hand"]["type01"], HAND["humanIdentity"])

    @staticmethod
    def writes_then(fail=None):
        """A run that writes c2patool's output, then fails as fail says (or not)."""
        def run(cmd, **kwargs):
            if cmd[0] == "c2patool":
                Path(cmd[cmd.index("-o") + 1]).write_bytes(b"half")
            if fail and fail[0] == cmd[0]:
                raise fail[1](cmd)
        return run

    def test_a_signed_file_bound_to_another_id_fails_and_is_removed(self):
        with tempfile.TemporaryDirectory() as tmp:
            manifest = self.producer_folder(tmp)
            with self.assertRaisesRegex(ValueError, "binds to 0000ab"):
                sign_mezzanine.sign("u.mp4", manifest, Path(tmp) / "s.mp4", "3fa9c1", run=self.writes_then(),
                                    read_store=lambda p: store(ours(softbinding.to_value("0000ab"))),
                                    roots={Path(tmp) / "repo"})
            self.assertFalse((Path(tmp) / "s.mp4").exists())

    def test_a_manifest_with_a_bom_is_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            manifest = self.producer_folder(tmp)
            manifest.write_text(manifest.read_text(encoding="utf-8"), encoding="utf-8-sig")
            r = sign_mezzanine.sign("u.mp4", manifest, Path(tmp) / "s.mp4", "3fa9c1", run=self.writes_then(),
                                    read_store=lambda p: store(ours()), roots={Path(tmp) / "repo"})
        self.assertEqual(r["watermark"], "3fa9c1")

    def test_a_failing_tool_says_why_and_leaves_no_signed_file(self):
        import subprocess
        c2pa_error = lambda cmd: subprocess.CalledProcessError(  # noqa: E731
            1, cmd, stderr="Error: could not sign\nCaused by:\n    resource not found: thumb.jpg\n")
        wm_error = lambda cmd: subprocess.CalledProcessError(1, cmd)  # noqa: E731
        cases = [(("c2patool", c2pa_error), "c2patool failed: resource not found: thumb.jpg"),
                 (("node", wm_error), "wmtool.mjs embed failed: exit code 1"),
                 (("node", lambda cmd: FileNotFoundError()), "node is not on the PATH")]
        for fail, message in cases:
            with self.subTest(message), tempfile.TemporaryDirectory() as tmp:
                manifest = self.producer_folder(tmp)
                with self.assertRaises(sign_mezzanine.Failed) as e:
                    sign_mezzanine.sign("u.mp4", manifest, Path(tmp) / "s.mp4", "3fa9c1", run=self.writes_then(fail),
                                        read_store=lambda p: store(ours()), roots={Path(tmp) / "repo"})
                self.assertEqual(str(e.exception), message)
                self.assertFalse((Path(tmp) / "s.mp4").exists())

    def test_never_overwrites(self):
        with tempfile.TemporaryDirectory() as tmp:
            manifest = self.producer_folder(tmp)
            (Path(tmp) / "s.mp4").write_bytes(b"old")
            with self.assertRaisesRegex(ValueError, "already exists"):
                sign_mezzanine.sign("u.mp4", manifest, Path(tmp) / "s.mp4", "3fa9c1", run=None,
                                    roots={Path(tmp) / "repo"})


if __name__ == "__main__":
    unittest.main()
