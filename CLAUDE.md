# summer-project-ads-identity

Proof of concept: carry HAND talent IDs from a C2PA-signed ad, through the ad
chain, to the player, and let the player verify them. Two ad paths are built in
parallel and share everything else:

- **SSAI** with AWS MediaTailor
- **SGAI** with vast-2-sgai (HLS Interstitials)

## Layout

- `pipeline/bridge.py` — verifies the C2PA of the mezzanine, extracts the HAND
  IDs, writes `out/bridge/hand_ids.json` and `out/bridge/svta2053.json`
- `pipeline/extract_hand.py` — the C2PA read and validation used by the bridge
- `pipeline/svta2053.py` — SVTA2053 payload and `EXT-X-DATERANGE` line
- `pipeline/tools.py` — how a tool (c2patool, node) is run, shared with
  `ad-packaging/` (the four, their tests and what they don't cover:
  `pipeline/README.md`)
- `ad-packaging/` — the packaged ad: `package_ad.py` writes `out/ad/legit/`
  and `out/ad/tampered/` (MP4 and HLS, the playlist with the SVTA2053
  `EXT-X-DATERANGE`) in the layout the ad server points to (see its README)
- `adserver/` — the ad server: `GET /vast` builds the VAST of contract 2 from
  the bridge's `hand_ids.json` (see its README)
- `content/` — the content stream: `make_stream.py` packages the programme to
  HLS VOD in `out/content/`, with the ad break marked by SCTE-35 `0x34`/`0x35`
  in `EXT-X-DATERANGE` (see its README)
- `sgai/` — the SGAI path's content playlists: `make_sgai.py` writes
  `out/sgai/legit.m3u8` and `tampered.m3u8`, the content playlist plus an HLS
  Interstitial at the break pointing at vast-2-sgai (see its README)
- `player/` — the demo player: reads the HAND IDs from the SVTA2053
  `EXT-X-DATERANGE` in both paths (SSAI and SGAI interstitials) and checks
  them against the HAND registry (`hand.js`) and the signed C2PA manifest
  (`signature.js`), joined per ID for the page state (`checks.js`); `vendor/`
  is our copy of the C2PA SDK, written by its `build.sh`, never by hand; `test/`
  has hand-written playlists and the unit tests of the player's modules (see
  its README)
- `infra/` — the AWS side, in Terraform: the bucket and CloudFront that publish
  `out/`, the ad server as a Lambda (`adserver/lambda_handler.py`) and the
  MediaTailor configuration; `upload.sh` copies `out/` to the bucket (see its
  README). `infra/vast2sgai/` deploys vast-2-sgai as a Lambda, with its own
  Terraform state. Both states are in S3 (see `infra/README.md`).
  `infra/ci/` has the roles GitHub Actions assumes (see its README)
- `.github/workflows/` — `plan.yml` validates the three Terraform roots and
  shows the plan of `infra/` in a pull request; `deploy.yml` applies it and
  uploads the player when a version
  tag (`v*`) is pushed, not on a merge (see `infra/README.md`, "Releasing a
  version"). The media is never uploaded from there (see `infra/README.md`).
  `tests.yml` runs every piece's unit tests on each pull request and on pushes
  to main. Pull requests go to main; there is no dev branch
- `.claude/skills/` — the skills shared by the team: `start-ticket` takes a
  ticket (a GitHub issue) to an approved plan, a worktree and a pull request;
  `project-review` checks a diff or a pull request against the rules of this
  repository; `ub-mode` is Uncle Bob's ub-mode (`/ub-mode`), with its push
  rule changed to this repo's flow. Its quality tools (crapper, dryer,
  mutator) are optional, installed separately (`CONTRIBUTING.md`), and write
  to `.metrics/`, never committed;
  `release` tags a version on main, waits for its deploy and moves the
  tickets that went out to "done" (see `infra/README.md`, "Releasing a
  version"). `board.py` is the script both use to read and move the columns
  of the repository's GitHub Project
- `ids.json` — only what is not in a C2PA manifest (test Ad-ID, SVTA2053
  schemes) and `demo_ads`, the one list of the demo's ads, read by
  `ad-packaging/`, `sgai/` and `infra/` (see `pipeline/README.md`)
- `media_src/`, `out/` — local only, never committed

## Running the bridge

Needs `c2patool` and `ffprobe` on the PATH. Run it on the mezzanine, before
packaging: a re-encode breaks the signature.

```bash
python pipeline/bridge.py media_src/signed_ad.mp4
python pipeline/bridge.py --content media_src/signed_programme.mov
```

The first is an ad; `--content` is the programme the ads play in (its EIDR
and its cast). Exit code 2 means the file can't be trusted and nothing was
written.

## Contracts between the pieces

The formats shared by the bridge, the ad server, the playlists and the player
are in @CONTRACTS.md. They are common to the SSAI and SGAI paths.

- Don't change a format in CONTRACTS.md unless the user asks for it.
- If a change needs it, say so before making it, and update CONTRACTS.md in the
  same commit.
- The player reads the HAND IDs from the SVTA2053 `EXT-X-DATERANGE`,
  whichever path the ad came through. The ad's segments carry the same
  payload as ID3 where the path keeps it (SGAI); the player compares the two
  and flags a disagreement (contract 3, "In the segments").
- The ad server builds the VAST from `hand_ids.json`. It never reads the video.
- A missing bridge output means the ad must not be served, not that it is
  served without IDs.

## Rules

- HAND IDs come only from the C2PA manifest. Don't hardcode them in code,
  tests or docs; use placeholders (`10.23/AAAA-…`) in examples. The same for
  the programme's EIDR: it comes from the programme's signed mezzanine,
  through `bridge.py --content` (placeholder `10.5240/AAAA-…`).
- Never commit media, real people's data or likenesses, or credentials
  (see CONTRIBUTING.md).
- Code, comments and docs in this repo are in English.
- Build one piece per folder with its own README: the question it answers, how
  to run it, what we found.
