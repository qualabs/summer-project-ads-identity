variable "region" {
  description = "AWS region. It must be one where MediaTailor is available."
  type        = string
  default     = "us-east-1"
}

variable "name" {
  description = "Prefix of every resource name."
  type        = string
  default     = "ads-identity-demo"

  validation {
    condition     = can(regex("^[a-z0-9-]{1,32}$", var.name))
    error_message = "Lowercase letters, digits and hyphens, at most 32 characters (it is part of the bucket name)."
  }
}

variable "enable_mediatailor" {
  description = "Create the MediaTailor playback configuration (the SSAI path). The SGAI path does not need it."
  type        = bool
  default     = true
}

variable "ad_candidates" {
  description = "The ads the ad server compares the programme's cast with when the one asked for does not match, in order of preference (adserver/README.md). Only these give way to another ad when they do not match. Not the tampered ad: it is served only when asked for, and then always."
  type        = list(string)
  default     = ["legit"]

  validation {
    condition     = alltrue([for n in var.ad_candidates : can(regex("^[A-Za-z0-9_-]{1,64}$", n))])
    error_message = "Ad names: letters, digits, _ and -, at most 64 characters (the folder of the bridge output)."
  }
}
