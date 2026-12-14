# Ad packaging: legit and tampered versions

**Question:** can we package the signed mezzanine as an HLS ad whose own
playlist carries the HAND IDs from the C2PA, and produce a tampered version the
player has to flag?

## What it does

`package_ad.py` runs the bridge on the signed mezzanine, encodes it once (a
720p MP4, then cut into HLS segments without re-encoding) and writes two
playlists over the same segments:

| Output (`out/ad/`) | `EXT-X-DATERANGE` |
|---|---|
| `legit/index.m3u8` + `seg_*.ts` | SVTA2053, copied from the bridge's `svta2053.json` (`daterange_attributes` + `ID` + `START-DATE`), as in CONTRACTS.md contract 3 |
| `legit/seg_*.ts` | Every segment also carries the same payload as an ID3 `TXXX` frame (`id3ts.py`): the IDs travel in the video as well as in the playlist (#166) |
| `legit/ad.mp4` | The same encode as one MP4, for MediaTailor (SSAI) |
| `tampered/index.m3u8` (points to `../legit/seg_*.ts`) | Same, with one HAND ID changed (`--tamper`, default `type04`): what someone on the path would do. Its segments still carry the real IDs: only the text playlist is edited, so the player sees the two disagree |
| `tampered/ad.mp4` | The same MP4 (a hard link, or a copy where links don't work) |
| `default/index.m3u8` + `ad.mp4` | The legit ad again (playlist over `../legit/seg_*.ts`), for the ad server's default name |
| `ad.json` | What went into each playlist |

And one file outside `out/ad/`, for the player's signature check (CONTRACTS.md
contract 4):

| Output | What |
|---|---|
| `out/c2pa/<Ad-ID>.c2pa` (`--c2pa-out`) | The mezzanine's C2PA manifest store, byte for byte, as a detached manifest. `c2patool <mezzanine> --ingredient` writes it as `manifest_data.c2pa`; nothing is re-signed |

One manifest per Ad-ID, not per version: the tampered ad has the legit ad's
Ad-ID and video, so the player checks it against the manifest the producer
signed, and its changed HAND ID doesn't match.

The bridge output is written **last**, once all of that is in place:
`hand_ids.json` and `svta2053.json` in `out/bridge/` (the default ad, and what
the other pieces read by default), and only `hand_ids.json` in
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

`emsg.py` is the SSAI experiment (see "What we found"): MediaTailor takes
the MP4, ffmpeg can't put timed ID3 in one, and the standard place is an
`emsg` box in a fragmented MP4 (AOM, ID3 in CMAF:
`https://aomedia.org/emsg/ID3`, the message is the same ID3 tag). It
remuxes the MP4 without re-encoding and writes one before every fragment,
at that fragment's video decode time (`tfdt`). It writes no `mfra` index,
whose absolute offsets the inserted boxes would make wrong.
It is not part of `package_ad.py`.

```bash
python ad-packaging/emsg.py out/ad/legit/ad.mp4 out/ad/id3test/ad.mp4 <base64 payload>
python ad-packaging/id3ts.py <segment MediaTailor stitched>   # what is left of it
```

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
manifest. It only removes what it writes (`legit/`, `tampered/`, `default/`,
`ad.json`, the bridge's JSON files and this Ad-ID's `.c2pa`), never the whole
`--out` folder.

## How to run

Needs `c2patool`, `ffmpeg` and `ffprobe` on the PATH. The mezzanine stays
outside git (`media_src/` or anywhere else).

```bash
python ad-packaging/package_ad.py media_src/signed_ad.mp4
python ad-packaging/package_ad.py media_src/signed_ad.mp4 --tamper type02
```

Tests (no mezzanine, c2patool or ffmpeg needed):

```bash
python -m unittest discover ad-packaging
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
  signature check (Phase 6), which compares the playlist with the signed
  manifest.
- The manifest comes out of the mezzanine unchanged (7 December 2026, on the
  signed ad): `c2patool --ingredient` writes the manifest store as
  `manifest_data.c2pa`, 14 KB, and `c2patool` reads it on its own with only
  `signingCredential.untrusted` (the test certificate) and
  `assertion.bmffHash.mismatch` (the hash is of the video, which isn't there).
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
  progressive `ad.mp4` has no place for them. With the payload as ID3 in
  `emsg` boxes of a fragmented MP4 (`emsg.py`, 43 boxes, uploaded as the ad
  `id3test` on 14 December 2026), MediaTailor stitched the ad as MPEG-TS
  segments with only PAT, PMT, H.264 and AAC: no ID3 stream, no `emsg`, no
  payload in any of the 39 segments (78 s), in a session opened right after
  the upload and in a new one three minutes later, once the transcode was
  done. It transcodes the ad and writes no
  metadata of the creative. On SSAI the IDs reach the player only through
  the VAST and the `EXT-X-DATERANGE` MediaTailor writes (contract 3).
- Segments are MPEG-TS, 4 s, 720p. Per-segment C2PA would need fMP4/CMAF; the
  agreed signature proof is a remote manifest (contract 4), so TS is enough.
