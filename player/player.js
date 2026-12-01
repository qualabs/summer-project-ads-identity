// player.js — one player for both ad paths (CONTRACTS.md contract 3).
//
// The HAND IDs are always in an SVTA2053 EXT-X-DATERANGE; where that
// DATERANGE sits depends on the path:
//   SSAI: in the playlist the player loads (the ad is stitched into it).
//   SGAI: in the ad's own playlist, which hls.js loads in a separate player
//         it creates for each interstitial asset. The main player never sees
//         that playlist, so we hook the asset player.
// Every ad found is passed to onAd(ad) when it starts playing, not when its
// playlist arrives: hls.js loads the ad ahead of the break (as far ahead as
// it buffers, 30 s by default), and showing the IDs then would put them on
// screen during the programme. The permission check (HAND registry) and the
// signature check (remote C2PA manifest) plug into onAd.

//
// SSAI only: the ad is part of the video the player loads, so nothing in the
// stream stops a seek over it. The player does (seekguard.js): the ad's
// DATERANGE says where it is. In SGAI hls.js enforces X-RESTRICT="JUMP".

import { decideSeek, markPlayed } from "./seekguard.js";
import { ATTRIBUTE, byScheme, decode, isSignal } from "./svta2053.js";

// A seek this short is not the viewer's: hls.js nudges currentTime over small
// gaps (a stitched ad starts and ends at a discontinuity). Sending those back
// would stall playback at the gap.
const NUDGE = 0.5; // seconds

export function createPlayer(video, { schemes, onAd, onEvent }) {
  const seen = new Set();
  const event = (text, kind) => onEvent?.(text, kind);

  // Ads read but not playing yet. SGAI: per interstitial asset, until hls.js
  // starts that asset. Main playlist: until playback reaches START-DATE.
  const waiting = new Map(); // scope -> [ad]
  const started = new Set(); // asset scopes already playing
  const report = (ad) => { onAd(ad); event(`Ad playing: HAND IDs from ${ad.path}`, "ad"); };
  const assetScope = (d) => `asset|${d.event?.identifier ?? ""}|${d.asset?.identifier ?? ""}`;

  // Read every SVTA2053 DATERANGE of a loaded playlist. scope says which ad
  // this is: the main playlist, or one interstitial asset (SGAI).
  function readPlaylist(details, path, scope) {
    for (const r of Object.values(details.dateRanges || {})) {
      if (!isSignal(r)) continue;
      // Report each ad once. Not keyed on the playlist URL: LEVEL_LOADED fires
      // for every rendition of a multi-variant stream (and live playlists
      // reload), and each would be the same ad again.
      const key = `${scope}|${r.id}|${r.startDate?.getTime?.() ?? r.startDate}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // Guarded even if the payload below turns out unreadable: it is an ad
      if (scope === "main") addBreak(r);
      let ad;
      try {
        const payload = decode(r.attr[ATTRIBUTE]);
        ad = { path, playlist: details.url, id: r.id, class: r.class,
               start: r.startDate, duration: r.duration,
               payload, ...byScheme(payload.identifiers, schemes) };
      } catch (e) {
        ad = { path, playlist: details.url, id: r.id, class: r.class, error: e.message };
      }
      // The asset may already be playing (a seek straight into the break)
      if (started.has(scope)) { report(ad); continue; }
      if (!waiting.has(scope)) waiting.set(scope, []);
      waiting.get(scope).push(ad);
      event(`SVTA2053 read from ${path}: shown when the ad starts`);
    }
  }

  // --- SSAI seek guard ---
  const breaks = [];       // the main playlist's ads: {start, end, played}
  let last = 0;            // where playback is, not counting a seek in progress
  let own = null;          // the target of a seek the guard made itself
  let resume = null;       // where the viewer asked to go, once the ad has played
  let interstitial = false; // an SGAI ad has the video: its clock, hls.js's rules

  // hls.js places the DATERANGE on the video's timeline (startTime) from the
  // playlist's EXT-X-PROGRAM-DATE-TIME. Without it there is nothing to guard.
  function addBreak(r) {
    const start = r.startTime;
    const end = start + r.duration;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      event(`Ad ${r.id}: no position in the video, a seek can skip it`, "bad");
      return;
    }
    breaks.push({ start, end, played: false });
    event(`Ad ${r.id} at ${start.toFixed(1)}–${end.toFixed(1)} s: seeks can't skip it`);
  }

  function seekTo(t) {
    own = t;
    last = t;
    video.currentTime = t;
  }

  video.addEventListener("seeking", () => {
    if (interstitial || !breaks.length) return;
    const to = video.currentTime;
    if (own !== null && Math.abs(to - own) < 0.01) { own = null; return; }
    if (Math.abs(to - last) < NUDGE) return;
    const d = decideSeek(breaks, last, to);
    // resume is kept: a seek within the ad doesn't cancel where to go after it
    if (d.action === "allow") { last = to; return; }
    if (d.action === "block") {
      event("Seek out of the ad blocked: the ad is playing", "ad");
    } else {
      resume = d.resume;
      event("Seek over the ad: the ad plays first" +
            (resume === null ? "" : `, then on to ${resume.toFixed(1)} s`), "ad");
    }
    seekTo(d.to);
  });

  // Playback moved to t: the ads it ran through are played, and a seek that
  // was waiting for one of them goes on.
  function advance(t) {
    if (interstitial || !breaks.length) return;
    const done = markPlayed(breaks, last, t);
    last = t;
    if (!done.length) return;
    event("Ad played: seeking works again", "ad");
    if (resume === null) return;
    const to = resume;
    resume = null;
    // Not through seekTo: another unplayed ad may be on the way, and the
    // guard has to see this seek too.
    video.currentTime = to;
  }
  video.addEventListener("timeupdate", () => { if (!video.seeking) advance(video.currentTime); });
  video.addEventListener("ended", () => advance(Infinity));

  function release(scope, ready = () => true) {
    const ads = waiting.get(scope) || [];
    const later = ads.filter((ad) => !ready(ad));
    ads.filter(ready).forEach(report);
    if (later.length) waiting.set(scope, later); else waiting.delete(scope);
  }

  // interstitialAppendInPlace off: each SGAI ad plays in its own MediaSource.
  // Our break resumes exactly where the ad ends, so hls.js would otherwise
  // append the ad into the programme's buffer, and in that mode it ignores
  // X-RESTRICT="JUMP": a seek past the break would skip the ad and its HAND
  // IDs (sgai/README.md). The cost: during the ad the seek bar is the ad's.
  const hls = new Hls({ enableDateRangeMetadataCues: true, interstitialAppendInPlace: false });

  // SSAI (or an ad playlist loaded directly): the DATERANGE is in this playlist
  hls.on(Hls.Events.LEVEL_LOADED, (_, { details }) =>
    readPlaylist(details, "main playlist", "main"));

  // SGAI: interstitials
  hls.on(Hls.Events.ASSET_LIST_LOADED, (_, d) => {
    event(`Asset list loaded (${d.assetListResponse?.ASSETS?.length ?? 0} asset(s)). ` +
          "No HAND IDs expected here.");
  });
  hls.on(Hls.Events.INTERSTITIAL_ASSET_PLAYER_CREATED, (_, d) => {
    const assetHls = d.player?.hls;
    // One scope per break and asset: two breaks may play ads whose DATERANGEs
    // share ID and START-DATE (each is relative to its own playlist). The same
    // break played again (a player created again after a seek) is the same ad.
    const scope = assetScope(d);
    event(`Interstitial asset player created for ${d.asset?.uri ?? "?"}`, "ad");
    assetHls?.on(Hls.Events.LEVEL_LOADED, (_, { details }) =>
      readPlaylist(details, "interstitial asset (SGAI)", scope));
  });
  hls.on(Hls.Events.INTERSTITIAL_STARTED, () => { interstitial = true; event("Interstitial started", "ad"); });
  // The ad of one asset is on screen: its IDs can be shown now
  hls.on(Hls.Events.INTERSTITIAL_ASSET_STARTED, (_, d) => {
    const scope = assetScope(d);
    started.add(scope);
    release(scope);
  });
  hls.on(Hls.Events.INTERSTITIAL_ENDED, () => { interstitial = false; event("Interstitial ended, back to content"); });
  hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) event(`Fatal error: ${d.details}`, "bad"); });

  // When an ad's DATERANGE is reached during playback
  const hooked = new WeakSet();
  const hook = (track) => {
    if (track.kind !== "metadata" || hooked.has(track)) return;
    hooked.add(track);
    track.mode = "hidden";
    track.addEventListener("cuechange", () => {
      for (const c of track.activeCues || []) {
        if (c.__seen || c.value?.key !== ATTRIBUTE) continue;
        c.__seen = true;
        event("Ad DATERANGE reached in playback", "ad");
      }
    });
  };
  Array.from(video.textTracks).forEach(hook);
  video.textTracks.addEventListener("addtrack", (e) => hook(e.track));

  // Main playlist (SSAI, or an ad playlist loaded on its own): an ad is shown
  // once playback reaches its START-DATE. Without a date to compare (no
  // EXT-X-PROGRAM-DATE-TIME), as soon as playback starts.
  video.addEventListener("timeupdate", () => {
    if (!waiting.has("main")) return;
    const now = hls.playingDate;
    release("main", (ad) => !now || !(ad.start instanceof Date) || now >= ad.start);
  });

  return {
    load(src) {
      seen.clear();
      waiting.clear();
      started.clear();
      breaks.length = 0;
      last = 0; own = null; resume = null; interstitial = false;
      // Attach first: hls.js only turns DATERANGEs into cues if the media is
      // attached when the playlist arrives.
      hls.once(Hls.Events.MEDIA_ATTACHED, () => hls.loadSource(src));
      hls.attachMedia(video);
    },
    hls,
    breaks,
  };
}
