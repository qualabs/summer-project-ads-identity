"""
package_ad.py

Packages the signed mezzanine as an HLS ad, in two versions, served from one
place (out/ad/ by default):

  legit/index.m3u8     the ad's own playlist with the SVTA2053
                       EXT-X-DATERANGE written from the bridge output
                       (svta2053.json), as CONTRACTS.md contract 3 says
                       Every segment also carries that same payload as an
                       ID3 TXXX frame (id3ts.py), so the IDs travel in the
                       video as well as in the playlist.
  legit/ad.mp4         the same encode as one MP4 (what MediaTailor takes)
  tampered/index.m3u8  the same segments, but the DATERANGE carries one
                       changed HAND ID: what an attacker on the path would
                       do. Its segments still carry the real IDs (only the
                       text playlist is edited), so the player sees the two
                       disagree, and has to flag it.
  tampered/ad.mp4      the same MP4
  default/             the legit ad again, for GET /vast without ?ad=

And the mezzanine's C2PA manifest, as it is, in a file of its own
(out/c2pa/<Ad-ID>.c2pa, CONTRACTS.md contract 4): the player downloads it to
check the signature and compare its HAND IDs with the stream's. One per
Ad-ID, not per version: the tampered ad has the legit ad's Ad-ID, so the
player checks it against the manifest the producer signed.

When the mezzanine carries the luma watermark (wmtool.mjs, signed with
sign_mezzanine.py), its manifest says which ID with a c2pa.soft-binding
assertion, and the same file is also written under that ID
(out/c2pa/watermark/<id>.c2pa, softbinding.py): the repository a reader of
the watermark looks the manifest up in. Without that assertion, nothing more
is written.

That is the layout the ad server (adserver/) builds its MediaFile URLs from:
<media-base>/<name>/ad.mp4 and <media-base>/<name>/index.m3u8, reading
out/bridge/hand_ids.json for the default ad and out/bridge/<name>/hand_ids.json
for a named one. "tampered" has a hand_ids.json of its own, written here with
the same changed HAND ID as its playlist: the ad server then answers a
tampered VAST for it, which is how the attack reaches the SSAI path
(MediaTailor never reads the ad's playlist, only the VAST).

The bridge output is written last, once the packaging is complete. If
anything fails (an invalid signature, the encode), the bridge output and the
packaged folders are removed: the ad server then answers an empty VAST.

  python ad-packaging/package_ad.py <signed mezzanine> [--tamper type04] [--out out/ad] [--c2pa-out out/c2pa]

Needs c2patool, ffmpeg and ffprobe on the PATH.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))
import bridge  # noqa: E402
import id3ts  # noqa: E402
import extract_hand  # noqa: E402
import softbinding  # noqa: E402
import svta2053  # noqa: E402

# The ad playlist's own timeline. SVTA2053 needs EXT-X-PROGRAM-DATE-TIME, also
# in VOD; any fixed date works. START-DATE is this same instant (contract 3).
PDT = "2026-01-01T00:00:00.000Z"
SEGMENT_SECONDS = 4
EVENT_ID = "ad-1"
VERSIONS = ("legit", "tampered")  # the ad server's ?ad=<name>
DEFAULT = "default"                # the ad server's name when no ?ad= is given


def encode(src, out_dir):
    """
    Re-encode once to a 720p MP4 (ad.mp4) with a keyframe every segment, then
    cut that same MP4 into HLS segments without re-encoding.
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    mp4 = out_dir / "ad.mp4"
    subprocess.run([
        "ffmpeg", "-y", "-loglevel", "error", "-i", str(src),
        "-vf", "scale=-2:720", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21",
        "-force_key_frames", f"expr:gte(t,n_forced*{SEGMENT_SECONDS})",
        "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(mp4),
    ], check=True)
    subprocess.run([
        "ffmpeg", "-y", "-loglevel", "error", "-i", str(mp4), "-c", "copy",
        "-f", "hls", "-hls_time", str(SEGMENT_SECONDS), "-hls_playlist_type", "vod",
        "-hls_segment_filename", str(out_dir / "seg_%03d.ts"),
        str(out_dir / "index.m3u8"),
    ], check=True)


def tag_segments(folder, payload):
    """
    Every segment of folder/index.m3u8 gets payload (the base64 of the
    playlist's X-AD-CREATIVE-SIGNALING) as an ID3 TXXX frame. Returns how
    many.
    """
    folder = Path(folder)
    segments = [l.strip() for l in (folder / "index.m3u8").read_text().splitlines()
                if l.strip() and not l.startswith("#")]
    for name in segments:
        id3ts.insert_file(folder / name, payload)
    return len(segments)


def manifest_path(c2pa_dir, ad_id):
    """Where the manifest of an ad is (contract 4): one file per Ad-ID."""
    return Path(c2pa_dir) / f"{ad_id}.c2pa"


def write_manifest(mezzanine, dst, run=subprocess.run):
    """
    The mezzanine's manifest store, byte for byte, as a detached .c2pa:
    c2patool's ingredient report writes it as manifest_data.c2pa. Nothing is
    re-signed, so it is the producer's signature the player checks.
    """
    with tempfile.TemporaryDirectory() as tmp:
        report = Path(tmp) / "ingredient"  # c2patool wants a folder that doesn't exist yet
        run(["c2patool", str(mezzanine), "--ingredient", "--output", str(report)],
            check=True, capture_output=True)
        data = report / "manifest_data.c2pa"
        if not data.is_file():
            raise RuntimeError(f"c2patool wrote no manifest for {mezzanine}")
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(data, dst)


def previous_wm_manifest(out, c2pa_dir):
    """The copy under a watermark ID that the last run recorded in ad.json, or None."""
    try:
        wm = json.loads((out / "ad.json").read_text(encoding="utf-8")).get("watermark")
        return softbinding.repo_path(c2pa_dir, wm["id"]) if wm else None
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


def wm_taken(wm_manifest, out, c2pa_dir):
    """
    Whether the watermark ID's place in the repository holds another ad's
    manifest: something is there, and the last run (ad.json) didn't put it
    there. Two ads with one ID would send a reader to the wrong HAND IDs.
    """
    return bool(wm_manifest) and wm_manifest.exists() and wm_manifest != previous_wm_manifest(out, c2pa_dir)


def clear_outputs(bridge_dir, out, manifest=None, wm_manifest=None):
    """
    Nothing servable may be left behind: no bridge output, no packaging, no
    manifest, nor its copy under the watermark ID (this run's, and the one
    the last run recorded in ad.json). Only what this script writes is
    removed, never the whole --out folder.
    """
    previous = previous_wm_manifest(out, manifest.parent) if manifest else None
    bridge.clear(bridge_dir)
    for v in VERSIONS:
        bridge.clear(bridge_dir / v)
    for v in (*VERSIONS, DEFAULT):
        shutil.rmtree(out / v, ignore_errors=True)
    (out / "ad.json").unlink(missing_ok=True)
    for m in (manifest, wm_manifest, previous):
        if m:
            m.unlink(missing_ok=True)


def link_or_copy(src, dst):
    """Same file under another name; a copy where hard links don't work."""
    try:
        os.link(src, dst)
    except OSError:
        shutil.copyfile(src, dst)


def write_bridge_output(bridge_dir, hand_ids, svta, tampered_hand):
    """
    out/bridge/ for the default ad (and the other pieces' defaults), and only
    hand_ids.json in out/bridge/<version>/: it is all the ad server reads.

    out/bridge/tampered/hand_ids.json is the one file there the bridge did not
    verify: the legit one with tampered_hand (one HAND ID changed, the same as
    in the tampered playlist) in place of the manifest's IDs. It simulates a
    VAST changed on its way to MediaTailor, so the tampered ad is also
    tampered on the SSAI path. The ad server needs no special case: it builds
    the VAST from the hand_ids.json it is given.
    """
    bridge.write(bridge_dir, hand_ids, svta)
    per_version = {"legit": hand_ids, "tampered": {**hand_ids, "hand": tampered_hand}}
    for v in VERSIONS:
        d = bridge_dir / v
        d.mkdir(parents=True, exist_ok=True)
        (d / "hand_ids.json").write_text(
            json.dumps(per_version[v], indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def with_daterange(playlist_text, daterange, segment_prefix=""):
    """
    Put one EXT-X-PROGRAM-DATE-TIME and the DATERANGE before the first segment.
    segment_prefix lets another playlist point at the legit segments.
    """
    out, placed = [], False
    for line in playlist_text.splitlines():
        if line.startswith("#EXT-X-PROGRAM-DATE-TIME"):
            continue
        if line.startswith("#EXTINF") and not placed:
            out += [f"#EXT-X-PROGRAM-DATE-TIME:{PDT}", daterange]
            placed = True
        if line and not line.startswith("#"):
            line = segment_prefix + line
        out.append(line)
    return "\n".join(out) + "\n"


def tampered_id(value):
    """A different, well-formed HAND ID: flip the last group of the suffix."""
    prefix, _, last = value.rpartition("-")
    flipped = "".join("0" if c != "0" else "F" for c in last)
    return f"{prefix}-{flipped}"


def package(args, ids, out, hand_ids, attrs, manifest, wm=None):
    """
    Encode and write every playlist and the manifest. wm: the watermark ID and
    where its copy of the manifest goes, or None. Returns the tampered HAND
    IDs and the original value.
    """
    # 2. The manifest the bridge just verified, for the player (contract 4),
    #    and under the watermark ID, then encode once
    write_manifest(args.mezzanine, manifest)
    if wm:
        wm["manifest"].parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(manifest, wm["manifest"])
    legit = out / "legit"
    encode(args.mezzanine, legit)
    raw = (legit / "index.m3u8").read_text()

    # 3. Legit: the bridge's attributes as they are, plus ID and START-DATE
    line = svta2053.daterange_line(EVENT_ID, PDT, attrs["DURATION"],
                                   attrs[svta2053.ATTRIBUTE], attrs["CLASS"])
    (legit / "index.m3u8").write_text(with_daterange(raw, line))
    #    and the same payload inside every segment, which the tampered and
    #    default playlists point at too
    tag_segments(legit, attrs[svta2053.ATTRIBUTE])

    # 4. Tampered: same segments, one HAND ID changed in the payload (and,
    #    at the end, in out/bridge/tampered/hand_ids.json: write_bridge_output)
    hand = dict(hand_ids["hand"])
    original = hand[args.tamper]
    hand[args.tamper] = tampered_id(original)
    bad_b64 = svta2053.encode_checked(
        svta2053.payload_for(args.ad_id, hand, ids["svta2053"]["schemes"], svta2053.content_eidr(ids)))
    bad_line = svta2053.daterange_line(EVENT_ID, PDT, attrs["DURATION"], bad_b64, attrs["CLASS"])
    tampered = out / "tampered"
    tampered.mkdir()
    link_or_copy(legit / "ad.mp4", tampered / "ad.mp4")
    (tampered / "index.m3u8").write_text(with_daterange(raw, bad_line, segment_prefix="../legit/"))

    # 5. Default: the legit ad under the ad server's default name
    default = out / DEFAULT
    default.mkdir()
    link_or_copy(legit / "ad.mp4", default / "ad.mp4")
    (default / "index.m3u8").write_text(with_daterange(raw, line, segment_prefix="../legit/"))

    (out / "ad.json").write_text(json.dumps({
        "mezzanine": hand_ids["source"]["file"],
        "sha256": hand_ids["source"]["sha256"],
        "duration": attrs["DURATION"],
        "legit": {"playlist": "legit/index.m3u8", "mp4": "legit/ad.mp4", "hand": hand_ids["hand"]},
        "tampered": {"playlist": "tampered/index.m3u8", "mp4": "tampered/ad.mp4",
                     "changed": args.tamper,
                     "from": original, "to": hand[args.tamper],
                     "in": ["tampered/index.m3u8 (SGAI)",
                            "the bridge output's tampered/hand_ids.json, so the VAST (SSAI)"]},
        "default": {"same_as": "legit"},
        "segments": {"carry": "the legit payload, as an ID3 TXXX frame named " + id3ts.DESCRIPTION,
                     "used_by": ["legit", "tampered", "default"]},
        "manifest": manifest.name,
        "watermark": {"id": wm["id"], "manifest": wm["manifest"].relative_to(manifest.parent).as_posix()} if wm else None,
    }, indent=2) + "\n", encoding="utf-8")
    return hand, original


def main():
    sys.stdout.reconfigure(encoding="utf-8")  # Windows console defaults to cp1252
    ids = json.loads((ROOT / "ids.json").read_text(encoding="utf-8"))
    ap = argparse.ArgumentParser()
    ap.add_argument("mezzanine", help="signed mezzanine (C2PA with org.hand-id.identity)")
    ap.add_argument("--ad-id", default=ids["ad_id"]["id"])
    ap.add_argument("--tamper", default="type04", choices=["type01", "type02", "type04"],
                    help="which HAND ID the tampered version changes")
    ap.add_argument("--out", default=str(ROOT / "out" / "ad"))
    ap.add_argument("--c2pa-out", default=str(ROOT / "out" / "c2pa"),
                    help="where the manifest goes, as <Ad-ID>.c2pa")
    args = ap.parse_args()
    out = Path(args.out)
    bridge_dir = ROOT / "out" / "bridge"
    manifest = manifest_path(args.c2pa_out, args.ad_id)

    # 1. Bridge: verify and extract before encoding (the re-encode breaks the signature)
    try:
        hand_ids, svta = bridge.run(args.mezzanine, args.ad_id, ids["svta2053"])
    except extract_hand.NotTrusted as e:
        clear_outputs(bridge_dir, out, manifest)
        print(f"⛔ {e}. Nothing packaged: this ad must not be served.")
        sys.exit(2)
    attrs = svta["daterange_attributes"]
    if args.tamper not in hand_ids["hand"]:
        clear_outputs(bridge_dir, out, manifest)
        sys.exit(f"the manifest has no {args.tamper} to tamper with. Nothing packaged.")
    if not attrs.get("DURATION"):
        clear_outputs(bridge_dir, out, manifest)
        sys.exit("the bridge could not read the duration. Nothing packaged.")
    # The watermark ID the manifest binds to, if any (softbinding.py)
    try:
        wm_id = softbinding.watermark_id(extract_hand.read_store(args.mezzanine))
    except ValueError as e:
        clear_outputs(bridge_dir, out, manifest)
        sys.exit(f"the manifest's soft binding is malformed: {e}. Nothing packaged.")
    except extract_hand.NotTrusted as e:
        clear_outputs(bridge_dir, out, manifest)
        print(f"⛔ {e}. Nothing packaged: this ad must not be served.")
        sys.exit(2)
    wm = {"id": wm_id, "manifest": softbinding.repo_path(args.c2pa_out, wm_id)} if wm_id else None
    wm_manifest = wm["manifest"] if wm else None
    if wm_taken(wm_manifest, out, manifest.parent):
        clear_outputs(bridge_dir, out, manifest)
        sys.exit(f"{wm_manifest} is already there, and not from the last run: another ad has watermark ID "
                 f"{wm_id}. Sign this one again with another ID. Nothing packaged.")

    # Remove the previous run first: until the end, nothing is servable
    clear_outputs(bridge_dir, out, manifest, wm_manifest)
    try:
        hand, original = package(args, ids, out, hand_ids, attrs, manifest, wm)
    except BaseException:
        clear_outputs(bridge_dir, out, manifest, wm_manifest)
        print("⛔ Packaging failed. Nothing packaged: this ad must not be served.")
        raise

    # 6. Last: the bridge output is what makes the ad servable
    write_bridge_output(bridge_dir, hand_ids, svta, hand)

    c = hand_ids["source"]["c2pa"]
    print(f"✅ C2PA {c['validation_state']}, signed by \"{c['signer']}\"")
    if c["untrusted_cert"]:
        print("⚠️  Test certificate, not in any trust list: production would reject it.")
    n = sum(1 for l in (out / "legit" / "index.m3u8").read_text().splitlines() if l.endswith(".ts"))
    print(f"→ {out / 'legit' / 'index.m3u8'}  ({n} segments, {attrs['DURATION']} s)")
    print(f"→ {out / 'tampered' / 'index.m3u8'}  ({args.tamper}: {original} → {hand[args.tamper]})")
    print(f"→ {bridge_dir / 'tampered' / 'hand_ids.json'}  (the same change, for the VAST of ?ad=tampered)")
    print(f"→ {out / DEFAULT / 'index.m3u8'}  (the legit ad, for GET /vast without ?ad=)")
    print(f"→ {manifest}  (the signed manifest, for the player's signature check)")
    if wm:
        print(f"→ {wm['manifest']}  (the same manifest, under its watermark ID {wm['id']})")


if __name__ == "__main__":
    main()
