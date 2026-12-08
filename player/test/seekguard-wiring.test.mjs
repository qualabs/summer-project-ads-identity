// node --test player/test/
//
// The SSAI seek guard on a video (player/seekguard.js, guardSeeks): what the
// viewer sees when they seek around an ad. The video here is a stand-in with
// the three things the guard uses: currentTime, seeking and the events.

import { test } from "node:test";
import assert from "node:assert/strict";
import { guardSeeks } from "../seekguard.js";

// A seek (setting currentTime) fires "seeking"; playback moving on fires
// "timeupdate" and no "seeking".
class FakeVideo extends EventTarget {
  #t = 0;
  seeking = false;
  get currentTime() { return this.#t; }
  set currentTime(t) {
    this.#t = t;
    this.seeking = true;
    this.dispatchEvent(new Event("seeking"));
    this.seeking = false;
  }
  playTo(t) { this.#t = t; this.dispatchEvent(new Event("timeupdate")); }
  end() { this.dispatchEvent(new Event("ended")); }
}

// Content 0-8, ad 8-20, content 20-28: the shape of test/ssai.m3u8.
// The DATERANGE as hls.js gives it: startTime on the video's timeline.
const AD = { id: "ad-1", startTime: 8, duration: 12 };

function guarded(...ads) {
  const video = new FakeVideo();
  const events = [];
  const ended = []; // where the video was each time the guard said an ad ended
  const guard = guardSeeks(video, (text, kind) => events.push([text, kind]),
                           () => ended.push(video.currentTime));
  ads.forEach((r) => guard.addBreak(r));
  return { video, guard, events, ended, texts: () => events.map(([text]) => text) };
}

test("an ad with a position is guarded, and the event says where it is", () => {
  const { guard, events } = guarded(AD);
  assert.deepEqual(guard.breaks, [{ start: 8, end: 20, played: false }]);
  assert.deepEqual(events, [["Ad ad-1 at 8.0–20.0 s: seeks can't skip it", undefined]]);
});

test("an ad with no position in the video is not guarded, and the event says so", () => {
  for (const r of [{ id: "a", duration: 12 }, { id: "a", startTime: 8 },
                   { id: "a", startTime: 8, duration: 0 }]) {
    const { guard, events } = guarded(r);
    assert.deepEqual(guard.breaks, []);
    assert.deepEqual(events, [["Ad a: no position in the video, a seek can skip it", "bad"]]);
  }
});

test("with no ad, a seek lands where asked", () => {
  const { video, events } = guarded();
  video.currentTime = 25;
  assert.equal(video.currentTime, 25);
  assert.deepEqual(events, []);
});

test("a seek over the ad plays it from its start, then goes on to where asked", () => {
  const { video, guard, events } = guarded(AD);
  video.playTo(2);
  video.currentTime = 25;
  assert.equal(video.currentTime, 8);
  assert.deepEqual(events.at(-1),
    ["Seek over the ad: the ad plays first, then on to 25.0 s", "ad"]);

  video.playTo(19.9);
  assert.equal(video.currentTime, 19.9);
  video.playTo(20.1);
  assert.equal(video.currentTime, 25);
  assert.equal(guard.breaks[0].played, true);
  assert.deepEqual(events.at(-1), ["Ad played: seeking works again", "ad"]);
});

test("a seek into the middle of the ad plays it from its start, with nowhere to go after", () => {
  const { video, events } = guarded(AD);
  video.playTo(2);
  video.currentTime = 15;
  assert.equal(video.currentTime, 8);
  assert.deepEqual(events.at(-1), ["Seek over the ad: the ad plays first", "ad"]);
  video.playTo(19.9);
  video.playTo(20.1);
  assert.equal(video.currentTime, 20.1);
});

test("during the ad, a seek out of it comes back and one inside it lands", () => {
  const { video, texts } = guarded(AD);
  video.playTo(7.9);
  video.playTo(12);
  for (const out of [25, 2]) {
    video.currentTime = out;
    assert.equal(video.currentTime, 12);
    assert.equal(texts().at(-1), "Seek out of the ad blocked: the ad is playing");
  }
  video.currentTime = 15;
  assert.equal(video.currentTime, 15);
  // and the guard now counts from there
  video.currentTime = 25;
  assert.equal(video.currentTime, 15);
});

test("a seek within the ad keeps where the viewer asked to go after it", () => {
  const { video } = guarded(AD);
  video.playTo(2);
  video.currentTime = 25;
  video.playTo(10);
  video.currentTime = 19;
  video.playTo(20.1);
  assert.equal(video.currentTime, 25);
});

test("once the ad has played, seeks land where asked", () => {
  const { video } = guarded(AD);
  video.playTo(7.9);
  video.playTo(19.9);
  video.playTo(20.1);
  for (const to of [2, 15, 26]) {
    video.currentTime = to;
    assert.equal(video.currentTime, to);
  }
});

test("the video ending plays the ad it ended in", () => {
  const { video, guard, texts } = guarded(AD);
  video.playTo(7.9);
  video.playTo(19);
  video.end();
  assert.equal(guard.breaks[0].played, true);
  assert.equal(texts().at(-1), "Ad played: seeking works again");
});

// hls.js nudges currentTime over the gap at a discontinuity
test("a move shorter than half a second is not a seek: it is left alone", () => {
  const { video, events } = guarded(AD);
  video.playTo(7.8);
  video.currentTime = 8.2;
  assert.equal(video.currentTime, 8.2);
  assert.equal(events.length, 1);
});

test("a move of half a second is a seek", () => {
  const { video, texts } = guarded(AD);
  video.playTo(7.9);
  video.playTo(8);
  video.currentTime = 7.5;  // out of the ad
  assert.equal(video.currentTime, 8);
  assert.equal(texts().at(-1), "Seek out of the ad blocked: the ad is playing");
});

test("after resuming past one ad, the next unplayed ad still plays first", () => {
  const { video, texts } = guarded(AD, { id: "ad-2", startTime: 30, duration: 10 });
  video.playTo(2);
  video.currentTime = 50;
  assert.equal(video.currentTime, 8);
  video.playTo(19.9);
  video.playTo(20.1);
  assert.equal(video.currentTime, 30);
  assert.equal(texts().at(-1), "Seek over the ad: the ad plays first, then on to 50.0 s");
});

test("a seek while playback has not moved on from the last one is still judged", () => {
  const { video } = guarded(AD);
  video.playTo(2);
  video.currentTime = 25;
  // the viewer insists, before the ad has advanced
  video.currentTime = 25;
  assert.equal(video.currentTime, 8);
});

// SGAI: the ad has the video and its own clock; hls.js applies X-RESTRICT
test("during an interstitial the guard does nothing", () => {
  const { video, guard, events } = guarded(AD);
  guard.setInterstitial(true);
  video.playTo(2);
  video.currentTime = 25;
  assert.equal(video.currentTime, 25);
  video.playTo(26);
  assert.equal(guard.breaks[0].played, false);
  assert.equal(events.length, 1);

  guard.setInterstitial(false);
  video.currentTime = 2;
  video.playTo(2.2);
  video.currentTime = 25;
  assert.equal(video.currentTime, 8);
});

test("reset forgets the ads and where the viewer was going", () => {
  const { video, guard } = guarded(AD);
  const { breaks } = guard;
  video.playTo(2);
  video.currentTime = 25;
  guard.reset();
  assert.deepEqual(guard.breaks, []);
  assert.equal(guard.breaks, breaks);  // the same list the page was given
  video.currentTime = 25;
  assert.equal(video.currentTime, 25);
  guard.addBreak(AD);
  video.playTo(26);
  assert.equal(video.currentTime, 26);
});

test("playback running through the ad's end says the ad ended, once", () => {
  const { video, ended } = guarded(AD);
  video.playTo(8);
  video.playTo(19.9);
  assert.deepEqual(ended, []);
  video.playTo(20.1);
  video.playTo(21);
  assert.deepEqual(ended, [20.1]);
});

test("the ad ended is said before the seek the viewer was waiting for", () => {
  const { video, ended } = guarded(AD);
  video.playTo(2);
  video.currentTime = 25;
  video.playTo(19.9);
  video.playTo(20.1);
  assert.deepEqual(ended, [20.1]);
  assert.equal(video.currentTime, 25);
});

test("a video that ends inside the ad says the ad ended", () => {
  const { video, ended } = guarded(AD);
  video.playTo(19);
  video.end();
  assert.equal(ended.length, 1);
});

test("playing the programme, or seeking inside the ad, does not say the ad ended", () => {
  const { video, ended } = guarded(AD);
  video.playTo(7);
  video.playTo(9);
  video.currentTime = 15;
  video.currentTime = 10;
  assert.deepEqual(ended, []);
});

test("without a listener for the ad's end the guard works as before", () => {
  const video = new FakeVideo();
  const guard = guardSeeks(video);
  guard.addBreak(AD);
  video.playTo(19.9);
  video.playTo(20.1);
  assert.equal(guard.breaks[0].played, true);
});

// An ad already played can be seen again: a seek back into it is allowed,
// and the page shows the ad again. Its end is said again too.
test("an ad played again says it ended when playback runs through its end again", () => {
  const { video, ended, texts } = guarded(AD);
  video.playTo(7.9);
  video.playTo(19.9);
  video.playTo(20.1);
  video.currentTime = 10;
  video.playTo(19.9);
  video.playTo(20.1);
  assert.deepEqual(ended, [20.1, 20.1]);
  // seeking already worked: no second "Ad played"
  assert.equal(texts().filter((t) => t === "Ad played: seeking works again").length, 1);
});

test("an ad played again says it ended when the viewer seeks out of it", () => {
  const { video, ended } = guarded(AD);
  video.playTo(7.9);
  video.playTo(19.9);
  video.playTo(20.1);
  video.currentTime = 10;
  video.currentTime = 25;
  assert.equal(video.currentTime, 25);
  assert.deepEqual(ended, [20.1, 25]);
});

test("a seek within an ad played again, or around the programme, does not say it ended", () => {
  const { video, ended } = guarded(AD);
  video.playTo(7.9);
  video.playTo(19.9);
  video.playTo(20.1);
  video.currentTime = 25;
  video.currentTime = 10;
  video.currentTime = 15;
  assert.deepEqual(ended, [20.1]);
});
