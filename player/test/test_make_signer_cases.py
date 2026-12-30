"""
Tests for make_signer_cases.py: which cases it makes, which CA folders it
refuses, and that no key is left behind. openssl, c2patool and ffmpeg are
stand-ins that only write the files the script expects of them, so nothing is
signed here: what c2pa-web says of each signer is signer-cases.html's to show.

  python -m unittest discover player/test
"""

import contextlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_signer_cases as msc  # noqa: E402

CA_FILES = ("public/signer_chain.pem", "public/intermediate.pem", "private/signer.key", "private/intermediate.key")


class Tools:
    """In the place of call(): notes each command and writes its output file."""

    def __init__(self, x509_help="-not_before -not_after", fail_on=None):
        self.calls, self.manifests = [], {}
        self.x509_help, self.fail_on = x509_help, fail_on

    def __call__(self, *args):
        args = [str(a) for a in args]
        self.calls.append(args)
        if self.fail_on and self.fail_on(args):
            return subprocess.CompletedProcess(args, 1, "", "the tool said no")
        if args[1:] == ["x509", "-help"]:
            return subprocess.CompletedProcess(args, 1, "", self.x509_help)
        if args[0] == "openssl":
            Path(args[args.index("-out") + 1]).write_text("made by openssl")
        elif args[0] == "ffmpeg":
            Path(args[-1]).write_text("clip")
        elif "--ingredient" in args:
            out = Path(args[args.index("-o") + 1])
            out.mkdir()
            (out / "manifest_data.c2pa").write_text("manifest")
        elif "-m" in args:
            manifest = json.loads(Path(args[args.index("-m") + 1]).read_text())
            assert Path(manifest["private_key"]).is_file() and Path(manifest["sign_cert"]).is_file()
            signed = Path(args[args.index("-o") + 1])
            self.manifests[signed.parent.name] = manifest
            signed.write_text("signed")
        return subprocess.CompletedProcess(args, 0, "c2patool 0.0.0", "")

    def certificate_dates(self):
        """The -not_before and -not_after of each certificate that has them."""
        return [tuple(datetime.strptime(c[c.index(o) + 1], "%Y%m%d%H%M%SZ") for o in ("-not_before", "-not_after"))
                for c in self.calls if "-not_after" in c]


def git(*args):
    subprocess.run(["git", "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", *map(str, args)],
                   check=True, capture_output=True)


class SignerCases(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name).resolve()
        self.root = self.tmp / "repo"
        self.root.mkdir()
        self.out = self.root / "out" / "signer-cases"
        for name, value in (("ROOT", self.root), ("OUT", self.out)):
            patch = mock.patch.object(msc, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def ca(self, folder):
        for f in CA_FILES:
            (folder / f).parent.mkdir(parents=True, exist_ok=True)
            (folder / f).write_text(f"demo CA: {f}")
        return folder

    def make(self, *argv, tools=None):
        """Runs the script; its cases.json and the stand-in for its tools."""
        tools = tools or Tools()
        with mock.patch.object(msc, "call", tools), \
             mock.patch.object(sys, "argv", ["make_signer_cases.py", *map(str, argv)]), \
             contextlib.redirect_stdout(io.StringIO()):
            msc.main()
        return json.loads((self.out / "cases.json").read_text()), tools

    def refused(self, folder, message, tools=None):
        with self.assertRaises(SystemExit) as stop:
            self.make("--ca", folder, tools=tools)
        self.assertIn(message, str(stop.exception))
        self.assertFalse(self.out.exists())

    def keys_left(self):
        return [p for p in self.out.rglob("*") if p.is_file()
                and (p.suffix == ".key" or "demo CA: private/" in p.read_text())]


class TheCases(SignerCases):
    def test_without_the_demo_ca_only_the_two_foreign_signers(self):
        made, _ = self.make()
        self.assertEqual({c["name"]: c["expect"] for c in made["cases"]},
                         {"other-ca": ["signingCredential.untrusted"], "copied-names": ["signingCredential.untrusted"]})

    def test_with_the_demo_ca_all_six(self):
        made, _ = self.make("--ca", self.ca(self.tmp / "ca"))
        expired = ["signingCredential.untrusted", "signingCredential.expired"]
        self.assertEqual({c["name"]: c["expect"] for c in made["cases"]}, {
            "other-ca": ["signingCredential.untrusted"], "copied-names": ["signingCredential.untrusted"],
            "producer": [], "producer-timestamped": [], "expired": expired, "expired-timestamped": expired})

    def test_every_case_has_its_manifest(self):
        made, _ = self.make("--ca", self.ca(self.tmp / "ca"))
        self.assertEqual({p.stem for p in (self.out / "c2pa").glob("*.c2pa")}, {c["name"] for c in made["cases"]})

    def test_only_the_time_stamped_cases_ask_the_authority(self):
        _, tools = self.make("--ca", self.ca(self.tmp / "ca"), "--tsa", "http://tsa.example")
        self.assertEqual({name: m["ta_url"] for name, m in tools.manifests.items() if "ta_url" in m},
                         {"producer-timestamped": "http://tsa.example", "expired-timestamped": "http://tsa.example"})

    def test_no_tsa_leaves_the_time_stamped_cases_out(self):
        made, tools = self.make("--ca", self.ca(self.tmp / "ca"), "--no-tsa")
        self.assertEqual([c["name"] for c in made["cases"]], ["other-ca", "copied-names", "producer", "expired"])
        self.assertFalse([m for m in tools.manifests.values() if "ta_url" in m])

    def test_the_expired_certificate_lasts_three_minutes_and_is_read_after_them(self):
        made, tools = self.make("--ca", self.ca(self.tmp / "ca"))
        [(start, end)] = tools.certificate_dates()
        self.assertEqual(end - start, timedelta(minutes=3))
        for case in made["cases"]:
            if case["name"].startswith("expired"):
                self.assertGreater(datetime.strptime(case["readAfter"], "%Y-%m-%dT%H:%M:%SZ"), end)
            else:
                self.assertIsNone(case["readAfter"])

    def test_a_new_run_removes_the_cases_of_the_last_one(self):
        self.make("--ca", self.ca(self.tmp / "ca"))
        self.make()
        self.assertEqual({p.stem for p in (self.out / "c2pa").iterdir()}, {"other-ca", "copied-names"})


class TheKeys(SignerCases):
    def test_no_key_is_left_and_the_demo_cas_stay_where_they_are(self):
        ca = self.ca(self.tmp / "ca")
        self.make("--ca", ca)
        self.assertEqual(self.keys_left(), [])
        self.assertEqual({f: (ca / f).read_text() for f in CA_FILES}, {f: f"demo CA: {f}" for f in CA_FILES})

    def test_no_key_is_left_when_a_signature_fails(self):
        for name in ("other-ca", "expired"):
            with self.subTest(name):
                fails = Tools(fail_on=lambda a, name=name: "-m" in a and f"/{name}/" in Path(a[a.index("-m") + 1]).as_posix())
                with self.assertRaises(SystemExit) as stop:
                    self.make("--ca", self.ca(self.tmp / "ca"), tools=fails)
                self.assertIn("the tool said no", str(stop.exception))
                self.assertTrue((self.out / "work" / name).is_dir())  # it got as far as this case
                self.assertEqual(self.keys_left(), [])
                self.assertFalse((self.out / "cases.json").exists())


class TheCaFolder(SignerCases):
    def test_one_inside_the_repository_is_refused(self):
        self.refused(self.ca(self.root / "ca"), "inside the repository")

    def test_one_inside_the_main_checkout_is_refused_from_a_worktree(self):
        git("init", "-q", self.root)
        git("-C", self.root, "commit", "-q", "--allow-empty", "-m", "x")
        worktree = self.tmp / "worktree"
        git("-C", self.root, "worktree", "add", "-q", worktree)
        with mock.patch.object(msc, "ROOT", worktree):
            self.refused(self.ca(self.root / "ca"), "inside the repository")

    def test_one_with_a_file_missing_is_refused(self):
        for f in CA_FILES:
            with self.subTest(f):
                ca = self.ca(self.tmp / "ca")
                (ca / f).unlink()
                self.refused(ca, f"no {f}")

    def test_an_openssl_that_cannot_date_a_certificate_is_refused(self):
        self.refused(self.ca(self.tmp / "ca"), "no -not_before/-not_after", tools=Tools(x509_help="-days"))


if __name__ == "__main__":
    unittest.main()
