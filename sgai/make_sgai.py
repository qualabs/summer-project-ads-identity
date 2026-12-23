"""
make_sgai.py

Writes the content playlists of the SGAI path: the content's media playlist,
unchanged, plus one HLS Interstitial at each ad break, pointing at
vast-2-sgai. One playlist per ad of demo_ads (ids.json), since the ad is chosen
in the VAST URL:

  out/sgai/legit.m3u8      ...?vasturl=<ad server>/vast?ad=legit&cast=...
  out/sgai/tampered.m3u8   ...?vasturl=<ad server>/vast?ad=tampered&cast=...

The interstitial goes right after the break's SCTE35-OUT EXT-X-DATERANGE
(content/make_stream.py), with the same START-DATE and DURATION:

  #EXT-X-DATERANGE:ID="break-1-sgai",CLASS="com.apple.hls.interstitial",
    START-DATE="...",DURATION=78.083,X-ASSET-LIST="...",X-RESUME-OFFSET=78.083,
    X-RESTRICT="JUMP",X-CONTENT-EIDR="10.5240/..."

X-RESUME-OFFSET is the break's duration, not the ad's: after the ad the player
resumes past the colour bars. X-RESTRICT="JUMP" makes a seek past the break
play the ad first. Without it, seeking past the break never loads the ad, so
the player never reads its HAND IDs. No SKIP: hls.js applies it only to its
own skip API, not to the video's seek bar, so it would change nothing here. The playlist carries none of the ad's HAND IDs (contract 3):
they are in the ad's own playlist, which the asset list points to.
The VAST URL carries the programme's cast (Type 01 HAND IDs, &cast=), for
the ad server to pick the ad whose actor is in it (adserver/server.py). It
travels percent-encoded inside vasturl, never as an attribute of its own,
and the player does not read it.
X-CONTENT-EIDR is the EIDR of the programme: this playlist places the ad, so
it says which programme the ad plays in. The ad's own playlist doesn't. It
comes from the programme's signed mezzanine, through the bridge
(`pipeline/bridge.py --content` writes out/bridge/content/content_ids.json),
never typed in, and so does the cast. Without that file the interstitial
carries no EIDR and the VAST URL no cast: the ad is placed without them
rather than with ones nobody verified.

  python sgai/make_sgai.py <content media playlist, path or URL>
      --vast2sgai <vast-2-sgai URL> --vast <ad server /vast URL>
      [--content-ids out/bridge/content/content_ids.json]
"""

import argparse
import json
import re
import sys
import urllib.request
from pathlib import Path
from urllib.parse import quote, urljoin

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))
import demo_ads  # noqa: E402

ATTRIBUTE = re.compile(r'([A-Z0-9-]+)=("[^"]*"|[^,]*)')
INTERSTITIAL = "com.apple.hls.interstitial"
RESTRICT = "JUMP"
# An EIDR content ID: the 10.5240 prefix, five groups of four hex digits and a
# check character. It goes inside a quoted attribute, so nothing else gets in.
EIDR = re.compile(r"^10\.5240/[0-9A-F]{4}(-[0-9A-F]{4}){4}-[0-9A-Z]$")
# A HAND ID of the cast, as the ad server accepts it in the ad call
# (adserver/server.py): the 10.23 prefix and up to 64 letters, digits or
# hyphens, at most MAX_CAST of them.
HAND_ID = re.compile(r"10\.23/[0-9A-Za-z-]{1,64}")
MAX_CAST = 100
IDS_JSON = ROOT / "ids.json"
CONTENT_IDS = ROOT / "out" / "bridge" / "content" / "content_ids.json"


def content_ids(path):
    """
    The programme's (eidr, cast) from the bridge's content_ids.json: the cast
    as its Type 01 HAND IDs, in order. (None, []) when there is no such file
    (the bridge did not verify the programme's mezzanine).
    """
    path = Path(path)
    if not path.is_file():
        return None, []
    data = json.loads(path.read_text(encoding="utf-8"))
    eidr = data.get("eidr")
    if not isinstance(eidr, str) or not EIDR.fullmatch(eidr):
        raise ValueError(f"{path} has no EIDR (10.5240/XXXX-XXXX-XXXX-XXXX-XXXX-C): {eidr!r}")
    cast = data.get("cast", [])
    ids = [c.get("type01") for c in cast if isinstance(c, dict)] if isinstance(cast, list) else None
    if (ids is None or len(ids) != len(cast) or len(ids) > MAX_CAST
            or not all(isinstance(i, str) and HAND_ID.fullmatch(i) for i in ids)):
        raise ValueError(f"{path}: the cast is not a list of up to {MAX_CAST} Type 01 HAND IDs (10.23/...)")
    return eidr, ids


def attributes(line):
    """The attribute list of a tag as a dict, without the quotes."""
    return {k: v.strip('"') for k, v in ATTRIBUTE.findall(line.split(":", 1)[1])}


def asset_list_url(vast2sgai, vast, ad, cast=()):
    """vast-2-sgai's asset list for one ad. The VAST URL travels percent-encoded in vasturl,
    with the programme's cast (Type 01 HAND IDs) when there is one."""
    vast_for_ad = f"{vast}{'&' if '?' in vast else '?'}ad={quote(ad)}"
    if cast:
        vast_for_ad += f"&cast={','.join(cast)}"
    return f"{vast2sgai.rstrip('/')}/api/asset-list?vasturl={quote(vast_for_ad, safe='')}"


def interstitial(break_tag, asset_list, eidr=None):
    """The interstitial for one break, from the break's SCTE35-OUT tag.
    eidr: the programme's, as X-CONTENT-EIDR; left out when None."""
    a = attributes(break_tag)
    duration = float(a["DURATION"])
    return (
        f'#EXT-X-DATERANGE:ID="{a["ID"]}-sgai",CLASS="{INTERSTITIAL}",'
        f'START-DATE="{a["START-DATE"]}",DURATION={duration:.3f},'
        f'X-ASSET-LIST="{asset_list}",X-RESUME-OFFSET={duration:.3f},'
        f'X-RESTRICT="{RESTRICT}"'
        + (f',X-CONTENT-EIDR="{eidr}"' if eidr else "")
    )


def segment_uri(base, uri):
    """A relative segment URI, seen from the new playlist. urljoin for a URL
    base; a relative base is put in front as it is (urljoin drops a leading ../)."""
    if not base or "://" in uri or uri.startswith("/"):
        return uri
    return urljoin(base, uri) if "://" in base else base + uri


def sgai_playlist(content, asset_list, segments_base="", eidr=None):
    """
    content: the content's media playlist (text).
    asset_list: the X-ASSET-LIST URL for every break.
    segments_base: where the segments are, seen from the new playlist, so it
                   can live somewhere else than the segments.
    eidr: the programme's EIDR, on every interstitial; None leaves it out.
    """
    if not content.startswith("#EXTM3U") or "#EXT-X-PROGRAM-DATE-TIME:" not in content:
        raise ValueError("not a media playlist with EXT-X-PROGRAM-DATE-TIME")
    out, breaks = [], 0
    for line in content.splitlines():
        if line.startswith("#EXT-X-DATERANGE:") and INTERSTITIAL in line:
            raise ValueError("the content playlist already has an interstitial")
        if line and not line.startswith("#"):
            line = segment_uri(segments_base, line)
        out.append(line)
        if line.startswith("#EXT-X-DATERANGE:") and "SCTE35-OUT=" in line:
            a = attributes(line)
            if "DURATION" not in a or "START-DATE" not in a:
                raise ValueError(f'break {a.get("ID", "?")}: no START-DATE or DURATION')
            out.append(interstitial(line, asset_list, eidr))
            breaks += 1
    if not breaks:
        raise ValueError("no ad break (EXT-X-DATERANGE with SCTE35-OUT) in the content playlist")
    return "\n".join(out) + "\n"


def read(source):
    if source.startswith(("http://", "https://")):
        with urllib.request.urlopen(source, timeout=30) as r:
            return r.read().decode("utf-8")
    return Path(source).read_text(encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("content", help="the content's media playlist (media.m3u8), a path or a URL")
    ap.add_argument("--vast2sgai", required=True, help="vast-2-sgai's base URL")
    ap.add_argument("--vast", required=True, help="the ad server's /vast URL, without ?ad=")
    ap.add_argument("--ads", nargs="+", help="one playlist per ad (default: every ad of demo_ads in ids.json)")
    ap.add_argument("--segments", default="../content/",
                    help="where the content's segments are, from the written playlist "
                         "(default ../content/, as on CloudFront); a URL for a local test")
    ap.add_argument("--out", default="out/sgai", help="output folder (default out/sgai)")
    ap.add_argument("--content-ids", default=str(CONTENT_IDS),
                    help="the bridge's output for this content, with its EIDR and cast "
                         "(default out/bridge/content/content_ids.json)")
    args = ap.parse_args()

    for name, url in (("--vast2sgai", args.vast2sgai), ("--vast", args.vast)):
        if not url.startswith(("http://", "https://")):
            sys.exit(f"{name} must be an http(s) URL")

    ads = args.ads or list(demo_ads.read(json.loads(IDS_JSON.read_text(encoding="utf-8"))))
    eidr, cast = content_ids(args.content_ids)
    if eidr is None:
        print(f"no {args.content_ids}: run pipeline/bridge.py --content on the programme's signed "
              "mezzanine. The interstitial carries no X-CONTENT-EIDR, and the VAST URL no cast.",
              file=sys.stderr)
    content = read(args.content)
    # Build every playlist before writing any: a bad input writes nothing
    asset_lists = {ad: asset_list_url(args.vast2sgai, args.vast, ad, cast) for ad in ads}
    playlists = {ad: sgai_playlist(content, url, args.segments, eidr) for ad, url in asset_lists.items()}
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for ad, text in playlists.items():
        path = out / f"{ad}.m3u8"
        path.write_text(text, encoding="utf-8", newline="\n")
        print(f"{path}  X-ASSET-LIST {asset_lists[ad]}")


if __name__ == "__main__":
    try:
        main()
    except ValueError as e:
        sys.exit(f"{e}. Nothing written.")
