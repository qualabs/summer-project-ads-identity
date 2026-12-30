"""
bridge.py

The C2PA -> ad signaling bridge. The same script serves both ad paths;
the only difference is who ends up writing the SVTA2053 into the playlist
the player sees.

  1. Verify the C2PA of the mezzanine. If it fails, nothing comes out.
  2. Extract the HAND IDs (Type 01, Type 02, Type 04 and whatever else it
     carries).
  3. Write two files:
     hand_ids.json  the IDs, for the ad server to build the VAST (both paths:
                    MediaTailor and vast-2-sgai ask it for the ad)
     svta2053.json  the SVTA2053 payload (JSON and base64) and the DATERANGE
                    attributes, for the ad's own playlist (SGAI). On SSAI,
                    MediaTailor writes the DATERANGE (CONTRACTS.md, contract 3)

Run it on the mezzanine, before packaging: the re-encode breaks the
signature, so afterwards there is nothing left to verify.

  python pipeline/bridge.py media_src/signed_ad.mp4 [--ad-id QLAB0000002H] [--out out/bridge]

With --content, the file is the programme's mezzanine instead (the content
the ads play in). The same verification, then one file:

     content_ids.json  the programme's EIDR and the HAND IDs of its cast, for
                       whoever places the ad: the SGAI content playlist
                       (sgai/make_sgai.py) and MediaTailor's ADS URL
                       (infra/mediatailor.tf, through the bucket)

  python pipeline/bridge.py --content media_src/signed_programme.mov [--out out/bridge/content]

Exit code 2 when the file can't be trusted, 1 when a tool is missing or the
payload is wrong. On any failure, the previous output in --out is removed so
nobody picks up stale IDs.
"""

import argparse
import hashlib
import json
import subprocess
import sys
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import extract_hand  # noqa: E402
import svta2053  # noqa: E402
from tools import Failed  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUTPUTS = ("hand_ids.json", "svta2053.json")
CONTENT_OUTPUT = "content_ids.json"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def duration(path):
    """Seconds, to the millisecond; None when ffprobe reads none. No ffprobe is a Failed."""
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                              "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    except FileNotFoundError:
        raise Failed("ffprobe is not on the PATH") from None
    try:
        return round(float(out.stdout), 3)
    except ValueError:
        return None


def source_of(video, c2pa, ids_from_key):
    """What was verified: the file, its hash and duration, and how its C2PA validated."""
    video = Path(video)
    return {
        "file": video.name,
        "sha256": sha256(video),
        "duration": duration(video),
        "c2pa": {
            "validation_state": c2pa["validation_state"],
            "signer": c2pa["signer"],
            "untrusted_cert": c2pa["untrusted_cert"],
            ids_from_key: c2pa["from"],
        },
        "verified_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


def run_content(video):
    """The programme's mezzanine: returns content_ids. Raises extract_hand.NotTrusted."""
    c2pa = extract_hand.extract_content(video)
    return {
        "eidr": c2pa["eidr"],
        "cast": c2pa["cast"],
        "resolver": "https://doi.org/",
        "source": source_of(video, c2pa, "ids_from"),
    }


def run(video, ad_id, cfg):
    """
    Returns (hand_ids, svta, store): store is c2patool's report of the
    manifest, read once, for whoever needs more of it (package_ad.py, the
    soft binding). Raises extract_hand.NotTrusted.
    """
    store = extract_hand.read_store(video)
    c2pa = extract_hand.extract_from(store)
    source = source_of(video, c2pa, "hand_ids_from")
    video = Path(video)
    hand_ids = {
        "ad_id": ad_id,
        "hand": c2pa["hand"],
        "resolver": "https://doi.org/",
        "source": source,
    }
    p = svta2053.payload_for(ad_id, c2pa["hand"], cfg["schemes"])
    b64 = svta2053.encode_checked(p)
    svta = {
        "class": cfg["class"],
        "attribute": svta2053.ATTRIBUTE,
        "payload": p,
        "base64": b64,
        "daterange_attributes": {
            "CLASS": cfg["class"],
            svta2053.ATTRIBUTE: b64,
            "DURATION": source["duration"],
        },
        "note": "Whoever writes the playlist adds ID (unique in that playlist) and "
                "START-DATE (SGAI: the ad playlist's first PROGRAM-DATE-TIME; "
                "SSAI: where the ad landed in the stitched playlist).",
        "source": {"file": video.name, "sha256": source["sha256"]},
    }
    return hand_ids, svta, store


def write_json(path, obj):
    """One output file, written the way every bridge output is."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def write(out_dir, hand_ids, svta):
    for name, obj in zip(OUTPUTS, (hand_ids, svta)):
        write_json(out_dir / name, obj)


def clear(out_dir):
    for name in OUTPUTS:
        (out_dir / name).unlink(missing_ok=True)


def write_content(out_dir, content_ids):
    write_json(out_dir / CONTENT_OUTPUT, content_ids)


def clear_content(out_dir):
    """Removes content_ids.json but leaves its folder, also when it was not
    there: the folder without the file is how infra/upload.sh tells "the
    bridge refused the programme, or failed" (remove the deployed one too)
    from "the programme was never bridged here" (leave it)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / CONTENT_OUTPUT).unlink(missing_ok=True)


def shown(path):
    path = path.resolve()
    return path.relative_to(ROOT) if path.is_relative_to(ROOT) else path


@contextmanager
def nothing_stale(clear_output, out_dir):
    """
    Whatever fails inside, the previous output is removed. An untrusted file
    exits 2; a missing tool or a payload that doesn't round-trip exits 1.
    """
    try:
        yield
    except (extract_hand.NotTrusted, Failed, ValueError) as e:
        clear_output(out_dir)
        print(f"⛔ {e}. Nothing is written.")
        sys.exit(2 if isinstance(e, extract_hand.NotTrusted) else 1)
    except BaseException:
        clear_output(out_dir)
        raise


def main_content(video, out_dir):
    with nothing_stale(clear_content, out_dir):
        content_ids = run_content(video)
        write_content(out_dir, content_ids)
    c = content_ids["source"]["c2pa"]
    print(f"✅ C2PA {c['validation_state']}, signed by \"{c['signer']}\"")
    print(f"   eidr  {content_ids['eidr']}")
    print(f"   cast  {len(content_ids['cast'])} HAND IDs (Type 01)")
    print(f"→ {shown(out_dir) / CONTENT_OUTPUT}  (whoever places the ad: SGAI content playlist, MediaTailor's ADS URL)")


def main():
    sys.stdout.reconfigure(encoding="utf-8")  # Windows console defaults to cp1252
    ids = json.loads((ROOT / "ids.json").read_text(encoding="utf-8"))
    ap = argparse.ArgumentParser()
    ap.add_argument("video", help="signed mezzanine")
    ap.add_argument("--content", action="store_true",
                    help="the video is the programme's mezzanine: write its EIDR and cast, not an ad's IDs")
    ap.add_argument("--ad-id", default=ids["ad_id"]["id"], help="Ad-ID of the creative (not in the C2PA)")
    ap.add_argument("--out", default=None, help="default out/bridge, or out/bridge/content with --content")
    args = ap.parse_args()

    if args.content:
        main_content(args.video, Path(args.out or ROOT / "out" / "bridge" / "content"))
        return

    out_dir = Path(args.out or ROOT / "out" / "bridge")
    with nothing_stale(clear, out_dir):
        hand_ids, svta, _ = run(args.video, args.ad_id, ids["svta2053"])
        write(out_dir, hand_ids, svta)
    c = hand_ids["source"]["c2pa"]
    print(f"✅ C2PA {c['validation_state']}, signed by \"{c['signer']}\"")
    for t, v in hand_ids["hand"].items():
        print(f"   {t}  {v}")
    print(f"→ {shown(out_dir) / OUTPUTS[0]}  (ad server → VAST, both paths)")
    print(f"→ {shown(out_dir) / OUTPUTS[1]}  (SVTA2053 DATERANGE for the ad's own playlist, SGAI)")


if __name__ == "__main__":
    main()
