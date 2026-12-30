# summer-project-ads-identity

Identity that travels with the video: carrying HAND talent IDs through the ad
chain.

A proof of concept, part of MonteVIDEO Summer Projects 2027. HAND IDs are
persistent identifiers for people and their likenesses. An ad is signed with
C2PA and its manifest carries the HAND IDs of the talent in it. This
repository takes those IDs from the signed ad, through the ad chain, to the
player, which reads them. Two ad paths are built in parallel and share
everything else:

- **SSAI**: AWS MediaTailor stitches the ad into the stream.
- **SGAI**: the player inserts the ad itself, as an HLS Interstitial, through
  [vast-2-sgai](https://github.com/montevideo-tech/vast-2-sgai).

## How the IDs travel

```mermaid
flowchart LR
  M["Signed mezzanine<br/>(C2PA manifest)"] --> B["Bridge<br/>pipeline/"]
  B -- "hand_ids.json" --> AS["Ad server<br/>GET /vast"]
  B -- "svta2053.json" --> AP["Ad packaging"]
  C["Content stream<br/>break marked by SCTE-35"] --> MT["MediaTailor"]
  C --> SG["SGAI playlists<br/>HLS Interstitial at the break"]
  AS -- "VAST" --> MT
  AS -- "VAST" --> V["vast-2-sgai"]
  AP -- "ad.mp4" --> MT
  MT -- "stitched playlist<br/>SVTA2053 EXT-X-DATERANGE" --> P["Player"]
  SG --> P
  V -- "asset list" --> P
  AP -- "ad playlist<br/>SVTA2053 EXT-X-DATERANGE" --> P
```

1. **The bridge** verifies the C2PA of the mezzanine and extracts the HAND
   IDs. If the signature does not validate it writes nothing, and a missing
   bridge output means the ad is not served, never that it is served without
   IDs.
2. **The ad server** builds one VAST for both paths from the bridge's
   `hand_ids.json`. It never opens the video.
3. **The ad reaches the player** stitched by MediaTailor (SSAI) or as an
   interstitial whose asset list comes from vast-2-sgai (SGAI).
4. **The player** reads the HAND IDs from one place in both paths: the
   SVTA2053 `EXT-X-DATERANGE` of the ad. In SSAI MediaTailor writes it from
   the VAST; in SGAI it is in the ad's own playlist, written when the ad is
   packaged.

The format each piece hands to the next is in [CONTRACTS.md](CONTRACTS.md):
the bridge output, the VAST, the playlist signal and the signature proof
(the remote C2PA manifest).

## The pieces

Each piece is a folder with its own README: the question it answers, how to
run it and what we found.

| Folder | What it is |
|---|---|
| [`pipeline/`](pipeline/README.md) | The bridge. [`bridge.py`](pipeline/bridge.py) verifies the C2PA of the mezzanine and writes `out/bridge/hand_ids.json` and `svta2053.json`; [`extract_hand.py`](pipeline/extract_hand.py) is the C2PA read and validation, [`svta2053.py`](pipeline/svta2053.py) the SVTA2053 payload |
| [`ad-packaging/`](ad-packaging/README.md) | The packaged ad, MP4 and HLS, in a legit and a tampered version (one HAND ID changed). Its playlist carries the SVTA2053 `EXT-X-DATERANGE` |
| [`adserver/`](adserver/README.md) | The ad server: `GET /vast` answers the VAST built from the bridge output, locally or as an AWS Lambda |
| [`content/`](content/README.md) | The content stream: the programme as HLS VOD, with the ad break marked by SCTE-35 `0x34`/`0x35` in `EXT-X-DATERANGE` |
| [`sgai/`](sgai/README.md) | The SGAI path's content playlists: the content playlist plus an HLS Interstitial at the break, pointing at vast-2-sgai |
| [`player/`](player/README.md) | The demo player (hls.js): reads and shows the Ad-ID and the HAND IDs of the ad in both paths, and keeps the ad from being skipped by a seek |
| [`infra/`](infra/README.md) | The AWS side, in Terraform: the bucket and CloudFront that publish `out/`, the ad server as a Lambda and the MediaTailor configuration. `upload.sh` copies `out/` to the bucket |
| [`infra/vast2sgai/`](infra/vast2sgai/README.md) | vast-2-sgai as a Lambda, with its own Terraform state |
| [`infra/ci/`](infra/ci/README.md) | The roles GitHub Actions assumes to plan and deploy, with no stored keys |

Also at the root:

- [`ids.json`](ids.json): only what is not in the C2PA manifest (a test
  Ad-ID and the SVTA2053 schemes), and the list of the demo's ads
  (`demo_ads`, see [`pipeline/`](pipeline/README.md)). The HAND IDs are never written in the
  repository: they come from the manifest. Examples use placeholders
  (`10.23/AAAA-…`).
- `media_src/` and `out/`: the media you bring and what the pipeline writes.
  Local only, never committed.

## Run it locally

You need:

- A mezzanine signed with C2PA whose manifest carries the HAND IDs, in
  `media_src/`. It is not in the repository.
- `c2patool`, `ffmpeg` and `ffprobe` on the PATH.
- Python 3.9+ and `threefive` (`pip install threefive`), for the content
  stream's SCTE-35.
- An open-licensed programme for the content stream
  ([content/README.md](content/README.md) names one).

In this order, from the repository root:

```bash
# 1. Verify the mezzanine and package the ad. Runs the bridge first, on the
#    mezzanine: a re-encode breaks the signature.
python ad-packaging/package_ad.py media_src/signed_ad.mp4

# 2. The content stream, with a break as long as the ad
python content/make_stream.py media_src/tears_of_steel_720p.mov

# 3. The player's synthetic test segments
python player/test/make_test_media.py

# 4. The repository served on port 8090: the player, and the packaged ad the
#    VAST points to. Keeps running.
python -m http.server 8090 --bind ::1

# 5. The ad server, in another terminal. Keeps running.
python adserver/server.py

# 6. In a third one: the VAST of the legit ad
curl "http://127.0.0.1:8080/vast?ad=legit"
```

Then open `http://localhost:8090/player/`. To run only the bridge:
`python pipeline/bridge.py media_src/signed_ad.mp4`. Exit code 2 means the
file can't be trusted and nothing was written.

Two things need more than a local machine:

- **The SGAI playlists** ([sgai/](sgai/README.md)) point at a vast-2-sgai and
  an ad server the player can reach.
- **The SSAI stream** is stitched by MediaTailor, so it exists only on AWS
  ([infra/](infra/README.md)).

Without either, the player's hand-written test playlists show both paths with
synthetic segments and placeholder IDs: `?src=test/ssai.m3u8` and
`?src=test/sgai.m3u8` ([player/README.md](player/README.md)).

## Tests

No mezzanine and no AWS account needed. The player's need Node 22.

```bash
python -m unittest discover adserver
python -m unittest discover ad-packaging
python -m unittest discover content
python -m unittest discover sgai
node --test player/test/*.test.mjs
python -m unittest discover player/test
```

## The deployed demo

`infra/` puts the demo on AWS: one private S3 bucket behind CloudFront with
the content stream, the packaged ad, the SGAI playlists and the player; the
ad server as a Lambda; a MediaTailor playback configuration; and vast-2-sgai
as a second Lambda. Its URLs are Terraform outputs
(`terraform -chdir=infra output`).

- **A version is deployed by pushing a tag** (`v0.2.0`), not by a merge to
  main. The tag applies `infra/` and uploads the player. See
  ["Releasing a version"](infra/README.md#releasing-a-version).
- **The media is uploaded by hand** (`infra/upload.sh media`) from the machine
  that has the mezzanine and `out/`. A workflow never does it.

## What the demo shows today

- The player shows the Ad-ID and the HAND IDs of the ad on both paths, read
  from the SVTA2053 `EXT-X-DATERANGE`. Its two selectors, ad path (SSAI or SGAI)
  and ad delivered (signed or tampered), pick the stream.
- The tampered ad, with one HAND ID changed, is built for both paths and
  loads by `?src=`. In SGAI the change is in the ad's playlist; in SSAI it is
  in the VAST, because MediaTailor never reads the ad's playlist.
- The ad can't be skipped by a seek: in SGAI the interstitial restricts it;
  in SSAI the player does, so another player still could.
- The player checks each ad's HAND IDs against the HAND registry (the
  permission check): the Type 02 is in HAND, its productionEntity and
  licensedHuman are the Type 04 and Type 01 that came with the ad, and the
  consent is active. The tampered ad is flagged: its Type 04 is not in HAND.
  The page shows the result (see `player/README.md`, "Where each value
  comes from"); the ad plays either way.

What it does not do yet:

- **The two failing scenarios show the same.** The page shows what the
  player's checks find in each ad (the HAND registry, and the signature
  against the remote C2PA manifest of contract 4). There is one tampered ad
  for both "Non-existent HAND ID" and "Swapped HAND ID", and it fails both
  checks, so the two look alike until each has an ad of its own (#145).
- The `urn:hand-id:*` schemes are provisional, to be agreed with HAND.

What was checked on the deployed demo and what was not is under "What we
found" in each piece's README.

## How we work

- Pull requests go to `main`; there is no dev branch.
  [CONTRIBUTING.md](CONTRIBUTING.md) says how to contribute and what a pull
  request needs.
- A format shared by two pieces changes only in
  [CONTRACTS.md](CONTRACTS.md), in the same commit as the code.
- Never commit media, real people's data or likenesses, or credentials.
- GitHub Actions ([`.github/workflows/`](.github/workflows/)): `tests.yml`
  runs every piece's unit tests on each pull request and on pushes to main,
  `plan.yml` validates the Terraform roots and shows the plan of `infra/` in
  a pull request, and
  `deploy.yml` deploys a version tag.
- With Claude Code, the team's skills are in `.claude/skills/`:

  | Skill | What it does |
  |---|---|
  | [`/start-ticket`](.claude/skills/start-ticket/SKILL.md) | Takes a ticket of the team's board to an approved plan, a worktree on a new branch and a pull request |
  | [`/project-review`](.claude/skills/project-review/SKILL.md) | Reviews a diff or a pull request against the rules of this repository |
  | [`/ub-mode`](.claude/skills/ub-mode/SKILL.md) | Uncle Bob's ub-mode, for writing or changing code. Its quality tools are optional and installed separately (see CONTRIBUTING.md) |
  | [`/release`](.claude/skills/release/SKILL.md) | Tags a version on main, waits for its deploy and moves the tickets that went out to "done" |

  [CLAUDE.md](CLAUDE.md) is what Claude Code reads about this repository.

## License

Apache License 2.0. See [LICENSE](LICENSE).
