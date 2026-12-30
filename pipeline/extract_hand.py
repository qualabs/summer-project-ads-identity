"""
extract_hand.py

Reads the HAND IDs out of a C2PA-signed video, before it is packaged
(packaging re-encodes the video and the signature stops matching).
Same logic as puente/puente.mjs from the C2PA exploration, in Python:

  1. c2patool reads the manifest store, with the player's trust anchors
     (player/trustanchors.js: our root CA only). No manifest -> fail.
  2. Validation: any failure -> fail. A signer our root CA didn't issue
     shows up as signingCredential.untrusted (the c2patool test
     certificate too), a changed byte in the video as a hash mismatch.
  3. The org.hand-id.identity assertion, in the active manifest or in
     an ingredient (a re-signed file keeps the original as ingredient).

It does not query the HAND registry: in the demo that check happens in
the player (see the plan in the WG doc).

The programme's mezzanine (the content, not an ad) goes through the same
two first steps, then (extract_content):

  3. The org.qualabs.programme assertion, with the programme's EIDR, and in
     the same manifest the org.hand-id.cast assertion, with the HAND IDs of
     its cast (Type 01). The cast's shape is provisional, to be agreed with
     HAND: org.hand-id.identity holds one identity, a cast is a list.

  python pipeline/extract_hand.py media_src/signed_mezzanine.mp4
  python pipeline/extract_hand.py --content media_src/signed_programme.mov
Exit code 2 when the file can't be trusted.
"""

import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from tools import Failed

CAST = "org.hand-id.cast"
PROGRAMME = "org.qualabs.programme"
# An EIDR content ID: the 10.5240 prefix, five groups of four hex digits and a
# check character. sgai/make_sgai.py takes it from here. The ad server and
# infra/mediatailor.tf have copies, which sgai/test_sgai.py checks are equal.
EIDR = re.compile(r"^10\.5240/[0-9A-F]{4}(-[0-9A-F]{4}){4}-[0-9A-Z]$")
# The certificates the player trusts: one copy, which the bridge reads too
PLAYER_TRUST_ANCHORS = Path(__file__).resolve().parent.parent / "player" / "trustanchors.js"
PEM = re.compile(r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----", re.S)
UNTRUSTED = "signingCredential.untrusted"
# No failure is tolerated: a signer outside our root CA is refused
TOLERATED = frozenset()


class NotTrusted(Exception):
    pass


def trust_anchors(js=PLAYER_TRUST_ANCHORS):
    """The PEM certificates in the player's trustanchors.js."""
    pems = PEM.findall(Path(js).read_text(encoding="utf-8"))
    if not pems:
        raise NotTrusted(f"no certificate in {js}: no signer can be trusted")
    return "\n".join(pems) + "\n"


def read_store(path):
    """
    c2patool's report of a file's manifest store: a video, or a detached
    .c2pa. Validated against the player's trust anchors, given in a
    settings file: c2patool's trust --trust_anchors takes a Windows path
    (C:/...) for a URL and refuses it. No c2patool is a Failed, not an
    untrusted file.
    """
    settings = {"verify": {"verify_trust": True}, "trust": {"trust_anchors": trust_anchors()}}
    with tempfile.TemporaryDirectory() as tmp:
        settings_file = Path(tmp) / "c2pa.json"
        settings_file.write_text(json.dumps(settings), encoding="utf-8")
        try:
            out = subprocess.run(["c2patool", str(path), "--settings", str(settings_file)],
                                 capture_output=True, text=True, check=True).stdout
            return json.loads(out)
        except FileNotFoundError:
            raise Failed("c2patool is not on the PATH") from None
        except (subprocess.CalledProcessError, json.JSONDecodeError):
            raise NotTrusted("the file has no C2PA manifest (was it already transcoded?)")


def extract(path):
    return extract_from(read_store(path))


def validated(store, tolerated=TOLERATED):
    """
    Step 2: raises NotTrusted on any failure not in tolerated. Returns the
    failure codes, and the active manifest followed by its ingredients'
    manifests as (manifest, depth), the order steps 3 look in.
    """
    failures = [f["code"] for f in store.get("validation_results", {})
                .get("activeManifest", {}).get("failure", [])]
    serious = [c for c in failures if c not in tolerated]
    if UNTRUSTED in serious:
        raise NotTrusted("signed by a certificate our root CA did not issue (player/trustanchors.js): "
                         + ", ".join(serious))
    if serious:
        raise NotTrusted("invalid manifest: " + ", ".join(serious))

    manifests = store["manifests"]

    def chain(label, depth=0):
        m = manifests.get(label)
        if not m:
            return
        yield m, depth
        for ing in m.get("ingredients", []):
            if ing.get("active_manifest"):
                yield from chain(ing["active_manifest"], depth + 1)

    return failures, list(chain(store["active_manifest"]))


def provenance(store, failures, depth):
    """Where the IDs came from: which manifest, who signed, how it validated.
    "accepted": the failures c2patool reported and the caller tolerated."""
    active = store["manifests"][store["active_manifest"]]
    return {
        "from": "active manifest" if depth == 0 else f"ingredient level {depth}",
        "signer": active.get("signature_info", {}).get("issuer"),
        # Always false now: kept, as contract 1 has it
        "untrusted_cert": UNTRUSTED in failures,
        "validation_state": store.get("validation_state"),
        "accepted": failures,
    }


def assertion(manifest, label):
    """The data of the manifest's assertion with this label, or None."""
    return next((x["data"] for x in manifest.get("assertions", []) if x["label"] == label), None)


def extract_from(store, tolerated=TOLERATED):
    """
    Steps 2 and 3 on a store already read. tolerated: the failure codes that
    don't make it untrusted (a detached manifest read without its video also
    has the video's hash to tolerate).
    """
    failures, chain = validated(store, tolerated)
    for m, depth in chain:
        d = assertion(m, "org.hand-id.identity")
        if d is not None:
            ids = {"type01": d.get("humanIdentity"),
                   "type02": d.get("licensedHumanLikeness"),
                   "type04": d.get("productionEntity")}
            if not ids["type01"] or not ids["type02"]:
                raise NotTrusted("the org.hand-id.identity assertion does not carry Type 01 and Type 02")
            return {"hand": {k: v for k, v in ids.items() if v}, **provenance(store, failures, depth)}
    raise NotTrusted("the manifest does not carry the org.hand-id.identity assertion")


def extract_content(path):
    return content_from(read_store(path))


def content_from(store, tolerated=TOLERATED):
    """
    The programme's mezzanine: steps 1 and 2 as for an ad, then its EIDR and
    its cast from the first manifest that carries org.qualabs.programme. The
    EIDR is required. The cast may be missing (a programme with no HAND IDs
    yet: an empty list), but a cast that is there must be a list of Type 01.
    """
    failures, chain = validated(store, tolerated)
    for m, depth in chain:
        programme = assertion(m, PROGRAMME)
        if programme is None:
            continue
        eidr = programme.get("eidr") if isinstance(programme, dict) else None
        if not isinstance(eidr, str) or not EIDR.fullmatch(eidr):  # fullmatch: $ alone lets a trailing \n in
            raise NotTrusted(f"the {PROGRAMME} assertion does not carry an EIDR (10.5240/XXXX-XXXX-XXXX-XXXX-XXXX-C)")
        data = assertion(m, CAST)
        cast = [] if data is None else data.get("cast") if isinstance(data, dict) else None
        if not isinstance(cast, list) or not all(
                isinstance(c, dict) and isinstance(c.get("humanIdentity"), str) and c["humanIdentity"]
                for c in cast):
            raise NotTrusted(f"the {CAST} assertion is not a list of humanIdentity (Type 01)")
        return {"eidr": eidr, "cast": [{"type01": c["humanIdentity"]} for c in cast],
                **provenance(store, failures, depth)}
    raise NotTrusted(f"the manifest does not carry the {PROGRAMME} assertion (the programme's EIDR)")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")  # Windows console defaults to cp1252
    args = sys.argv[1:]
    content = args[:1] == ["--content"]
    if len(args) != (2 if content else 1):
        raise SystemExit("usage: python pipeline/extract_hand.py [--content] <signed_video>")
    try:
        r = (extract_content if content else extract)(args[-1])
    except NotTrusted as e:
        print(f"⛔ {e}. No IDs written.")
        sys.exit(2)
    except Failed as e:
        print(f"⛔ {e}.")
        sys.exit(1)
    print(json.dumps(r, indent=2, ensure_ascii=False))
