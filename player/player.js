// player.js — one player for both ad paths (CONTRACTS.md contract 3).
//
// The HAND IDs are always in an SVTA2053 EXT-X-DATERANGE; where that
// DATERANGE sits depends on the path:
//   SSAI: in the playlist the player loads (the ad is stitched into it).
//   SGAI: in the ad's own playlist, which hls.js loads in a separate player
//         it creates for each interstitial asset. The main player never sees
//         that playlist, so we hook the asset player.
// This file is the hls.js wiring: it hands each playlist hls.js loads to
// adreader.js, which reads the IDs and passes every ad to onAd(ad) when it
// starts playing, not when its playlist arrives. onRead(ad) gets the same
// object as soon as the ad is read: the checks (HAND registry, remote C2PA
// manifest) start there, so their result is ready when the ad starts.
// onAdEnd() says the ad is over and the programme is back: when the
// interstitial ends (SGAI), or when playback runs through the end of the
// ad's DATERANGE (SSAI, from the seek guard, which knows where the ad is).
//
// The IDs also travel inside the ad's segments (ad-packaging/id3ts.py): hls.js
// hands each fragment's ID3 frames over on FRAG_PARSING_METADATA, from the
// main player (SSAI) and from each interstitial asset's (SGAI), and
// adreader.js gives them to their ad. onSegments(ad) says ad.segments was
// read. On SSAI they are there only if MediaTailor keeps them
// (ad-packaging/README.md).
//
// SSAI only: the ad is part of the video the player loads, so nothing in the
// stream stops a seek over it. The player does (seekguard.js): the ad's
// DATERANGE says where it is. In SGAI hls.js enforces X-RESTRICT="JUMP".

import { createAdReader, MAIN } from "./adreader.js";
import { guardSeeks } from "./seekguard.js";
import { ATTRIBUTE } from "./svta2053.js";

// One scope per break and asset: two breaks may play ads whose DATERANGEs
// share ID and START-DATE (each is relative to its own playlist). The same
// break played again (a player created again after a seek) is the same ad.
const assetScope = (d) => `asset|${d.event?.identifier ?? ""}|${d.asset?.identifier ?? ""}`;

// SGAI: the IDs are in the playlist of each interstitial asset's own player
function readInterstitials(hls, reader, guard, event, onAdEnd) {
  hls.on(Hls.Events.ASSET_LIST_LOADED, (_, d) => {
    event(`Asset list loaded (${d.assetListResponse?.ASSETS?.length ?? 0} asset(s)). ` +
          "No HAND IDs expected here.");
  });
  hls.on(Hls.Events.INTERSTITIAL_ASSET_PLAYER_CREATED, (_, d) => {
    const scope = assetScope(d);
    event(`Interstitial asset player created for ${d.asset?.uri ?? "?"}`, "ad");
    d.player?.hls?.on(Hls.Events.LEVEL_LOADED, (_, { details }) =>
      reader.read(details, "interstitial asset (SGAI)", scope));
    d.player?.hls?.on(Hls.Events.FRAG_PARSING_METADATA, (_, m) => readMetadata(reader, m, scope));
  });
  hls.on(Hls.Events.INTERSTITIAL_STARTED, () => { guard.setInterstitial(true); event("Interstitial started", "ad"); });
  // The ad of one asset is on screen: its IDs can be shown now
  hls.on(Hls.Events.INTERSTITIAL_ASSET_STARTED, (_, d) => reader.assetStarted(assetScope(d)));
  hls.on(Hls.Events.INTERSTITIAL_ENDED, () => {
    guard.setInterstitial(false);
    event("Interstitial ended, back to content");
    onAdEnd();
  });
}

// The ID3 frames of one fragment, with the fragment's date if it has one
const fragmentDate = (frag) => (Number.isFinite(frag?.programDateTime) ? new Date(frag.programDateTime) : null);
function readMetadata(reader, { samples, frag }, scope) {
  if (samples?.length) reader.readSegments(samples, scope, fragmentDate(frag));
}

// The cues of an ad's DATERANGE that playback has just reached
const reachedCues = (track) =>
  Array.from(track.activeCues || []).filter((c) => !c.__seen && c.value?.key === ATTRIBUTE);

// Say when playback reaches an ad's DATERANGE (hls.js makes it a metadata cue)
function watchCues(video, event) {
  const hooked = new WeakSet();
  const hook = (track) => {
    if (track.kind !== "metadata" || hooked.has(track)) return;
    hooked.add(track);
    track.mode = "hidden";
    track.addEventListener("cuechange", () => {
      for (const c of reachedCues(track)) {
        c.__seen = true;
        event("Ad DATERANGE reached in playback", "ad");
      }
    });
  };
  Array.from(video.textTracks).forEach(hook);
  video.textTracks.addEventListener("addtrack", (e) => hook(e.track));
}

// hls.js gives no resume offset (NaN) when the playlist has none: then the
// interstitial replaces nothing
const replacedBy = (e) => ({ start: e.startTime, end: e.startTime + (Number.isFinite(e.resumeOffset) ? Math.max(0, e.resumeOffset) : 0) });

export function createPlayer(video, { schemes, onRead, onAd, onSegments = () => {}, onAdEnd = () => {},
                                      onEvent = () => {}, onFatal = () => {} }) {
  // SSAI: the ads of the main playlist can't be seeked over
  const guard = guardSeeks(video, onEvent, onAdEnd);
  const reader = createAdReader({ schemes, onRead, onAd, onEvent, onSegments, onMainAd: guard.addBreak });

  // The page changes stream without reloading, so one player loads one
  // stream after another. Each stream gets an hls.js of its own: one that is
  // playing an interstitial does not take the video back for a new source.
  let hls = null;
  // SGAI, for the page's control bar (timeline.js): while an interstitial
  // plays the video element is the ad's, and the breaks are on the
  // programme's timeline.
  let interstitial = false;

  function newHls() {
    // interstitialAppendInPlace off: each SGAI ad plays in its own MediaSource.
    // Our break resumes exactly where the ad ends, so hls.js would otherwise
    // append the ad into the programme's buffer, and in that mode it ignores
    // X-RESTRICT="JUMP": a seek past the break would skip the ad and its HAND
    // IDs (sgai/README.md). The cost: during the ad the seek bar is the ad's.
    const h = new Hls({ enableDateRangeMetadataCues: true, interstitialAppendInPlace: false });

    // SSAI (or an ad playlist loaded directly): the DATERANGE is in this playlist
    h.on(Hls.Events.LEVEL_LOADED, (_, { details }) => reader.read(details, "main playlist", MAIN));
    h.on(Hls.Events.FRAG_PARSING_METADATA, (_, m) => readMetadata(reader, m, MAIN));
    readInterstitials(h, reader, guard, onEvent, onAdEnd);
    h.on(Hls.Events.ERROR, (_, d) => {
      if (!d.fatal) return;
      onEvent(`Fatal error: ${d.details}`, "bad");
      onFatal();
    });
    h.on(Hls.Events.INTERSTITIAL_STARTED, () => { interstitial = true; });
    h.on(Hls.Events.INTERSTITIAL_ENDED, () => { interstitial = false; });
    return h;
  }

  watchCues(video, onEvent);
  video.addEventListener("timeupdate", () => { if (hls) reader.playbackAt(hls.playingDate); });

  // Nothing of the stream that was loaded is kept
  function unload() {
    hls?.destroy();
    hls = null;
    interstitial = false;
    reader.reset();
    guard.reset();
  }

  return {
    load(src) {
      unload();
      hls = newHls();
      // Attach first: hls.js only turns DATERANGEs into cues if the media is
      // attached when the playlist arrives.
      hls.once(Hls.Events.MEDIA_ATTACHED, () => hls.loadSource(src));
      hls.attachMedia(video);
    },
    // A scenario with no stream: the video is left empty
    unload,
    // The hls.js of the stream loaded now, null with none
    get hls() { return hls; },
    breaks: guard.breaks,
    // An SGAI interstitial has the video
    interstitial: () => interstitial,
    // What each SGAI interstitial replaces of the programme's video, in its
    // seconds: from the break's start to where playback resumes
    // (X-RESUME-OFFSET). Never played, so the control bar leaves it out.
    replaced: () => (hls?.interstitialsManager?.events ?? []).map(replacedBy),
  };
}
