# pipeline

The bridge: can the HAND IDs signed into an ad be taken out of its C2PA
manifest, and handed to the ad chain only when the signature holds?

## What it does

- [`bridge.py`](bridge.py): verifies the C2PA of the mezzanine, extracts the
  HAND IDs and writes `out/bridge/hand_ids.json` (for the ad server) and
  `out/bridge/svta2053.json` (the SVTA2053 payload, for whoever writes the
  playlist: the Ad-ID and the HAND IDs). No EIDR: the programme the ad
  plays in is written by whoever places the ad (contract 3). Their formats are contract 1 in
  [`CONTRACTS.md`](../CONTRACTS.md).
- [`extract_hand.py`](extract_hand.py): the C2PA read. `c2patool` reads the
  manifest store; any validation failure other than
  `signingCredential.untrusted` (the c2patool test certificate) refuses the
  file; the `org.hand-id.identity` assertion is looked up in the active
  manifest, then in its ingredients (a re-signed file keeps the original as
  ingredient).
- [`svta2053.py`](svta2053.py): the SVTA2053 payload
  (`{"version": 1, "identifiers": [...]}`, base64) and the
  `EXT-X-DATERANGE` line (contract 3).

## How to run it

Needs `c2patool` and `ffprobe` on the PATH. Run it on the mezzanine, before
packaging: a re-encode breaks the signature.

```bash
python pipeline/bridge.py media_src/signed_ad.mp4 [--ad-id QLAB0000002H] [--out out/bridge]
```

Exit code 2 means the file can't be trusted: nothing is written, and any
previous output in `--out` is removed, so nobody picks up stale IDs (a
missing bridge output means the ad is not served).

### The programme's mezzanine (`--content`)

The content the ads play in (Tears of Steel) is signed too, with its EIDR
and the HAND IDs of its cast, so neither is typed into the repository. The
bridge verifies it the same way and writes `out/bridge/content/content_ids.json`
(contract 1), for whoever places the ad: `sgai/make_sgai.py` and, through
the bucket, MediaTailor's ADS URL.

```bash
python pipeline/bridge.py --content media_src/signed_programme.mov [--out out/bridge/content]
```

Exit code 2 when the C2PA does not validate or carries no EIDR: the file is
removed, and the ad is placed without the programme's EIDR. The folder stays,
empty, so `infra/upload.sh` removes the deployed file too.

The manifest is two assertions, next to the signing fields (`alg`,
`sign_cert`, `private_key`):

```json
{"label": "org.qualabs.programme", "data": {"eidr": "10.5240/AAAA-AAAA-AAAA-AAAA-AAAA-C"}},
{"label": "org.hand-id.cast", "data": {"cast": [{"humanIdentity": "10.23/AAAA-…"}, …]}}
```

`org.hand-id.cast` is provisional, to be agreed with HAND:
`org.hand-id.identity` holds one identity, and a cast is a list. Signed with
plain c2patool, without the ad's watermark:

```bash
c2patool media_src/tears_of_steel_720p.mov -m <manifest.json> -o media_src/signed_programme.mov
```

As for the ad, the manifest and the key stay outside the repository. In the
demo we sign it with our own CA's producer certificate (#111); in a real
deployment the programme's owner would sign it with theirs.

To decode a payload: `python pipeline/svta2053.py <base64>`.

## Tests

```bash
python -m unittest discover pipeline
```

No `c2patool`, `ffprobe` or media needed: the tests replace the c2patool
call with the JSON it would print, and ffprobe with its output, built in
the tests with placeholder IDs (`10.23/AAAA-…`). They cover:

- `test_svta2053.py`: the payload (version 1, Ad-ID first, types in order,
  a type with no scheme in `ids.json` refused), its decoding (other
  versions and identifiers without scheme or value refused), the round trip
  and the `EXT-X-DATERANGE` line.
- `test_extract_hand.py`: no manifest, the validation failures (serious
  ones refused and named, the test certificate tolerated and reported),
  the IDs in the active manifest or an ingredient, and the refusals (no
  identity assertion, no Type 01 or Type 02).
- `test_bridge.py`: what `hand_ids.json` and `svta2053.json` carry, the
  duration, and that an untrusted file exits 2 and removes the previous
  output. With `--content`: what `content_ids.json` carries (no Ad-ID, no
  SVTA2053), its default folder, and that an untrusted programme exits 2
  and removes only its own previous output.
- `test_extract_hand.py`, the programme: the EIDR and the cast in order, a
  missing cast as an empty list, both from an ingredient, the same
  validation as an ad, and the refusals (no `org.qualabs.programme`, an
  EIDR that is not one, a cast that is not a list of Type 01).

Not covered: `c2patool` itself and a real signed file. That still needs the
mezzanine in `media_src/` and a run of the bridge by hand.

## What we found

- The c2patool test certificate fails validation as
  `signingCredential.untrusted`: it is tolerated, and reported as
  `untrusted_cert`, so the demo can use it. In production it would be
  rejected.
- A changed byte in the video shows up as a hash-mismatch failure, which
  refuses the file.
- With these tests (ub-mode's tools, 2 December 2026): coverage 90% (the
  rest is the command-line entry points); mutator kills every mutant of the
  three modules (38 of 38); crapper puts every function under 10 except
  `extract`, at 14 with full coverage: its complexity alone is over the
  limit, and bringing it down means splitting it, which these tests now
  make safe.
