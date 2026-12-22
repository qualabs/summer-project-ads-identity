"""
Tests for the ad server. HAND IDs here are placeholders, never real ones.

  python -m unittest discover adserver
"""

import base64
import contextlib
import importlib
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from unittest import mock
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
# The pipeline's SVTA2053 module, only to check what vast.py writes: the
# Lambda zip has no pipeline/, so vast.py builds the payload itself
sys.path.append(str(Path(__file__).resolve().parent.parent / "pipeline"))
import lambda_handler  # noqa: E402
import server  # noqa: E402
import source  # noqa: E402
import svta2053  # noqa: E402
import vast  # noqa: E402

T01 = "10.23/AAAA-AAAA-AAAA-AAAA-0001"
T02 = "10.23/AAAA-AAAA-AAAA-AAAA-0002"
T04 = "10.23/AAAA-AAAA-AAAA-AAAA-0004"
EIDR = "10.5240/AAAA-AAAA-AAAA-AAAA-AAAA-C"  # placeholder, not the programme's
OTHER = "10.23/AAAA-AAAA-AAAA-AAAA-0011"  # another ad's actor
EXTRA = "10.23/AAAA-AAAA-AAAA-AAAA-0021"  # in the programme's cast, in no ad
SCHEMES = {"ad_id": "urn:test:ad-id", "type01": "urn:test:type01", "type02": "urn:test:type02",
           "type04": "urn:test:type04"}
MEDIA = {"mp4": "https://cdn.test/ad.mp4", "hls": "https://cdn.test/index.m3u8", "width": 1280, "height": 720}


def hand_ids(hand=None, seconds=78.047):
    return {
        "ad_id": "QLAB0000001H",
        "hand": hand or {"type01": T01, "type02": T02, "type04": T04},
        "resolver": "https://doi.org/",
        "source": {"file": "signed_ad.mp4", "duration": seconds},
    }


class Vast(unittest.TestCase):
    def test_follows_the_contract(self):
        root = ET.fromstring(vast.build(hand_ids(), MEDIA, SCHEMES))
        self.assertEqual(root.tag, "VAST")
        self.assertEqual(root.get("version"), "4.2")
        self.assertEqual(root.find("Ad").get("id"), "QLAB0000001H")
        self.assertEqual(root.findtext("Ad/InLine/AdSystem"), "ads-identity-demo")
        # Empty, and before Creatives, the order VAST gives the InLine.
        inline = [child.tag for child in root.find("Ad/InLine")]
        self.assertEqual(root.findtext("Ad/InLine/Impression"), "")
        self.assertLess(inline.index("Impression"), inline.index("Creatives"))

        # MediaTailor signals the Creative's id as the Ad-ID.
        self.assertEqual(root.find("Ad/InLine/Creatives/Creative").get("id"), "QLAB0000001H")
        universal = root.find("Ad/InLine/Creatives/Creative/UniversalAdId")
        self.assertEqual((universal.get("idRegistry"), universal.text), ("ad-id.org", "QLAB0000001H"))
        self.assertEqual(root.findtext("Ad/InLine/Creatives/Creative/Linear/Duration"), "00:01:18.047")

        files = root.findall("Ad/InLine/Creatives/Creative/Linear/MediaFiles/MediaFile")
        self.assertEqual([(f.get("delivery"), f.get("type"), f.text) for f in files], [
            ("progressive", "video/mp4", MEDIA["mp4"]),
            ("streaming", "application/x-mpegURL", MEDIA["hls"]),
        ])
        self.assertTrue(all(f.get("width") == "1280" and f.get("height") == "720" for f in files))

        extension = root.find("Ad/InLine/Extensions/Extension")
        self.assertEqual(extension.get("type"), "hand-id")
        self.assertEqual([(h.get("type"), h.text) for h in extension.findall("HandId")], [
            ("01", "https://doi.org/" + T01),
            ("02", "https://doi.org/" + T02),
            ("04", "https://doi.org/" + T04),
        ])

    def test_creative_signaling_carries_the_hand_ids(self):
        """What MediaTailor copies into the playlist as custom_vast_data."""
        xml = vast.build(hand_ids(), MEDIA, SCHEMES)
        extensions = ET.fromstring(xml).findall("Ad/InLine/Extensions/Extension")
        self.assertEqual([e.get("type") for e in extensions], ["hand-id", "creative_signaling"])
        b64 = extensions[1].text
        self.assertIn(f"<![CDATA[{b64}]]>", xml)
        # The HAND IDs by scheme, bare. No Ad-ID: MediaTailor writes that one.
        self.assertEqual(json.loads(base64.b64decode(b64)), {"version": 1, "identifiers": [
            {"scheme": "urn:test:type01", "value": T01},
            {"scheme": "urn:test:type02", "value": T02},
            {"scheme": "urn:test:type04", "value": T04},
        ]})

    def test_creative_signaling_is_a_payload_of_contract_3(self):
        # What the pipeline's decoder reads, and the same bytes its encoder
        # writes after the round-trip check (svta2053.encode_checked)
        schemes = {**SCHEMES, "eidr": "urn:test:eidr"}
        root = ET.fromstring(vast.build(hand_ids(), MEDIA, schemes, EIDR))
        b64 = root.findall("Ad/InLine/Extensions/Extension")[1].text
        payload = svta2053.decode(b64)
        self.assertEqual([i["value"] for i in payload["identifiers"]], [T01, T02, T04, EIDR])
        self.assertEqual(svta2053.encode_checked(payload), b64)

    def test_creative_signaling_ends_with_the_programme_eidr(self):
        schemes = {**SCHEMES, "eidr": "urn:test:eidr"}
        root = ET.fromstring(vast.build(hand_ids(), MEDIA, schemes, EIDR))
        b64 = root.findall("Ad/InLine/Extensions/Extension")[1].text
        identifiers = json.loads(base64.b64decode(b64))["identifiers"]
        self.assertEqual(identifiers[-1], {"scheme": "urn:test:eidr", "value": EIDR})
        self.assertEqual(len(identifiers), 4)
        # The EIDR is not a HAND ID: the hand-id extension doesn't carry it
        self.assertNotIn(EIDR, [h.text for h in root.iter("HandId")])

    def test_refuses_an_eidr_without_a_scheme(self):
        with self.assertRaisesRegex(ValueError, "eidr"):
            vast.build(hand_ids(), MEDIA, SCHEMES, EIDR)

    def test_refuses_a_hand_id_without_a_scheme(self):
        with self.assertRaises(ValueError):
            vast.build(hand_ids(), MEDIA, {"type01": "urn:test:type01", "type02": "urn:test:type02"})

    def test_type04_is_optional(self):
        root = ET.fromstring(vast.build(hand_ids({"type01": T01, "type02": T02}), MEDIA, SCHEMES))
        self.assertEqual([h.get("type") for h in root.iter("HandId")], ["01", "02"])
        b64 = root.findall("Ad/InLine/Extensions/Extension")[1].text
        self.assertEqual(len(json.loads(base64.b64decode(b64))["identifiers"]), 2)

    def test_refuses_an_ad_without_type01_or_type02(self):
        for hand in ({"type02": T02}, {"type01": T01}):
            with self.assertRaises(ValueError):
                vast.build(hand_ids(hand), MEDIA, SCHEMES)

    def test_duration(self):
        self.assertEqual(vast.duration(30), "00:00:30.000")
        self.assertEqual(vast.duration(78.6), "00:01:18.600")  # never rounded up to 00:01:19
        self.assertEqual(vast.duration(59.9996), "00:01:00.000")
        self.assertEqual(vast.duration(3725.2), "01:02:05.200")

    def test_empty_has_no_ad(self):
        root = ET.fromstring(vast.empty())
        self.assertEqual((root.tag, root.get("version"), len(root)), ("VAST", "4.2", 0))


class IdsJson(unittest.TestCase):
    def test_the_eidr_scheme(self):
        self.assertEqual(server.schemes()["eidr"], "urn:eidr")


class Server(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.bridge = Path(tmp.name)
        self.start()

    def start(self, candidates=()):
        handler = server.make_handler(self.bridge, "https://cdn.test/ads/", candidates)
        handler.log_message = lambda *a: None
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def write(self, folder, content):
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "hand_ids.json").write_text(content, encoding="utf-8")

    def get(self, path):
        url = f"http://127.0.0.1:{self.httpd.server_address[1]}{path}"
        try:
            with urllib.request.urlopen(url) as r:
                return r.status, r.headers, r.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read().decode()

    def test_serves_the_default_bridge_output(self):
        self.write(self.bridge, json.dumps(hand_ids()))
        status, headers, body = self.get("/vast")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "application/xml; charset=utf-8")
        self.assertEqual(headers["Access-Control-Allow-Origin"], "*")
        root = ET.fromstring(body)
        self.assertEqual(len(list(root.iter("HandId"))), 3)
        self.assertTrue(all((f.get("width"), f.get("height")) == ("1280", "720") for f in root.iter("MediaFile")))
        self.assertEqual([f.text for f in root.iter("MediaFile")],
                         ["https://cdn.test/ads/default/ad.mp4", "https://cdn.test/ads/default/index.m3u8"])

    def test_serves_a_named_ad(self):
        self.write(self.bridge / "legit", json.dumps(hand_ids()))
        root = ET.fromstring(self.get("/vast?ad=legit")[2])
        self.assertEqual([f.text for f in root.iter("MediaFile")],
                         ["https://cdn.test/ads/legit/ad.mp4", "https://cdn.test/ads/legit/index.m3u8"])

    def test_each_ad_carries_the_ids_of_its_own_hand_ids_json(self):
        # The tampered ad's hand_ids.json has a changed HAND ID (ad-packaging
        # writes it). The ad server has no special case for it: both
        # extensions carry what the file says.
        changed = "10.23/AAAA-AAAA-AAAA-AAAA-FFFF"
        self.write(self.bridge / "legit", json.dumps(hand_ids()))
        self.write(self.bridge / "tampered", json.dumps(hand_ids({"type01": T01, "type02": T02, "type04": changed})))
        for ad, type04 in (("legit", T04), ("tampered", changed)):
            root = ET.fromstring(self.get(f"/vast?ad={ad}")[2])
            self.assertEqual([h.text for h in root.iter("HandId")],
                             [f"https://doi.org/{v}" for v in (T01, T02, type04)], ad)
            signaling = next(e for e in root.iter("Extension") if e.get("type") == "creative_signaling")
            payload = json.loads(base64.b64decode(signaling.text))
            # The HAND IDs only: the ad call brought no EIDR
            self.assertEqual([i["value"] for i in payload["identifiers"]], [T01, T02, type04], ad)

    def test_the_programme_eidr_comes_from_the_ad_call(self):
        # Whoever places the ad says which programme it plays in (MediaTailor's
        # ADS URL): the EIDR goes last in creative_signaling, not in hand-id
        self.write(self.bridge / "legit", json.dumps(hand_ids()))
        root = ET.fromstring(self.get(f"/vast?ad=legit&eidr={EIDR}")[2])
        signaling = next(e for e in root.iter("Extension") if e.get("type") == "creative_signaling")
        identifiers = json.loads(base64.b64decode(signaling.text))["identifiers"]
        self.assertEqual(identifiers[-1], {"scheme": server.schemes()["eidr"], "value": EIDR})
        self.assertEqual(len(identifiers), 4)
        self.assertNotIn(EIDR, [h.text for h in root.iter("HandId")])

    def test_rejects_what_is_not_an_eidr(self):
        self.write(self.bridge / "legit", json.dumps(hand_ids()))
        for eidr in ("10.23/AAAA-AAAA-AAAA-AAAA-0001", "10.5240/AAAA", "%3Cx%3E", "10.5240/aaaa-AAAA-AAAA-AAAA-AAAA-C"):
            with self.subTest(eidr=eidr):
                self.assertEqual(self.get(f"/vast?ad=legit&eidr={eidr}")[0], 400)
        # A blank value is dropped, as for ad: no EIDR
        self.assertEqual(self.get("/vast?ad=legit&eidr=")[0], 200)

    def test_the_programme_cast_picks_the_ad(self):
        # #164: the ad call brings the programme's cast, and the ad whose actor
        # is in it is served, with its own media and its own IDs
        self.write(self.bridge / "legit", json.dumps(hand_ids()))
        self.write(self.bridge / "other", json.dumps(hand_ids({"type01": OTHER, "type02": T02})))
        self.start(candidates=["legit", "other"])
        root = ET.fromstring(self.get(f"/vast?ad=legit&eidr={EIDR}&cast={EXTRA},{OTHER}")[2])
        self.assertEqual([f.text for f in root.iter("MediaFile")],
                         ["https://cdn.test/ads/other/ad.mp4", "https://cdn.test/ads/other/index.m3u8"])
        self.assertEqual([h.text for h in root.iter("HandId")], [f"https://doi.org/{v}" for v in (OTHER, T02)])
        # The cast does not go in the VAST: the ad's HAND IDs and the EIDR, as before
        signaling = next(e for e in root.iter("Extension") if e.get("type") == "creative_signaling")
        identifiers = json.loads(base64.b64decode(signaling.text))["identifiers"]
        self.assertEqual([i["value"] for i in identifiers], [OTHER, T02, EIDR])
        # The actor of the one asked for is in the cast: that one
        root = ET.fromstring(self.get(f"/vast?ad=legit&cast={T01},{OTHER}")[2])
        self.assertEqual(next(root.iter("MediaFile")).text, "https://cdn.test/ads/legit/ad.mp4")

    def test_rejects_what_is_not_a_cast(self):
        self.write(self.bridge / "legit", json.dumps(hand_ids()))
        ids = [f"10.23/AAAA-AAAA-AAAA-AAAA-{i:04d}" for i in range(server.MAX_CAST + 1)]
        for cast in (EIDR, "x", f"{T01},,{T02}", f"{T01},", "%3Cx%3E", f"{T01}%0A", "10.23/", ",".join(ids)):
            with self.subTest(cast=cast[:40]):
                self.assertEqual(self.get(f"/vast?ad=legit&cast={cast}")[0], 400)
        self.assertEqual(self.get("/vast?ad=legit&cast=" + ",".join(ids[:-1]))[0], 200)
        # A blank value is dropped, as for eidr: no cast
        self.assertEqual(self.get("/vast?ad=legit&cast=")[0], 200)

    def test_no_bridge_output_means_no_ad(self):
        self.write(self.bridge / "legit", json.dumps(hand_ids()))
        for path in ("/vast", "/vast?ad=tampered"):
            status, _, body = self.get(path)
            self.assertEqual(status, 200)
            self.assertEqual(len(ET.fromstring(body)), 0, path)

    def test_unusable_bridge_output_means_no_ad(self):
        broken = hand_ids()
        del broken["hand"]["type02"]
        self.write(self.bridge, json.dumps(broken))
        self.assertEqual(len(ET.fromstring(self.get("/vast")[2])), 0)
        self.write(self.bridge, "{not json")
        self.assertEqual(len(ET.fromstring(self.get("/vast")[2])), 0)

    def test_rejects_names_that_leave_the_bridge_dir(self):
        self.assertEqual(self.get("/vast?ad=../secret")[0], 400)
        self.assertEqual(self.get("/vast?ad=")[0], 200)  # blank value is dropped: default ad
        self.assertEqual(self.get("/other")[0], 404)


class FakeS3:
    """The two things source._s3 uses from a boto3 client."""

    class exceptions:
        class NoSuchKey(Exception):
            pass

    class ClientError(Exception):
        def __init__(self, code):
            super().__init__(code)
            self.response = {"Error": {"Code": code}}

    def __init__(self, objects, missing=None):
        self.objects = objects
        self.missing = missing  # error code for a missing key; NoSuchKey when None

    def get_object(self, Bucket, Key):
        try:
            data = self.objects[(Bucket, Key)]
        except KeyError:
            if self.missing:
                raise self.ClientError(self.missing)
            raise self.exceptions.NoSuchKey(Key)
        return {"Body": type("Body", (), {"read": lambda self: data})()}


class Source(unittest.TestCase):
    def serve(self, folder):
        class Quiet(SimpleHTTPRequestHandler):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, directory=str(folder), **kwargs)

            def log_message(self, *args):
                pass

        handler = Quiet
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        return f"http://127.0.0.1:{httpd.server_address[1]}"

    def folder(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        folder = Path(tmp.name)
        (folder / "legit").mkdir()
        (folder / "hand_ids.json").write_text(json.dumps(hand_ids()), encoding="utf-8")
        (folder / "legit" / "hand_ids.json").write_text(json.dumps(hand_ids()), encoding="utf-8")
        return folder

    def check(self, read):
        self.assertEqual(read(None), hand_ids())
        self.assertEqual(read("legit"), hand_ids())
        self.assertIsNone(read("tampered"))

    def test_local_folder(self):
        self.check(source.reader(self.folder()))

    def test_http_base_url(self):
        self.check(source.reader(self.serve(self.folder()) + "/"))

    def test_http_failure_is_not_a_missing_ad(self):
        with self.assertRaises(OSError):
            source.reader("http://127.0.0.1:1/bridge")(None)

    def test_s3_prefix(self):
        data = json.dumps(hand_ids()).encode()
        fake = FakeS3({("bucket", "bridge/hand_ids.json"): data,
                       ("bucket", "bridge/legit/hand_ids.json"): data})
        self.check(source.reader("s3://bucket/bridge/", s3_client=fake))
        root = FakeS3({("bucket", "hand_ids.json"): data})
        self.assertEqual(source.reader("s3://bucket", s3_client=root)(None), hand_ids())
        with self.assertRaises(ValueError):
            source.reader("s3://")

    def test_s3_access_denied_is_a_missing_ad(self):
        # What S3 answers for a missing key when the caller may not list the bucket.
        denied = FakeS3({}, missing="AccessDenied")
        self.assertIsNone(source.reader("s3://bucket/bridge", s3_client=denied)("tampered"))
        down = FakeS3({}, missing="SlowDown")
        with self.assertRaises(FakeS3.ClientError):
            source.reader("s3://bucket/bridge", s3_client=down)(None)

    def test_server_answers_no_ad_when_the_source_is_down(self):
        handler = server.make_handler("http://127.0.0.1:1/bridge", "https://cdn.test/ads")
        handler.log_message = lambda *a: None
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        with urllib.request.urlopen(f"http://127.0.0.1:{httpd.server_address[1]}/vast") as r:
            self.assertEqual((r.status, len(ET.fromstring(r.read()))), (200, 0))


class Lambda(unittest.TestCase):
    """The Function URL event in, the same answers as the local server out."""

    def event(self, path, query="", method="GET"):
        return {"rawPath": path, "rawQueryString": query, "requestContext": {"http": {"method": method}}}

    def ask(self, *args, ads=None, **kwargs):
        ads = {None: hand_ids(), "legit": hand_ids()} if ads is None else ads
        with contextlib.redirect_stdout(io.StringIO()):
            return lambda_handler.respond(self.event(*args, **kwargs), ads.get, "https://cdn.test/ad")

    def test_serves_the_default_and_a_named_ad(self):
        for query, name in (("", "default"), ("ad=legit", "legit")):
            response = self.ask("/vast", query)
            self.assertEqual(response["statusCode"], 200)
            self.assertEqual(response["headers"]["Content-Type"], "application/xml; charset=utf-8")
            self.assertEqual(response["headers"]["Access-Control-Allow-Origin"], "*")
            root = ET.fromstring(response["body"])
            self.assertEqual(len(list(root.iter("HandId"))), 3)
            self.assertEqual([f.text for f in root.iter("MediaFile")],
                             [f"https://cdn.test/ad/{name}/ad.mp4", f"https://cdn.test/ad/{name}/index.m3u8"])

    def test_no_bridge_output_means_no_ad(self):
        response = self.ask("/vast", "ad=tampered")
        self.assertEqual((response["statusCode"], len(ET.fromstring(response["body"]))), (200, 0))

    def test_unreadable_source_means_no_ad(self):
        def down(ad):
            raise OSError("S3 is down")
        with contextlib.redirect_stdout(io.StringIO()):
            response = lambda_handler.respond(self.event("/vast"), down, "https://cdn.test/ad")
        self.assertEqual((response["statusCode"], len(ET.fromstring(response["body"]))), (200, 0))

    def test_same_refusals_as_the_local_server(self):
        self.assertEqual(self.ask("/vast", "ad=../secret")["statusCode"], 400)
        self.assertEqual(self.ask("/vast", "ad=")["statusCode"], 200)  # blank value: default ad
        self.assertEqual(self.ask("/other")["statusCode"], 404)
        self.assertEqual(self.ask("/vast", method="POST")["statusCode"], 405)

    def test_the_candidates_reach_the_choice(self):
        ads = {"legit": hand_ids(), "other": hand_ids({"type01": OTHER, "type02": T02})}
        with contextlib.redirect_stdout(io.StringIO()) as out:
            response = lambda_handler.respond(self.event("/vast", f"ad=legit&cast={OTHER}"), ads.get,
                                              "https://cdn.test/ad", ["legit", "other"])
        self.assertEqual(next(ET.fromstring(response["body"]).iter("MediaFile")).text, "https://cdn.test/ad/other/ad.mp4")
        self.assertIn("serving ad=other", out.getvalue())
        self.assertEqual(self.ask("/vast", f"ad=legit&cast={OTHER}")["statusCode"], 200)  # no candidates: legit
        self.assertEqual(self.ask("/vast", "ad=legit&cast=x")["statusCode"], 400)

    def test_handler_reads_its_candidates_from_the_environment(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for name, hand in (("legit", None), ("other", {"type01": OTHER, "type02": T02})):
            (Path(tmp.name) / name).mkdir()
            (Path(tmp.name) / name / "hand_ids.json").write_text(json.dumps(hand_ids(hand)), encoding="utf-8")
        lambda_handler._read_hand_ids = None
        self.addCleanup(setattr, lambda_handler, "_read_hand_ids", None)
        env = {"BRIDGE_OUTPUT": tmp.name, "AD_MEDIA_BASE": "https://cdn.test/ad", "AD_CANDIDATES": "legit,other"}
        with mock.patch.dict(os.environ, env), contextlib.redirect_stdout(io.StringIO()):
            response = lambda_handler.handler(self.event("/vast", f"ad=legit&cast={OTHER}"), None)
        self.assertEqual(next(ET.fromstring(response["body"]).iter("MediaFile")).text, "https://cdn.test/ad/other/ad.mp4")

    def test_handler_reads_its_settings_from_the_environment(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        (Path(tmp.name) / "hand_ids.json").write_text(json.dumps(hand_ids()), encoding="utf-8")
        self.addCleanup(setattr, lambda_handler, "_read_hand_ids", None)
        with mock.patch.dict(os.environ, {"BRIDGE_OUTPUT": tmp.name, "AD_MEDIA_BASE": "https://cdn.test/ad"}), \
                contextlib.redirect_stdout(io.StringIO()):
            response = lambda_handler.handler(self.event("/vast"), None)
        self.assertEqual(len(list(ET.fromstring(response["body"]).iter("HandId"))), 3)

    def load_in_lambda(self, out):
        """Import the module again as the Lambda runtime does: settings in the environment."""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(setattr, lambda_handler, "_read_hand_ids", None)
        env = mock.patch.dict(os.environ, {"BRIDGE_OUTPUT": tmp.name, "AD_MEDIA_BASE": "https://cdn.test/ad"})
        env.start()
        self.addCleanup(env.stop)
        with contextlib.redirect_stdout(out):
            importlib.reload(lambda_handler)

    def test_the_reader_is_ready_at_module_load(self):
        # Creating the S3 reader (import boto3, make the client) took ~2.6 s of
        # a cold first request, past MediaTailor's ~3 s timeout (#170). Done at
        # module load, it runs in the Lambda's init phase instead.
        out = io.StringIO()
        self.load_in_lambda(out)
        self.assertIsNotNone(lambda_handler._read_hand_ids)
        self.assertRegex(out.getvalue(), r"(?m)^timing: reader \d+ ms$")

    def test_each_request_logs_its_answer_time(self):
        self.load_in_lambda(io.StringIO())
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            lambda_handler.handler(self.event("/vast"), None)
        self.assertNotIn("reader", out.getvalue())  # already ready
        self.assertRegex(out.getvalue().splitlines()[-1], r"^timing: answer \d+ ms$")



class Served(unittest.TestCase):
    """CLAUDE.md: a missing bridge output means the ad is not served. The
    VAST is empty either way; served says why, and drives the log."""

    def answer(self, reader):
        logged = []
        status, body, _ = server.answer(reader, "https://cdn.test/ad", "/vast", "ad=legit", log=logged.append)
        return status, body, logged

    def test_no_bridge_output_is_not_served(self):
        xml, served = server.vast_for(lambda ad: None, "https://cdn.test/ad", "legit")
        self.assertFalse(served)
        self.assertEqual(len(ET.fromstring(xml)), 0)

    def test_a_bridge_output_is_served(self):
        xml, served = server.vast_for(lambda ad: hand_ids(), "https://cdn.test/ad", "legit")
        self.assertTrue(served)
        self.assertEqual(len(list(ET.fromstring(xml).iter("HandId"))), 3)

    def test_the_log_says_why_there_is_no_ad(self):
        def down(ad):
            raise OSError("S3 is down")
        cases = (
            ("served", lambda ad: hand_ids(), []),
            ("no bridge output", lambda ad: None, ["no bridge output for ad=legit: empty VAST"]),
            ("unreadable", down, ["unusable hand_ids.json for ad=legit: OSError('S3 is down')",
                                  "no bridge output for ad=legit: empty VAST"]),
        )
        for name, reader, expected in cases:
            with self.subTest(name):
                status, _, logged = self.answer(reader)
                self.assertEqual(status, 200)
                self.assertEqual(logged, expected)

    def test_a_broken_candidate_leaves_the_ad_asked_for(self):
        # Its actor is in the cast but its VAST can't be made (no Ad-ID): it is
        # skipped, the ad asked for is served, and the log names the candidate
        broken = hand_ids({"type01": OTHER, "type02": T02})
        del broken["ad_id"]
        ads = {"legit": hand_ids(), "other": broken}
        logged = []
        _, body, _ = server.answer(ads.get, "https://cdn.test/ad", "/vast", f"ad=legit&cast={OTHER}",
                                   log=logged.append, candidates=["legit", "other"])
        self.assertEqual(next(ET.fromstring(body).iter("MediaFile")).text, "https://cdn.test/ad/legit/ad.mp4")
        self.assertEqual(logged, ["candidate ad=other skipped, unusable hand_ids.json: KeyError('ad_id')",
                                  "cast of 1: no ad matches, serving ad=legit, the one asked for"])


class Choice(unittest.TestCase):
    """#164: the ad call brings the programme's cast (Type 01), and the ad
    server picks the ad whose actor, hand.type01, is in it."""

    def setUp(self):
        self.ads = {
            "legit": hand_ids(),  # actor T01
            "other": hand_ids({"type01": OTHER, "type02": T02}),
            "third": hand_ids({"type01": OTHER, "type02": T04}),
        }
        self.logged = []

    def choose(self, ad, cast, candidates=("legit", "other", "third"), read=None):
        return server.choose(read or self.ads.get, self.build, ad, cast, list(candidates), self.logged.append)

    @staticmethod
    def build(name, hand_ids):
        # The real VAST, so it fails where the ad server's would; the test
        # compares the bridge output it was made from
        vast.build(hand_ids, MEDIA, SCHEMES)
        return hand_ids

    def test_without_a_cast_the_ad_asked_for(self):
        self.assertEqual(self.choose("legit", None), ("legit", self.ads["legit"]))
        self.assertEqual(self.logged, [])

    def test_the_ad_asked_for_first_when_its_actor_is_in_the_cast(self):
        # The candidates' actor is in the cast too: the one asked for wins
        self.assertEqual(self.choose("legit", [EXTRA, T01, OTHER]), ("legit", self.ads["legit"]))
        self.assertEqual(self.logged, [f"cast of 3: ad=legit matches ({T01}), serving it"])

    def test_else_the_first_candidate_whose_actor_is_in_the_cast(self):
        self.assertEqual(self.choose("legit", [EXTRA, OTHER]), ("other", self.ads["other"]))
        self.assertEqual(self.logged,
                         [f"cast of 2: ad=legit does not match, ad=other does ({OTHER}), serving ad=other"])
        self.assertEqual(self.choose("legit", [OTHER], candidates=("legit", "third", "other"))[0], "third")

    def test_no_match_serves_the_ad_asked_for(self):
        self.assertEqual(self.choose("legit", [EXTRA]), ("legit", self.ads["legit"]))
        self.assertEqual(self.logged, ["cast of 1: no ad matches, serving ad=legit, the one asked for"])

    def test_without_candidates_only_the_ad_asked_for_is_compared(self):
        self.assertEqual(self.choose("legit", [OTHER], candidates=())[0], "legit")
        self.assertEqual(self.logged, ["cast of 1: ad=legit does not match and is not a candidate, serving it"])

    def test_only_the_actor_counts(self):
        # The cast is Type 01: an ad's likeness (type02) or other types are not its actor
        self.assertEqual(self.choose("other", [T01.replace("0001", "9999"), T02, T04], candidates=("other", "third"))[0],
                         "other")
        self.assertIn("no ad matches", self.logged[-1])

    def test_the_default_ad(self):
        self.ads[None] = hand_ids({"type01": EXTRA, "type02": T02})
        self.assertEqual(self.choose(None, [OTHER])[0], "other")
        self.assertIn("ad=default does not match", self.logged[-1])
        self.assertEqual(self.choose(None, [EXTRA])[0], None)

    def test_an_ad_that_is_not_a_candidate_is_served_as_asked(self):
        # ?ad=tampered is the SSAI scenario of an ad that must not verify: a
        # matching candidate must not take its place. Neither when its actor
        # was tampered with ("changed": "type01" in ids.json)...
        self.ads["tampered"] = hand_ids({"type01": T01.replace("0001", "9999"), "type02": T02})
        self.assertEqual(self.choose("tampered", [T01]), ("tampered", self.ads["tampered"]))
        self.assertEqual(self.logged, ["cast of 1: ad=tampered does not match and is not a candidate, serving it"])
        # ...nor when the bridge refused it: no ad, as without a cast
        del self.ads["tampered"]
        self.assertEqual(self.choose("tampered", [OTHER]), ("tampered", None))

    def test_a_candidate_without_bridge_output_gives_way_to_a_match(self):
        # The bridge refused it, or never ran: a verified ad whose actor is in the cast instead
        del self.ads["legit"]
        self.assertEqual(self.choose("legit", [OTHER]), ("other", self.ads["other"]))
        # None matches: no ad, as before
        self.assertEqual(self.choose("legit", [EXTRA]), ("legit", None))

    def test_a_candidate_that_cant_be_read_is_skipped(self):
        def read(ad):
            if ad == "other":
                raise OSError("S3 is down")
            return self.ads.get(ad)
        self.assertEqual(self.choose("legit", [OTHER], read=read)[0], "third")
        self.assertEqual(self.logged[0], "candidate ad=other skipped, unusable hand_ids.json: OSError('S3 is down')")
        self.ads["other"] = {"ad_id": "QLAB0000001H"}  # no hand
        self.assertEqual(self.choose("legit", [OTHER])[0], "third")
        self.assertIn("candidate ad=other skipped", self.logged[-2])

    def test_a_candidate_whose_vast_cant_be_made_is_skipped(self):
        # Its actor is in the cast, but the VAST needs what its bridge output lacks
        del self.ads["other"]["ad_id"]
        self.assertEqual(self.choose("legit", [OTHER])[0], "third")
        self.assertEqual(self.logged[0], "candidate ad=other skipped, unusable hand_ids.json: KeyError('ad_id')")

    def test_an_ad_asked_for_that_cant_be_read_fails_as_before(self):
        # answer() turns it into "no ad" and says why (Served)
        def down(ad):
            raise OSError("S3 is down")
        with self.assertRaises(OSError):
            self.choose("legit", [T01], read=down)


class Candidates(unittest.TestCase):
    def test_names_in_order_of_preference(self):
        self.assertEqual(server.candidates_of(" legit, other ,,"), ["legit", "other"])
        self.assertEqual(server.candidates_of(""), [])
        self.assertEqual(server.candidates_of(None), [])

    def test_refuses_what_is_not_an_ad_name(self):
        with self.assertRaises(ValueError):
            server.candidates_of("legit,../secret")


class HandType(unittest.TestCase):
    def test_the_type_number_of_a_key(self):
        self.assertEqual(vast.hand_type("type02"), "02")

    def test_a_key_that_is_not_a_hand_type_is_refused(self):
        # Each half of the check on its own: the prefix, then the number
        for key in ("kind02", "typeXX", "type"):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "unexpected HAND ID key"):
                vast.hand_type(key)


if __name__ == "__main__":
    unittest.main()
