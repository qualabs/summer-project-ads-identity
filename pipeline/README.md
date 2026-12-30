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
  manifest store, with the player's trust anchors (our root CA, read out of
  `player/trustanchors.js`: one copy for both); any validation failure
  refuses the file, `signingCredential.untrusted` too (a signer our root CA
  didn't issue, the c2patool test certificate among them); the
  `org.hand-id.identity` assertion is looked up in the active
  manifest, then in its ingredients (a re-signed file keeps the original as
  ingredient).
- [`svta2053.py`](svta2053.py): the SVTA2053 payload
  (`{"version": 1, "identifiers": [...]}`, base64) and the
  `EXT-X-DATERANGE` line (contract 3), with the class its caller gives
  (`ids.json`'s `svta2053.class`).
- [`tools.py`](tools.py): how a tool is run here and in `ad-packaging/`
  (`recover.py`, `sign_mezzanine.py`): a missing or failing tool is a
  `Failed` that names it and gives the last line it wrote.
- [`demo_ads.py`](demo_ads.py): the demo's ads, from `demo_ads` in
  [`ids.json`](../ids.json), checked.

### The demo's ads (`demo_ads` in `ids.json`)

```json
"demo_ads": {
  "legit": { "changed": null },
  "tampered": { "changed": "type04" }
}
```

The one list of the ads there are. The name is the ad's `?ad=<name>` and its
folder in `out/ad/` and `out/bridge/`; `changed` is the type of the HAND ID
altered on the way, `null` for none. To add an ad, add a line, then run
`ad-packaging/package_ad.py`, `sgai/make_sgai.py`, `infra/upload.sh media`
and release a version (or `terraform apply`, then `infra/upload.sh code`):
each one goes through the list. To take one off, remove its line and run the
same; delete its `out/sgai/<name>.m3u8` by hand, `make_sgai.py` only writes.
`package_ad.py` removes its bridge output, so it is no longer served, and its
folder in `out/ad/` if the last run's `ad.json` names it.
`legit` has to be there, unaltered: the other ads play its segments.

What the list doesn't do:

- An ad's altered ID is made up, so HAND doesn't have it. An ad with another
  real ID (a swapped one) needs that ID from a signed manifest: #145.
- The player shows an ad when one of its scenarios plays it
  (`player/scenarios.js`), and `ad_candidates` (`infra/variables.tf`) says
  which ads may take another's place. A new ad joins neither by itself.

## How to run it

Needs `c2patool` and `ffprobe` on the PATH. Run it on the mezzanine, before
packaging: a re-encode breaks the signature.

```bash
python pipeline/bridge.py media_src/signed_ad.mp4 [--ad-id QLAB0000002H] [--out out/bridge]
```

Exit code 2 means the file can't be trusted, 1 that a tool is missing
(c2patool, ffprobe) or the payload is wrong. Either way nothing is written,
and any previous output in `--out` is removed, so nobody picks up stale IDs
(a missing bridge output means the ad is not served).

### The programme's mezzanine (`--content`)

The content the ads play in (Tears of Steel) is signed too, with its EIDR
and the HAND IDs of its cast, so neither is typed into the repository. The
bridge verifies it the same way and writes `out/bridge/content/content_ids.json`
(contract 1), for whoever places the ad: `sgai/make_sgai.py` and, through
the bucket, MediaTailor's ADS URL.

```bash
python pipeline/bridge.py --content media_src/signed_programme.mov [--out out/bridge/content]
```

Exit code 2 when the C2PA does not validate or carries no EIDR, 1 when a tool
is missing: the file is removed, and the ad is placed without the programme's
EIDR. The folder stays,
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
demo we sign it with our own CA's producer certificate (#111). In a real
deployment the programme's owner would sign it with theirs, and that signer's
CA would have to be among the trust anchors: the bridge refuses any other
signer, for a programme as for an ad.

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
- `test_extract_hand.py`: no manifest, no c2patool, the trust anchors (the player's,
  given to c2patool), the validation failures (refused and named, a signer
  outside our root CA too),
  the IDs in the active manifest or an ingredient, and the refusals (no
  identity assertion, no Type 01 or Type 02).
- `test_demo_ads.py`: the list in order, the refusals (no list, no unaltered
  `legit`, a name that can't be a folder, an entry without a known type), and
  that the repository's own list is valid.
- `test_bridge.py`: what `hand_ids.json` and `svta2053.json` carry, the
  manifest store read once and returned, the duration, and that any
  failure removes the previous output: an untrusted file (a signer outside
  our root CA among them) exits 2, a missing tool or a payload that doesn't
  round-trip exits 1. With `--content`:
  what `content_ids.json` carries (no Ad-ID, no SVTA2053), its default
  folder, and that a failure (same) removes only its own previous output.
- `test_extract_hand.py`, the programme: the EIDR and the cast in order, a
  missing cast as an empty list, both from an ingredient, the same
  validation as an ad, and the refusals (no `org.qualabs.programme`, an
  EIDR that is not one, a cast that is not a list of Type 01).
- `test_tools.py`: a missing tool, a failing one (the last line it wrote,
  or its exit code).

Not covered: `c2patool` itself and a real signed file. That still needs the
mezzanine in `media_src/` and a run of the bridge by hand.

## What we found

- Without trust anchors, c2patool reports every signer as
  `signingCredential.untrusted`, ours too. Given our root CA (22 December
  2026, c2patool 0.27.22), it reports the producer's manifest as
  `signingCredential.trusted`, with `validation_state` `Trusted` instead of
  `Valid`, and as `signingCredential.untrusted` the
  player's two other-CA signer cases (`player/test/make_signer_cases.py`:
  another chain, and one that copies our CA's names) and a clip signed
  with c2patool's own test certificate: the bridge exits 2 on all three,
  and with `--content` on a programme signed with that test certificate.
  Until then the bridge tolerated `untrusted`, so any signer
  passed it. `untrusted_cert` stays in `hand_ids.json` and
  `content_ids.json` (contract 1), now always false.
- On Windows, `c2patool <file> trust --trust_anchors C:/…/anchors.pem`
  fails: it takes the drive letter for a URL scheme ("URL scheme is not
  allowed"). The anchors go in a settings file instead (`--settings`,
  `trust.trust_anchors`), which also keeps a user's own `c2pa.toml` out.
- A changed byte in the video shows up as a hash-mismatch failure, which
  refuses the file.
- With these tests (ub-mode's tools, 2 December 2026): coverage 90% (the
  rest is the command-line entry points); mutator killed every mutant of the
  three modules (38 of 38); crapper put every function under 10 except
  `extract`, at 14 with full coverage. `extract` has since been split into
  `read_store` and `extract_from` (#174); no later run of the tools is
  recorded.
