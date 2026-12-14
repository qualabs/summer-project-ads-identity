"""
sign_mezzanine.py

The producer's step, with the luma watermark: writes a watermark ID into
every frame of the unsigned mezzanine (wmtool.mjs), then signs it with the
producer's manifest plus two things (softbinding.py):

  - a c2pa.watermarked action, and
  - a c2pa.soft-binding assertion with the watermark ID,

so the signed manifest itself says which watermark is its own.

  python ad-packaging/sign_mezzanine.py <unsigned.mp4> <manifest.json> <signed.mp4> [--id 3fa9c1]

manifest.json is the producer's c2patool manifest (alg, sign_cert,
private_key, the org.hand-id.identity assertion with the real HAND IDs). It
and the key stay where they are: both must be outside the repository (this
checkout and, from a worktree, the main one), and the key is never copied,
only its path is passed to c2patool. The manifest with the two additions
is never written anywhere: c2patool gets it as text (-c), run from the
manifest's folder, so its relative paths (a thumbnail, an ingredient)
resolve as they do for the original.

If a step fails, it says why (the last line wmtool or c2patool wrote) and
leaves no signed file behind.

--id: the watermark ID, 6 lowercase hex digits; a random one by default.
The ID is a key, not the Ad-ID.

Then package the signed mezzanine as always (package_ad.py): it also writes
the manifest under the watermark ID.

Needs node, ffmpeg, ffprobe and c2patool on the PATH.
"""

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "pipeline"))
import extract_hand  # noqa: E402
import softbinding  # noqa: E402

ACTIONS = ("c2pa.actions", "c2pa.actions.v2")


class Failed(Exception):
    """wmtool.mjs or c2patool failed."""


def step(run, cmd, what, **kwargs):
    """Runs one tool; its failure is a Failed with the last line it wrote."""
    try:
        run(cmd, check=True, **kwargs)
    except FileNotFoundError:
        raise Failed(f"{cmd[0]} is not on the PATH") from None
    except subprocess.CalledProcessError as e:
        last = [line.strip() for line in (e.stderr or "").splitlines() if line.strip()][-1:]
        raise Failed(f"{what} failed: {last[0] if last else f'exit code {e.returncode}'}") from None


def checkouts(root=ROOT, run=subprocess.run):
    """This checkout and, run from a worktree, the main one."""
    roots = {Path(root).resolve()}
    try:
        r = run(["git", "-C", str(root), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                capture_output=True, text=True)
    except FileNotFoundError:  # no git: this checkout is all there is to check
        return roots
    if r.returncode == 0 and r.stdout.strip():
        roots.add(Path(r.stdout.strip()).resolve().parent)
    return roots


def outside(path, roots, what):
    p = Path(path).resolve()
    if any(p == r or r in p.parents for r in roots):
        raise ValueError(f"{what} is inside the repository ({p}): it must never be there")
    return p


def with_watermark(manifest, wm_id, base):
    """
    The producer's manifest with the c2pa.watermarked action and the soft
    binding added, and sign_cert and private_key as absolute paths (they were
    relative to base, the manifest's folder). The original is not changed.
    """
    m = json.loads(json.dumps(manifest))
    for field in ("sign_cert", "private_key"):
        if not m.get(field):
            raise ValueError(f"the manifest has no {field}")
        m[field] = str((Path(base) / m[field]).resolve()).replace("\\", "/")
    assertions = m.setdefault("assertions", [])
    if any(a.get("label", "").startswith(softbinding.LABEL) for a in assertions):
        raise ValueError("the manifest already has a soft binding")
    actions = next((a for a in assertions if a.get("label") in ACTIONS), None)
    if actions is None:
        actions = {"label": "c2pa.actions", "data": {"actions": []}}
        assertions.insert(0, actions)
    actions.setdefault("data", {}).setdefault("actions", []).append({"action": softbinding.ACTION})
    assertions.append(softbinding.assertion(wm_id))
    return m


def sign(unsigned, manifest_file, signed, wm_id, run=subprocess.run, read_store=extract_hand.read_store,
         roots=None):
    roots = checkouts() if roots is None else roots
    manifest_file = outside(manifest_file, roots, "the manifest (it has the real HAND IDs)")
    manifest = json.loads(manifest_file.read_text(encoding="utf-8-sig"))  # PowerShell writes a BOM
    m = with_watermark(manifest, softbinding.check_id(wm_id), manifest_file.parent)
    outside(m["private_key"], roots, "the private key")
    if Path(signed).exists():
        raise ValueError(f"{signed} already exists")
    signed = Path(signed).resolve()  # c2patool runs from the manifest's folder
    try:
        with tempfile.TemporaryDirectory() as tmp:
            marked = Path(tmp) / "watermarked.mp4"
            step(run, ["node", str(HERE / "wmtool.mjs"), "embed", str(unsigned), str(marked), wm_id],
                 "wmtool.mjs embed")
            step(run, ["c2patool", str(marked), "-c", json.dumps(m), "-o", str(signed)], "c2patool",
                 cwd=manifest_file.parent, capture_output=True, text=True, encoding="utf-8", errors="replace")
        # What package_ad.py will see: a manifest the bridge accepts, bound to this ID
        store = read_store(signed)
        found = extract_hand.extract_from(store)
        bound = softbinding.watermark_id(store)
        if bound != wm_id:
            raise ValueError(f"the signed manifest binds to {bound}, not {wm_id}")
    except BaseException:
        signed.unlink(missing_ok=True)  # it didn't exist before: nothing half-done is left
        raise
    return {"watermark": wm_id, "signed": str(signed), **found}


def main():
    sys.stdout.reconfigure(encoding="utf-8")  # Windows console defaults to cp1252
    ap = argparse.ArgumentParser()
    ap.add_argument("unsigned", help="the mezzanine before signing")
    ap.add_argument("manifest", help="the producer's c2patool manifest JSON, outside the repository")
    ap.add_argument("signed", help="where the watermarked, signed mezzanine goes")
    ap.add_argument("--id", default=None, help="the watermark ID (6 lowercase hex digits); random by default")
    args = ap.parse_args()
    wm_id = args.id or softbinding.new_id()
    try:
        r = sign(args.unsigned, args.manifest, args.signed, wm_id)
    except (ValueError, extract_hand.NotTrusted, Failed) as e:
        sys.exit(f"⛔ {e}")
    print(json.dumps(r, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
