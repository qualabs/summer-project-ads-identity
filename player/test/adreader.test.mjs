// node --test player/test/
//
// Reading the ads of a playlist (player/adreader.js): which ads the page is
// given, and when. A playlist here is what hls.js hands over on LEVEL_LOADED,
// as plain objects: {url, dateRanges: {id: {id, class, startDate, attr, …}}}.
// The IDs are placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAdReader, MAIN } from "../adreader.js";

const SCHEMES = { ad_id: "urn:example:ad-id", type01: "urn:example:type01", type02: "urn:example:type02" };
const CLASS = "urn:svta:advertising-wg:ad-creative-signaling";
const ATTRIBUTE = "X-AD-CREATIVE-SIGNALING";
const AT = (s) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));

const payload = (identifiers) => btoa(JSON.stringify({ version: 1, identifiers }));
const IDS = payload([
  { scheme: SCHEMES.ad_id, value: "TEST0000000H" },
  { scheme: SCHEMES.type01, value: "10.23/AAAA-AAAA-AAAA-AAAA-0001" },
  { scheme: SCHEMES.type02, value: "10.23/AAAA-AAAA-AAAA-AAAA-0002" },
]);

const dateRange = (over = {}) => ({
  id: "ad-1", class: CLASS, startDate: AT(8), duration: 12, attr: { [ATTRIBUTE]: IDS }, ...over,
});
const playlist = (...ranges) => ({
  url: "https://example.test/ad.m3u8",
  dateRanges: Object.fromEntries(ranges.map((r) => [r.id, r])),
});

function reader() {
  const ads = [];
  const read = [];
  const events = [];
  const mainAds = [];
  const r = createAdReader({
    schemes: SCHEMES,
    onRead: (ad) => read.push(ad),
    onAd: (ad) => ads.push(ad),
    onEvent: (text, kind) => events.push([text, kind]),
    onMainAd: (range) => mainAds.push(range.id),
  });
  return { r, ads, read, events, mainAds };
}

test("an ad of the main playlist is held until playback reaches its START-DATE", () => {
  const { r, ads, events } = reader();
  r.read(playlist(dateRange()), "main playlist", MAIN);
  assert.deepEqual(ads, []);
  assert.deepEqual(events, [["SVTA2053 read from main playlist: shown when the ad starts", undefined]]);

  r.playbackAt(AT(7));
  assert.deepEqual(ads, []);
  r.playbackAt(AT(8));
  assert.equal(ads.length, 1);
  assert.deepEqual(events.at(-1), ["Ad playing: HAND IDs from main playlist", "ad"]);
  // and only once
  r.playbackAt(AT(9));
  assert.equal(ads.length, 1);
});

test("the ad given to the page has the IDs sorted by scheme", () => {
  const { r, ads } = reader();
  r.read(playlist(dateRange()), "main playlist", MAIN);
  r.playbackAt(AT(8));
  const [ad] = ads;
  assert.deepEqual(
    { path: ad.path, playlist: ad.playlist, id: ad.id, class: ad.class,
      start: ad.start, duration: ad.duration, adId: ad.adId, hand: ad.hand },
    { path: "main playlist", playlist: "https://example.test/ad.m3u8", id: "ad-1", class: CLASS,
      start: AT(8), duration: 12, adId: "TEST0000000H",
      hand: { type01: "10.23/AAAA-AAAA-AAAA-AAAA-0001", type02: "10.23/AAAA-AAAA-AAAA-AAAA-0002" } });
  assert.equal(ad.payload.identifiers.length, 3);
  assert.equal(ad.eidr, null);  // this payload has no EIDR
  assert.equal(ad.error, undefined);
});

test("with no date to compare, a main playlist's ad is shown as soon as playback starts", () => {
  // the playlist has no EXT-X-PROGRAM-DATE-TIME: hls.js has no playing date
  const first = reader();
  first.r.read(playlist(dateRange()), "main playlist", MAIN);
  first.r.playbackAt(null);
  assert.equal(first.ads.length, 1);
  // the DATERANGE's date is not a Date
  const second = reader();
  second.r.read(playlist(dateRange({ startDate: "2026-01-01T00:00:08Z" })), "main playlist", MAIN);
  second.r.playbackAt(AT(0));
  assert.equal(second.ads.length, 1);
});

test("of two ads in the main playlist, only the one reached is shown", () => {
  const { r, ads } = reader();
  r.read(playlist(dateRange(), dateRange({ id: "ad-2", startDate: AT(40) })), "main playlist", MAIN);
  r.playbackAt(AT(10));
  assert.deepEqual(ads.map((ad) => ad.id), ["ad-1"]);
  r.playbackAt(AT(40));
  assert.deepEqual(ads.map((ad) => ad.id), ["ad-1", "ad-2"]);
});

test("playback with nothing waiting shows nothing", () => {
  const { r, ads, events } = reader();
  r.playbackAt(AT(8));
  assert.deepEqual(ads, []);
  assert.deepEqual(events, []);
});

test("the same ad loaded again is reported once", () => {
  // LEVEL_LOADED fires for each rendition, each with its own playlist URL
  const { r, ads, events, mainAds } = reader();
  r.read(playlist(dateRange()), "main playlist", MAIN);
  r.read({ ...playlist(dateRange()), url: "https://example.test/ad-720.m3u8" }, "main playlist", MAIN);
  r.playbackAt(AT(8));
  assert.equal(ads.length, 1);
  assert.equal(events.length, 2);
  assert.deepEqual(mainAds, ["ad-1"]);
});

test("the same ID at another START-DATE is another ad", () => {
  const { r, ads } = reader();
  r.read(playlist(dateRange()), "main playlist", MAIN);
  r.read(playlist(dateRange({ startDate: AT(40) })), "main playlist", MAIN);
  r.playbackAt(AT(50));
  assert.equal(ads.length, 2);
});

test("only the main playlist's ads are announced to onMainAd", () => {
  const { r, mainAds } = reader();
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", "asset|break-1|a");
  assert.deepEqual(mainAds, []);
  r.read(playlist(dateRange()), "main playlist", MAIN);
  assert.deepEqual(mainAds, ["ad-1"]);
});

test("an interstitial asset's ad is held until that asset starts", () => {
  const { r, ads, events } = reader();
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", "asset|break-1|a");
  assert.deepEqual(ads, []);
  // playback of the main video doesn't release it, another asset neither
  r.playbackAt(AT(60));
  r.assetStarted("asset|break-2|a");
  assert.deepEqual(ads, []);

  r.assetStarted("asset|break-1|a");
  assert.equal(ads.length, 1);
  assert.equal(ads[0].path, "interstitial asset (SGAI)");
  assert.deepEqual(events.at(-1), ["Ad playing: HAND IDs from interstitial asset (SGAI)", "ad"]);
});

test("an asset already playing when its playlist arrives is shown at once", () => {
  // a seek straight into the break
  const { r, ads, events } = reader();
  r.assetStarted("asset|break-1|a");
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", "asset|break-1|a");
  assert.equal(ads.length, 1);
  assert.deepEqual(events, [
    ["SVTA2053 read from interstitial asset (SGAI): the ad is already playing", undefined],
    ["Ad playing: HAND IDs from interstitial asset (SGAI)", "ad"],
  ]);
});

test("onRead gets the ad as soon as it is read, and onAd the same object when it starts", () => {
  const { r, ads, read } = reader();
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", "asset|break-1|a");
  assert.equal(read.length, 1);
  assert.equal(read[0].hand.type02, "10.23/AAAA-AAAA-AAAA-AAAA-0002");
  assert.deepEqual(ads, []);
  r.assetStarted("asset|break-1|a");
  assert.equal(ads[0], read[0]);
});

test("onRead is called once per ad, unreadable ones included", () => {
  const { r, read } = reader();
  const bad = dateRange({ id: "ad-2", attr: { [ATTRIBUTE]: "not base64 json" } });
  r.read(playlist(dateRange(), bad), "main playlist", MAIN);
  r.read(playlist(dateRange(), bad), "main playlist", MAIN);  // another rendition
  assert.deepEqual(read.map((ad) => [ad.id, Boolean(ad.error)]), [["ad-1", false], ["ad-2", true]]);
});

test("onRead is optional", () => {
  const ads = [];
  const r = createAdReader({ schemes: SCHEMES, onAd: (ad) => ads.push(ad) });
  r.read(playlist(dateRange()), "main playlist", MAIN);
  r.playbackAt(AT(8));
  assert.equal(ads.length, 1);
});

test("two breaks with the same ad are two ads; the same break again is the same ad, shown again", () => {
  const { r, ads } = reader();
  for (const scope of ["asset|break-1|a", "asset|break-2|a", "asset|break-1|a"]) {
    r.read(playlist(dateRange()), "interstitial asset (SGAI)", scope);
    r.assetStarted(scope);
  }
  assert.equal(ads.length, 3);
  assert.notEqual(ads[1], ads[0]);
  assert.equal(ads[2], ads[0]);
});

test("an unreadable payload is still an ad: reported with its error and no IDs", () => {
  const twice = payload([
    { scheme: SCHEMES.type01, value: "10.23/AAAA-AAAA-AAAA-AAAA-0001" },
    { scheme: SCHEMES.type01, value: "10.23/AAAA-AAAA-AAAA-AAAA-0002" },
  ]);
  const { r, ads, mainAds } = reader();
  r.read(playlist(dateRange({ attr: { [ATTRIBUTE]: twice } })), "main playlist", MAIN);
  // guarded all the same
  assert.deepEqual(mainAds, ["ad-1"]);
  // no start to wait for: shown as soon as playback starts
  r.playbackAt(AT(0));
  assert.equal(ads.length, 1);
  assert.match(ads[0].error, /more than once/);
  assert.deepEqual(
    { path: ads[0].path, id: ads[0].id, class: ads[0].class, hand: ads[0].hand, adId: ads[0].adId },
    { path: "main playlist", id: "ad-1", class: CLASS, hand: undefined, adId: undefined });
});

test("a DATERANGE that is not the SVTA2053 signal is not an ad", () => {
  const { r, ads, events, mainAds } = reader();
  r.read(playlist(dateRange({ class: "com.example.other" }),
                  dateRange({ id: "no-payload", attr: {} })), "main playlist", MAIN);
  r.read({ url: "https://example.test/none.m3u8" }, "main playlist", MAIN);
  r.playbackAt(null);
  assert.deepEqual([ads, events, mainAds], [[], [], []]);
});

test("reset forgets what was read: the same ad is a new one", () => {
  const { r, ads } = reader();
  r.read(playlist(dateRange()), "main playlist", MAIN);
  r.assetStarted("asset|break-1|a");
  r.reset();
  r.playbackAt(AT(8));
  assert.deepEqual(ads, []);

  r.read(playlist(dateRange()), "main playlist", MAIN);
  r.playbackAt(AT(8));
  assert.equal(ads.length, 1);
  // and the asset is no longer playing
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", "asset|break-1|a");
  assert.equal(ads.length, 1);
});

test("an ad whose DATERANGE has no date is read all the same, once", () => {
  const { r, ads } = reader();
  r.read(playlist(dateRange({ startDate: undefined })), "main playlist", MAIN);
  r.read(playlist(dateRange({ startDate: undefined })), "main playlist", MAIN);
  r.playbackAt(AT(0));
  assert.equal(ads.length, 1);
});

test("an onAd that throws on one ad does not cost the page the others", () => {
  const ads = [];
  const r = createAdReader({
    schemes: SCHEMES,
    onAd: (ad) => {
      if (ad.id === "ad-1") throw new Error("the page could not show ad-1");
      ads.push(ad.id);
    },
  });
  r.read(playlist(dateRange(), dateRange({ id: "ad-2", startDate: AT(40) })), "main playlist", MAIN);

  // The page's error is not swallowed
  assert.throws(() => r.playbackAt(null), /could not show ad-1/);
  assert.deepEqual(ads, ["ad-2"]);
  // and neither ad is given again
  r.playbackAt(null);
  assert.deepEqual(ads, ["ad-2"]);
});

// An ad played a second time (a seek back into it) is shown again: the same
// object, so the page has its checks already. Each start is a line of the
// events.
test("an interstitial asset started again shows its ad again", () => {
  const { r, ads, read, events } = reader();
  const scope = "asset|break-1|a";
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", scope);
  r.assetStarted(scope);
  // hls.js creates the asset's player again: its playlist arrives again
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", scope);
  r.assetStarted(scope);
  assert.equal(ads.length, 2);
  assert.equal(ads[1], ads[0]);
  assert.equal(read.length, 1);
  assert.equal(events.filter(([t]) => t.startsWith("Ad playing")).length, 2);
});

test("an interstitial asset started again before its playlist arrives again shows its ad again", () => {
  const { r, ads } = reader();
  const scope = "asset|break-1|a";
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", scope);
  r.assetStarted(scope);
  r.assetStarted(scope);
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", scope);
  assert.equal(ads.length, 2);
});

test("an asset whose ad was never shown has nothing to show again", () => {
  const { r, ads } = reader();
  r.assetStarted("asset|break-1|a");
  r.assetStarted("asset|break-1|a");
  assert.deepEqual(ads, []);
});

test("playback back inside a main playlist's ad shows it again, once per time in", () => {
  // the ad is 8-20 s
  const { r, ads, events } = reader();
  r.read(playlist(dateRange()), "main playlist", MAIN);
  for (const t of [8, 12, 19]) r.playbackAt(AT(t));
  assert.equal(ads.length, 1);
  r.playbackAt(AT(20));
  r.playbackAt(AT(25));
  assert.equal(ads.length, 1);
  // a seek back into it
  r.playbackAt(AT(10));
  r.playbackAt(AT(15));
  assert.equal(ads.length, 2);
  assert.equal(ads[1], ads[0]);
  assert.equal(events.filter(([t]) => t.startsWith("Ad playing")).length, 2);
});

test("an ad shown after a seek past it is shown again when playback comes back to it", () => {
  const { r, ads } = reader();
  r.read(playlist(dateRange()), "main playlist", MAIN);
  r.playbackAt(AT(30));
  assert.equal(ads.length, 1);
  r.playbackAt(AT(9));
  assert.equal(ads.length, 2);
});

test("a main playlist's ad with no date or no duration is shown once", () => {
  for (const over of [{ startDate: undefined }, { duration: undefined }]) {
    const { r, ads } = reader();
    r.read(playlist(dateRange(over)), "main playlist", MAIN);
    for (const t of [8, 25, 10]) r.playbackAt(AT(t));
    assert.equal(ads.length, 1);
  }
});

test("reset forgets the ads shown: none is shown again", () => {
  const { r, ads } = reader();
  r.read(playlist(dateRange()), "main playlist", MAIN);
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", "asset|break-1|a");
  r.playbackAt(AT(8));
  r.assetStarted("asset|break-1|a");
  r.reset();
  r.playbackAt(AT(25));
  r.playbackAt(AT(10));
  r.assetStarted("asset|break-1|a");
  assert.equal(ads.length, 2);
});

// --- The IDs inside the segments (id3.js): readSegments(samples, scope, at)

const syncsafe = (n) => [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f];
const bytes = (s) => [...new TextEncoder().encode(s)];
function id3Sample(value) {
  const body = [3, ...bytes(ATTRIBUTE), 0, ...bytes(value)];
  const frame = [...bytes("TXXX"), ...syncsafe(body.length), 0, 0, ...body];
  return { pts: 0, data: new Uint8Array([...bytes("ID3"), 4, 0, 0, ...syncsafe(frame.length), ...frame]) };
}
const OTHER = payload([
  { scheme: SCHEMES.ad_id, value: "TEST0000000H" },
  { scheme: SCHEMES.type01, value: "10.23/AAAA-AAAA-AAAA-AAAA-0001" },
  { scheme: SCHEMES.type02, value: "10.23/AAAA-AAAA-AAAA-AAAA-FFFF" },
]);

function segmentReader() {
  const segs = [];
  const r = createAdReader({ schemes: SCHEMES, onRead: () => {}, onAd: () => {}, onSegments: (ad) => segs.push(ad) });
  return { r, segs };
}

test("SGAI: the segments' IDs go to the ad of the same asset", () => {
  const { r, segs } = segmentReader();
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", "asset|b1|a1");
  r.readSegments([id3Sample(OTHER)], "asset|b1|a1", null);
  assert.equal(segs.length, 1);
  assert.deepEqual(segs[0].segments.hand,
    { type01: "10.23/AAAA-AAAA-AAAA-AAAA-0001", type02: "10.23/AAAA-AAAA-AAAA-AAAA-FFFF" });
  // the playlist's IDs stay as they were
  assert.equal(segs[0].hand.type02, "10.23/AAAA-AAAA-AAAA-AAAA-0002");
});

test("the segments' IDs are read once per ad: the next segments change nothing", () => {
  const { r, segs } = segmentReader();
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", "asset|b1|a1");
  r.readSegments([id3Sample(IDS)], "asset|b1|a1", null);
  r.readSegments([id3Sample(OTHER)], "asset|b1|a1", null);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].segments.hand.type02, "10.23/AAAA-AAAA-AAAA-AAAA-0002");
});

test("SSAI: the segments' IDs go to the main playlist's ad whose dates hold the fragment", () => {
  const { r, segs } = segmentReader();
  r.read(playlist(dateRange(), dateRange({ id: "ad-2", startDate: AT(40), attr: { [ATTRIBUTE]: OTHER } })),
         "main playlist", MAIN);
  r.readSegments([id3Sample(OTHER)], MAIN, AT(44));
  assert.equal(segs.length, 1);
  assert.equal(segs[0].id, "ad-2");
  // a fragment of the programme, outside every ad, is nobody's
  r.readSegments([id3Sample(IDS)], MAIN, AT(30));
  assert.equal(segs.length, 1);
});

test("segments without our payload, or before their ad is read, give nothing", () => {
  const { r, segs } = segmentReader();
  r.readSegments([id3Sample(IDS)], "asset|b1|a1", null);
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", "asset|b1|a1");
  r.readSegments([], "asset|b1|a1", null);
  assert.deepEqual(segs, []);
});

test("a new stream forgets the segments' ads", () => {
  const { r, segs } = segmentReader();
  r.read(playlist(dateRange()), "interstitial asset (SGAI)", "asset|b1|a1");
  r.reset();
  r.readSegments([id3Sample(IDS)], "asset|b1|a1", null);
  assert.deepEqual(segs, []);
});

test("SGAI: an asset with two ads gives the segments to the one whose dates hold the fragment", () => {
  const { r, segs } = segmentReader();
  r.read(playlist(dateRange(), dateRange({ id: "ad-2", startDate: AT(40), attr: { [ATTRIBUTE]: OTHER } })),
         "interstitial asset (SGAI)", "asset|b1|a1");
  r.readSegments([id3Sample(OTHER)], "asset|b1|a1", AT(44));
  assert.equal(segs[0].id, "ad-2");
});
