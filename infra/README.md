# Infra: the demo on AWS

## The question it answers

What does the demo need on AWS so that MediaTailor (SSAI) and vast-2-sgai
(SGAI) can reach the content stream, the packaged ad and the ad server, and
can all of it be created and removed with one command?

## What it creates

Terraform, with its state in S3 ("State in S3" below). Nothing here uploads
media: `upload.sh` does.

| File | What | Why |
|---|---|---|
| `storage.tf` | One private S3 bucket and one CloudFront distribution in front of it | Publishes `content/`, `ad/`, `c2pa/`, `player/`, `sgai/` and `ids.json` over HTTPS with `Access-Control-Allow-Origin: *`. `bridge/` is in the same bucket but CloudFront may not read it |
| `adserver.tf` | The ad server as a Lambda (`adserver/lambda_handler.py`) with a public Function URL | The `GET /vast` both paths call. It reads `s3://<bucket>/bridge` and points the `MediaFile`s at `<CloudFront>/ad` |
| `mediatailor.tf` | A MediaTailor playback configuration: origin = the content stream, ADS = the ad server | The SSAI path. Off with `enable_mediatailor = false` |

What goes where in the bucket:

```
content/   out/content     index.m3u8, media.m3u8, seg_*.ts
ad/        out/ad          legit/, tampered/, default/  (ad.mp4, index.m3u8, seg_*.ts)
c2pa/      out/c2pa        <Ad-ID>.c2pa: the ad's signed C2PA manifest (CONTRACTS.md contract 4),
                           and watermark/<id>.c2pa: the same file, for a watermarked ad
bridge/    out/bridge      hand_ids.json, legit/hand_ids.json, tampered/hand_ids.json (one HAND ID changed),
                           content/content_ids.json (the programme's EIDR and cast: only Terraform reads it)
player/    player/         index.html, the player's *.js (vendor/c2pa-web.js too), its page.css and the
                           logo (*.svg), test/ (playlists),
                           streams.json (written by upload.sh: the ssai_urls output)
out/test-media/  out/test-media  content/seg_*.ts, ad/seg_*.ts (synthetic)
sgai/      out/sgai        legit.m3u8, tampered.m3u8 (segments: ../content/)
ids.json   ids.json
```

`ad/` and `bridge/` keep the layout the ad server expects
(`<name>/ad.mp4`, `<name>/index.m3u8`, `<name>/hand_ids.json`).

Not uploaded: `media_src/` (the signed mezzanine never leaves the machine),
`svta2053.json`, `ad.json` and `content.json`.

The player's test playlists point to `../../out/test-media/`, so their
synthetic segments keep that path in the bucket. Write them with
`python3 player/test/make_test_media.py` before `upload.sh`.

**Everything under `content/`, `ad/`, `c2pa/`, `player/`, `sgai/` and `out/test-media/` is public** to anyone with
the URL. Check that the ad may be published before running `upload.sh`.

## Run it

Needs [Terraform](https://developer.hashicorp.com/terraform/install) 1.10+, the
AWS CLI and credentials for an account where you may create S3, CloudFront,
Lambda, IAM, CloudFormation and MediaTailor resources.

```bash
cd infra
terraform init
terraform apply
```

Then write `out/` and copy it:

```bash
python3 ad-packaging/package_ad.py media_src/signed_ad.mp4
python3 pipeline/bridge.py --content media_src/signed_programme.mov
python3 content/make_stream.py media_src/tears_of_steel_720p.mov
python3 player/test/make_test_media.py
python3 sgai/make_sgai.py out/content/media.m3u8 \
  --vast2sgai "$(terraform -chdir=infra/vast2sgai output -raw url)" \
  --vast "$(terraform -chdir=infra output -raw vast_url)"
infra/upload.sh
```

`bridge.py --content` reads the programme's EIDR from its signed mezzanine
(`pipeline/README.md`). `make_sgai.py` takes it from there, and so does
MediaTailor's ADS URL, through the bucket: `upload.sh` puts
`bridge/content/content_ids.json` there and `mediatailor.tf` reads it, so
it reaches the SSAI path with the next `terraform apply` (or deploy), not
before. `upload.sh` removes it from the bucket only when
`out/bridge/content/` is there without it (the bridge refused the
programme). Without that folder (only the ad was bridged on this machine) it
leaves the deployed one and says so, so the EIDR is not lost by uploading
from somewhere else.

On a new account, the bucket has to exist before `mediatailor.tf` can look
in it: the first time, `terraform apply -target=aws_s3_bucket.media`, then
`terraform apply`.

`upload.sh` syncs `out/` and the player to the bucket and invalidates
CloudFront. Run it again whenever `out/` changes. What is no longer in `out/`
is removed from the bucket: if the bridge refuses the mezzanine, its
`hand_ids.json` disappears locally and, after `upload.sh`, the deployed ad
server answers an empty VAST.

`upload.sh media` uploads only what is in `out/`, and `upload.sh code` only
what is in the repository (the player, its test playlists and `ids.json`).
The player's files and `ids.json` go up with `Cache-Control: no-cache`: a
browser asks before it uses its copy, so it never mixes the modules of two
versions. `aws s3 sync` sends the header only with the files it uploads. In
the deploy workflow that is every file, since a fresh checkout is newer than
the bucket.

## Deploy on a version tag

Pull requests go to main. A merge to main runs the tests and deploys nothing:
we deploy when a version is ready, by pushing its tag. GitHub Actions then
deploys what the repository holds at that tag:

| Workflow | When | What |
|---|---|---|
| `.github/workflows/tests.yml` | Every pull request, and every push to main | Every piece's unit tests (the ad server's on Python 3.13, as on Lambda). Its job `tests` is meant to be required (below) |
| `.github/workflows/plan.yml` | A pull request that touches `infra/`, `adserver/`, `player/`, `ids.json` or the workflows | `terraform fmt -check`, and `validate` of the three roots (`infra/`, `ci/`, `vast2sgai/`, with no backend and no AWS role); then the ad server's tests and the `plan` of `infra/`. The plan is a comment in the pull request. Changes nothing |
| `.github/workflows/deploy.yml` | A pushed tag that starts with `v` (every one, whatever changed); or by hand (Actions → Deploy → Run workflow) with a tag as the ref | The ad server's tests, `terraform apply` of `infra/` (the infrastructure and the ad server Lambda), `upload.sh code`, CloudFront invalidation |

They reach the account through the roles of [`ci/`](ci/README.md), with no
stored keys. The deploy role trusts only tags `v*`, so no branch can deploy.

Every action is pinned to a commit SHA, with its version as a comment;
Dependabot (`.github/dependabot.yml`) proposes the new ones.

A pull request with failing tests can be merged until main's ruleset requires
the check: Settings → Rules → Rulesets → main's → "Require status checks to
pass" → `tests` (GitHub Actions). A repository admin has to add it.
`tests.yml` has no paths filter, so a pull request that changes only docs
gets the check too and doesn't wait for it forever.

### Releasing a version

From main, up to date, once what is merged is what we want to show:

```bash
git checkout main && git pull
git tag -a v0.2.0 -m "What this version adds"
git push origin v0.2.0
```

Or on GitHub: Releases → Draft a new release, with a new tag on main. Either
way the push of the tag starts the deploy; creating the tag only on a machine
does not.

With Claude Code, `/release` does all of it the same way every time: checks
main is green, lists the pull requests and the tickets (GitHub issues) that go
out, proposes the number, pushes the tag after an OK, waits for the deploy,
closes the tickets and moves them to "Done"
(`.claude/skills/release/SKILL.md`). For a tag pushed by
hand, `/release vX.Y.Z` moves its tickets afterwards.

Who may create or delete tags `v*` is a tag ruleset's call (Settings → Rules
→ Rulesets: restrict creations and deletions, the two of us in its bypass
list). Without one, anyone with write access can deploy.

- **The name.** `vMAJOR.MINOR.PATCH`: a new MINOR for what is new to show
  (a phase, a weekly demo), a new PATCH for a fix to what is published. MAJOR
  stays 0 while this is a proof of concept. Only that shape deploys:
  `vast-test` or `v2` do not start it. GitHub does not compare numbers: any
  new tag of that shape deploys the commit it points to.
- **Only commits on main.** The deploy refuses a tag whose commit is not on
  main (a branch's commit, tagged by mistake), before it touches anything.
- **Back to an earlier version.** Actions → Deploy → Run workflow, with that
  tag as the ref. Fix in main afterwards and release a new PATCH.
- **A tag on the wrong commit.** Before its deploy ran: delete it
  (`git push origin :refs/tags/v0.2.0`) and tag again. After: do not reuse the
  number, release the next one.
- **What is deployed now** is the latest successful run of Deploy (Actions),
  and the tag it ran on.

Still manual, from the machine that has the mezzanine and `out/`:

- **The media**: `infra/upload.sh media` after the pipeline wrote `out/`
  (`content/`, `ad/`, `c2pa/`, `bridge/`, `sgai/`, `out/test-media/`). The workflow never
  runs that part: a runner has no `out/`, and syncing an empty `out/` would
  remove `bridge/`, so no ad would be served.
- **`infra/vast2sgai/`** and **`infra/ci/`**: `terraform apply` in each.
- **Variables.** The workflow applies with the defaults of `variables.tf`. A
  `terraform.tfvars` on someone's machine is not seen by it: to change what is
  deployed (e.g. `enable_mediatailor`), change the default in a pull request.

The URLs are Terraform outputs (`terraform output`):

| Output | What it is |
|---|---|
| `bucket` | The bucket `upload.sh` fills |
| `distribution_id` | The CloudFront distribution `upload.sh` invalidates |
| `media_url` | Base URL of everything published |
| `content_url` | The content stream, the break still colour bars |
| `ad_url` | Base of the packaged ad (`/legit/index.m3u8`, `/tampered/ad.mp4`, …) |
| `vast_url` | The ad server; `?ad=legit`, `?ad=tampered` for a named ad |
| `ssai_urls` | The content stream with the ad stitched by MediaTailor, one URL per ad of `demo_ads` in `ids.json` (`legit`, `tampered`). Each has `aws.adSignalingEnabled=true`, which makes MediaTailor write the SVTA2053 `EXT-X-DATERANGE`, and `ads.ad=<name>`, which picks the ad |
| `player_links` | The player on each of the streams above |

To check the ad server once `upload.sh` ran:

```bash
curl "$(terraform -chdir=infra output -raw vast_url)?ad=legit"
```

Variables (`example.tfvars` shows them; copy it to `terraform.tfvars`):

| Variable | Default | What it is |
|---|---|---|
| `region` | `us-east-1` | Must be a region with MediaTailor |
| `name` | `ads-identity-demo` | Prefix of every resource name; the bucket is `<name>-<account id>` |
| `enable_mediatailor` | `true` | Create the playback configuration |

Remove everything, the bucket and its contents included:

```bash
terraform destroy
```

## Decisions

- **MediaTailor through CloudFormation.** Neither Terraform provider (`aws`,
  `awscc`) has a playback configuration resource, so `mediatailor.tf` is a
  CloudFormation stack with that one resource, managed by Terraform.
- **The Lambda zip is four files** of `adserver/`, listed in `adserver.tf`,
  plus `ids.json` (the SVTA2053 schemes). A new module there has to be added
  to that list.
- **The programme's EIDR is in the ADS URL.** `mediatailor.tf` adds
  `&eidr=` to the ad server's URL: the playback configuration stitches ads
  into one programme, so it is the one that says which (CONTRACTS.md,
  contract 2). The ad server puts it in the VAST and MediaTailor copies it
  into the stitched playlist. The EIDR is not typed in anywhere: it is read
  from `s3://<bucket>/bridge/content/content_ids.json`, what the bridge
  verified in the programme's signed mezzanine (contract 1). The workflow's
  runner has no `out/`, so the bucket is where it can read it: the plan role
  reads it with `ReadOnlyAccess`, the deploy role with `s3:*`. Without the
  file the URL has no `&eidr=`, and the precondition on the stack stops an
  apply whose value is not an EIDR (every ad call would get a 400). A file
  without `eidr` or `cast` stops the plan: only a missing file means "no
  EIDR, no cast", never a malformed one.
- **The programme's cast is in the ADS URL too.** From the same file,
  `&cast=` with its Type 01 HAND IDs, comma-separated: the ad server picks
  the ad whose actor is in it (#164, adserver/README.md). Without the file,
  or with an empty cast, no `&cast=`. Another precondition stops a cast the
  ad server would refuse. The ad server compares it with the ad asked for
  and then with its candidates, `AD_CANDIDATES`, from the `ad_candidates`
  variable: `legit` by default. Not the tampered ad: it is served only when
  the session asks for it, and then always. The cast is a sensitive value:
  `plan.yml` posts the plan on the pull request, and the plan and the apply
  are in the Actions log, of a public repository. With a cast, the plan
  shows the stack's `template_body` as `(sensitive value)`, the EIDR
  included.
- **Ad ID signaling is asked for in the URL.** MediaTailor has no setting for
  it on the playback configuration: each session turns it on with
  `aws.adSignalingEnabled=true`, so the parameter is part of every URL in
  `ssai_urls`.
- **The session picks the ad.** The ADS URL is `…/vast?ad=[player_params.ad]`
  and MediaTailor fills it with the `ads.ad` parameter of the playback URL,
  so one playback configuration stitches the legit and the tampered ad and
  the player has an option for each. With `ads.ad=tampered` the VAST, and so
  the stitched playlist, carries a changed HAND ID. This replaced the
  `mediatailor_ad` variable (one ad per configuration, switched by an apply).
  Not seen on the deployed demo yet. MediaTailor's documentation does not say
  what it sends for `[player_params.ad]` when a session has no `ads.ad`, so
  no URL without it is published; the ad server answers a blank `ad=` with
  the default ad and anything that is not an ad name with a 400.
- **`bridge/` is private.** Only the Lambda's role reads it. It has no
  `s3:ListBucket`, so a missing `hand_ids.json` comes back as `AccessDenied`,
  which the ad server already reads as "no such ad".
- **State in S3**: `s3://ads-identity-tfstate/infra/terraform.tfstate`. The
  bucket is created by hand, outside Terraform, so no apply or destroy here can
  remove it; it is private, versioned and encrypted. `use_lockfile` locks the
  state in the same bucket while an apply runs (Terraform 1.10 or later).
  Everyone who applies, and CI, starts from the same state. A local state is
  moved with `terraform init -migrate-state`; `terraform plan` must then say
  "No changes". After that the local copies are not read any more and can be
  deleted: `terraform.tfstate`, `terraform.tfstate.backup` and any copy made
  by hand before migrating. They are git-ignored, and the backups hold the
  whole previous state.

## What we found

- **`plan.yml` ran** on its own pull request: "No changes", as a comment
  there. **`deploy.yml` ran** on the merge of that pull request: `apply` with
  no changes, the player uploaded, CloudFront invalidated, and `content/`,
  `ad/`, `bridge/`, `sgai/` and `out/test-media/` in the bucket as they were.
  **Not tested yet:** a merge that changes infrastructure, so the deploy
  role's write permissions are unproven.
  `upload.sh` was run against stand-ins for `aws` and `terraform`
  that only record their calls: `code`, with no `out/`, touches `player/` and
  `ids.json` and nothing under `content/`, `ad/`, `bridge/`, `sgai/` or
  `out/`; with no argument it makes the same calls as before the split.
- `terraform validate` passes (Terraform 1.17.2, `aws` provider 6.74.0).
- **Applied.** The demo is deployed; `terraform plan` says "No changes" from
  a machine and from the workflow.
- **`PowerUserAccess` is not enough to apply.** That role has no IAM access,
  and the Lambda needs an execution role: `apply` would create the bucket and
  CloudFront and then fail at `iam:CreateRole`. Whoever applies needs, on
  `role/<name>-*`: `iam:CreateRole`, `iam:DeleteRole`, `iam:GetRole`,
  `iam:TagRole`, `iam:PassRole`, `iam:PutRolePolicy`, `iam:GetRolePolicy`,
  `iam:DeleteRolePolicy`, `iam:ListRolePolicies`,
  `iam:ListAttachedRolePolicies` and `iam:ListInstanceProfilesForRole`. The
  alternative is a role created by the account's administrator plus
  `iam:PassRole` on it, with `adserver.tf` changed to use it.
- The Lambda handler is covered by the ad server's tests (`python3 -m unittest
  discover adserver`), with a made-up Function URL event, and it runs from the
  four packaged files alone. Not checked against AWS.

To check on the first apply:

- that the Function URL answers publicly (the two `aws_lambda_permission`s)
- that MediaTailor accepts the CloudFront folder as its content origin and
  acts on the break (`EXT-X-DATERANGE` in a VOD source: see
  [content/README.md](../content/README.md))

Checked since, on the deployed demo (see
[adserver/README.md](../adserver/README.md)): MediaTailor acts on the break
and calls the ad server, but refuses a VAST without `<Impression>`; with it,
it picks the MP4 `MediaFile` and stitches the ad. Its logs
(`MediaTailor/AdDecisionServerInteractions` in CloudWatch) say why a break
was left unfilled. They were turned on by hand
(`aws mediatailor configure-logs-for-playback-configuration`), not by this
Terraform.

## Limitations and next steps

- vast-2-sgai is not deployed here but in [vast2sgai/](vast2sgai/README.md),
  a separate configuration with its own state. The SGAI playlists
  ([sgai/](../sgai/README.md)) point at it, so they are written with its URL.
- The player's selectors cover the SGAI path and the stream MediaTailor
  stitched, each with the signed and the tampered ad. `upload.sh` gives it the stitched stream's URLs,
  one per ad, in `player/streams.json`. The test playlists and the content stream as it
  is are reached by `?src=` (see the player's README) or the `player_links`
  output.
- CloudFront's default domain, no custom domain or certificate.
- The ad's C2PA manifest is published at `c2pa/<Ad-ID>.c2pa` (contract 4),
  public like the ad. The player doesn't read it yet.
