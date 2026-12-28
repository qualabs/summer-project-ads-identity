#!/usr/bin/env bash
#
# upload.sh
#
# Copies what the pipeline wrote in out/ (and the player) to the bucket that
# Terraform created, then invalidates CloudFront. Run it after `terraform
# apply`, and again every time out/ changes.
#
#   infra/upload.sh          everything (the same as `all`)
#   infra/upload.sh media    only what the pipeline wrote in out/
#   infra/upload.sh code     only what is in the repository: the player, its
#                            test playlists and ids.json
#
# `code` is what the deploy workflow runs (.github/workflows/deploy.yml). A
# runner has no out/, so it must never reach the media part: see below.
#
# In the media part, what is not in out/ is removed from the bucket too. That
# matters for bridge/: a missing hand_ids.json means "do not serve this ad",
# so an ad the bridge refused locally stops being served once this runs. The
# same for content/content_ids.json, but only when out/bridge/content/ is
# there: the bridge leaves that folder empty when it refuses the programme,
# and then the next apply leaves the EIDR out of MediaTailor's ADS URL.
# Without the folder the programme was never bridged here (only the ad was,
# say): the deployed content_ids.json is left as it is, and this says so.
#
# Needs the AWS CLI and terraform, with the same credentials as the apply.

set -euo pipefail

what="${1:-all}"
case "$what" in
  all | code | media) ;;
  *)
    echo "usage: infra/upload.sh [all|code|media]" >&2
    exit 2
    ;;
esac

infra="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$infra")"

bucket="$(terraform -chdir="$infra" output -raw bucket)"
distribution="$(terraform -chdir="$infra" output -raw distribution_id)"

# sync <local folder> <prefix> <pattern> <content type> [more sync options]
# One call per file type: the AWS CLI guesses the Content-Type from the
# extension and gets .ts wrong.
sync() {
  local from="$1" prefix="$2" pattern="$3" type="$4"
  shift 4
  aws s3 sync "$from" "s3://$bucket/$prefix" --delete --only-show-errors \
    --exclude "*" --include "$pattern" --content-type "$type" "$@"
}

hls() {
  sync "$1" "$2" "*.m3u8" "application/vnd.apple.mpegurl"
  sync "$1" "$2" "*.ts" "video/mp2t"
  sync "$1" "$2" "*.mp4" "video/mp4"
}

# What the pipeline wrote in out/: content/, ad/, c2pa/, bridge/,
# out/test-media/ and sgai/ in the bucket. Only from a machine that has out/.
upload_media() {
  if [ -d "$root/out/content" ]; then
    echo "content stream  out/content -> s3://$bucket/content"
    hls "$root/out/content" content
  else
    echo "no out/content: run content/make_stream.py (nothing uploaded for it)" >&2
  fi

  if [ -d "$root/out/ad" ]; then
    echo "packaged ad     out/ad -> s3://$bucket/ad"
    hls "$root/out/ad" ad
  else
    echo "no out/ad: run ad-packaging/package_ad.py (nothing uploaded for it)" >&2
  fi

  # The signed manifest of each ad, <Ad-ID>.c2pa: what the player checks the
  # signature on (CONTRACTS.md contract 4). And, for a watermarked ad, the
  # same file as watermark/<id>.c2pa ("*.c2pa" matches in subfolders too).
  if [ -d "$root/out/c2pa" ]; then
    echo "C2PA manifests  out/c2pa -> s3://$bucket/c2pa"
    sync "$root/out/c2pa" c2pa "*.c2pa" "application/c2pa"
  else
    echo "no out/c2pa: run ad-packaging/package_ad.py (the player can't check the signature)" >&2
  fi

  # Only the hand_ids.json files: all the ad server reads. And the
  # programme's content_ids.json (bridge/content/), with its EIDR: Terraform
  # reads it for MediaTailor's ADS URL (infra/mediatailor.tf), so it reaches
  # the SSAI path with the next apply. Removed here when the bridge removed
  # it, left as it is when the programme was never bridged here (see above).
  if [ -d "$root/out/bridge" ]; then
    echo "bridge output   out/bridge -> s3://$bucket/bridge"
    sync "$root/out/bridge" bridge "*hand_ids.json" "application/json"
    if [ -d "$root/out/bridge/content" ]; then
      sync "$root/out/bridge" bridge "content/content_ids.json" "application/json"
    else
      echo "no out/bridge/content: run pipeline/bridge.py --content (s3://$bucket/bridge/content/content_ids.json left as it is)" >&2
    fi
  else
    echo "no out/bridge: removing s3://$bucket/bridge, so no ad is served" >&2
    aws s3 rm "s3://$bucket/bridge" --recursive --only-show-errors
  fi

  # The synthetic segments of the player's test playlists keep the path the
  # playlists point to (../../out/test-media/).
  if [ -d "$root/out/test-media" ]; then
    echo "test media      out/test-media -> s3://$bucket/out/test-media"
    sync "$root/out/test-media" out/test-media "*.ts" "video/mp2t"
  else
    echo "no out/test-media: run player/test/make_test_media.py (the test playlists will not play)" >&2
  fi

  # The SGAI path's content playlists: the content playlist plus the
  # interstitial. Their segments are content/'s (../content/seg_*.ts).
  if [ -d "$root/out/sgai" ]; then
    echo "SGAI playlists  out/sgai -> s3://$bucket/sgai"
    sync "$root/out/sgai" sgai "*.m3u8" "application/vnd.apple.mpegurl"
  else
    echo "no out/sgai: run sgai/make_sgai.py (nothing uploaded for it)" >&2
  fi
}

# What is in the repository: player/ and ids.json in the bucket. Touches
# nothing else, so it is safe where there is no out/.
#
# no-cache: the browser keeps its copy but asks if it is still the one before
# using it. The player's modules import each other, so an old one next to a
# new one can stop the page, and the CloudFront invalidation at the end does
# not reach browsers. (sync only sends this header with a file it uploads: one
# that did not change since the last upload keeps the headers it had.)
upload_code() {
  local fresh=(--cache-control "no-cache")
  echo "player          player -> s3://$bucket/player"
  sync "$root/player" player "*.html" "text/html; charset=utf-8" --exclude "test/*" "${fresh[@]}"
  sync "$root/player" player "*.js" "text/javascript; charset=utf-8" --exclude "test/*" "${fresh[@]}"
  sync "$root/player" player "*.css" "text/css; charset=utf-8" --exclude "test/*" "${fresh[@]}"
  sync "$root/player" player "*.svg" "image/svg+xml" --exclude "test/*" "${fresh[@]}"

  # Where the streams MediaTailor stitched are, one per ad: the player's SSAI
  # options. Written in player/ too (git-ignored), so the player served
  # locally has them.
  local ssai
  ssai="$(terraform -chdir="$infra" output -json ssai_urls 2>/dev/null || true)"
  if [ -n "$ssai" ] && [ "$ssai" != "{}" ]; then
    printf '{"ssai": %s}\n' "$ssai" > "$root/player/streams.json"
    aws s3 cp "$root/player/streams.json" "s3://$bucket/player/streams.json" --only-show-errors \
      --content-type "application/json" "${fresh[@]}"
  else
    echo "no ssai_urls (MediaTailor is off): the player gets no SSAI options" >&2
    rm -f "$root/player/streams.json"
    aws s3 rm "s3://$bucket/player/streams.json" --only-show-errors
  fi

  # The player's hand-written test playlists.
  echo "test playlists  player/test -> s3://$bucket/player/test"
  sync "$root/player/test" player/test "*.m3u8" "application/vnd.apple.mpegurl"
  sync "$root/player/test" player/test "*.json" "application/json"

  aws s3 cp "$root/ids.json" "s3://$bucket/ids.json" --only-show-errors \
    --content-type "application/json" "${fresh[@]}"
}

if [ "$what" != code ]; then upload_media; fi
if [ "$what" != media ]; then upload_code; fi

echo "invalidating CloudFront $distribution"
aws cloudfront create-invalidation --distribution-id "$distribution" --paths "/*" \
  --query "Invalidation.Id" --output text

echo
echo "content  $(terraform -chdir="$infra" output -raw content_url)"
echo "vast     $(terraform -chdir="$infra" output -raw vast_url)"
echo "player   terraform -chdir=infra output player_links"
