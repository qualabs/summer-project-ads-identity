"""
make_signer_cases.py

Signs a 1 s clip once per signer and writes each one's detached C2PA
manifest, for test/signer-cases.html to read with the player's own signature
check (#162). Everything goes to out/signer-cases/ (not committed, not
uploaded):

  cases.json         the cases made, and what the check should say of each
  c2pa/<case>.c2pa   each case's detached manifest
  work/<case>/       its certificates, manifest definition and signed clip

  Case                  Signer                                        Needs
  other-ca              a chain from another CA                       -
  copied-names          another CA with the demo CA's names, own keys -
  producer              the demo producer certificate (control)       --ca
  expired               from the demo intermediate CA, for 3 minutes  --ca
  producer-timestamped  producer, with an RFC 3161 time stamp         --ca, a TSA
  expired-timestamped   expired, with an RFC 3161 time stamp          --ca, a TSA

  python player/test/make_signer_cases.py
  python player/test/make_signer_cases.py --ca <demo CA folder>
  python player/test/make_signer_cases.py --ca <demo CA folder> --no-tsa

The keys:
- Every key it makes is deleted once its case is signed: work/ keeps only
  certificates.
- The demo producer and intermediate keys are read where they are, in the CA
  folder, and never copied. The CA folder must be outside the repository.
- From the demo intermediate CA it issues only the expired certificate:
  valid from a minute ago for three minutes, with a random serial (the CA's
  serial files are not touched). Nothing valid in the future is issued.
  c2patool does not sign with a certificate that is not valid at signing
  time, so that case is not made.

The time-stamped cases send a hash of the signature to the time stamp
authority (--tsa, DigiCert's public one by default); --no-tsa skips them.

Needs openssl (with -not_before/-not_after for --ca), c2patool and ffmpeg.
"""

import argparse
import json
import secrets
import shutil
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "out" / "signer-cases"
TSA = "http://timestamp.digicert.com"
EXPIRED_FOR = timedelta(minutes=3)

DEMO = "/C=UY/L=Montevideo/O=Qualabs/OU=Ads-Identity PoC - demo only"
OTHER = "/C=UY/L=Montevideo/O=Not Qualabs/OU=signer trust test"

# Placeholder IDs, the same as signature.test.mjs and signer-cases.html
HAND = {
    "humanIdentity": "10.23/AAAA-0000-0000-0000-0001",
    "licensedHumanLikeness": "10.23/AAAA-0000-0000-0000-0002",
    "productionEntity": "10.23/AAAA-0000-0000-0000-0004",
}

# The demo CA's certificate extensions (those of c2patool's sample chain)
EXTENSIONS = """\
[root]
basicConstraints = critical, CA:TRUE
keyUsage = critical, digitalSignature, keyCertSign, cRLSign
subjectKeyIdentifier = hash

[intermediate]
basicConstraints = critical, CA:TRUE, pathlen:0
keyUsage = critical, digitalSignature, keyCertSign, cRLSign
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always

[signer]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature, nonRepudiation
extendedKeyUsage = critical, emailProtection
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always
"""

# What judgeSignature should give for each case (signature.test.mjs, #162)
UNTRUSTED = ["signingCredential.untrusted"]
EXPIRED = ["signingCredential.untrusted", "signingCredential.expired"]


def run(*args):
    r = subprocess.run([str(a) for a in args], capture_output=True, text=True)
    if r.returncode:
        last = (r.stderr or r.stdout).strip().splitlines()[-1:] or ["no output"]
        sys.exit(f"{Path(str(args[0])).name} failed: {last[0]}")
    return r.stdout + r.stderr


def key(path):
    run("openssl", "genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256", "-out", path)


def issue(d, name, subject, ca_cert, ca_key, section, ext, validity):
    """A certificate for a new key, d/<name>.pem, signed by ca_cert/ca_key."""
    key(d / f"{name}.key")
    run("openssl", "req", "-new", "-key", d / f"{name}.key", "-subj", subject, "-out", d / f"{name}.csr")
    run("openssl", "x509", "-req", "-in", d / f"{name}.csr", "-CA", ca_cert, "-CAkey", ca_key,
        "-set_serial", f"0x{secrets.token_hex(16)}", "-sha256", *validity,
        "-extfile", ext, "-extensions", section, "-out", d / f"{name}.pem")
    (d / f"{name}.csr").unlink()
    return d / f"{name}.pem"


def chain_of_own(d, base, prefix, ext):
    """A whole chain with new keys: root, intermediate and signer, named
    '<prefix> Root CA', '<prefix> Intermediate CA', '<prefix> Producer'."""
    d.mkdir(parents=True)
    key(d / "root.key")
    run("openssl", "req", "-new", "-x509", "-key", d / "root.key", "-sha256", "-days", "3650",
        "-subj", f"{base}/CN={prefix} Root CA", "-config", ext, "-extensions", "root", "-out", d / "root.pem")
    issue(d, "intermediate", f"{base}/CN={prefix} Intermediate CA", d / "root.pem", d / "root.key",
          "intermediate", ext, ["-days", "1825"])
    issue(d, "signer", f"{base}/CN={prefix} Producer", d / "intermediate.pem", d / "intermediate.key",
          "signer", ext, ["-days", "730"])
    return chain(d, d / "signer.pem", d / "intermediate.pem"), d / "signer.key"


def chain(d, signer, intermediate):
    """What c2patool signs with: the signer's certificate, then the intermediate."""
    path = d / "chain.pem"
    path.write_text(signer.read_text() + intermediate.read_text())
    return path


def drop_keys(d):
    for k in d.glob("*.key"):
        k.unlink()


def sign(name, clip, cert_chain, signer_key, tsa=None):
    """Signs the clip and writes the detached manifest as c2pa/<name>.c2pa."""
    d = OUT / "work" / name
    d.mkdir(parents=True, exist_ok=True)
    manifest = {
        "alg": "es256",
        **({"ta_url": tsa} if tsa else {}),
        "sign_cert": cert_chain.resolve().as_posix(),
        "private_key": signer_key.resolve().as_posix(),
        "claim_generator_info": [{"name": "IdentityWG-HAND-PoC", "version": "0.1"}],
        "title": f"signer-case-{name}.mp4",
        "assertions": [
            {"label": "c2pa.actions", "data": {"actions": [{
                "action": "c2pa.created",
                "digitalSourceType": "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
            }]}},
            {"label": "org.hand-id.identity", "data": {
                **HAND, "resolver": "https://doi.org/",
                "note": f"Signer test (#162): {name}. Placeholder IDs, not a production signature.",
            }},
        ],
    }
    (d / "manifest.json").write_text(json.dumps(manifest, indent=2))
    run("c2patool", clip, "-m", d / "manifest.json", "-o", d / "signed.mp4", "-f")
    shutil.rmtree(d / "ingredient", ignore_errors=True)
    run("c2patool", d / "signed.mp4", "--ingredient", "-o", d / "ingredient")
    shutil.copyfile(d / "ingredient" / "manifest_data.c2pa", OUT / "c2pa" / f"{name}.c2pa")
    print(f"{name}: signed")


def demo_ca(folder):
    ca = folder.resolve()
    if ca == ROOT or ROOT in ca.parents:
        sys.exit("the CA folder is inside the repository: its keys must never be there")
    for f in ("public/signer_chain.pem", "public/intermediate.pem", "private/signer.key", "private/intermediate.key"):
        if not (ca / f).is_file():
            sys.exit(f"not a demo CA folder: no {f} in {ca}")
    if "-not_after" not in run("openssl", "x509", "-help"):
        sys.exit("this openssl has no -not_before/-not_after, needed for the expired certificate")
    return ca


def utc(t):
    return t.strftime("%Y%m%d%H%M%SZ")


def main():
    p = argparse.ArgumentParser(description="Detached C2PA manifests, one per signer, for test/signer-cases.html (#162)")
    p.add_argument("--ca", type=Path, help="the demo CA folder (public/, private/): adds the producer and expired cases")
    p.add_argument("--tsa", default=TSA, help=f"time stamp authority for the time-stamped cases (default {TSA})")
    p.add_argument("--no-tsa", action="store_true", help="don't make the time-stamped cases")
    args = p.parse_args()
    ca = demo_ca(args.ca) if args.ca else None
    tsa = None if args.no_tsa else args.tsa

    shutil.rmtree(OUT, ignore_errors=True)
    (OUT / "c2pa").mkdir(parents=True)
    work = OUT / "work"
    work.mkdir()
    ext = work / "extensions.cnf"
    ext.write_text(EXTENSIONS)
    clip = work / "clip.mp4"
    run("ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=25",
        "-t", "1", "-pix_fmt", "yuv420p", clip)

    cases = []

    def case(name, signer, expect, read_after=None):
        cases.append({"name": name, "signer": signer, "expect": expect, "readAfter": read_after})

    for name, base, prefix, signer in [
        ("other-ca", OTHER, "Other Demo", "A chain from another CA"),
        ("copied-names", DEMO, "Qualabs Demo", "Another CA with the demo CA's names, its own keys"),
    ]:
        d = work / name
        sign(name, clip, *chain_of_own(d, base, prefix, ext))
        drop_keys(d)
        case(name, signer, UNTRUSTED)

    if ca:
        producer = (ca / "public" / "signer_chain.pem", ca / "private" / "signer.key")
        sign("producer", clip, *producer)
        case("producer", "The demo producer certificate (control)", [])
        if tsa:
            sign("producer-timestamped", clip, *producer, tsa=tsa)
            case("producer-timestamped", "The demo producer certificate, with a time stamp", [])

        d = work / "expired"
        d.mkdir(parents=True)
        now = datetime.now(timezone.utc).replace(microsecond=0)
        ends = now - timedelta(minutes=1) + EXPIRED_FOR
        cert = issue(d, "signer", f"{DEMO}/CN=Qualabs Demo Producer (expires {ends:%H:%M} UTC)",
                     ca / "public" / "intermediate.pem", ca / "private" / "intermediate.key", "signer", ext,
                     ["-not_before", utc(now - timedelta(minutes=1)), "-not_after", utc(ends)])
        expired = (chain(d, cert, ca / "public" / "intermediate.pem"), d / "signer.key")
        read_after = (ends + timedelta(seconds=5)).isoformat().replace("+00:00", "Z")
        sign("expired", clip, *expired)
        case("expired", "From the demo intermediate CA for 3 minutes, read after it expired", EXPIRED, read_after)
        if tsa:
            sign("expired-timestamped", clip, *expired, tsa=tsa)
            case("expired-timestamped", "The same expired certificate, with a time stamp", EXPIRED, read_after)
        drop_keys(d)

    left = list(work.rglob("*.key"))
    if left:
        sys.exit(f"keys left in {work}: {', '.join(str(k) for k in left)}")
    (OUT / "cases.json").write_text(json.dumps({
        "made": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "c2patool": run("c2patool", "--version").strip(),
        "cases": cases,
    }, indent=2))
    print(f"wrote {OUT / 'cases.json'} ({len(cases)} cases)")
    if ca:
        print(f"read the expired cases after {read_after}")


if __name__ == "__main__":
    main()
