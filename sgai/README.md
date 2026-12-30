# SGAI content playlists

## The question it answers

What does the content stream need so that the player inserts the ad itself,
as an HLS Interstitial, through vast-2-sgai?

The content stream (`content/`) marks the break with SCTE-35, which is what
MediaTailor reads. vast-2-sgai reads no SCTE-35 and no playlist: it only turns
a VAST into an asset list. So the SGAI path needs its own tag in the content
playlist, of class `com.apple.hls.interstitial`, at the same place
(`content/README.md`, "What each consumer expects as the break marker").

## What it does

`make_sgai.py` takes the content's media playlist and writes it again with one
interstitial at each break, right after the break's `SCTE35-OUT` tag. One
playlist per ad, because the ad is chosen inside the VAST URL:

```
out/sgai/
  legit.m3u8      X-ASSET-LIST → vast-2-sgai → <ad server>/vast?ad=legit
  tampered.m3u8   X-ASSET-LIST → vast-2-sgai → <ad server>/vast?ad=tampered
```

```
#EXT-X-DATERANGE:ID="break-1",START-DATE="2026-01-01T00:01:00.000Z",DURATION=78.083,SCTE35-OUT=0xFC302C…
#EXT-X-DATERANGE:ID="break-1-sgai",CLASS="com.apple.hls.interstitial",START-DATE="2026-01-01T00:01:00.000Z",DURATION=78.083,X-ASSET-LIST="<vast-2-sgai>/api/asset-list?vasturl=<ad server>%2Fvast%3Fad%3Dlegit",X-RESUME-OFFSET=78.083,X-RESTRICT="JUMP",X-CONTENT-EIDR="10.5240/…"
```

- `START-DATE` and `DURATION` are the break's, copied from its tag.
- `X-RESUME-OFFSET` is the break's duration (78.083 s), not the ad's
  (78.047 s): after the ad the player resumes past the colour bars, with no
  bars left on screen.
- `X-RESTRICT="JUMP"`: a seek past the break plays the ad first, then goes on
  from where the viewer sought. Without it, seeking past the break never
  loads the ad, so the player never sees its HAND IDs. No `SKIP`: hls.js
  applies it only to its own skip API (`interstitialsManager`), not to the
  video's seek bar (checked: a seek inside the ad still worked), so it would
  change nothing in this player. `JUMP` needs the player's
  `interstitialAppendInPlace: false` (see "What we found").
- `vasturl` is percent-encoded, so `?ad=` belongs to the VAST URL and not to
  vast-2-sgai's. So does `&cast=`: the programme's cast (Type 01 HAND IDs,
  from the bridge's `content_ids.json`), for the ad server to pick the ad
  whose actor is in it (#164, [adserver/README.md](../adserver/README.md)).
  vast-2-sgai calls the VAST URL with it: it rebuilds the URL with the URL
  API (`src/routes/api.js`), which at most re-encodes `/` and `,`, and the
  ad server decodes them.
- Everything else is the content playlist as it is, SCTE-35 tags included. The
  segments are the content's: by default the playlist refers to them as
  `../content/seg_….ts`, so it goes in `sgai/`, next to `content/`, on
  CloudFront. `infra/upload.sh` uploads `out/sgai/` there, and the player's
  SGAI options open it.
- None of the ad's HAND IDs here (contract 3 in [CONTRACTS.md](../CONTRACTS.md)).
  They are in the ad's own playlist, which the asset list points to. The
  programme's cast is only inside `vasturl`, encoded: no attribute carries
  it, and the player doesn't read it.
- `X-CONTENT-EIDR` is the EIDR of the programme, from its signed mezzanine:
  `pipeline/bridge.py --content` verifies it and writes
  `out/bridge/content/content_ids.json` (contract 1), and this reads it
  there. Without that file the interstitial has no `X-CONTENT-EIDR`, the
  VAST URL no cast, and it says so: the ad is placed without them rather
  than with ones nobody verified. This playlist places the ad, so it says which programme the ad
  plays in; the ad's own playlist doesn't, since the same ad can play in
  another programme (contract 3). The player doesn't read it.

The two playlists are separate files instead of a second tag in
`content/media.m3u8` because MediaTailor passes `EXT-X-DATERANGE` through: an
interstitial in the content playlist would also show up in the SSAI path.

## Run it

Python 3.9+, no other dependency.

```bash
python sgai/make_sgai.py <content media.m3u8, path or URL> \
  --vast2sgai "$(terraform -chdir=infra/vast2sgai output -raw url)" \
  --vast "$(terraform -chdir=infra output -raw vast_url)"
```

| Option | Default | What it is |
|--------|---------|------------|
| `--vast2sgai` | (required) | vast-2-sgai's base URL |
| `--vast` | (required) | the ad server's `/vast` URL, without `?ad=` |
| `--ads` | every ad of `demo_ads` in [`ids.json`](../ids.json) (`legit` and `tampered` today) | one playlist per ad |
| `--segments` | `../content/` | where the content's segments are, seen from the written playlist. A URL (`https://<cloudfront>/content/`) for a playlist served from somewhere else, such as locally |
| `--out` | the repository's `out/sgai` | output folder, the same from any working folder; only `<ad>.m3u8` is written |
| `--content-ids` | `out/bridge/content/content_ids.json` | the bridge's output for this content: its `eidr` is written as `X-CONTENT-EIDR` on the interstitial, and its `cast` goes in the VAST URL (`&cast=`). Another programme passes its own; an `eidr` that is not an EIDR, or a cast the ad server would refuse, stops it |

It stops and writes nothing if the playlist has no break with `START-DATE` and
`DURATION`, already has an interstitial, or is a multivariant playlist.

`infra/upload.sh` uploads `out/sgai/` to `sgai/` in the bucket. Then open the
player: pick SGAI under "Ad path", and the signed or the tampered ad.

## Tests

```bash
python -m unittest discover sgai
```

No network and no video: a hand-written content playlist with the break as
`content/make_stream.py` writes it. They check the interstitial's timing and
place, the encoded `vasturl`, the programme's `X-CONTENT-EIDR` (from the
bridge's `content_ids.json`, left out without it, refused when it is not an
EIDR), its cast in the VAST URL (left out when empty or without the file,
refused when the ad server would refuse it), that the rest of the playlist is
unchanged, the segment paths, and the inputs it refuses.

## What we found

- With the published content playlist (break of 78.083 s at 60 s), each
  playlist gets one interstitial, `break-1-sgai`, and its `X-ASSET-LIST`
  answers with the asset list of that ad: `ad/legit/index.m3u8` or
  `ad/tampered/index.m3u8`, `DURATION` 78.047.
- **The SGAI path works end to end** on AWS (26 November 2026), in the player
  served by CloudFront (hls.js 1.6.15, Chromium), with both playlists uploaded
  to `content/sgai/` (`--segments ../`):
  - at 60 s the interstitial starts, the asset list comes from vast-2-sgai
    and hls.js plays the ad's playlist from CloudFront;
  - the player reads the SVTA2053 `EXT-X-DATERANGE` from that playlist: the
    Ad-ID and the three HAND IDs for `legit`, and the changed `type04`
    (last group `0000`) for `tampered`;
  - at 138.07 s the interstitial ends and the programme comes back, with no
    colour bars on screen.
- hls.js asks for the asset list a few seconds before the break (at 57.3 s
  when playback started at 57 s), so the ad is ready when the break starts.
- **Where the playlists go on CloudFront.** The bucket policy (`infra/`) let
  CloudFront read only its public prefixes, so in `sgai/` they answered `403`;
  the test above used `content/sgai/`, which `upload.sh` removes on its next
  run (it syncs `content/` with `--delete`). `sgai/*` is now a public prefix
  and `upload.sh` uploads `out/sgai/` there: the player's SGAI options open
  `sgai/legit.m3u8` and `sgai/tampered.m3u8`.
- **Seeking past the break skipped the ad.** On the deployed stream, a seek
  from 1.5 s to 160 s loaded no asset list and no ad, so the player showed no
  HAND IDs; a seek to 90 s, inside the break, played the ad. hls.js 1.6.15
  honours `X-RESTRICT`: with `JUMP`, a forward seek past an interstitial plays
  it first. Checked with `player/test/sgai.m3u8` (ad at 8 s, seek to 14 s):
  without `X-RESTRICT` the ad was skipped; with it the ad played and then the
  programme went on from 14 s.
- **`JUMP` alone was not enough on the deployed stream.** With both playlists
  uploaded with `X-RESTRICT="JUMP"` (30 November 2026), the seek past the
  break still skipped the ad: our break resumes exactly where the ad ends
  (`X-RESUME-OFFSET` = `DURATION`), so hls.js appends the ad in place, into
  the programme's buffer, and in that mode it ignores `JUMP`. The test
  playlist (`X-RESUME-OFFSET=0`) never used that mode. The player turns it
  off (`interstitialAppendInPlace: false` in `player/player.js`): each ad
  plays in its own MediaSource. Checked on the deployed stream, with that
  option set from the console:
  - a seek from 1.5 s to 160 s plays the ad and shows its HAND IDs;
  - the whole ad played without touching it returns to the programme;
  - a seek back into a break already watched, or back before it, plays the
    ad again from its start;
  - no errors; a pause of 0.1–0.25 s entering and leaving the ad.

  What changes for the viewer: during the ad the seek bar is the ad's (78 s,
  from 0), and it can't take the viewer back to the programme until the ad
  ends.
- **The break's filler stays in the playlist, and the player's bar leaves it
  out.** The 78.083 s the interstitial replaces are part of the video's
  duration (13:32), so the player's own bar takes them out, from
  `X-RESUME-OFFSET`: 12:14, as on SSAI (`player/README.md`, "The
  controls").
- From a page served locally, the in-app browser used here got CloudFront's
  answers without `Access-Control-Allow-Origin` (curl, with the same `Origin`,
  gets `*`), so hls.js could not load the content. Served from CloudFront
  itself there is no cross-origin request.

Not verified:

- Safari / native HLS Interstitials.
- The deployed player with `interstitialAppendInPlace: false` (checked only
  from the console until this change is deployed). Firefox.
- The signature check (remote C2PA manifest) on the deployed SGAI streams:
  the manifest is not in the bucket until `upload.sh media` runs. When the
  IDs do not match the HAND registry, the permission check flags it
  (`player/README.md`).
