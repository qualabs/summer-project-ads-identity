// node --test player/test/
//
// The hls.js wiring of player/player.js for the IDs inside the segments:
// FRAG_PARSING_METADATA, from the main player (SSAI) and from each
// interstitial asset's player (SGAI), reaches the ad reader and comes back
// as onSegments(ad). hls.js is a stand-in that keeps the handlers and fires
// the events by name; the video is one with the events the player listens
// to. The IDs are placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";

class FakeHls {
  static Events = new Proxy({}, { get: (_, name) => name });
  static created = [];
  handlers = {};
  constructor() { FakeHls.created.push(this); }
  on(name, fn) { (this.handlers[name] ??= []).push(fn); }
  once(name, fn) { this.on(name, fn); }
  emit(name, data) { for (const fn of this.handlers[name] ?? []) fn(name, data); }
  attachMedia() {}
  loadSource() {}
  destroy() {}
}
globalThis.Hls = FakeHls;
const { createPlayer } = await import("../player.js");

class FakeVideo extends EventTarget {
  currentTime = 0;
  seeking = false;
  textTracks = new EventTarget();
}

const SCHEMES = { ad_id: "urn:example:ad-id", type01: "urn:example:type01", type02: "urn:example:type02" };
const ATTRIBUTE = "X-AD-CREATIVE-SIGNALING";
const AT = (s) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));
const payload = (type02) => btoa(JSON.stringify({ version: 1, identifiers: [
  { scheme: SCHEMES.ad_id, value: "TEST0000000H" },
  { scheme: SCHEMES.type01, value: "10.23/AAAA-AAAA-AAAA-AAAA-0001" },
  { scheme: SCHEMES.type02, value: type02 },
] }));
const PLAYLIST_IDS = payload("10.23/AAAA-AAAA-AAAA-AAAA-0002");
const SEGMENT_IDS = payload("10.23/AAAA-AAAA-AAAA-AAAA-FFFF");
const details = { url: "https://example.test/ad.m3u8", dateRanges: { "ad-1": {
  id: "ad-1", class: "urn:svta:advertising-wg:ad-creative-signaling", startDate: AT(8), duration: 12,
  attr: { [ATTRIBUTE]: PLAYLIST_IDS } } } };

const syncsafe = (n) => [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f];
const bytes = (s) => [...new TextEncoder().encode(s)];
function id3Sample(value) {
  const body = [3, ...bytes(ATTRIBUTE), 0, ...bytes(value)];
  const frame = [...bytes("TXXX"), ...syncsafe(body.length), 0, 0, ...body];
  return { pts: 0, data: new Uint8Array([...bytes("ID3"), 4, 0, 0, ...syncsafe(frame.length), ...frame]) };
}

function loaded() {
  const segments = [];
  const player = createPlayer(new FakeVideo(), { schemes: SCHEMES, onRead: () => {}, onAd: () => {},
                                                onSegments: (ad) => segments.push(ad) });
  player.load("https://example.test/index.m3u8");
  return { hls: FakeHls.created.at(-1), segments };
}

test("SSAI: the main player's ID3 go to the ad whose dates hold the fragment", () => {
  const { hls, segments } = loaded();
  hls.emit("LEVEL_LOADED", { details });
  hls.emit("FRAG_PARSING_METADATA", { samples: [id3Sample(SEGMENT_IDS)], frag: { programDateTime: AT(10).getTime() } });
  assert.equal(segments.length, 1);
  assert.equal(segments[0].segments.hand.type02, "10.23/AAAA-AAAA-AAAA-AAAA-FFFF");
  assert.equal(segments[0].hand.type02, "10.23/AAAA-AAAA-AAAA-AAAA-0002");
});

test("SSAI: a fragment with no date is nobody's, and an empty one is ignored", () => {
  const { hls, segments } = loaded();
  hls.emit("LEVEL_LOADED", { details });
  hls.emit("FRAG_PARSING_METADATA", { samples: [], frag: { programDateTime: AT(10).getTime() } });
  hls.emit("FRAG_PARSING_METADATA", { samples: [id3Sample(SEGMENT_IDS)], frag: {} });
  assert.deepEqual(segments, []);
});

test("SGAI: an interstitial asset's player hands its ID3 to that asset's ad", () => {
  const { hls, segments } = loaded();
  const asset = new FakeHls();
  hls.emit("INTERSTITIAL_ASSET_PLAYER_CREATED",
           { event: { identifier: "b1" }, asset: { identifier: "a1", uri: "ad.m3u8" }, player: { hls: asset } });
  asset.emit("LEVEL_LOADED", { details });
  asset.emit("FRAG_PARSING_METADATA", { samples: [id3Sample(SEGMENT_IDS)], frag: {} });
  assert.equal(segments.length, 1);
  assert.equal(segments[0].path, "interstitial asset (SGAI)");
  assert.equal(segments[0].segments.hand.type02, "10.23/AAAA-AAAA-AAAA-AAAA-FFFF");
});
