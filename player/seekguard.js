// seekguard.js — what the player does with a seek on the SSAI path.
//
// In SSAI the ad is stitched into the playlist the player loads, so the video
// element sees one continuous video and would let the viewer seek over the
// ad. The stream can't prevent that; the player does. In SGAI hls.js does it
// (X-RESTRICT="JUMP" on the interstitial), and this is not used.
//
// Pure functions, no DOM: player.js feeds them the video's times.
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

// Playback (not a seek) moved from `from` to `to`. Marks as played the breaks
// whose end it ran through, and returns them.
export function markPlayed(breaks, from, to) {
  const done = breaks.filter((b) => !b.played && from >= b.start && from < b.end && to >= b.end);
  for (const b of done) b.played = true;
  return done;
}
