# Ad server

## The question it answers

Can one ad server give both ad paths, SSAI (MediaTailor) and SGAI
(vast-2-sgai), the same VAST with the HAND IDs the bridge verified, without
ever opening the video?

## What it does

One endpoint that answers "which ad goes in this break?" with a VAST, in the
shape of contract 2 in [CONTRACTS.md](../CONTRACTS.md):

- the Ad-ID in `UniversalAdId`
- an empty `<Impression>`: nothing is tracked, but MediaTailor needs the element
- two `MediaFile`s: the MP4 (for MediaTailor) and the HLS playlist (for vast-2-sgai)
- the HAND IDs in `<Extension type="hand-id">`, as resolvable URLs
- the Ad-ID again as the `Creative`'s `id`, and the HAND IDs again, followed
  by the programme's EIDR when the ad call brings one (`&eidr=10.5240/…`), in
  `<Extension type="creative_signaling">` (an SVTA2053 payload, base64, with
  the schemes of `ids.json`): the only two things MediaTailor copies from a
  VAST into the stitched playlist

Everything about the ad comes from the `hand_ids.json` the bridge wrote. The
EIDR is not about the ad but about where it plays, so whoever places the ad
sends it: MediaTailor's ADS URL has it (`infra/mediatailor.tf`). vast-2-sgai's
calls carry none, and the VAST then has no EIDR. Something that is not an
EIDR gets a 400, like an invalid ad name.

**The programme's cast picks the ad** (#164). The ad call can bring the
HAND IDs of the programme's cast, Type 01, comma-separated
(`&cast=10.23/…,10.23/…`): both paths send them, from the bridge's
`content_ids.json` (MediaTailor's ADS URL, and the VAST URL inside
vast-2-sgai's `vasturl`). The ad server then serves:

1. the ad asked for (`ad=`), if its actor, `hand.type01`, is in the cast;
2. if not, and the ad asked for is one of its candidates (`--candidates`,
   `AD_CANDIDATES`) or none was asked for, the first candidate, in order,
   whose actor is;
3. if none is, the ad asked for, as without a cast.

Only Type 01 counts: it is the actor, as the cast is. An ad that is not a
candidate is never replaced: `?ad=tampered` is the ad that must not verify,
and it stays that one, whatever its actor and whether or not the bridge
trusted it. A candidate that can't be read, or whose VAST can't be made, is
skipped; a candidate asked for that the bridge refused gives way to another
that matches, and is still "no ad" if none does. The log says which ad and
why (`cast of 13: no ad matches, serving ad=legit, the one asked for`). The cast does not go in the VAST. Up to 100 IDs, each `10.23/` and up
to 64 letters, digits or hyphens: anything else gets a 400. The HAND IDs we
have are all five groups of four hex digits, but HAND has not given us that
as the format, so only this is checked.
**If that file is not there, the answer is an empty VAST**: the bridge did not
trust the mezzanine, so the ad is not served. It is never served without its
IDs.

It does not verify the C2PA (the bridge did), does not query the HAND registry
(the player does) and does not write the playlist.

The demo's tampered ad is not a special case here: `?ad=tampered` is built
from `tampered/hand_ids.json` like any other ad. That file has one HAND ID
changed, and it is [ad-packaging](../ad-packaging/README.md) that writes it,
not the bridge. The ad server never changes an ID itself.

## Run it

Python 3.9+, standard library only.

```bash
python pipeline/bridge.py media_src/signed_ad.mp4
python adserver/server.py
curl http://127.0.0.1:8080/vast
```

The `MediaFile` URLs only resolve if the packaged ad is served at
`--media-base`. The default matches the repo served on port 8090
(`python -m http.server 8090` from the repo root), with the packaged ad in
`out/ad/`.

To serve more than one ad, give each its own bridge output folder and ask for
it by name:

```bash
python pipeline/bridge.py media_src/signed_ad.mp4 --out out/bridge/legit
curl "http://127.0.0.1:8080/vast?ad=legit"
```

| Option | Default | What it is |
|--------|---------|------------|
| `--port` | `8080` | port, on 127.0.0.1 |
| `--bridge-output` (or `BRIDGE_OUTPUT`) | `out/bridge` | where the bridge output is: a local folder, an `http(s)://` base URL or an `s3://bucket/prefix` |
| `--media-base` (or `AD_MEDIA_BASE`) | `http://localhost:8090/out/ad` | where the packaged ad is served from |
| `--candidates` (or `AD_CANDIDATES`) | none | the ads the cast is compared with when the one asked for does not match, comma-separated, in order of preference. Only a candidate (or the default ad) gives way to another. None: only the one asked for |

The layout under `--bridge-output` is the same in the three forms:
`hand_ids.json` for the default ad and `<name>/hand_ids.json` for a named one.
The remote forms are for a deployed server, which has no local files:

```bash
python adserver/server.py --bridge-output https://cdn.example/bridge
BRIDGE_OUTPUT=s3://my-bucket/bridge python adserver/server.py   # needs boto3
```

If the remote source can't be reached, the answer is an empty VAST, same as a
missing file.

The `MediaFile` URLs are `<media-base>/<name>/ad.mp4` and
`<media-base>/<name>/index.m3u8`, where `<name>` is the `ad` parameter, or
`default` without one. Both are declared as 1280x720, the size of the packaged
ad, and `Duration` is `HH:MM:SS.mmm`, not rounded to whole seconds.

## Deployed

`lambda_handler.py` is the same ad server as an AWS Lambda behind a Function
URL, for MediaTailor and vast-2-sgai to call. It shares `answer()` with
`server.py`, so both give the same answers. It takes `BRIDGE_OUTPUT` (an
`s3://bucket/prefix`), `AD_MEDIA_BASE` and `AD_CANDIDATES` from the
environment. [infra/](../infra/) creates it and sets them: the candidates
are `legit` (the `ad_candidates` variable). The tampered ad is not one: it
is served only when asked for, and then always.

It creates the S3 reader (imports `boto3`, makes the client) when the module
loads, in the Lambda's init phase, not in the first request: in the request
it made a cold `/vast` too slow for MediaTailor (see "What we found"). Its
log has one `timing:` line for the reader at init and one per request for
the answer, in milliseconds.

## Tests

```bash
python -m unittest discover adserver
```

## What we found

- **No ad of ours matches the Tears of Steel cast.** The three HAND IDs of
  our signed ad are not among the 13 of the cast HAND sent us, and `default`,
  `legit` and `tampered` are the same creative, with the same actor. With the
  real cast the ad server answers what it was asked for and logs
  `no ad matches`. A match needs an ad whose actor is in the cast: we chose
  not to simulate one by adding our ad's actor to the programme's manifest.
- Running the bridge on the signed mezzanine and asking for that ad returns
  the contract's VAST with the IDs from the C2PA manifest.
- Changing one byte of the mezzanine makes the bridge refuse it
  (`assertion.bmffHash.mismatch`), nothing is written, and the ad server
  answers an empty VAST for that ad.
- **MediaTailor refuses a VAST without `<Impression>`.** It asked the ad
  server at the break, logged `ERROR_ADS_RESPONSE_PARSE` and left the break
  unfilled. Of the variants we tried (with `<Impression>`, without
  `Extensions`, with the MP4 `MediaFile` alone, with a `bitrate` on it) only
  the ones with `<Impression>` were accepted; an empty element is enough.
- With it, MediaTailor picks the MP4 `MediaFile`, ignores the HLS one and the
  `hand-id` extension, and stitches the ad into the break (39 segments,
  78.042 s in a 78.083 s break). The first sessions after a new ad skip it
  (`NEW_CREATIVE`, then `TRANSCODE_IN_PROGRESS`) until MediaTailor has
  transcoded it, about two minutes here.
- It sends no query parameters of its own to the ad server.
- **The deployed ad server, with the empty `<Impression>`, works with
  MediaTailor** (27 November 2026): the stitched playlist has the ad's 39
  segments. It had no SVTA2053 `EXT-X-DATERANGE`: MediaTailor never reads
  the ad's playlist, and the session did not ask for the signal (next point).
- **MediaTailor carries nothing of the VAST to the player unless the session
  asks for it and the VAST uses its names.** With
  `?aws.adSignalingEnabled=true` on the playback URL it writes an SVTA2053
  `EXT-X-DATERANGE` for the ad. Against the VAST as it was (no `Creative` `id`,
  HAND IDs only in `hand-id`) that tag had an empty Ad-ID and an empty
  `custom_vast_data`. Hence the `id` and the `creative_signaling` extension.
  Checked with the new VAST served as a static file to a temporary playback
  configuration: the tag carries the Ad-ID and, in `custom_vast_data`, the
  extension as we wrote it; the HAND IDs in it are the ones in
  `hand_ids.json`. The deployed ad server has not answered MediaTailor with
  it yet.
- **vast-2-sgai with the empty `<Impression>`** still picks the HLS
  `MediaFile` (78.047 s). Its asset list now carries
  `"tracking": [{"type": "impression", "urls": [""]}]` instead of `[]`. The
  player ignores it (it is a version 2 payload) and hls.js fires no beacons;
  a player that does would request an empty URL.
- **A cold start made MediaTailor leave the break empty** (#170). MediaTailor
  gives up on the ad server after about 3 s (`ERROR_ADS_TIMEOUT`), and the
  first `/vast` after the Lambda had been idle took about 3 s. Measured on a
  temporary copy of the Lambda (11 December 2026, 256 MB, `?ad=legit`, four
  forced cold starts each, times from the Lambda's own `REPORT` line):

  | | Init | First request | Of which, creating the S3 reader | Total |
  |---|---|---|---|---|
  | Reader made in the first request | 0.16 s | 2.7–2.9 s | 2.5–2.75 s | ~3.0 s |
  | Reader made at module load | 0.51–0.55 s | 0.15–0.17 s | (0.35–0.38 s, in init) | ~0.7 s |

  Most of the time was importing `boto3` and making its client. In the init
  phase the same work takes a seventh of the time, likely because the init
  gets more CPU than a 256 MB request (we did not check why). A warm request takes 20–50 ms either
  way. So no more memory and no provisioned concurrency are needed for now.
  Not yet checked: MediaTailor against the deployed fix, and SGAI, whose
  vast-2-sgai may have a timeout of its own.

## Limitations and next steps

- The `MediaFile` size is fixed at 1280x720. A packaged ad of another size
  needs the constant in `server.py` changed.
- `server.py` listens on localhost only. The public URL MediaTailor needs is
  the same code as a Lambda: see "Deployed" above.
