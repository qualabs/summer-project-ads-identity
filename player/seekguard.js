// seekguard.js — what the player does with a seek on the SSAI path.
//
// In SSAI the ad is stitched into the playlist the player loads, so the video
// element sees one continuous video and would let the viewer seek over the
// ad. The stream can't prevent that; the player does. In SGAI hls.js does it
// (X-RESTRICT="JUMP" on the interstitial), and this is not used.
//
// decideSeek and markPlayed are the decisions: pure functions of the breaks
// and two times. guardSeeks applies them to a video element.
//
// A break is {start, end, played}: seconds of the video, start included, end
// not; played once playback has run through its end.

// from: where playback was before the seek. to: where the viewer asked to go.
// Returns one of
//   {action: "allow"}
//   {action: "block", to}             a seek out of the ad that is playing:
//                                     seek back to `to`, where playback was
//   {action: "redirect", to, resume}  play the ad from `to` (its start) first;
//                                     resume is the position asked for when it
//                                     is past the ad, null when it was inside
export function decideSeek(breaks, from, to) {
  const unplayed = breaks.filter((b) => !b.played).sort((a, b) => a.start - b.start);
  const inside = (b, t) => t >= b.start && t < b.end;

  // In the ad: the seek stays in it, as in SGAI, where the seek bar is the
  // ad's while it plays.
  const current = unplayed.find((b) => inside(b, from));
  if (current) return inside(current, to) ? { action: "allow" } : { action: "block", to: from };

  // The first unplayed ad the seek would skip, or land in the middle of
  for (const b of unplayed) {
    if (from < b.start && to >= b.end) return { action: "redirect", to: b.start, resume: to };
    if (to > b.start && to < b.end) return { action: "redirect", to: b.start, resume: null };
  }
  return { action: "allow" };
}

// Playback (not a seek) moved from `from` to `to`: the breaks whose end it
// ran through, played before or not.
export const ranThrough = (breaks, from, to) =>
  breaks.filter((b) => from >= b.start && from < b.end && to >= b.end);

// Playback (not a seek) moved from `from` to `to`. Marks as played the breaks
// whose end it ran through, and returns them.
export function markPlayed(breaks, from, to) {
  const done = ranThrough(breaks, from, to).filter((b) => !b.played);
  for (const b of done) b.played = true;
  return done;
}

// A seek from `from` to `to` that leaves a break: only a played one can be
// left that way, the guard sends a seek out of an unplayed ad back.
const leaves = (breaks, from, to) =>
  breaks.some((b) => from >= b.start && from < b.end && !(to >= b.start && to < b.end));

// A seek this short is not the viewer's: hls.js nudges currentTime over small
// gaps (a stitched ad starts and ends at a discontinuity). Sending those back
// would stall playback at the gap.
const NUDGE = 0.5; // seconds

// The guard of one video, g:
//   breaks        the main playlist's ads
//   last          where playback is, not counting a seek in progress
//   own           the target of a seek the guard made itself, or null
//   resume        where the viewer asked to go once the ad has played, or null
//   interstitial  an SGAI ad has the video: its clock, hls.js's rules
const START = { last: 0, own: null, resume: null, interstitial: false };

const idle = (g) => g.interstitial || !g.breaks.length;

// hls.js places the DATERANGE r on the video's timeline (startTime) from the
// playlist's EXT-X-PROGRAM-DATE-TIME. Without it there is nothing to guard.
function addBreak(g, r) {
  const start = r.startTime;
  const end = start + r.duration;
  if (!Number.isFinite(end) || end <= start) {
    g.event(`Ad ${r.id}: no position in the video, a seek can skip it`, "bad");
    return;
  }
  g.breaks.push({ start, end, played: false });
  g.event(`Ad ${r.id} at ${start.toFixed(1)}–${end.toFixed(1)} s: seeks can't skip it`);
}

function seekTo(g, t) {
  g.own = t;
  g.last = t;
  g.video.currentTime = t;
}

// The seek the guard made itself arrives as a "seeking" event too
function isOwn(g, to) {
  if (g.own === null || Math.abs(to - g.own) >= 0.01) return false;
  g.own = null;
  return true;
}

function refusal(d) {
  if (d.action === "block") return "Seek out of the ad blocked: the ad is playing";
  const after = d.resume === null ? "" : `, then on to ${d.resume.toFixed(1)} s`;
  return `Seek over the ad: the ad plays first${after}`;
}

function onSeeking(g) {
  if (idle(g)) return;
  const to = g.video.currentTime;
  if (isOwn(g, to) || Math.abs(to - g.last) < NUDGE) return;
  const d = decideSeek(g.breaks, g.last, to);
  if (d.action === "allow") {
    // An ad played again ends when the viewer seeks out of it
    if (leaves(g.breaks, g.last, to)) g.onAdEnd();
    g.last = to;
    return;
  }
  // A block keeps resume: a seek within the ad, or one sent back, doesn't
  // cancel where to go after it
  if (d.action === "redirect") g.resume = d.resume;
  g.event(refusal(d), "ad");
  seekTo(g, d.to);
}

// Playback moved to t: the ads it ran through ended (played again or for the
// first time), the new ones are played, and a seek that was waiting for one
// of them goes on.
function advance(g, t) {
  if (idle(g)) return;
  const ended = ranThrough(g.breaks, g.last, t);
  const done = markPlayed(g.breaks, g.last, t);
  g.last = t;
  if (!ended.length) return;
  if (done.length) g.event("Ad played: seeking works again", "ad");
  ended.forEach(() => g.onAdEnd());
  if (g.resume === null) return;
  const to = g.resume;
  g.resume = null;
  // Not through seekTo: another unplayed ad may be on the way, and the
  // guard has to see this seek too.
  g.video.currentTime = to;
}

// Guard the seeks of a video element. onEvent(text, kind) gets each decision.
// onAdEnd() is called when playback runs through the end of a guarded ad,
// and when the viewer seeks out of one played again.
// Returns
//   breaks                the guarded ads, {start, end, played}
//   addBreak(dateRange)   guard the ad of a DATERANGE of the main playlist
//   setInterstitial(on)   an SGAI interstitial started or ended
//   reset()               a new stream: no ads, playback at 0
export function guardSeeks(video, onEvent = () => {}, onAdEnd = () => {}) {
  const g = { video, event: onEvent, onAdEnd, breaks: [], ...START };
  video.addEventListener("seeking", () => onSeeking(g));
  video.addEventListener("timeupdate", () => { if (!video.seeking) advance(g, video.currentTime); });
  video.addEventListener("ended", () => advance(g, Infinity));
  return {
    breaks: g.breaks,
    addBreak: (r) => addBreak(g, r),
    setInterstitial: (on) => { g.interstitial = on; },
    reset() { g.breaks.length = 0; Object.assign(g, START); },
  };
}
