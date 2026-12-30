"""
Tests for package_ad.py that need no mezzanine, c2patool or ffmpeg.

  python -m unittest discover ad-packaging
"""

import base64
import contextlib
import io
import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import id3ts  # noqa: E402
import package_ad  # noqa: E402
from test_id3ts import PAYLOAD, tiny_ts  # noqa: E402
from test_softbinding import ours, store  # noqa: E402

FFMPEG_PLAYLIST = """#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-PLAYLIST-TYPE:VOD
#EXTINF:4.000000,
seg_000.ts
#EXTINF:4.000000,
seg_001.ts
#EXT-X-ENDLIST
"""
ADS = {"legit": None, "tampered": "type04"}
DATERANGE = '#EXT-X-DATERANGE:ID="ad-1",CLASS="x",START-DATE="2026-01-01T00:00:00.000Z"'
HAND_ID = re.compile(r"^10\.\d+/[0-9A-F]{4}(-[0-9A-F]{4}){4}$")


class WithDaterange(unittest.TestCase):
    def test_once_before_the_first_segment(self):
        lines = package_ad.with_daterange(FFMPEG_PLAYLIST, DATERANGE).splitlines()
        first = lines.index("#EXTINF:4.000000,")
        self.assertEqual(lines[first - 2], f"#EXT-X-PROGRAM-DATE-TIME:{package_ad.PDT}")
        self.assertEqual(lines[first - 1], DATERANGE)
        self.assertEqual(sum(l.startswith("#EXT-X-DATERANGE") for l in lines), 1)
        self.assertEqual(sum(l.startswith("#EXT-X-PROGRAM-DATE-TIME") for l in lines), 1)

    def test_replaces_an_existing_program_date_time(self):
        src = FFMPEG_PLAYLIST.replace("#EXTINF", "#EXT-X-PROGRAM-DATE-TIME:2020-01-01T00:00:00Z\n#EXTINF", 1)
        out = package_ad.with_daterange(src, DATERANGE)
        self.assertNotIn("2020-01-01", out)
        self.assertEqual(out.count("#EXT-X-PROGRAM-DATE-TIME"), 1)

    def test_segment_prefix_only_on_uris(self):
        lines = package_ad.with_daterange(FFMPEG_PLAYLIST, DATERANGE, "../legit/").splitlines()
        uris = [l for l in lines if l and not l.startswith("#")]
        self.assertEqual(uris, ["../legit/seg_000.ts", "../legit/seg_001.ts"])
        self.assertIn("#EXT-X-ENDLIST", lines)

    def test_keeps_everything_else(self):
        out = package_ad.with_daterange(FFMPEG_PLAYLIST, DATERANGE)
        for line in FFMPEG_PLAYLIST.splitlines():
            self.assertIn(line, out)


class TamperedId(unittest.TestCase):
    def test_different_and_well_formed(self):
        for value in ("10.23/AAAA-AAAA-AAAA-AAAA-A2D7", "10.23/AAAA-AAAA-AAAA-AAAA-0004"):
            changed = package_ad.tampered_id(value)
            self.assertNotEqual(changed, value)
            self.assertRegex(changed, HAND_ID)
            self.assertEqual(changed.rsplit("-", 1)[0], value.rsplit("-", 1)[0])

    def test_all_zero_group(self):
        self.assertEqual(package_ad.tampered_id("10.23/AAAA-AAAA-AAAA-AAAA-0000"),
                         "10.23/AAAA-AAAA-AAAA-AAAA-FFFF")


class ClearOutputs(unittest.TestCase):
    def test_removes_only_what_the_script_writes(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            out, bridge_dir = tmp / "out", tmp / "bridge"
            for v in ("legit", "tampered", "default"):
                (out / v).mkdir(parents=True)
                (out / v / "index.m3u8").write_text("x")
            (out / "ad.json").write_text("{}")
            (out / "mezzanine.mp4").write_text("keep me")   # e.g. --out media_src
            (out / "other").mkdir()
            for d in (bridge_dir, bridge_dir / "legit", bridge_dir / "tampered"):
                d.mkdir(parents=True, exist_ok=True)
                (d / "hand_ids.json").write_text("{}")
            (bridge_dir / "svta2053.json").write_text("{}")
            c2pa = tmp / "c2pa"
            c2pa.mkdir()
            manifest = package_ad.manifest_path(c2pa, "QLAB0000001H")
            manifest.write_bytes(b"x")
            (c2pa / "QLAB0000002H.c2pa").write_bytes(b"another ad's")
            wm_manifest = package_ad.softbinding.repo_path(c2pa, "3fa9c1")
            wm_manifest.parent.mkdir()
            wm_manifest.write_bytes(b"x")
            (wm_manifest.parent / "0000ab.c2pa").write_bytes(b"another ad's")

            package_ad.clear_outputs(bridge_dir, out, ADS, manifest, wm_manifest)

            self.assertEqual(sorted(p.name for p in out.iterdir()), ["mezzanine.mp4", "other"])
            self.assertEqual(list(bridge_dir.rglob("*.json")), [])
            self.assertEqual(sorted(p.name for p in c2pa.iterdir()), ["QLAB0000002H.c2pa", "watermark"])
            self.assertEqual([p.name for p in wm_manifest.parent.iterdir()], ["0000ab.c2pa"])


class TheLastRunsWatermarkCopy(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        tmp = Path(self.tmp.name)
        self.out, self.bridge_dir, self.c2pa = tmp / "out", tmp / "bridge", tmp / "c2pa"
        self.out.mkdir()
        self.manifest = package_ad.manifest_path(self.c2pa, "QLAB0000001H")
        self.old = package_ad.softbinding.repo_path(self.c2pa, "3fa9c1")
        self.old.parent.mkdir(parents=True)
        self.old.write_bytes(b"the last run's")
        (self.out / "ad.json").write_text(json.dumps({"watermark": {"id": "3fa9c1", "manifest": "watermark/3fa9c1.c2pa"}}))

    def tearDown(self):
        self.tmp.cleanup()

    def test_is_removed_by_any_run_even_one_refused_before_reading_its_own(self):
        package_ad.clear_outputs(self.bridge_dir, self.out, ADS, self.manifest)
        self.assertFalse(self.old.exists())

    def test_an_id_the_last_run_used_is_free_another_ads_is_taken(self):
        self.assertFalse(package_ad.wm_taken(self.old, self.out, self.c2pa))
        other = package_ad.softbinding.repo_path(self.c2pa, "0000ab")
        self.assertFalse(package_ad.wm_taken(other, self.out, self.c2pa))   # nothing there
        other.write_bytes(b"another ad's")
        self.assertTrue(package_ad.wm_taken(other, self.out, self.c2pa))
        self.assertFalse(package_ad.wm_taken(None, self.out, self.c2pa))


class WriteManifest(unittest.TestCase):
    """c2patool stands in: it writes the ingredient report where it is told."""

    def fake_c2patool(self, writes_manifest=True):
        calls = []

        def run(cmd, **kwargs):
            calls.append(cmd)
            report = Path(cmd[cmd.index("--output") + 1])
            report.mkdir()
            (report / "ingredient.json").write_text("{}")
            if writes_manifest:
                (report / "manifest_data.c2pa").write_bytes(b"\x00\x00jumb signed store")
        run.calls = calls
        return run

    def test_one_file_per_ad_id(self):
        self.assertEqual(package_ad.manifest_path(Path("out/c2pa"), "QLAB0000001H"),
                         Path("out/c2pa/QLAB0000001H.c2pa"))

    def test_the_store_as_c2patool_extracted_it(self):
        run = self.fake_c2patool()
        with tempfile.TemporaryDirectory() as tmp:
            dst = Path(tmp) / "c2pa" / "QLAB0000001H.c2pa"
            package_ad.write_manifest("signed_ad.mp4", dst, run=run)
            self.assertEqual(dst.read_bytes(), b"\x00\x00jumb signed store")
        self.assertEqual(run.calls[0][:3], ["c2patool", "signed_ad.mp4", "--ingredient"])

    def test_no_manifest_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            dst = Path(tmp) / "QLAB0000001H.c2pa"
            with self.assertRaises(RuntimeError):
                package_ad.write_manifest("unsigned.mp4", dst, run=self.fake_c2patool(writes_manifest=False))
            self.assertFalse(dst.exists())


class MissingTools(unittest.TestCase):
    @staticmethod
    def missing(cmd, **kwargs):
        raise FileNotFoundError(cmd[0])

    def test_no_ffmpeg_is_a_failure(self):
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(package_ad.Failed) as e:
            package_ad.encode("signed_ad.mp4", Path(tmp), run=self.missing)
        self.assertEqual(str(e.exception), "ffmpeg is not on the PATH")

    def test_no_c2patool_is_a_failure(self):
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(package_ad.Failed) as e:
            package_ad.write_manifest("signed_ad.mp4", Path(tmp) / "m.c2pa", run=self.missing)
        self.assertEqual(str(e.exception), "c2patool is not on the PATH")


class FfmpegWarnings(unittest.TestCase):
    """ffmpeg can meet damaged video and still exit 0: what it says is shown."""

    @staticmethod
    def encode(encode_says="", cut_says=""):
        """What encode() writes to stderr when each ffmpeg run succeeds saying this."""
        def run(cmd, **kwargs):
            says = cut_says if "hls" in cmd else encode_says
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr=says)

        err = io.StringIO()
        with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stderr(err):
            package_ad.encode("signed_ad.mp4", Path(tmp), run=run)
        return err.getvalue()

    def test_the_encodes_are_shown(self):
        self.assertEqual(self.encode(encode_says="error while decoding MB 3 4\nconcealing errors\n"),
                         "ffmpeg (the encode):\nerror while decoding MB 3 4\nconcealing errors\n")

    def test_the_hls_cuts_are_shown(self):
        self.assertEqual(self.encode(cut_says="Non-monotonic DTS\n"),
                         "ffmpeg (the HLS cut):\nNon-monotonic DTS\n")

    def test_a_clean_run_says_nothing(self):
        self.assertEqual(self.encode(), "")


class WriteBridgeOutput(unittest.TestCase):
    HAND = {"type01": "10.23/AAAA-AAAA-AAAA-AAAA-0001", "type02": "10.23/AAAA-AAAA-AAAA-AAAA-0002",
            "type04": "10.23/AAAA-AAAA-AAAA-AAAA-0004"}

    def test_each_changed_ad_gets_its_own_changed_id_and_no_other(self):
        hand_ids = {"ad_id": "QLAB0000001H", "hand": dict(self.HAND), "resolver": "https://doi.org/",
                    "source": {"file": "signed_ad.mp4", "duration": 78.047}}
        ads = {**ADS, "other": "type01"}
        with tempfile.TemporaryDirectory() as tmp:
            bridge_dir = Path(tmp)
            package_ad.write_bridge_output(bridge_dir, hand_ids, {"payload": {}}, ads)

            def read(*parts):
                return json.loads(bridge_dir.joinpath(*parts, "hand_ids.json").read_text())
            self.assertEqual(read(), hand_ids)
            self.assertEqual(read("legit"), hand_ids)
            for name, changed in (("tampered", "type04"), ("other", "type01")):
                ad = read(name)
                self.assertNotEqual(ad["hand"][changed], self.HAND[changed])
                # Everything else is the legit ad's: the other IDs, the Ad-ID, the media, the duration
                self.assertEqual({**ad, "hand": {**ad["hand"], changed: self.HAND[changed]}}, hand_ids)
            # Only the default ad has a svta2053.json: nothing reads one of a named ad
            self.assertEqual(sorted(p.relative_to(bridge_dir).as_posix() for p in bridge_dir.rglob("*.json")),
                             ["hand_ids.json", "legit/hand_ids.json", "other/hand_ids.json",
                              "svta2053.json", "tampered/hand_ids.json"])
        self.assertEqual(hand_ids["hand"], self.HAND)  # the legit IDs are not touched


class TagSegments(unittest.TestCase):
    def test_every_segment_of_the_playlist_carries_the_payload(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "index.m3u8").write_text(FFMPEG_PLAYLIST)
            for name in ("seg_000.ts", "seg_001.ts"):
                (folder / name).write_bytes(tiny_ts())
            self.assertEqual(package_ad.tag_segments(folder, PAYLOAD), 2)
            for name in ("seg_000.ts", "seg_001.ts"):
                self.assertEqual(id3ts.read((folder / name).read_bytes()), [PAYLOAD])

    def test_a_missing_segment_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "index.m3u8").write_text(FFMPEG_PLAYLIST)
            (folder / "seg_000.ts").write_bytes(tiny_ts())
            with self.assertRaises(FileNotFoundError):
                package_ad.tag_segments(folder, PAYLOAD)


def fake_encode(src, out_dir):
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "ad.mp4").write_bytes(b"mp4")
    (out_dir / "index.m3u8").write_text(FFMPEG_PLAYLIST)
    for name in ("seg_000.ts", "seg_001.ts"):
        (out_dir / name).write_bytes(tiny_ts())


def fake_write_manifest(mezzanine, dst, run=None):
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(b"signed store")


def run_package(out, c2pa_dir, wm=None, ads=ADS):
    """package() with the encode and c2patool replaced: no media, no tools."""
    import types
    ids = json.loads((Path(package_ad.ROOT) / "ids.json").read_text(encoding="utf-8"))
    hand = {"type01": "10.23/AAAA-AAAA-AAAA-AAAA-0001", "type02": "10.23/AAAA-AAAA-AAAA-AAAA-0002",
            "type04": "10.23/AAAA-AAAA-AAAA-AAAA-0004"}
    hand_ids = {"hand": hand, "source": {"file": "signed_ad.mp4", "sha256": "x"}}
    attrs = {"DURATION": 8.0, "CLASS": "urn:svta:advertising-wg:ad-creative-signaling",
             package_ad.svta2053.ATTRIBUTE: PAYLOAD}
    with mock.patch.object(package_ad, "encode", fake_encode), \
            mock.patch.object(package_ad, "write_manifest", fake_write_manifest):
        args = types.SimpleNamespace(mezzanine="signed_ad.mp4", ad_id="QLAB0000001H")
        package_ad.package(args, ids, ads, out, hand_ids, attrs, c2pa_dir / "QLAB0000001H.c2pa", wm)


class PackageWritesTheManifestUnderTheWatermark(unittest.TestCase):
    def test_the_same_file_under_its_watermark_id(self):
        with tempfile.TemporaryDirectory() as tmp:
            out, c2pa = Path(tmp) / "ad", Path(tmp) / "c2pa"
            wm = {"id": "3fa9c1", "manifest": package_ad.softbinding.repo_path(c2pa, "3fa9c1")}
            run_package(out, c2pa, wm)
            self.assertEqual((c2pa / "watermark" / "3fa9c1.c2pa").read_bytes(),
                             (c2pa / "QLAB0000001H.c2pa").read_bytes())
            ad = json.loads((out / "ad.json").read_text(encoding="utf-8"))
            self.assertEqual(ad["watermark"], {"id": "3fa9c1", "manifest": "watermark/3fa9c1.c2pa"})

    def test_nothing_more_without_a_watermark(self):
        with tempfile.TemporaryDirectory() as tmp:
            out, c2pa = Path(tmp) / "ad", Path(tmp) / "c2pa"
            run_package(out, c2pa)
            self.assertEqual([p.name for p in c2pa.iterdir()], ["QLAB0000001H.c2pa"])
            self.assertIsNone(json.loads((out / "ad.json").read_text(encoding="utf-8"))["watermark"])


class PackageTagsTheSegments(unittest.TestCase):
    """package() with the encode and c2patool replaced: no media, no tools."""

    def test_the_segments_carry_the_payload_of_the_legit_playlist(self):
        legit_b64 = PAYLOAD
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            run_package(out, out)
            playlist = (out / "legit" / "index.m3u8").read_text()
            self.assertIn(f'X-AD-CREATIVE-SIGNALING="{legit_b64}"', playlist)
            for name in ("seg_000.ts", "seg_001.ts"):
                self.assertEqual(id3ts.read((out / "legit" / name).read_bytes()), [legit_b64])
            # the tampered playlist points at those same segments, with another payload
            tampered = (out / "tampered" / "index.m3u8").read_text()
            self.assertIn("../legit/seg_000.ts", tampered)
            self.assertNotIn(f'X-AD-CREATIVE-SIGNALING="{legit_b64}"', tampered)


def identifiers(playlist):
    """The payload of a playlist's X-AD-CREATIVE-SIGNALING, as {scheme: value}."""
    b64 = re.search(r'X-AD-CREATIVE-SIGNALING="([^"]+)"', playlist).group(1)
    return {i["scheme"]: i["value"] for i in json.loads(base64.b64decode(b64))["identifiers"]}


class PackageEveryListedAd(unittest.TestCase):
    """An ad added to demo_ads (ids.json) is packaged, with no other change."""

    def test_each_ad_has_its_mp4_and_playlist_with_only_its_own_id_changed(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            run_package(out, out, ads={**ADS, "other": "type01", "copy": None})
            playlists = {ad: (out / ad / "index.m3u8").read_text()
                         for ad in ("legit", "tampered", "other", "copy", "default")}
            for ad, playlist in playlists.items():
                self.assertEqual((out / ad / "ad.mp4").read_bytes(), b"mp4")
                self.assertIn("seg_000.ts" if ad == "legit" else "../legit/seg_000.ts", playlist.splitlines())
            for ad in ("copy", "default"):
                self.assertEqual(playlists[ad].replace("../legit/", ""), playlists["legit"])
            # tampered and other differ from each other in just the two IDs they change
            tampered, other = identifiers(playlists["tampered"]), identifiers(playlists["other"])
            self.assertEqual({s for s in tampered if tampered[s] != other[s]},
                             {"urn:hand-id:type01", "urn:hand-id:type04"})
            self.assertEqual(tampered["urn:hand-id:type01"], "10.23/AAAA-AAAA-AAAA-AAAA-0001")
            self.assertEqual(other["urn:hand-id:type04"], "10.23/AAAA-AAAA-AAAA-AAAA-0004")

    def test_an_ad_taken_off_the_list_stops_being_servable(self):
        with tempfile.TemporaryDirectory() as tmp:
            out, bridge_dir = Path(tmp) / "ad", Path(tmp) / "bridge"
            run_package(out, out, ads={**ADS, "other": "type01"})
            (bridge_dir / "other").mkdir(parents=True)
            (bridge_dir / "other" / "hand_ids.json").write_text("{}")
            package_ad.clear_outputs(bridge_dir, out, ADS)
            self.assertFalse((bridge_dir / "other" / "hand_ids.json").exists())
            self.assertFalse((out / "other").exists())

    def test_it_stops_being_servable_also_without_the_last_run_s_ad_json(self):
        # Another --out, or ad.json deleted: out/bridge/ is the same one, and
        # it is what the ad server reads
        with tempfile.TemporaryDirectory() as tmp:
            out, bridge_dir = Path(tmp) / "another-out", Path(tmp) / "bridge"
            hand_ids = {"hand": WriteBridgeOutput.HAND}
            package_ad.write_bridge_output(bridge_dir, hand_ids, {"payload": {}}, {**ADS, "other": "type01"})
            (bridge_dir / "content").mkdir()
            (bridge_dir / "content" / "content_ids.json").write_text("{}")
            package_ad.clear_outputs(bridge_dir, out, ADS)
            # Only the programme's output is left: it is not an ad
            self.assertEqual([p.relative_to(bridge_dir).as_posix() for p in bridge_dir.rglob("*.json")],
                             ["content/content_ids.json"])

    def test_an_ad_json_that_names_no_ad_removes_nothing_else(self):
        for previous in ({"../keep": {}, "content": {}}, ["../keep"], None):
            with self.subTest(previous), tempfile.TemporaryDirectory() as tmp:
                out, bridge_dir = Path(tmp) / "ad", Path(tmp) / "bridge"
                (Path(tmp) / "keep").mkdir()
                (out / "content").mkdir(parents=True)
                (out / "ad.json").write_text(json.dumps({"ads": previous}))
                package_ad.clear_outputs(bridge_dir, out, ADS)
                self.assertTrue((Path(tmp) / "keep").is_dir())
                self.assertTrue((out / "content").is_dir())


class Main(unittest.TestCase):
    """
    main() with the bridge (c2patool, ffprobe) and the packaging (ffmpeg,
    c2patool) replaced: each way it ends, and what it leaves in the three
    output folders. Every run starts with the outputs of a previous one.
    """
    HAND = WriteBridgeOutput.HAND

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.out, self.c2pa, self.bridge = self.tmp / "ad", self.tmp / "c2pa", self.tmp / "bridge"
        # A repository with no out/ yet: a run given the three folders leaves it
        # so. Its list of ads is the tests', whatever the demo's is.
        self.root = self.tmp / "repo"
        self.root.mkdir()
        self.ids = json.loads((package_ad.ROOT / "ids.json").read_text(encoding="utf-8"))
        self.lists({name: {"changed": changed} for name, changed in ADS.items()})
        self.AD_ID = self.ids["ad_id"]["id"]  # the default --ad-id, which names the manifest
        patch = mock.patch.object(package_ad, "ROOT", self.root)
        patch.start()
        self.addCleanup(patch.stop)
        self.previous_run()

    def lists(self, ads):
        """The repository's ids.json, with these demo_ads."""
        (self.root / "ids.json").write_text(json.dumps({**self.ids, "demo_ads": ads}), encoding="utf-8")

    def previous_run(self):
        for f in (self.bridge / "hand_ids.json", self.bridge / "svta2053.json",
                  self.bridge / "legit" / "hand_ids.json", self.bridge / "tampered" / "hand_ids.json",
                  self.out / "legit" / "index.m3u8", self.out / "tampered" / "index.m3u8",
                  self.out / "default" / "index.m3u8", self.out / "ad.json",
                  self.c2pa / f"{self.AD_ID}.c2pa"):
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text("from the previous run")

    def left(self):
        """What is in the three output folders, and whether the repository got an out/."""
        files = sorted(p.relative_to(self.tmp).as_posix()
                       for d in (self.out, self.c2pa, self.bridge) if d.exists()
                       for p in d.rglob("*") if p.is_file())
        self.assertFalse((self.root / "out").exists(), "a run with the three folders wrote to the repository")
        return files

    def verified(self, hand=None, duration=78.083, soft=None):
        """What the bridge would return for a trusted mezzanine."""
        hand_ids = {"ad_id": self.AD_ID, "hand": hand or self.HAND, "resolver": "https://doi.org/",
                    "source": {"file": "signed_ad.mp4", "sha256": "0" * 64, "duration": duration,
                               "c2pa": {"validation_state": "Valid", "signer": "Test Signer",
                                        "untrusted_cert": False, "hand_ids_from": "active manifest"}}}
        svta = {"daterange_attributes": {"CLASS": "urn:test", "X-AD-CREATIVE-SIGNALING": "QUJD",
                                         "DURATION": duration}}
        return lambda mezzanine, ad_id, cfg: (hand_ids, svta, store(soft))

    def packs(self, args, ids, ads, out, hand_ids, attrs, manifest, wm=None):
        """The packaging, writing what package() writes; the bridge output must not be there yet."""
        self.assertEqual([p for p in self.bridge.rglob("*") if p.is_file()], [],
                         "the bridge output is there before the packaging is done")
        for name in (*ads, "default"):
            (out / name).mkdir(parents=True, exist_ok=True)
            (out / name / "index.m3u8").write_text("#EXTM3U\n")
        (out / "ad.json").write_text(json.dumps({"watermark": {"id": wm["id"]} if wm else None}))
        manifest.parent.mkdir(parents=True, exist_ok=True)
        manifest.write_bytes(b"store")
        if wm:
            wm["manifest"].parent.mkdir(parents=True, exist_ok=True)
            wm["manifest"].write_bytes(b"store")
        return 20

    def main(self, verify, pack=None, *extra):
        argv = ["signed_ad.mp4", "--out", str(self.out), "--c2pa-out", str(self.c2pa),
                "--bridge-out", str(self.bridge), *extra]
        # A real text stream: main() reconfigures stdout to UTF-8, as on Windows
        stdout, stderr = io.TextIOWrapper(io.BytesIO(), encoding="utf-8"), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            try:
                package_ad.main(argv, verify=verify, pack=pack or self.packs)
            finally:
                stdout.flush()
                self.printed = stdout.buffer.getvalue().decode("utf-8") + stderr.getvalue()

    def exits(self, code, verify, pack=None, *extra):
        with self.assertRaises(SystemExit) as e:
            self.main(verify, pack, *extra)
        self.assertEqual(e.exception.code, code, self.printed)

    def test_a_packaged_ad_with_the_bridge_output_written_last(self):
        self.main(self.verified(soft=ours()))
        self.assertEqual(self.left(), [
            "ad/ad.json", "ad/default/index.m3u8", "ad/legit/index.m3u8", "ad/tampered/index.m3u8",
            "bridge/hand_ids.json", "bridge/legit/hand_ids.json", "bridge/svta2053.json",
            "bridge/tampered/hand_ids.json", f"c2pa/{self.AD_ID}.c2pa", "c2pa/watermark/3fa9c1.c2pa"])
        self.assertIn("20 segments", self.printed)

    def test_an_untrusted_mezzanine_exits_2_and_leaves_nothing(self):
        def untrusted(*a):
            raise package_ad.extract_hand.NotTrusted("invalid manifest: assertion.dataHash.mismatch")
        self.exits(2, untrusted)
        self.assertEqual(self.left(), [])
        self.assertIn("assertion.dataHash.mismatch", self.printed)

    def test_an_ad_that_changes_an_id_the_manifest_has_not_exits_1_and_leaves_nothing(self):
        self.exits(1, self.verified(hand={k: v for k, v in self.HAND.items() if k != "type04"}))
        self.assertEqual(self.left(), [])
        self.assertIn("no type04", self.printed)

    def test_a_list_of_ads_that_is_wrong_exits_1_before_the_bridge_and_leaves_nothing_servable(self):
        self.lists({"tampered": {"changed": "type04"}})
        self.exits(1, lambda *a: self.fail("the bridge ran"))
        # With no list, only the ads ad.json names have their folder removed;
        # with no bridge output and no manifest, none is served
        self.assertEqual([f for f in self.left() if not f.startswith("ad/")], [])
        self.assertIn("demo_ads in ids.json needs", self.printed)

    def test_no_duration_exits_1_and_leaves_nothing(self):
        self.exits(1, self.verified(duration=None))
        self.assertEqual(self.left(), [])
        self.assertIn("duration", self.printed)

    def test_a_malformed_soft_binding_exits_1_and_leaves_nothing(self):
        self.exits(1, self.verified(soft={"alg": ours()["alg"], "blocks": []}))
        self.assertEqual(self.left(), [])
        self.assertIn("soft binding is malformed", self.printed)

    def test_a_watermark_id_of_another_ad_exits_1_and_leaves_only_that_ad_s_manifest(self):
        other = self.c2pa / "watermark" / "3fa9c1.c2pa"
        other.parent.mkdir(parents=True)
        other.write_bytes(b"another ad")
        self.exits(1, self.verified(soft=ours()))
        self.assertEqual(self.left(), ["c2pa/watermark/3fa9c1.c2pa"])
        self.assertEqual(other.read_bytes(), b"another ad")
        self.assertIn("3fa9c1", self.printed)

    def test_a_failed_packaging_leaves_nothing_and_says_why(self):
        def breaks(args, ids, ads, out, hand_ids, attrs, manifest, wm=None):
            (out / "legit").mkdir(parents=True, exist_ok=True)
            (out / "legit" / "seg_000.ts").write_bytes(b"half")
            raise RuntimeError("ffmpeg failed")
        with self.assertRaisesRegex(RuntimeError, "ffmpeg failed"):
            self.main(self.verified(soft=ours()), breaks)
        self.assertEqual(self.left(), [])
        self.assertIn("Packaging failed", self.printed)

    def test_a_missing_tool_in_the_bridge_exits_1_and_leaves_nothing(self):
        def no_c2patool(*a):
            raise package_ad.Failed("c2patool is not on the PATH")
        self.exits(1, no_c2patool)
        self.assertEqual(self.left(), [])
        self.assertIn("c2patool is not on the PATH", self.printed)

    def test_any_other_failure_of_the_bridge_leaves_nothing(self):
        def breaks(*a):
            raise RuntimeError("unexpected")
        with self.assertRaisesRegex(RuntimeError, "unexpected"):
            self.main(breaks)
        self.assertEqual(self.left(), [])

    def test_a_missing_tool_in_the_packaging_exits_1_and_leaves_nothing(self):
        def no_ffmpeg(args, ids, ads, out, hand_ids, attrs, manifest, wm=None):
            (out / "legit").mkdir(parents=True, exist_ok=True)
            raise package_ad.Failed("ffmpeg is not on the PATH")
        self.exits(1, self.verified(soft=ours()), no_ffmpeg)
        self.assertEqual(self.left(), [])
        self.assertIn("ffmpeg is not on the PATH", self.printed)

    def test_a_bridge_output_written_halfway_is_removed(self):
        def half(bridge_dir, *a):
            package_ad.bridge.write_json(bridge_dir / "hand_ids.json", {"half": True})
            raise OSError("no space left on device")
        with mock.patch.object(package_ad, "write_bridge_output", side_effect=half), \
                self.assertRaisesRegex(OSError, "no space"):
            self.main(self.verified(soft=ours()))
        self.assertEqual(self.left(), [])

    def test_the_bridge_output_defaults_to_the_repository_s(self):
        args = package_ad.arguments(self.ids, ["signed_ad.mp4"])
        self.assertEqual(Path(args.bridge_out), self.root / "out" / "bridge")


if __name__ == "__main__":
    unittest.main()
