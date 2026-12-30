# Ad packaging: legit and tampered versions

**Question:** can we package the signed mezzanine as an HLS ad whose own
playlist carries the HAND IDs from the C2PA, and produce a tampered version the
player has to flag?

## What it does

`package_ad.py` runs the bridge on the signed mezzanine, encodes it once (a
720p MP4, then cut into HLS segments without re-encoding) and writes one
playlist per ad over the same segments. The ads are `demo_ads` in
[`ids.json`](../ids.json) ([pipeline/](../pipeline/README.md)), `legit` and
`tampered` today; one added there with a changed type is packaged like
`tampered`:

| Output (`out/ad/`) | `EXT-X-DATERANGE` |
|---|---|
| `legit/index.m3u8` + `seg_*.ts` | SVTA2053, copied from the bridge's `svta2053.json` (`daterange_attributes` + `ID` + `START-DATE`), as in CONTRACTS.md contract 3 |
| `legit/seg_*.ts` | Every segment also carries the same payload as an ID3 `TXXX` frame (`id3ts.py`): the IDs travel in the video as well as in the playlist (#166) |
| `legit/ad.mp4` | The same encode as one MP4, for MediaTailor (SSAI) |
| `tampered/index.m3u8` (points to `../legit/seg_*.ts`) | Same, with one HAND ID changed (`type04`, set in `demo_ads`): what someone on the path would do. Its segments still carry the real IDs: only the text playlist is edited, so the player sees the two disagree |
| `tampered/ad.mp4` | The same MP4 (a hard link, or a copy where links don't work) |
| `default/index.m3u8` + `ad.mp4` | The legit ad again (playlist over `../legit/seg_*.ts`), for the ad server's default name |
| `ad.json` | What went into each playlist |

And two files outside `out/ad/`, for the player's signature check and the
watermark (CONTRACTS.md contract 4):

| Output | What |
|---|---|
| `out/c2pa/<Ad-ID>.c2pa` (`--c2pa-out`) | The mezzanine's C2PA manifest store, byte for byte, as a detached manifest. `c2patool <mezzanine> --ingredient` writes it as `manifest_data.c2pa`; nothing is re-signed |
| `out/c2pa/watermark/<id>.c2pa` | The same file again, under the watermark ID, only when the manifest has our soft binding (see "The watermark in the picture") |

One manifest per Ad-ID, not per version: the tampered ad has the legit ad's
Ad-ID and video, so the player checks it against the manifest the producer
signed, and its changed HAND ID doesn't match.

The bridge output is written **last**, once all of that is in place:
`hand_ids.json` and `svta2053.json` in `out/bridge/` (`--bridge-out`; the
default ad, and what the other pieces read by default), and only `hand_ids.json` in
`out/bridge/legit/` and `out/bridge/tampered/` (all the ad server reads there).

`out/bridge/tampered/hand_ids.json` is the only one that is not what the
bridge verified: it has the same changed HAND ID as the tampered playlist.
The ad server builds the VAST of `?ad=tampered` from it, and that is how the
tampered ad reaches the SSAI path (CONTRACTS.md, "The tampered ad"):

| Path | The player's IDs come from | Tampered by |
|---|---|---|
| SGAI | the ad's own playlist | `out/ad/tampered/index.m3u8` |
| SSAI | the VAST, copied by MediaTailor | `out/bridge/tampered/hand_ids.json` |

## The IDs inside the segments

`id3ts.py` puts the payload into an MPEG-TS segment as Apple's timed ID3
metadata: an ID3v2.4 `TXXX` frame whose description is
`X-AD-CREATIVE-SIGNALING` and whose value is the same base64 as the
playlist's attribute, in a PES of its own on PID `0x0102`, declared in the
PMT (stream type `0x15`, the `ID3 ` metadata descriptor) and timed with the
segment's first video PTS. The video and audio packets are copied as they
are. The whole payload takes several TS packets: the first PoC (#47) fit
one bare ID in one. Their continuity counter starts at 0 in each segment, so
the first sets the `discontinuity_indicator`: a demuxer reading the segments
back to back doesn't drop it. A segment that already uses PID `0x0102` (a
third stream, as ffmpeg numbers them) is refused. `package_ad.py` runs it on
every `legit/seg_*.ts`.

```bash
python ad-packaging/id3ts.py out/ad/legit/seg_000.ts   # the payloads a segment carries
ffprobe -v error -show_entries stream=codec_name -of csv=p=0 out/ad/legit/seg_000.ts   # h264, aac, timed_id3
```

On SSAI the IDs don't reach the segments: the experiment that tried, with
`emsg` boxes in the MP4, is in "What we found".

## The watermark in the picture (#167)

The IDs above travel as text: in the playlist, in the VAST, in ID3. All of it
is gone once the video is re-encoded or re-uploaded. The watermark puts a
key into the pixels instead, and the signed manifest says which key is its
own (CONTRACTS.md contract 4, "By the watermark"):

1. **The producer** writes a random 24-bit ID into the luma of every frame of
   the unsigned mezzanine, then signs it with a manifest that has two more
   things: a `c2pa.watermarked` action, and a `c2pa.soft-binding` assertion
   with the ID (`sign_mezzanine.py`).
2. **Packaging** (`package_ad.py`) sees the soft binding and writes the
   manifest a second time, as `out/c2pa/watermark/<id>.c2pa`: the repository,
   indexed by the ID.
3. **A reader** (`recover.py`) reads the ID from the frames of any copy,
   gets `watermark/<id>.c2pa`, checks its signature, checks that its soft
   binding names the same ID (a wrong entry in the repository fails here),
   and reads the HAND IDs.

| File | What |
|---|---|
| `watermark.mjs` | The watermark: pure functions on one frame's luma, no ffmpeg (the player could use the reader as it is) |
| `wmtool.mjs` | It on video files, through ffmpeg: `embed`, and `read` from a file, a playlist or segments (inside a stitcher's black bars too) |
| `softbinding.py` | The ID in the manifest (`alg` `org.qualabs.luma-wm.1`, the ID's 3 bytes in base64) and in the repository |
| `sign_mezzanine.py` | The producer's step: watermark, then `c2patool` with the two additions |
| `recover.py` | From a copy of the ad back to its manifest and HAND IDs |

How the watermark works (`watermark.mjs` has the details): the frame is a
grid of 64 × 64 cells, proportional to its size. A key decides a +1/-1
pattern per cell and deals the cells into 64 slots, scattered over the
frame; each of the 32 bits (the ID and a CRC-8) is in two slots. Reading is
blind: each cell's mean luma minus its neighbours', times the pattern, added
up per slot over every frame. Writing adds, in 3 passes, what each slot is
missing, up to 6 luma levels, scaled by the texture around each pixel (0.35
to 1.6 times), and doesn't touch black, blown-out white or flat areas. A
picture with nothing to read (black, flat) gives no ID; any unmarked video
can still read as some ID by chance, once in 256 (the CRC has 8 bits), and
`recover.py` then finds no manifest for it.

It started from a PoC of 17 November, and changed where the ad showed it
wasn't enough: the slots are scattered (a block of the PoC on a letterbox bar
carried nothing), the texture is measured on blocks up to 4 times finer than
the cells (the PoC lifted letterbox black and smudged white), and the
checksum is a CRC-8 (the PoC's XOR of the bytes let one segment of the ad
read as another ID).

**Not secure.** The key is in this repository: anyone can read the ID, or
write another one. The ID is only a lookup key. The signature proves that the
manifest it leads to is genuine and names that ID, not that the video is the
one that was signed: a copy with another ad's ID written into it leads to
that ad's manifest, and an edited copy that keeps the watermark still leads
to the original's. What it adds is a way back to the signed manifest once the
metadata is gone; the security is still the signature, as before.

**Not C2PA-conformant in three ways** (the soft binding assertion of C2PA 2.2):
`value` is written as a text string, not bytes (c2patool 0.27 writes it
from the manifest JSON as text); the assertion has no `pad`; and the
`alg` is ours, not one from the C2PA soft binding algorithm list. c2patool,
the bridge and the player's c2pa-web read the manifest as valid.

## Where the files have to be

Nothing here calls the ad server: MediaTailor (SSAI) and vast-2-sgai (SGAI)
do. The ad server answers them with a VAST whose `MediaFile` URLs follow a
fixed pattern, and they then fetch those URLs:

```
<media-base>/<name>/ad.mp4        MediaTailor stitches this
<media-base>/<name>/index.m3u8    vast-2-sgai hands this to the player
```

So `out/ad/` is laid out in that pattern, one folder per ad name (`legit`,
`tampered`, and `default`, the name the ad server uses without `?ad=`), and
served at `<media-base>`. The ad server also needs the bridge output under that
name (`out/bridge/<name>/hand_ids.json`, or `out/bridge/hand_ids.json` for the
default), or it answers an empty VAST. `legit` and `default` carry the IDs of
the manifest; `tampered` carries the changed one.

To check that each name resolves (with `out/ad/` served on port 8090):

```bash
python adserver/server.py --media-base http://localhost:8090/out/ad
curl "http://127.0.0.1:8080/vast?ad=legit"
curl "http://127.0.0.1:8080/vast?ad=tampered"   # one HandId differs
```

## When something fails

Nothing servable is left behind, so the ad server answers an empty VAST:

- **Invalid signature** (the other tampering case): the bridge refuses the
  mezzanine and `package_ad.py` exits with code 2.
- **Packaging fails** (ffmpeg, a missing duration): it exits with an error.

In both cases it removes the bridge output, the packaged folders and the
manifest. The bridge output goes for every ad in `out/bridge/`, listed in
`demo_ads` or not, so an ad taken off the list, or put there by hand, is no
longer served. Of the rest it only removes what it writes (the folders of the
listed ads and of the ones the last run packaged, `default/`, `ad.json`, this
Ad-ID's `.c2pa` and its copy under the watermark ID), never the whole `--out` folder. A manifest with a
malformed soft binding of ours stops it too: nothing packaged.

Damaged video doesn't always make ffmpeg fail: it can say so and finish. The
ad is then packaged, and what ffmpeg said is shown on stderr.

## How to run

Needs `c2patool`, `ffmpeg` and `ffprobe` on the PATH. The mezzanine stays
outside git (`media_src/` or anywhere else).

```bash
python ad-packaging/package_ad.py media_src/signed_ad.mp4
```

Which HAND ID the tampered ad changes is `changed` in `demo_ads`
([`ids.json`](../ids.json)): `type01`, `type02` or `type04`.

With the watermark, the producer's step comes first (needs `node` too). The
producer's manifest JSON has the real HAND IDs and the path of the signing
key: both stay outside the repository, and the script refuses them inside it.

```bash
python ad-packaging/sign_mezzanine.py media_src/unsigned.mp4 <producer manifest.json> media_src/signed_ad.mp4
python ad-packaging/package_ad.py media_src/signed_ad.mp4
python ad-packaging/recover.py out/ad/legit/index.m3u8          # from our segments
python ad-packaging/recover.py copy.mp4 --repo https://<CloudFront>/c2pa   # any copy, against the deployed repository
node ad-packaging/wmtool.mjs read copy.mp4                     # only the ID
```

Writing it took about 8 minutes for the 78 s of 4K ad.

Tests (no mezzanine, c2patool or ffmpeg needed; the watermark's three ffmpeg
tests are skipped without it). `test_package_ad.py` runs `main()` with the
bridge and the encode replaced, through each way it ends: a packaged ad
(the bridge output written last), an untrusted mezzanine (exit 2), a list of
ads that is wrong, an ad that changes an ID the manifest doesn't have, no
duration, a malformed soft binding, a watermark ID another ad has, a missing
tool in the bridge or the packaging (exit 1), and any other failure, a bridge
output written halfway too. None leaves anything of the ad servable, not even
from the last run, and nothing is written in the repository's `out/` when
`--out`, `--c2pa-out` and `--bridge-out` point elsewhere.

```bash
python -m unittest discover ad-packaging
node --test ad-packaging/test/*.test.mjs
```

Check what a playlist carries:

```bash
python pipeline/svta2053.py <base64 of X-AD-CREATIVE-SIGNALING>
```

## What we found

- The bridge has to run on the mezzanine, before the encode: the HLS segments
  are a re-encode, so the mezzanine's signature does not cover them.
- One encode serves both versions: only the playlist differs, which is also
  the realistic attack (the playlist is text and is not signed).
- **A changed playlist does not reach the SSAI path.** MediaTailor transcodes
  the MP4 and never reads the ad's playlist: the IDs the player gets there
  come from the VAST. With only the playlist changed, the tampered ad showed
  the legit IDs through MediaTailor. So the tampered ad also has a changed
  `hand_ids.json`, which gives a changed VAST: the SSAI attack is on the VAST
  (a malicious ad server, or someone between it and MediaTailor), not on the
  playlist. Not seen through MediaTailor yet: it needs `upload.sh media`; the
  player's SSAI option with "Tampered ad" then asks MediaTailor for this ad (see
  [infra/](../infra/README.md)).
- A changed `type04` is caught by the permission check (the HAND registry says
  who produced the Type 02). A changed ID of any type is caught by the
  player's signature check (player/README.md), which compares the playlist
  with the signed manifest.
- The manifest comes out of the mezzanine unchanged (7 December 2026, on the
  signed ad): `c2patool --ingredient` writes the manifest store as
  `manifest_data.c2pa`, 14 KB, and `c2patool` reads it on its own with only
  `signingCredential.untrusted` (the test certificate) and
  `assertion.bmffHash.mismatch` (the hash is of the video, which isn't there).
  With our root CA as trust anchor (22 December 2026, #189), the demo ad's
  manifest (`out/c2pa/<Ad-ID>.c2pa`) reads with `signingCredential.trusted` and only
  `assertion.bmffHash.mismatch`, which `recover.py` accepts; a manifest from
  another CA is refused.
  It carries the HAND IDs, the actions and the mezzanine's file title, which
  names the talent. No thumbnail. Published, it is public, like the ad.
- `EXT-X-PROGRAM-DATE-TIME` is fixed (`2026-01-01T00:00:00.000Z`), and
  `START-DATE` is the same instant: in SGAI the DATERANGE is relative to the
  ad's own playlist.
- **The IDs in the segments reach the player on SGAI** (14 December 2026,
  locally, the packaged ad in the player): all 20 segments carry the payload
  (`ffprobe`: `h264`, `aac`, `timed_id3`), hls.js hands the frame over on
  `FRAG_PARSING_METADATA`, and on the tampered ad the player shows the real
  Type 04 "In the segments" under the changed one.
- **They don't survive MediaTailor (SSAI).** ffmpeg writes a broken file when
  asked to copy the `timed_id3` stream into an MP4 or MOV, so the
  progressive `ad.mp4` has no place for them. The standard place is an
  `emsg` box in a fragmented MP4 (AOM, ID3 in CMAF:
  `https://aomedia.org/emsg/ID3`, the message is the same ID3 tag).
  `emsg.py` remuxed the MP4 without re-encoding and wrote one before every
  fragment, at that fragment's video decode time (`tfdt`), with no `mfra`
  index, whose absolute offsets the inserted boxes would have made wrong.
  With the payload in those boxes (43 of them, uploaded as the ad `id3test`
  on 14 December 2026), MediaTailor stitched the ad as MPEG-TS
  segments with only PAT, PMT, H.264 and AAC: no ID3 stream, no `emsg`, no
  payload in any of the 39 segments (78 s), in a session opened right after
  the upload and in a new one three minutes later, once the transcode was
  done. It transcodes the ad and writes no
  metadata of the creative. On SSAI the IDs reach the player only through
  the VAST and the `EXT-X-DATERANGE` MediaTailor writes (contract 3).
  `emsg.py` and its tests were then removed; the code is in the history
  ([`ad-packaging/emsg.py` at `ed2fefc`](https://github.com/qualabs/summer-project-ads-identity/blob/ed2fefcc94f2ac3b5138d20f28195e3e1c636995/ad-packaging/emsg.py)).
- **The watermark survives our packaging and lower re-encodes, read over the
  whole ad** (14 December 2026, the 4K mezzanine, 78 s, 1874 frames, before
  MediaTailor). The ID comes back from segments made with packaging's encode
  (720p, x264 CRF 21, 4 s) and from copies of them at 480p CRF 26, 360p CRF
  30 and VP9 at 400 kbps, and from a 20 s excerpt. Its strength there is
  0.79, 0.70, 0.61 and 0.62; the same ad without the watermark gives no ID
  and 0.15. It does not survive a crop (1280 × 720 to 1024 × 576: the grid no
  longer lines up), as in the PoC.
- **It survives MediaTailor (SSAI)** (14 December 2026, the same ad as
  `wmtest`, with a test Ad-ID, on the deployed demo; removed afterwards).
  MediaTailor transcodes the ad and puts the 1280 × 720 picture into the
  1726 × 720 content stream, with black bars on both sides. From its 39
  stitched segments, `recover.py` reads the ID (strength 0.82), gets
  `watermark/<id>.c2pa` from CloudFront, checks the signature and returns
  the HAND IDs. The whole stitched frame gives no ID (the bars move the
  grid), so `wmtool.mjs read` then tries the lit area (`"area":
  "1280x720+222+0"`). The same break with the ad without the watermark
  gives no ID.
- **MediaTailor keeps a transcode per creative.** With the demo ad's
  `Creative id` (its Ad-ID) and another MP4 URL, the first session already
  had the ad, and it was MediaTailor's earlier transcode of the demo ad
  without the watermark (42.6 dB against it, 38.8 against ours). With a new
  Ad-ID, the first session had no ad and one a minute later had ours. A
  watermarked version of the demo ad would need a new Ad-ID to reach SSAI.
- **So the demo ad has a new test Ad-ID, `QLAB0000002H`** (15 December
  2026, the watermarked mezzanine signed by our own certificate authority,
  on the deployed demo). MediaTailor keys its transcode on the VAST's
  `Creative id`, and the ad server fills it with the Ad-ID; the same id is
  the Ad-ID MediaTailor signals to the player, so it can't change alone.
  The first session after the upload had no ad; the next one, 40 s later,
  had the watermarked ad. From its 39 stitched segments `recover.py` reads
  the ID (strength 0.82, in the lit area), gets `watermark/<id>.c2pa` from
  CloudFront and returns the HAND IDs. The player shows the ad as verified
  on SSAI and SGAI, with the new Ad-ID.
- **Not from one 4 s segment.** Read one segment at a time, 5 of the 20
  segments give the ID, and none a wrong one. The PoC, and a first version
  that measured the texture per cell, gave 12 of 20 (the PoC one of them a
  wrong ID), but they wrote more strongly: that first version left grey
  smudges on white and blotches on a dark panel, visible at 4K (38.2 dB). A
  reader has to add up the whole ad.
- **What it costs the picture.** The watermark alone: PSNR 41.8 dB on the
  luma of the 4K mezzanine, no pixel changed by more than 10 levels. The
  packaged 720p, against the original scaled to 720p: 38.4 dB with the
  watermark, 41.4 dB without. By eye, the 720p frames at 0:01, 0:22 and 0:54
  can't be told apart from the ones without it; zoomed in on the 4K, side by
  side with the original, a faint mottling shows on smooth skin.
- `wmtool.mjs` keeps the mezzanine's colour tags with `setparams`, which
  only labels the frames. The same tags as output options (`-color_range`,
  `-colorspace`...) made ffmpeg convert the untagged raw frames, and every
  pixel changed (31 dB): the ffmpeg test checks that the encode costs no more
  than the watermark. It also keeps the frames one for one (it checks the
  count) and the pixel aspect, and refuses a rotated source or one whose
  frames last different times: the raw frames carry neither.
- The soft binding doesn't change what the bridge and the player see: on a
  clip signed with it by our own certificate authority, c2patool says Trusted with
  no failures, the bridge reads the HAND IDs, and the player's signature check
  (c2pa-web 0.17.1) passes with only `assertion.bmffHash.mismatch`.
- Segments are MPEG-TS, 4 s, 720p. Per-segment C2PA would need fMP4/CMAF; the
  agreed signature proof is a remote manifest (contract 4), so TS is enough.
