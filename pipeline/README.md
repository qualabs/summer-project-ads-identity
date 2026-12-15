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
python pipeline/bridge.py media_src/signed_ad.mp4 [--ad-id QLAB0000001H] [--out out/bridge]
```

Exit code 2 means the file can't be trusted: nothing is written, and any
previous output in `--out` is removed, so nobody picks up stale IDs (a
missing bridge output means the ad is not served).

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
  output.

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
