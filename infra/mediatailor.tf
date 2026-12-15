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
  # content source, so the EIDR is fixed here (ids.json's content.eidr), not
  # sent by the player. The ad server puts it in the VAST's
  # creative_signaling, which MediaTailor copies into the stitched playlist
  # (CONTRACTS.md, contracts 2 and 3).
  content_eidr        = jsondecode(file("${path.module}/../ids.json")).content.eidr
  mediatailor_ads_url = "${local.vast_url}?ad=[player_params.ad]&eidr=${local.content_eidr}"
  mediatailor_outputs = one(aws_cloudformation_stack.mediatailor[*].outputs)

  # aws.adSignalingEnabled: ad ID signaling is off unless the session asks for
  # it, and it cannot be set on the playback configuration. Without it the
  # stitched playlist has no SVTA2053 EXT-X-DATERANGE, so no HAND IDs.
  ssai_base = var.enable_mediatailor ? "${local.mediatailor_outputs["HlsManifestEndpointPrefix"]}index.m3u8?aws.adSignalingEnabled=true" : null

  # One playback URL per ad of the demo: a name under out/ad/. Empty without
  # MediaTailor.
  ssai_urls = { for ad in(var.enable_mediatailor ? ["legit", "tampered"] : []) : ad => "${local.ssai_base}&ads.ad=${ad}" }
}

resource "aws_cloudformation_stack" "mediatailor" {
  count = var.enable_mediatailor ? 1 : 0
  name  = "${var.name}-mediatailor"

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
