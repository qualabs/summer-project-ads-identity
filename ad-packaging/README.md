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
| `legit/ad.mp4` | The same encode as one MP4, for MediaTailor (SSAI) |
| `tampered/index.m3u8` (points to `../legit/seg_*.ts`) | Same, with one HAND ID changed (`--tamper`, default `type04`): what someone on the path would do |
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
- Segments are MPEG-TS, 4 s, 720p. Per-segment C2PA would need fMP4/CMAF; the
  agreed signature proof is a remote manifest (contract 4), so TS is enough.
