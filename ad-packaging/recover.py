"""
recover.py

From a copy of the ad back to its signed manifest and HAND IDs, with no
text metadata at all: only the picture.

  1. wmtool.mjs reads the luma watermark from every frame of the inputs
     together: a file, an HLS playlist, or segments.
  2. The ID finds the manifest in the repository (softbinding.py):
     <repo>/watermark/<id>.c2pa, where <repo> is a folder (out/c2pa) or a
     URL (the deployed demo's /c2pa).
  3. c2patool checks it, as the bridge does, also tolerating the video's
     hash: it is of the mezzanine, not of this copy (the player's check
     accepts the same).
  4. The manifest's own soft binding must name the same ID: a repository
     entry that points at another ad's manifest is caught here.
  5. Its HAND IDs, from the org.hand-id.identity assertion.

  python ad-packaging/recover.py <video, playlist or segments...> [--repo out/c2pa]

Prints JSON. "accepted" lists the failures c2patool reported and this
accepts; c2patool's own validation_state is "Invalid" for any failure, so it
says Invalid for a manifest read without its video. Exit code 3 when there
is no watermark (or no manifest for it), 2 when the manifest can't be
trusted or is not this watermark's, 1 when the inputs can't be read or the
repository can't be reached (or answers with an error other than 403/404).

Needs node, ffmpeg, ffprobe and c2patool on the PATH.
"""

import argparse
import json
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "pipeline"))
import extract_hand  # noqa: E402
import softbinding  # noqa: E402

# The manifest is read without the video it was signed on
TOLERATED = extract_hand.TOLERATED | {"assertion.bmffHash.mismatch"}


class NotFound(Exception):
    pass


class Failed(Exception):
    """The inputs couldn't be read, or the repository couldn't be reached."""


def read_watermark(inputs, run=subprocess.run):
    """What wmtool.mjs reads from the inputs: {"id", "ok", "strength", "frames"}."""
    try:
        out = run(["node", str(HERE / "wmtool.mjs"), "read", *map(str, inputs)],
                  capture_output=True, text=True, check=True).stdout
    except subprocess.CalledProcessError as e:
        last = (e.stderr or "").strip().splitlines()[-1:] or ["no message"]
        raise Failed(f"couldn't read {' '.join(map(str, inputs))}: {last[0]}")
    return json.loads(out)


def fetch_manifest(repo, wm_id, dst, urlopen=urllib.request.urlopen):
    """Copies <repo>/watermark/<id>.c2pa to dst. repo: a folder or an http(s) URL."""
    if str(repo).startswith(("http://", "https://")):
        url = f"{str(repo).rstrip('/')}/watermark/{softbinding.check_id(wm_id)}.c2pa"
        try:
            with urlopen(url, timeout=30) as r:
                dst.write_bytes(r.read())
        except urllib.error.HTTPError as e:
            # CloudFront in front of S3 answers 403 for a key that isn't there
            if e.code in (403, 404):
                raise NotFound(f"no manifest for watermark {wm_id} ({url}: {e.code})")
            raise Failed(f"couldn't fetch {url}: HTTP {e.code}")
        except (urllib.error.URLError, OSError) as e:
            raise Failed(f"couldn't fetch {url}: {getattr(e, 'reason', e)}")
        return url
    src = softbinding.repo_path(repo, wm_id)
    if not src.is_file():
        raise NotFound(f"no manifest for watermark {wm_id} ({src})")
    dst.write_bytes(src.read_bytes())
    return str(src)


def check_manifest(store, wm_id):
    """Steps 3 to 5 on the manifest's store. Raises extract_hand.NotTrusted."""
    found = extract_hand.extract_from(store, TOLERATED)
    try:
        bound = softbinding.watermark_id(store)
    except ValueError as e:
        raise extract_hand.NotTrusted(f"the manifest's soft binding is malformed: {e}")
    if bound != wm_id:
        raise extract_hand.NotTrusted(
            f"the repository's manifest for watermark {wm_id} binds to {bound or 'no watermark'}: it is not this ad's")
    failures = [f["code"] for f in store.get("validation_results", {}).get("activeManifest", {}).get("failure", [])]
    return {**found, "accepted": failures}


def recover(inputs, repo, read=read_watermark, fetch=fetch_manifest, read_store=extract_hand.read_store):
    wm = read(inputs)
    if not wm.get("id"):
        raise NotFound(f"no watermark found (strength {wm.get('strength')}, {wm.get('frames')} frames)")
    with tempfile.TemporaryDirectory() as tmp:
        local = Path(tmp) / f"{wm['id']}.c2pa"
        where = fetch(repo, wm["id"], local)
        found = check_manifest(read_store(local), wm["id"])
    return {"watermark": wm, "manifest": where, **found}


def main():
    sys.stdout.reconfigure(encoding="utf-8")  # Windows console defaults to cp1252
    ap = argparse.ArgumentParser()
    ap.add_argument("inputs", nargs="+", help="a video, an HLS playlist, or segments")
    ap.add_argument("--repo", default=str(ROOT / "out" / "c2pa"),
                    help="the manifests' folder or URL, with watermark/<id>.c2pa in it")
    args = ap.parse_args()
    try:
        r = recover(args.inputs, args.repo)
    except NotFound as e:
        print(f"⛔ {e}.")
        sys.exit(3)
    except extract_hand.NotTrusted as e:
        print(f"⛔ {e}.")
        sys.exit(2)
    except Failed as e:
        print(f"⛔ {e}.")
        sys.exit(1)
    print(json.dumps(r, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
