"""
softbinding.py

What ties the luma watermark (watermark.mjs) to the signed manifest: the
manifest's c2pa.soft-binding assertion says which watermark ID is its own,
and the manifest repository keeps a copy of the manifest under that ID
(CONTRACTS.md contract 4):

  out/c2pa/watermark/<id>.c2pa     <id>: 6 lowercase hex digits, "3fa9c1"

The assertion, as c2patool writes it from the producer's manifest JSON:

  {"label": "c2pa.soft-binding",
   "data": {"alg": "org.qualabs.luma-wm.1",
            "blocks": [{"scope": {}, "value": "P6nB"}]}}

value is the ID's 3 bytes in base64. Where this is not what C2PA 2.2 asks
(section 18.10.2): value is written as a text string, not bytes (c2patool
0.27 writes what the JSON says, and JSON has no bytes); there is no pad; and
alg is our own name, not one from the C2PA soft binding algorithm list.
"""

import base64
import binascii
import re
import secrets
from pathlib import Path

ALG = "org.qualabs.luma-wm.1"
LABEL = "c2pa.soft-binding"
ACTION = "c2pa.watermarked"
HEX = re.compile(r"[0-9a-f]{6}")


def check_id(wm_id):
    if not isinstance(wm_id, str) or not HEX.fullmatch(wm_id):
        raise ValueError(f"not a watermark ID (6 lowercase hex digits): {wm_id!r}")
    return wm_id


def new_id():
    """A random 24-bit ID: a key for the repository, not the Ad-ID. Never
    000000, which is what nothing at all would look like."""
    while True:
        v = secrets.randbits(24)
        if v:
            return f"{v:06x}"


def to_value(wm_id):
    return base64.b64encode(bytes.fromhex(check_id(wm_id))).decode("ascii")


def from_value(value):
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, TypeError, ValueError):
        raise ValueError(f"the soft binding value is not base64: {value!r}")
    if len(raw) != 3:
        raise ValueError(f"the soft binding value is {len(raw)} bytes, not 3: {value!r}")
    return raw.hex()


def assertion(wm_id):
    """The assertion for the producer's manifest JSON."""
    return {"label": LABEL, "data": {"alg": ALG, "blocks": [{"scope": {}, "value": to_value(wm_id)}]}}


def watermark_id(store):
    """
    The watermark ID the active manifest of a c2patool store binds to, or
    None when it has no soft binding of ours. Only the active manifest: an
    ingredient's soft binding is about another file.
    """
    active = store["manifests"][store["active_manifest"]]
    ours = [a for a in active.get("assertions", [])
            if isinstance(a, dict) and isinstance(a.get("label"), str) and a["label"].startswith(LABEL)
            and isinstance(a.get("data"), dict) and a["data"].get("alg") == ALG]
    if not ours:
        return None
    if len(ours) > 1:
        raise ValueError(f"the manifest has {len(ours)} {ALG} soft bindings")
    blocks = ours[0]["data"].get("blocks")
    if not isinstance(blocks, list) or len(blocks) != 1 or not isinstance(blocks[0], dict):
        raise ValueError(f"the {ALG} soft binding must have exactly 1 block")
    return from_value(blocks[0].get("value"))


def repo_path(c2pa_dir, wm_id):
    """Where the manifest of a watermark ID is, next to the <Ad-ID>.c2pa ones."""
    return Path(c2pa_dir) / "watermark" / f"{check_id(wm_id)}.c2pa"
