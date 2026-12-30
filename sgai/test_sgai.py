"""
Tests for the SGAI playlists. No network and no video: a hand-written content
playlist with the break as content/make_stream.py writes it.

  python -m unittest discover sgai
"""

import json
import os
import re
import sys
import tempfile
import unittest
from unittest import mock
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_sgai  # noqa: E402

CONTENT = """#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:9
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:00.000Z
#EXTINF:6.000000,
seg_0000.ts
#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:06.000Z
#EXT-X-DATERANGE:ID="break-1",START-DATE="2026-01-01T00:00:06.000Z",DURATION=13.500,SCTE35-OUT=0xFC30
#EXTINF:6.000000,
seg_0001.ts
#EXTINF:7.500000,
seg_0002.ts
#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:19.500Z
#EXT-X-DATERANGE:ID="break-1",START-DATE="2026-01-01T00:00:06.000Z",END-DATE="2026-01-01T00:00:19.500Z",SCTE35-IN=0xFC30
#EXTINF:6.000000,
seg_0003.ts
#EXT-X-ENDLIST
"""
VAST2SGAI = "https://vast2sgai.example/"
VAST = "https://adserver.example/vast"
EIDR = "10.5240/AAAA-AAAA-AAAA-AAAA-AAAA-C"  # placeholder, not the programme's
CAST = ["10.23/AAAA-AAAA-AAAA-AAAA-0011", "10.23/AAAA-AAAA-AAAA-AAAA-0012"]  # placeholders
ROOT = Path(__file__).resolve().parent.parent


def interstitials(text):
    return [make_sgai.attributes(l) for l in text.splitlines()
            if l.startswith("#EXT-X-DATERANGE:") and make_sgai.INTERSTITIAL in l]


class AssetListUrl(unittest.TestCase):
    def test_vasturl_is_encoded_and_carries_the_ad(self):
        url = make_sgai.asset_list_url(VAST2SGAI, VAST, "tampered")
        parts = urlsplit(url)
        self.assertEqual(f"{parts.scheme}://{parts.netloc}{parts.path}",
                         "https://vast2sgai.example/api/asset-list")
        self.assertEqual(parse_qs(parts.query), {"vasturl": [f"{VAST}?ad=tampered"]})
        self.assertNotIn("?ad=", parts.query)  # encoded, not a second query

    def test_vast_with_its_own_query(self):
        url = make_sgai.asset_list_url(VAST2SGAI, f"{VAST}?x=1", "legit")
        self.assertEqual(parse_qs(urlsplit(url).query)["vasturl"], [f"{VAST}?x=1&ad=legit"])

    def test_the_programme_cast_goes_in_the_vast_url(self):
        # For the ad server to pick the ad whose actor is in it (#164)
        url = make_sgai.asset_list_url(VAST2SGAI, VAST, "legit", CAST)
        [vasturl] = parse_qs(urlsplit(url).query)["vasturl"]
        self.assertEqual(parse_qs(urlsplit(vasturl).query), {"ad": ["legit"], "cast": [",".join(CAST)]})
        self.assertNotIn("10.23/", url)  # inside vasturl, encoded


class SgaiPlaylist(unittest.TestCase):
    def setUp(self):
        self.asset_list = make_sgai.asset_list_url(VAST2SGAI, VAST, "legit")
        self.text = make_sgai.sgai_playlist(CONTENT, self.asset_list)

    def test_one_interstitial_with_the_break_timing(self):
        [i] = interstitials(self.text)
        self.assertEqual(i["ID"], "break-1-sgai")
        self.assertEqual(i["START-DATE"], "2026-01-01T00:00:06.000Z")
        self.assertEqual(i["DURATION"], "13.500")
        self.assertEqual(i["X-ASSET-LIST"], self.asset_list)
        # Resume after the whole break (the bars), not after the ad
        self.assertEqual(i["X-RESUME-OFFSET"], "13.500")
        # The ad can't be skipped: a seek past the break plays it first
        self.assertEqual(i["X-RESTRICT"], "JUMP")

    def test_right_after_the_break_tag(self):
        lines = self.text.splitlines()
        at = next(n for n, l in enumerate(lines) if "SCTE35-OUT=" in l)
        self.assertIn(make_sgai.INTERSTITIAL, lines[at + 1])
        self.assertTrue(lines[at + 2].startswith("#EXTINF:"))

    def test_the_rest_is_the_content_unchanged(self):
        without = [l for l in self.text.splitlines() if make_sgai.INTERSTITIAL not in l]
        self.assertEqual(without, CONTENT.splitlines())

    def test_no_hand_ids(self):
        self.assertNotIn("X-AD-CREATIVE-SIGNALING", self.text)
        self.assertNotIn("10.23/", self.text)
        # The programme's cast only inside the VAST URL, for the ad server
        text = make_sgai.sgai_playlist(CONTENT, make_sgai.asset_list_url(VAST2SGAI, VAST, "legit", CAST))
        self.assertNotIn("10.23/", text)
        [i] = interstitials(text)
        self.assertEqual(set(i), {"ID", "CLASS", "START-DATE", "DURATION", "X-ASSET-LIST",
                                  "X-RESUME-OFFSET", "X-RESTRICT"})

    def test_the_programme_eidr_on_the_interstitial(self):
        # The content playlist places the ad, so it says which programme the
        # ad plays in. The ad's own playlist doesn't (CONTRACTS.md, contract 3)
        [i] = interstitials(make_sgai.sgai_playlist(CONTENT, self.asset_list, eidr=EIDR))
        self.assertEqual(i["X-CONTENT-EIDR"], EIDR)
        # Without one the interstitial has no such attribute
        [i] = interstitials(self.text)
        self.assertNotIn("X-CONTENT-EIDR", i)

    def main(self, *extra, content_ids=None):
        """
        Runs make_sgai.py on CONTENT; returns the interstitial of legit.m3u8.
        content_ids: what the bridge wrote for the programme (written to a
        temporary content_ids.json, the default path), or None for no file.
        """
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        content = Path(tmp.name) / "media.m3u8"
        content.write_text(CONTENT, encoding="utf-8")
        default = Path(tmp.name) / "bridge" / "content" / "content_ids.json"
        if content_ids is not None:
            default.parent.mkdir(parents=True)
            default.write_text(json.dumps(content_ids), encoding="utf-8")
        argv = ["make_sgai.py", str(content), "--vast2sgai", VAST2SGAI, "--vast", VAST,
                "--ads", "legit", "--out", tmp.name, *extra]
        with mock.patch.object(sys, "argv", argv), mock.patch.object(make_sgai, "CONTENT_IDS", default), \
                mock.patch("builtins.print") as self.printed:
            make_sgai.main()
        [i] = interstitials((Path(tmp.name) / "legit.m3u8").read_text(encoding="utf-8"))
        return i

    def test_by_default_one_playlist_per_ad_of_ids_json(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        tmp = Path(tmp.name)
        (tmp / "media.m3u8").write_text(CONTENT, encoding="utf-8")
        ads = {"legit": {"changed": None}, "tampered": {"changed": "type04"}, "other": {"changed": "type01"}}
        (tmp / "ids.json").write_text(json.dumps({"demo_ads": ads}), encoding="utf-8")
        argv = ["make_sgai.py", str(tmp / "media.m3u8"), "--vast2sgai", VAST2SGAI, "--vast", VAST,
                "--content-ids", str(tmp / "none.json"), "--out", str(tmp / "sgai")]
        with mock.patch.object(sys, "argv", argv), mock.patch.object(make_sgai, "IDS_JSON", tmp / "ids.json"), \
                mock.patch("builtins.print"):
            make_sgai.main()
        self.assertEqual({p.name for p in (tmp / "sgai").iterdir()}, {f"{ad}.m3u8" for ad in ads})
        [i] = interstitials((tmp / "sgai" / "other.m3u8").read_text(encoding="utf-8"))
        self.assertEqual(self.vast_url(i), {"ad": ["other"]})

    def test_by_default_the_eidr_is_the_bridge_s(self):
        # From the programme's signed mezzanine, through the bridge: never typed in
        self.assertEqual(make_sgai.CONTENT_IDS, ROOT / "out" / "bridge" / "content" / "content_ids.json")
        self.assertEqual(self.main(content_ids={"eidr": EIDR, "cast": []})["X-CONTENT-EIDR"], EIDR)

    def test_the_content_ids_of_the_content_given(self):
        # Each content has its own EIDR: the one it is written for
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        other = Path(tmp.name) / "content_ids.json"
        other.write_text(json.dumps({"eidr": EIDR}), encoding="utf-8")
        i = self.main("--content-ids", str(other), content_ids={"eidr": "10.5240/BBBB-BBBB-BBBB-BBBB-BBBB-D"})
        self.assertEqual(i["X-CONTENT-EIDR"], EIDR)

    def test_no_bridge_output_places_the_ad_without_an_eidr_and_says_so(self):
        self.assertNotIn("X-CONTENT-EIDR", self.main())
        said = " ".join(str(c.args[0]) for c in self.printed.call_args_list if c.kwargs.get("file") is sys.stderr)
        self.assertIn("bridge.py --content", said)

    def vast_url(self, interstitial):
        [asset_list] = [interstitial["X-ASSET-LIST"]]
        [vasturl] = parse_qs(urlsplit(asset_list).query)["vasturl"]
        return parse_qs(urlsplit(vasturl).query)

    def test_the_cast_of_the_bridge_in_the_vast_url(self):
        i = self.main(content_ids={"eidr": EIDR, "cast": [{"type01": c} for c in CAST]})
        self.assertEqual(self.vast_url(i), {"ad": ["legit"], "cast": [",".join(CAST)]})
        # An empty cast, or no bridge output: no cast in the ad call
        self.assertEqual(self.vast_url(self.main(content_ids={"eidr": EIDR, "cast": []})), {"ad": ["legit"]})
        self.assertEqual(self.vast_url(self.main()), {"ad": ["legit"]})
        said = " ".join(str(c.args[0]) for c in self.printed.call_args_list if c.kwargs.get("file") is sys.stderr)
        self.assertIn("no cast", said)

    def test_refuses_what_is_not_a_cast(self):
        too_many = [{"type01": f"10.23/AAAA-AAAA-AAAA-AAAA-{n:04d}"} for n in range(make_sgai.MAX_CAST + 1)]
        for cast in ("x", [CAST[0]], [{"type02": CAST[0]}], [{"type01": "x"}], [{"type01": CAST[0] + "\n"}],
                     [{"type01": 'x",X-RESTRICT="NONE'}], too_many):
            with self.subTest(cast=str(cast)[:40]), self.assertRaises(ValueError):
                self.main(content_ids={"eidr": EIDR, "cast": cast})

    def test_refuses_what_is_not_an_eidr(self):
        for eidr in ("10.23/AAAA-AAAA-AAAA-AAAA-0001", "10.5240/AAAA", 'x",X-RESTRICT="NONE', EIDR + "\n", None, 5):
            with self.subTest(eidr=eidr), self.assertRaises(ValueError):
                self.main(content_ids={"eidr": eidr})

    def test_by_default_out_sgai_of_the_repository_from_any_folder(self):
        # upload.sh looks for out/sgai at the repository's root
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root, elsewhere = Path(tmp.name) / "repo", Path(tmp.name) / "elsewhere"
        root.mkdir()
        elsewhere.mkdir()
        content = Path(tmp.name) / "media.m3u8"
        content.write_text(CONTENT, encoding="utf-8")
        argv = ["make_sgai.py", str(content), "--vast2sgai", VAST2SGAI, "--vast", VAST, "--ads", "legit"]
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(elsewhere)
        with mock.patch.object(make_sgai, "ROOT", root), mock.patch.object(sys, "argv", argv), \
                mock.patch.object(make_sgai, "CONTENT_IDS", root / "none.json"), mock.patch("builtins.print"):
            make_sgai.main()
        self.assertTrue((root / "out" / "sgai" / "legit.m3u8").is_file())
        self.assertFalse((elsewhere / "out").exists())

    def test_segments_base(self):
        text = make_sgai.sgai_playlist(CONTENT, self.asset_list, "../content/")
        segs = [l for l in text.splitlines() if l and not l.startswith("#")]
        self.assertEqual(segs[0], "../content/seg_0000.ts")
        text = make_sgai.sgai_playlist(CONTENT, self.asset_list, "https://cdn.example/content/")
        segs = [l for l in text.splitlines() if l and not l.startswith("#")]
        self.assertEqual(segs[-1], "https://cdn.example/content/seg_0003.ts")

    def test_one_interstitial_per_break(self):
        two = CONTENT.replace("seg_0003.ts\n", (
            "seg_0003.ts\n"
            '#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:25.500Z\n'
            '#EXT-X-DATERANGE:ID="break-2",START-DATE="2026-01-01T00:00:25.500Z",DURATION=6.000,SCTE35-OUT=0xFC30\n'
            "#EXTINF:6.000000,\nseg_0004.ts\n"))
        ids = [i["ID"] for i in interstitials(make_sgai.sgai_playlist(two, self.asset_list))]
        self.assertEqual(ids, ["break-1-sgai", "break-2-sgai"])


class SameIdsEverywhere(unittest.TestCase):
    """The copies that can't be shared: the Lambda zip carries only adserver/,
    and Terraform has its own. They say what a programme's EIDR and cast are,
    as the bridge and make_sgai.py do."""

    def test_the_ad_server(self):
        sys.path.append(str(ROOT / "adserver"))
        import server
        self.assertEqual(server.EIDR.pattern, make_sgai.EIDR.pattern)
        self.assertEqual(server.HAND_ID.pattern, make_sgai.HAND_ID.pattern)
        self.assertEqual(server.MAX_CAST, make_sgai.MAX_CAST)

    def test_terraform(self):
        tf = (ROOT / "infra" / "mediatailor.tf").read_text(encoding="utf-8")
        patterns = [p.replace("\\\\", "\\") for p in re.findall(r'regex\("([^"]+)"', tf)]
        self.assertEqual(patterns, [make_sgai.EIDR.pattern, f"^{make_sgai.HAND_ID.pattern}$"])
        self.assertIn(f"length(local.content_cast) <= {make_sgai.MAX_CAST} ", tf)


class BadInput(unittest.TestCase):
    def test_no_break(self):
        no_break = "\n".join(l for l in CONTENT.splitlines() if "DATERANGE" not in l)
        with self.assertRaises(ValueError):
            make_sgai.sgai_playlist(no_break, "x")

    def test_break_without_duration(self):
        with self.assertRaises(ValueError):
            make_sgai.sgai_playlist(CONTENT.replace("DURATION=13.500,", ""), "x")

    def test_already_has_an_interstitial(self):
        once = make_sgai.sgai_playlist(CONTENT, "x")
        with self.assertRaises(ValueError):
            make_sgai.sgai_playlist(once, "x")

    def test_multivariant_playlist(self):
        with self.assertRaises(ValueError):
            make_sgai.sgai_playlist("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmedia.m3u8\n", "x")

    def test_not_a_playlist_or_no_program_date_time(self):
        # Each half of the check on its own
        no_header = CONTENT.replace("#EXTM3U\n", "", 1)
        no_dates = "\n".join(l for l in CONTENT.splitlines() if "PROGRAM-DATE-TIME" not in l)
        for name, text in (("no #EXTM3U", no_header), ("no PROGRAM-DATE-TIME", no_dates)):
            with self.subTest(name), self.assertRaisesRegex(ValueError, "not a media playlist"):
                make_sgai.sgai_playlist(text, "x")


class SegmentUri(unittest.TestCase):
    def test_left_as_it_is(self):
        # No base, a segment with its own URL, a segment from the server root:
        # each on its own keeps the segment's URI
        for base, uri in (("", "seg_0000.ts"),
                          ("../content/", "https://cdn.example/seg_0000.ts"),
                          ("../content/", "/content/seg_0000.ts")):
            with self.subTest(base=base, uri=uri):
                self.assertEqual(make_sgai.segment_uri(base, uri), uri)

    def test_a_relative_segment_gets_the_base(self):
        self.assertEqual(make_sgai.segment_uri("../content/", "seg_0000.ts"), "../content/seg_0000.ts")
        self.assertEqual(make_sgai.segment_uri("https://cdn.example/content/", "seg_0000.ts"),
                         "https://cdn.example/content/seg_0000.ts")


if __name__ == "__main__":
    unittest.main()
