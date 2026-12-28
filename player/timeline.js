// timeline.js — what the control bar shows, and where a seek on it goes.
//
// The viewer sees one of two bars: the programme's, or, while an ad plays,
// the ad's (its own clock, from 0 to its duration). The two ad paths get
// there from different videos:
//   SSAI: one video with the ad stitched in. The programme's clock is the
//         video's without the ads; the ad's is the time since its start.
//   SGAI: hls.js plays the ad as an interstitial in the same video element,
//         which is then the ad's alone: its time and duration are the bar.
//         The programme's video may keep what the ad replaces (the break's
//         filler, X-RESUME-OFFSET): it is never played, so the programme's
//         clock leaves it out as it leaves out a stitched ad.
// So the same moment gives the same bar on both paths.
//
// No DOM and no hls.js here. A video v is its numbers:
//   time, duration  the video element's currentTime and duration
//   breaks          SSAI: the ads in the video, [{start, end}] in its seconds
//                   (the seek guard's breaks)
//   interstitial    SGAI: an interstitial has the video
//   replaced        SGAI: what each interstitial replaces, [{start, end}] in
//                   the video's seconds; start = end when it replaces nothing
//
// Which seeks are allowed is not decided here: a seek goes to the video, and
// the seek guard (SSAI) or hls.js (SGAI) has the last word.

import { inBreak } from "./breaks.js";

const length = (b) => b.end - b.start;
const sorted = (breaks) => [...breaks].sort((a, b) => a.start - b.start);
const total = (breaks) => breaks.reduce((sum, b) => sum + length(b), 0);
const known = (seconds) => (Number.isFinite(seconds) ? seconds : 0);

const AD_BAR = (position, duration) => ({ mode: "ad", position, duration, marks: [] });

// The seconds of the video before time t that are not programme. Inside a
// range (SGAI, a seek into the filler before the ad starts) the programme
// waits at the range's start.
const outBefore = (out, t) =>
  out.reduce((sum, b) => sum + Math.max(0, Math.min(b.end, t) - b.start), 0);

// Where on the programme's bar each ad is, from 0 to 1
function marks(out, duration) {
  return sorted(out)
    .map((b) => b.start - outBefore(out, b.start))
    .filter((p) => p >= 0 && p <= duration && duration > 0)
    .map((p) => p / duration);
}

// The bar for the video v:
//   mode      "programme" or "ad"
//   position  seconds into the programme, or into the ad
//   duration  seconds of the programme without its ads, or of the ad
//   marks     where the ads are on the programme's bar, each from 0 to 1
export function timeline({ time, duration, breaks = [], interstitial = false, replaced = [] }) {
  if (interstitial) return AD_BAR(time, known(duration));
  const ad = breaks.find((b) => inBreak(b, time));
  if (ad) return AD_BAR(time - ad.start, length(ad));

  // What the video has that the programme does not
  const out = [...breaks, ...replaced];
  const programme = Math.max(0, known(duration) - total(out));
  return {
    mode: "programme",
    position: Math.max(0, time - outBefore(out, time)),
    duration: programme,
    marks: marks(out, programme),
  };
}

// A seek to the ad's very end would leave the ad: it stops this short of it
const AD_END_MARGIN = 0.25; // seconds

// The second of the programme `position`, as a second of the video: each ad
// (SSAI) or replaced stretch (SGAI) at or before that point is added back.
function inVideo(out, position) {
  return sorted(out).reduce((t, b) => (t >= b.start ? t + length(b) : t), position);
}

// The viewer asked for `position` on the bar that timeline(v) gives: the
// video's currentTime to seek to.
export function seekTarget({ time, breaks = [], interstitial = false, replaced = [] }, position) {
  if (interstitial) return position;
  const ad = breaks.find((b) => inBreak(b, time));
  if (ad) return Math.min(ad.start + position, ad.end - AD_END_MARGIN);
  return inVideo([...breaks, ...replaced], position);
}

// Seconds as the clock shows them: m:ss
export function clock(seconds) {
  const s = Math.floor(known(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// How much of the bar is filled, from 0 to 1
export const filled = ({ position, duration }) => (duration ? Math.min(1, position / duration) : 0);

// The bar in words, for a screen reader
export const spoken = ({ mode, position, duration }) =>
  `${mode === "ad" ? "Ad, " : ""}${clock(position)} of ${clock(duration)}`;
