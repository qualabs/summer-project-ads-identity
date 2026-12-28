# The SSAI path: a MediaTailor playback configuration with the content stream
# as its origin and the ad server as its ADS.
#
# Neither Terraform provider (aws, awscc) has a playback configuration
# resource, so it is a one-resource CloudFormation stack.

locals {
  # The session picks the ad: MediaTailor fills [player_params.ad] with the
  # ads.ad parameter of the playback URL, so one configuration stitches the
  # legit and the tampered ad.
  #
  # eidr is the programme this configuration stitches ads into: its one
  # content source, so the EIDR is fixed here, not sent by the player. It
  # comes from that programme's signed mezzanine: `pipeline/bridge.py
  # --content` verifies it and writes out/bridge/content/content_ids.json
  # (CONTRACTS.md, contract 1), upload.sh puts that file in the bucket, and
  # this reads it there. Without the file the ADS URL has no eidr: the ad is
  # placed without one rather than with one nobody verified. The ad server
  # puts it in the VAST's creative_signaling, which MediaTailor copies into
  # the stitched playlist (contracts 2 and 3).
  #
  # cast is the programme's cast, from the same file: its Type 01 HAND IDs,
  # comma-separated. The ad server picks the ad whose actor is in it (#164),
  # and leaves it out of the VAST. Empty or without the file: no cast.
  # It is sensitive: plan.yml posts the plan on the pull request and the
  # Actions log shows the plan and the apply, in a public repository, and real
  # HAND IDs stay out of it. With a cast, the plan shows the stack's
  # template_body as (sensitive value), the eidr included. Built with a for,
  # not a conditional: a conditional with a sensitive branch is sensitive
  # either way, and without a cast the URL can stay visible.
  #
  # Without the file, no eidr and no cast. With it, a missing field stops the
  # plan: a malformed file must not pass for no file.
  content_ids_key = "bridge/content/content_ids.json"
  content_ids     = one([for o in data.aws_s3_object.content_ids : jsondecode(o.body)])
  content_eidr    = local.content_ids == null ? null : local.content_ids.eidr
  content_cast    = local.content_ids == null ? [] : [for c in local.content_ids.cast : c.type01]
  ads_url_programme = join("", [
    local.content_eidr == null ? "" : "&eidr=${local.content_eidr}",
    join("", [for ids in(length(local.content_cast) == 0 ? [] : [join(",", local.content_cast)]) : "&cast=${sensitive(ids)}"]),
  ])
  mediatailor_ads_url = "${local.vast_url}?ad=[player_params.ad]${local.ads_url_programme}"
  mediatailor_outputs = one(aws_cloudformation_stack.mediatailor[*].outputs)

  # aws.adSignalingEnabled: ad ID signaling is off unless the session asks for
  # it, and it cannot be set on the playback configuration. Without it the
  # stitched playlist has no SVTA2053 EXT-X-DATERANGE, so no HAND IDs.
  ssai_base = var.enable_mediatailor ? "${local.mediatailor_outputs["HlsManifestEndpointPrefix"]}index.m3u8?aws.adSignalingEnabled=true" : null

  # The demo's ads: names under out/ad/, from the one list there is
  # (pipeline/demo_ads.py checks it).
  demo_ads = keys(jsondecode(file("${path.module}/../ids.json")).demo_ads)

  # One playback URL per ad of the demo. Empty without MediaTailor.
  ssai_urls = { for ad in(var.enable_mediatailor ? local.demo_ads : []) : ad => "${local.ssai_base}&ads.ad=${ad}" }
}

# The bridge's content output, if upload.sh put it in the bucket: listed
# first, because aws_s3_object fails on a key that is not there. Read at plan
# time, so a new content_ids.json reaches the ADS URL with the next apply
# (infra/README.md). By the bucket's name, not aws_s3_bucket.media.id: a data
# source that references a resource with changes is read only at apply, and
# for_each needs the keys at plan. So the bucket has to exist first (on a new
# account, infra/README.md). bridge/ is private: only Terraform and the ad
# server read it, CloudFront does not.
data "aws_s3_objects" "content_ids" {
  count  = var.enable_mediatailor ? 1 : 0
  bucket = local.media_bucket
  prefix = local.content_ids_key
}

data "aws_s3_object" "content_ids" {
  for_each = toset([for k in flatten(data.aws_s3_objects.content_ids[*].keys) : k if k == local.content_ids_key])
  bucket   = local.media_bucket
  key      = each.key
}

resource "aws_cloudformation_stack" "mediatailor" {
  count = var.enable_mediatailor ? 1 : 0
  name  = "${var.name}-mediatailor"

  lifecycle {
    # The bridge already checked them. Checked again because a value the ad
    # server does not accept would make it refuse every ad call (400).
    precondition {
      condition     = local.content_eidr == null || can(regex("^10\\.5240/[0-9A-F]{4}(-[0-9A-F]{4}){4}-[0-9A-Z]$", local.content_eidr))
      error_message = "The eidr of s3://<bucket>/${local.content_ids_key} is not an EIDR (10.5240/XXXX-XXXX-XXXX-XXXX-XXXX-C)."
    }
    precondition {
      condition     = length(local.content_cast) <= 100 && alltrue([for id in local.content_cast : can(regex("^10\\.23/[0-9A-Za-z-]{1,64}$", id))])
      error_message = "The cast of s3://<bucket>/${local.content_ids_key} is not a list of up to 100 Type 01 HAND IDs (10.23/...), as the ad server accepts them."
    }
  }

  template_body = jsonencode({
    Resources = {
      Playback = {
        Type = "AWS::MediaTailor::PlaybackConfiguration"
        Properties = {
          Name = var.name
          # The folder of the content stream: the playback URL adds index.m3u8.
          VideoContentSourceUrl = "${local.media_url}/content"
          AdDecisionServerUrl   = local.mediatailor_ads_url
        }
      }
    }
    Outputs = {
      HlsManifestEndpointPrefix = {
        Value = { "Fn::GetAtt" = ["Playback", "HlsConfiguration.ManifestEndpointPrefix"] }
      }
      SessionInitializationEndpointPrefix = {
        Value = { "Fn::GetAtt" = ["Playback", "SessionInitializationEndpointPrefix"] }
      }
    }
  })
}
