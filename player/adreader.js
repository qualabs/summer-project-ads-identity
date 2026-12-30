// adreader.js — the ads of the playlists the player loads, and when each one
// is given to the page.
//
// The HAND IDs are read when a playlist arrives, which is ahead of the ad:
// hls.js loads an SGAI ad as far ahead of the break as it buffers (30 s by
// default), and an SSAI playlist has every ad from the start. Showing the IDs
// then would put them on screen during the programme, so each ad is held and
// passed to onAd(ad) when it starts playing. The checks don't wait: onRead(ad)
// gets the same object as soon as the ad is read. An ad played again (a seek
// back into it) is passed to onAd again, the same object: read once, shown
// each time it plays.
//
// The IDs also travel inside the ad's segments (id3.js). readSegments gives
// them to the ad they belong to, as ad.segments, and passes that ad to
// onSegments(ad): once per ad, from its first segment that has them. The
// playlist's IDs (ad.hand) stay as they were: the page compares the two.
//
// No hls.js and no DOM here: player.js hands over what hls.js loaded, as
// plain objects. A playlist is {url, dateRanges}; a scope says which ad it
// is: MAIN, the playlist the player loads (SSAI, or an ad's own playlist), or
// one interstitial asset (SGAI).
//
// Debug output: no module reads an ad's playlist, id, class and payload, nor
// its segments' adId, eidr and payload. They are there to be inspected in the
// browser's console, in window.__ads (page.js).

import { inBreak } from "./breaks.js";
import { segmentIds } from "./id3.js";
import { ATTRIBUTE, byScheme, decode, isSignal } from "./svta2053.js";

export const MAIN = "main";

// The ad of one SVTA2053 DATERANGE r. An unreadable payload is still an ad:
// it has error instead of the IDs.
function toAd(r, playlist, path, schemes) {
  const ad = { path, playlist: playlist.url, id: r.id, class: r.class };
  try {
    const payload = decode(r.attr[ATTRIBUTE]);
    return { ...ad, start: r.startDate, duration: r.duration,
             payload, ...byScheme(payload.identifiers, schemes) };
  } catch (e) {
    return { ...ad, error: e.message };
  }
}

// Each ad once. Not keyed on the playlist URL: LEVEL_LOADED fires for every
// rendition of a multi-variant stream (and live playlists reload), and each
// would be the same ad again.
function isNew(s, scope, r) {
  const key = `${scope}|${r.id}|${r.startDate?.getTime?.() ?? r.startDate}`;
  if (s.seen.has(key)) return false;
  s.seen.add(key);
  return true;
}

// The ad of `scope` starts playing: shown to the page, and remembered so it
// can be shown again
function report(s, scope, ad) {
  const shown = s.shown.get(scope) || [];
  if (!shown.includes(ad)) s.shown.set(scope, [...shown, ad]);
  if (scope === MAIN) s.current = ad;
  s.onAd(ad);
  s.event(`Ad playing: HAND IDs from ${ad.path}`, "ad");
}

function hold(s, scope, ad) {
  // The asset may already be playing (a seek into or past the break): read
  // and shown at once, so the checks started by onRead have no head start
  if (s.started.has(scope)) {
    s.event(`SVTA2053 read from ${ad.path}: the ad is already playing`);
    report(s, scope, ad);
    return;
  }
  s.waiting.set(scope, [...(s.waiting.get(scope) || []), ad]);
  s.event(`SVTA2053 read from ${ad.path}: shown when the ad starts`);
}

function read(s, playlist, path, scope) {
  for (const r of Object.values(playlist.dateRanges || {})) {
    if (!isSignal(r) || !isNew(s, scope, r)) continue;
    // Before the payload is read: unreadable or not, it is an ad
    if (scope === MAIN) s.onMainAd(r);
    const ad = toAd(r, playlist, path, s.schemes);
    s.ads.set(scope, [...(s.ads.get(scope) || []), ad]);
    // The checks start here, so their result is ready when the ad starts
    s.onRead(ad);
    hold(s, scope, ad);
  }
}

// Report every ad of the list. If the page's onAd throws on one, the others
// are still reported, and the first error is thrown once they are.
function reportAll(s, scope, ads) {
  const errors = [];
  for (const ad of ads) {
    try { report(s, scope, ad); } catch (e) { errors.push(e); }
  }
  if (errors.length) throw errors[0];
}

// Report the ads of a scope that are ready, keep the others waiting. An ad
// leaves the waiting list before it is reported: it starts once from there.
function release(s, scope, ready) {
  const ads = s.waiting.get(scope) || [];
  const later = ads.filter((ad) => !ready(ad));
  if (later.length) s.waiting.set(scope, later); else s.waiting.delete(scope);
  reportAll(s, scope, ads.filter(ready));
}

// An interstitial asset started: its ads waiting start now. With none
// waiting, the asset is playing again (hls.js plays the break again after a
// seek back), and so are the ads it showed.
function assetStarted(s, scope) {
  s.started.add(scope);
  if (s.waiting.has(scope)) release(s, scope, () => true);
  else reportAll(s, scope, s.shown.get(scope) || []);
}

// An ad of the main playlist starts when playback reaches its START-DATE.
// With no date to compare (no EXT-X-PROGRAM-DATE-TIME), as soon as it starts.
const reached = (now) => (ad) => !now || !(ad.start instanceof Date) || now >= ad.start;

// Whether playback at `now` is inside the main playlist's ad: from its
// START-DATE for its DURATION. Without both, playback can't be placed in it.
const inside = (now) => (ad) => ad.start instanceof Date && Number.isFinite(ad.duration)
  && inBreak({ start: ad.start.getTime(), end: ad.start.getTime() + ad.duration * 1000 }, now.getTime());

// Playback of the main playlist is at `now`. The ads that are reached start;
// one already shown starts again when playback comes back into it.
function playbackAt(s, now) {
  if (s.waiting.has(MAIN)) release(s, MAIN, reached(now));
  if (!(now instanceof Date)) return;
  const at = (s.shown.get(MAIN) || []).find(inside(now)) ?? null;
  if (at && at !== s.current) report(s, MAIN, at);
  s.current = at;
}

// The ad of `scope` a fragment belongs to: the one whose dates hold the
// fragment's EXT-X-PROGRAM-DATE-TIME. An interstitial asset is one ad
// (contract 3), so a fragment with no date there goes to its first ad; in
// the main playlist (SSAI) it is nobody's.
function adOf(s, scope, at) {
  const ads = s.ads.get(scope) || [];
  const dated = at instanceof Date ? ads.find(inside(at)) : undefined;
  return scope === MAIN ? dated : dated ?? ads[0];
}

function readSegments(s, samples, scope, at) {
  const ad = adOf(s, scope, at);
  if (!ad || ad.segments) return;
  const ids = segmentIds(samples, s.schemes);
  if (!ids) return;
  ad.segments = ids;
  s.event(ids.error ? `IDs in the segments unreadable (${ad.path}): ${ids.error}`
                    : `IDs read from the segments (${ad.path})`, ids.error ? "bad" : "ad");
  s.onSegments(ad);
}

// schemes: ids.json's svta2053.schemes. onRead(ad): an ad was read, before
// it plays. onAd(ad): that same ad started playing. onEvent(text, kind): what
// happened, for the page's list. onMainAd(r): the main playlist has an ad at
// DATERANGE r (the seek guard's business). onSegments(ad): ad.segments was
// just read from the ad's segments.
// Returns
//   read(playlist, path, scope)  a playlist arrived; path is the text shown
//                                to the viewer for where the IDs came from
//   assetStarted(scope)          hls.js started playing an interstitial asset
//   readSegments(samples, scope, at)
//                                hls.js parsed the metadata of a fragment
//                                (FRAG_PARSING_METADATA); at is the
//                                fragment's date (null when it has none)
//   playbackAt(date)             where the main playlist's playback is
//                                (hls.playingDate; null when it has none)
//   reset()                      a new stream
export function createAdReader({ schemes, onRead = () => {}, onAd, onEvent = () => {},
                                 onMainAd = () => {}, onSegments = () => {} }) {
  const s = { schemes, onRead, onAd, event: onEvent, onMainAd, onSegments,
              ads: new Map(),       // scope -> every ad read
              seen: new Set(),      // ads already read
              waiting: new Map(),   // scope -> ads read but not playing yet
              started: new Set(),   // asset scopes already playing
              shown: new Map(),     // scope -> ads given to onAd
              current: null };      // the main playlist's ad playback is in
  return {
    read: (playlist, path, scope) => read(s, playlist, path, scope),
    assetStarted: (scope) => assetStarted(s, scope),
    readSegments: (samples, scope, at) => readSegments(s, samples, scope, at),
    playbackAt: (now) => playbackAt(s, now),
    reset() { s.ads.clear(); s.seen.clear(); s.waiting.clear(); s.started.clear(); s.shown.clear(); s.current = null; },
  };
}
