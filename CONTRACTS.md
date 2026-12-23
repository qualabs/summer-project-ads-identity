# Contracts between the pieces

The demo has two ad paths, SSAI (MediaTailor) and SGAI (vast-2-sgai), built in
parallel. Both use the same bridge, the same ad server, the same content
stream, the same packaged ad and the same player. This file is the format each
piece hands to the next one, so the two paths fit together without either one
building its own copy.

Contracts 1 to 3 are **Frozen**: agreed by both path owners, and they
describe what the code already does. A change needs both to agree and is made
in the same commit as the code that changes it. Contract 4 is **Proposed**:
built as proposed (ad packaging publishes the manifest, the player checks
it), but its open points are still to be agreed.

| # | Contract | Written by | Read by | Status |
|---|----------|------------|---------|--------|
| 1 | Bridge output | `pipeline/bridge.py` | ad server, ad packaging; for the programme, whoever places the ad | Frozen (matches the code); `content_ids.json` Proposed (#180, built; to be agreed) |
| 2 | VAST | ad server | MediaTailor, vast-2-sgai | Frozen (matches the code); the ad call's `cast` Proposed (#164, built; to be agreed) |
| 3 | Playlist signal | ad packaging (SGAI), MediaTailor (SSAI) | player | Frozen (matches the code); "In the segments" Proposed (#166, built; to be agreed) |
| 4 | Signature proof | ad packaging | player | Proposed (built; to be agreed); "By the watermark" Proposed (#167, built; to be agreed) |

The HAND IDs in the examples are placeholders (`10.23/AAAA-…`), and so is the
EIDR (`10.5240/AAAA-…`). Real ones come only from the C2PA manifest of a
mezzanine (an ad's, or the programme's), never from this file.

## 1. Bridge output

`python pipeline/bridge.py <signed mezzanine>` writes two files to `out/bridge/`.
If the C2PA does not validate, it exits with code 2 and removes both files:
**a missing file means "do not serve this ad"**, never "serve it without IDs".

### `hand_ids.json` — for the ad server

```json
{
  "ad_id": "QLAB0000001H",
  "hand": {
    "type01": "10.23/AAAA-AAAA-AAAA-AAAA-0001",
    "type02": "10.23/AAAA-AAAA-AAAA-AAAA-0002",
    "type04": "10.23/AAAA-AAAA-AAAA-AAAA-0004"
  },
  "resolver": "https://doi.org/",
  "source": {
    "file": "signed_ad.mp4",
    "sha256": "<sha256 of the mezzanine>",
    "duration": 78.047,
    "c2pa": {
      "validation_state": "Valid",
      "signer": "C2PA Test Signing Cert",
      "untrusted_cert": true,
      "hand_ids_from": "active manifest"
    },
    "verified_at": "2026-11-20T15:00:25+00:00"
  }
}
```

- `hand.type01` and `hand.type02` are always present. `hand.type04` is present
  only if the manifest carries it. Consumers must not assume it is there.
- IDs are stored bare (`10.23/…`), as the HAND registry does. The resolvable
  form is `resolver + id`.
- `ad_id` is not in the C2PA: it comes from `--ad-id` or `ids.json`.
- **One `hand_ids.json` is not verified: the tampered ad's**
  (`out/bridge/tampered/hand_ids.json`). `ad-packaging/package_ad.py` writes
  it, in this same format: the legit one with one HAND ID changed, the same ID
  it changes in the tampered playlist. It stands for an attacker who changes
  the VAST on its way to MediaTailor (see "The tampered ad" below). Every
  other `hand_ids.json` carries only what the bridge read from the manifest.

### `content_ids.json` — for whoever places the ad (Proposed, #180)

`python pipeline/bridge.py --content <signed programme mezzanine>` verifies the
programme's mezzanine (the content the ads play in, not an ad) the same way
and writes one file to `out/bridge/content/`. If the C2PA does not validate,
or it carries no EIDR, it exits with code 2 and removes the file: **a missing
file means "place the ad without the programme's EIDR"**, never "with one
nobody verified". The folder stays, empty: `infra/upload.sh` then removes
the deployed file too. Without the folder the programme was never bridged on
that machine, and `upload.sh` leaves the deployed file as it is.

```json
{
  "eidr": "10.5240/AAAA-AAAA-AAAA-AAAA-AAAA-C",
  "cast": [
    { "type01": "10.23/AAAA-AAAA-AAAA-AAAA-0011" },
    { "type01": "10.23/AAAA-AAAA-AAAA-AAAA-0012" }
  ],
  "resolver": "https://doi.org/",
  "source": {
    "file": "signed_programme.mov",
    "sha256": "<sha256 of the mezzanine>",
    "duration": 734.167,
    "c2pa": {
      "validation_state": "Valid",
      "signer": "Qualabs",
      "untrusted_cert": true,
      "ids_from": "active manifest"
    },
    "verified_at": "2026-12-21T14:00:00+00:00"
  }
}
```

- `eidr` is always present: the bridge refuses a programme without one, or
  with something that is not an EIDR.
- `cast` is the HAND IDs of the programme's cast, Type 01, in the manifest's
  order. It may be empty. Whoever places the ad sends it in the ad call, and
  the ad server picks the ad by it (contract 2, #164).
- In the programme's manifest they are two assertions. The EIDR in our own,
  `org.qualabs.programme`: `{"eidr": "10.5240/…"}`. The cast in
  `org.hand-id.cast`: `{"cast": [{"humanIdentity": "10.23/…"}, …]}`,
  **provisional**: `org.hand-id.identity` holds one identity, a cast is a
  list, so its shape is to be agreed with HAND. The bridge reads both from
  the same manifest, the active one first, then its ingredients'.
- Read by `sgai/make_sgai.py` (`X-CONTENT-EIDR`, contract 3, and the VAST
  URL's `&cast=`) and by `infra/mediatailor.tf`, from
  `s3://<bucket>/bridge/content/content_ids.json` where `infra/upload.sh`
  puts it (the ADS URL's `&eidr=` and `&cast=`, contract 2).

### `svta2053.json` — for whoever writes the playlist

```json
{
  "class": "urn:svta:advertising-wg:ad-creative-signaling",
  "attribute": "X-AD-CREATIVE-SIGNALING",
  "payload": { "version": 1, "identifiers": [ { "scheme": "…", "value": "…" } ] },
  "base64": "<payload, base64>",
  "daterange_attributes": {
    "CLASS": "urn:svta:advertising-wg:ad-creative-signaling",
    "X-AD-CREATIVE-SIGNALING": "<payload, base64>",
    "DURATION": 78.047
  },
  "note": "<reminder of what the playlist writer adds>",
  "source": { "file": "signed_ad.mp4", "sha256": "<sha256 of the mezzanine>" }
}
```

The playlist writer copies `daterange_attributes` as they are and adds only
`ID` and `START-DATE` (see contract 3). It never rebuilds the payload.

## 2. VAST

One ad server, one endpoint, one VAST for both paths. The ad server builds it
from `hand_ids.json` and, when the ad call brings it, the programme's EIDR; it
never opens the video file.

```xml
<VAST version="4.2">
  <Ad id="QLAB0000001H">
    <InLine>
      <AdSystem>ads-identity-demo</AdSystem>
      <AdTitle>…</AdTitle>
      <Impression />
      <Creatives>
        <Creative id="QLAB0000001H">
          <UniversalAdId idRegistry="ad-id.org">QLAB0000001H</UniversalAdId>
          <Linear>
            <Duration>00:01:18.047</Duration>
            <MediaFiles>
              <MediaFile delivery="progressive" type="video/mp4" …>https://…/ad.mp4</MediaFile>
              <MediaFile delivery="streaming" type="application/x-mpegURL" …>https://…/ad/index.m3u8</MediaFile>
            </MediaFiles>
          </Linear>
        </Creative>
      </Creatives>
      <Extensions>
        <Extension type="hand-id">
          <HandId type="01">https://doi.org/10.23/AAAA-AAAA-AAAA-AAAA-0001</HandId>
          <HandId type="02">https://doi.org/10.23/AAAA-AAAA-AAAA-AAAA-0002</HandId>
          <HandId type="04">https://doi.org/10.23/AAAA-AAAA-AAAA-AAAA-0004</HandId>
        </Extension>
        <Extension type="creative_signaling"><![CDATA[<HAND IDs and the programme's EIDR as an SVTA2053 payload, base64>]]></Extension>
      </Extensions>
    </InLine>
  </Ad>
</VAST>
```

Agreed:

- **Where the HAND IDs go.** In `Extensions`, as `<Extension type="hand-id">`.
- **Which `MediaFile`s.** Both: the MP4 for MediaTailor (it re-encodes the ad)
  and the HLS playlist for vast-2-sgai.
- **ID form inside the VAST.** The resolvable URL (`https://doi.org/10.23/…`),
  same as the SCTE-35 URI UPID.
- **An empty `<Impression>`.** The demo tracks nothing, but VAST asks for the
  element in every `InLine` and MediaTailor refuses the whole VAST without it
  (`ERROR_ADS_RESPONSE_PARSE`), leaving the break unfilled.

- **The Ad-ID also as the `Creative`'s `id`.** MediaTailor signals that
  attribute as the Ad-ID in the stitched playlist; it does not read
  `UniversalAdId`.
- **A second extension, `creative_signaling`, for the SSAI path.** MediaTailor
  ignores `hand-id` and copies only the extension with this name into the
  playlist (contract 3). Its content is base64 of
  `{"version": 1, "identifiers": [...]}` with the HAND IDs, bare (`10.23/…`),
  then the programme's EIDR when the ad call brings one, by the schemes of
  `ids.json`, no Ad-ID. vast-2-sgai ignores it. The `hand-id` extension
  carries only the HAND IDs: the EIDR identifies the content, not the ad.
- **The programme's EIDR comes from the ad call** (`?eidr=10.5240/…`), from
  whoever places the ad, never from the ad's own bridge output: the same ad
  plays in more than one programme. On SSAI, MediaTailor's ADS URL carries
  it (`infra/mediatailor.tf`: the playback configuration has one content
  source, and the EIDR is that programme's `content_ids.json`, contract 1).
  vast-2-sgai's calls carry none: on SGAI the content playlist says which
  programme it is (contract 3). Without it the VAST carries no EIDR. A value
  that is not an EIDR is refused (400).
- **The programme's cast comes from the ad call too, and picks the ad**
  (`&cast=10.23/…,10.23/…`, Type 01, from `content_ids.json`, contract 1).
  Proposed (#164). The ad server serves the ad asked for (`ad=`) if its
  actor, `hand.type01`, is in the cast; if not, and it is one of the
  candidates (`AD_CANDIDATES`) or none was asked for, the first candidate,
  in order, whose actor is; if none is, the one asked for. Any other ad is
  served as asked: `ad=tampered` is never replaced.
  The cast does not go in the VAST: the VAST is the chosen ad's, as above.
  On SSAI the ADS URL carries it, next to `eidr`; on SGAI the VAST URL inside
  `vasturl`, next to `ad` (vast-2-sgai passes it on). Up to 100 IDs, each
  `10.23/` and up to 64 letters, digits or hyphens; anything else is refused
  (400). Without it the ad asked for is served, as before.

Checked on the deployed demo: MediaTailor picks the MP4 and vast-2-sgai the
HLS playlist ([adserver/README.md](adserver/README.md)).

### The tampered ad

The demo's tampered ad (`?ad=tampered`) has to show a changed HAND ID on both
paths, and the two paths read the IDs from different places:

| Path | Where the player's IDs come from | What is changed |
|------|----------------------------------|-----------------|
| SGAI | the ad's own playlist | `out/ad/tampered/index.m3u8` |
| SSAI | the VAST (`creative_signaling`), copied by MediaTailor, which never reads the ad's playlist | the VAST of `?ad=tampered` |

Agreed: the ad server gets no special case. It builds the VAST of
`?ad=tampered` from that ad's `hand_ids.json` like any other, and ad packaging
writes that file with the changed ID (contract 1). So the VAST of
`?ad=tampered` carries the changed ID in both extensions, also when
vast-2-sgai asks for it (it ignores both). The video and the Ad-ID are the
legit ad's.

The alternatives were a proxy that rewrites the stitched playlist after
MediaTailor (the exact equivalent of the SGAI attack, but one more piece to
build) and showing no tampering on SSAI.

On both paths the player flags the changed ID when it compares the IDs with
the signed manifest (contract 4): the tampered ad has the legit ad's Ad-ID,
so it is checked against the legit ad's manifest. On SGAI it also sees the
playlist disagree with the ad's segments, which carry the legit IDs
(contract 3, "In the segments").

## 3. Playlist signal

The player reads the HAND IDs from one place in both paths: the SVTA2053
`EXT-X-DATERANGE` of the ad. Where the path keeps them, the ad's segments
carry the same payload too, and the player compares the two (see "In the
segments" below).

```
#EXT-X-DATERANGE:ID="ad-1",CLASS="urn:svta:advertising-wg:ad-creative-signaling",START-DATE="2026-01-01T00:00:00.000Z",DURATION=30.000,X-AD-CREATIVE-SIGNALING="eyJ2ZXJzaW9uIjoxLCJpZGVudGlmaWVycyI6W3sic2NoZW1lIjoidXJuOnNtcHRlOnVsOjA2MEUyQjM0LjAxMDQwMTAxLjAxMjAwOTAwLjAwMDAwMDAwIiwidmFsdWUiOiJRTEFCMDAwMDAwMUgifSx7InNjaGVtZSI6InVybjpoYW5kLWlkOnR5cGUwMSIsInZhbHVlIjoiMTAuMjMvQUFBQS1BQUFBLUFBQUEtQUFBQS0wMDAxIn0seyJzY2hlbWUiOiJ1cm46aGFuZC1pZDp0eXBlMDIiLCJ2YWx1ZSI6IjEwLjIzL0FBQUEtQUFBQS1BQUFBLUFBQUEtMDAwMiJ9LHsic2NoZW1lIjoidXJuOmhhbmQtaWQ6dHlwZTA0IiwidmFsdWUiOiIxMC4yMy9BQUFBLUFBQUEtQUFBQS1BQUFBLTAwMDQifV19"
```

`X-AD-CREATIVE-SIGNALING` decodes (`python pipeline/svta2053.py <base64>`) to:

```json
{
  "version": 1,
  "identifiers": [
    { "scheme": "urn:smpte:ul:060E2B34.01040101.01200900.00000000", "value": "QLAB0000001H" },
    { "scheme": "urn:hand-id:type01", "value": "10.23/AAAA-AAAA-AAAA-AAAA-0001" },
    { "scheme": "urn:hand-id:type02", "value": "10.23/AAAA-AAAA-AAAA-AAAA-0002" },
    { "scheme": "urn:hand-id:type04", "value": "10.23/AAAA-AAAA-AAAA-AAAA-0004" }
  ]
}
```

Rules:

- **Who writes it.** SGAI: the ad's own playlist, written once when the ad is
  packaged; `START-DATE` is that playlist's first `EXT-X-PROGRAM-DATE-TIME`.
  SSAI: MediaTailor, in a session opened with `?aws.adSignalingEnabled=true`
  (off by default); `START-DATE` is where the ad landed.
- **What MediaTailor writes** is one identifier, the Ad-ID (the VAST's
  `Creative` `id`), with fields of its own. One of them, `custom_vast_data`,
  is the VAST's `creative_signaling` extension as it came (contract 2):

  ```json
  { "version": 1, "identifiers": [ {
      "scheme": "urn:smpte:ul:060E2B34.01040101.01200900.00000000",
      "value": "QLAB0000001H",
      "ad_position": "10", "ad_type": "avail", "tracking_uri": "…",
      "custom_vast_data": "<HAND IDs and the programme's EIDR as an SVTA2053 payload, base64>"
  } ] }
  ```

  The player decodes `custom_vast_data` as a payload of this same contract and
  adds its identifiers to the list. A `custom_vast_data` that is not one is
  ignored.
- `ID` is unique within the playlist. It is not the Ad-ID (that is inside the
  payload).
- `EXT-X-PROGRAM-DATE-TIME` is required, also in VOD.
- The player matches identifiers by `scheme`, not by position, and ignores
  schemes it does not know.
- The player accepts three `CLASS` values:
  `urn:svta:advertising-wg:ad-creative-signaling` (normative, what we write),
  `urn:svta:advertising-wg:ad-id-signaling` (used in the spec's examples) and
  `urn:sva:advertising-wg:ad-id-signaling` (what MediaTailor emits).
- **The programme's EIDR is written by whoever places the ad, not by the
  ad.** It is the EIDR of the programme the ad plays in (Tears of Steel),
  signed into the programme's mezzanine and read by the bridge
  (`content_ids.json`, contract 1). It identifies the content, not the ad, so
  the permission check never treats it as a HAND ID. A payload without it is
  valid.
  - SSAI: the last identifier of `custom_vast_data`, `urn:eidr`, from the
    VAST (contract 2).
  - SGAI: the content playlist's interstitial, as `X-CONTENT-EIDR="10.5240/…"`
    (`sgai/make_sgai.py`, from `content_ids.json`). The ad's own playlist and
    segments carry none, and the player does not read it there.
- The `urn:hand-id:*` and `urn:eidr` schemes are provisional, to be agreed
  with HAND. They live in `ids.json`; nothing else hardcodes them.
- The content's SCTE-35 placement opportunity (0x34 / 0x35) only marks the
  break. It carries no HAND IDs.
- In SGAI the ad's HAND IDs are only in the ad's own playlist, not in the
  content playlist (its interstitial points to vast-2-sgai and carries only
  the programme's EIDR) nor in vast-2-sgai's
  asset list. The programme's cast travels percent-encoded inside the
  interstitial's `vasturl`, for the ad server (contract 2); it is no
  attribute, and the player does not read it. hls.js loads that playlist in a separate player for the
  interstitial, so the player page reads the `EXT-X-DATERANGE` from there.
- vast-2-sgai's asset list has its own `X-AD-CREATIVE-SIGNALING` (version 2,
  tracking only). It is not this signal: the player never reads HAND IDs from it.

### In the segments

Proposed (#166): built, to be agreed by both path owners. It adds a second
carrier; the `EXT-X-DATERANGE` above does not change.

**What.** The same base64 payload as the ad's `X-AD-CREATIVE-SIGNALING`, in
every MPEG-TS segment of the ad, as Apple's timed ID3 metadata:

- an ID3v2.4 tag with one `TXXX` frame, UTF-8, whose description is
  `X-AD-CREATIVE-SIGNALING` and whose value is the payload;
- in a PES of its own (`private_stream_1`) on PID `0x0102`, declared in the
  PMT as stream type `0x15` with the `ID3 ` metadata descriptor;
- timed with the segment's first video PTS.

**Who writes it.** SGAI: ad packaging (`ad-packaging/id3ts.py`), on the ad's
own segments, from the same `svta2053.json` as the playlist. The tampered
ad's playlist points at the legit segments, so its segments carry the real
IDs and only its playlist the changed one. SSAI: nobody. MediaTailor
transcodes the ad's MP4 and its stitched segments carry no metadata of the
creative; ID3 in `emsg` boxes of a fragmented MP4 was tried and dropped
(`ad-packaging/README.md`, "What we found").

**How the player uses it.**

- The `EXT-X-DATERANGE` stays the source of the IDs the player shows and
  checks against the manifest and the HAND registry.
- The segments' HAND IDs are compared with it per HAND type (by `scheme`,
  as above). The Ad-ID in the segments is not compared: it picks the
  manifest the playlist's IDs are checked against. The segments carry no
  EIDR (see "The programme's EIDR" above).
  An ID the segments carry that is not the playlist's, a type the playlist
  has and the segments don't, or one the segments have and the playlist
  doesn't, is a disagreement: the ad is not verified.
- Segments with no payload are not a failure (the SSAI path). A payload in
  the segments that doesn't decode is reported as a problem, not a failure.
- The first segment of an ad that carries the payload is the one read. An
  interstitial asset holds one ad; a fragment goes to the ad whose dates
  hold its `EXT-X-PROGRAM-DATE-TIME`.
- Segments read after the ad's checks finished still count: a verdict
  already shown can turn to "not verified" when they disagree.

## 4. Signature proof

The player has to check that the IDs in the playlist are the ones the producer
signed. It never receives the signed mezzanine, only segments.

Agreed: a **remote C2PA manifest** in both paths. The player downloads it,
verifies the signature and compares its `org.hand-id.identity` assertion with
the identifiers from contract 3.

Why remote and not per-segment C2PA: MediaTailor re-encodes the ad, so a
signature embedded in the media does not survive the SSAI path. A remote
manifest gives the player one code path for both.

### Proposed: the open points

Still to be agreed by both path owners. Ad packaging publishes the file as
below, and the player checks it (`player/signature.js`).

**The file.** The mezzanine's manifest store, byte for byte, as a detached
manifest (`application/c2pa`). Nothing re-signs it: the signature is the
producer's. `ad-packaging/package_ad.py` extracts it after the bridge verified
the mezzanine (`c2patool <mezzanine> --ingredient`, which writes it as
`manifest_data.c2pa`), and writes nothing if the bridge refused it.

**Where it is, and how the player finds it.** One manifest per Ad-ID, at a
fixed path on the demo's own origin:

```
out/c2pa/<Ad-ID>.c2pa        locally
<CloudFront>/c2pa/<Ad-ID>.c2pa   deployed (infra/upload.sh)
```

The player builds the URL from the Ad-ID it already reads in the SVTA2053
payload (contract 3) and a base it knows (where the pipeline's output is, as
for the SGAI playlists). **No URL travels in the stream**, and contracts 1 to
3 don't change:

- Whoever can change the HAND IDs on the way can also change a URL next to
  them, and point it at a manifest signed with their own certificate. The
  player trusts only the Qualabs demo root CA (#111), so that manifest
  fails the signature; a URL the player builds can't be redirected either.
- A URL in the payload would have to go through the bridge output, the VAST
  and both playlist writers, and need a scheme agreed like `urn:hand-id:*`.
  SVTA2053 lists identifiers, not locations.

In a real deployment the fixed path would be a lookup by Ad-ID in a manifest
repository; for the demo, our origin is that repository.

**How it is tied to the ad.** By the Ad-ID. The tampered ad (and a swapped
one) has the legit ad's Ad-ID and video, so the player gets the manifest the
producer signed and finds that the stream's HAND IDs are not the ones in it.
The manifest's video hash (`c2pa.hash.bmff`) is of the mezzanine, not of the
segments the player gets, so the player doesn't check it: it reads
`assertion.bmffHash.mismatch` as expected. **Limitation:** the player doesn't
prove the segments are the signed video. A stream whose Ad-ID and HAND IDs
were both changed to another signed ad's would be checked against that ad's
manifest, and pass.

**Verifying it in the browser.** c2pa-js (`@contentauth/c2pa-web`) reads a
detached manifest (`Reader.fromBlob` on the `.c2pa`): tested with 0.17.1, the
claim signature validates, the HAND IDs come out and an edited manifest is
caught. The signature passes when the claim signature is valid, the signer's
certificate chains to the Qualabs demo root CA, the player's only trust
anchor (`signingCredential.trusted`, #111), and every assertion's hash
matches; `assertion.bmffHash.mismatch` is accepted (see above). Any other
signer, the c2patool test certificate too, fails as
`signingCredential.untrusted`.

What the player shows, per ad:

| | Signature | Manifest vs stream | HAND registry |
|---|---|---|---|
| Legit | ✓ | ✓ | ✓ |
| Tampered (changed Type 04) | ✓ | ✗ | ✗ |
| Swapped (another real, consistent set) | ✓ | ✗ | ✓ |

No Ad-ID, or a manifest that doesn't load: "couldn't check", not ✗. A
signature that fails: the comparison is "not compared".

### By the watermark

Proposed (#167): built, to be agreed by both path owners. It adds a second
way to find the same manifest, from the picture instead of the Ad-ID. Nothing
above changes, and the player doesn't use it yet.

**In the picture.** The producer writes a 24-bit watermark ID into the luma
of every frame of the mezzanine before signing it (`ad-packaging/watermark.mjs`,
`sign_mezzanine.py`). The ID is a random key, not the Ad-ID. It survives
the packaging re-encode; `ad-packaging/README.md` says what else it survives.

**In the manifest.** The signed manifest says which ID is its own, so a wrong
entry in the repository is caught:

```json
{ "label": "c2pa.soft-binding",
  "data": { "alg": "org.qualabs.luma-wm.1",
            "blocks": [ { "scope": {}, "value": "P6nB" } ] } }
```

`value` is the ID's 3 bytes in base64 (`3fa9c1` → `P6nB`). The actions
assertion also gets `c2pa.watermarked`. Where this departs from C2PA 2.2:
`value` is a text string, not bytes; there is no `pad`; and the `alg` is
ours, not one from the C2PA soft binding algorithm list.

**Where it is.** The same file as `<Ad-ID>.c2pa`, under the ID (6 lowercase
hex digits):

```
out/c2pa/watermark/<id>.c2pa          locally
<CloudFront>/c2pa/watermark/<id>.c2pa     deployed (infra/upload.sh)
```

Only when the manifest has the soft binding: without it, ad packaging writes
nothing more.

**How a reader uses it** (`ad-packaging/recover.py`): read the ID from the
frames (inside the black bars a stitcher added, if the whole frame gives
none: MediaTailor adds them), get `watermark/<id>.c2pa`, check the signature as above (accepting
`assertion.bmffHash.mismatch`), check that its soft binding names the same
ID, then read its HAND IDs. **Limitation:** as with the Ad-ID, this doesn't
prove the frames are the signed video. The key is public, so a copy can carry
another ad's ID, and an edited copy keeps the original's.
