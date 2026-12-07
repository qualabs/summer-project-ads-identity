// node --test player/test/
//
// What the control bar shows (player/timeline.js): the clock and the seek
// bar, for the programme or for the ad, and where in the video a seek on the
// bar goes. The video here is just its numbers: time and duration.

import { test } from "node:test";
import assert from "node:assert/strict";
import { clock, seekTarget, timeline } from "../timeline.js";

// SSAI, the shape of test/ssai.m3u8: content 0-8, ad 8-20, content 20-28.
// One video of 28 s with 16 s of programme.
const AD = { start: 8, end: 20, played: false };
const ssai = (time, over = {}) => ({ time, duration: 28, breaks: [AD], ...over });

// SGAI, the shape of test/sgai.m3u8: a 16 s programme with an interstitial
// at 8 s. During it the video is the ad: its own clock, its own duration.
const sgai = (time) => ({ time, duration: 16, cues: [8] });
const sgaiAd = (time) => ({ time, duration: 12, cues: [8], interstitial: true });

test("SSAI before the ad: the programme's clock, and its duration without the ad", () => {
  assert.deepEqual(timeline(ssai(2)), { mode: "programme", position: 2, duration: 16, marks: [0.5] });
});

test("SSAI in the ad: the bar is the ad's, from 0 to its duration", () => {
  assert.deepEqual(timeline(ssai(11)), { mode: "ad", position: 3, duration: 12, marks: [] });
});

test("SSAI: the ad starts at its first instant and ends at its last", () => {
  assert.equal(timeline(ssai(8)).mode, "ad");
  assert.equal(timeline(ssai(8)).position, 0);
  assert.equal(timeline(ssai(19.9)).mode, "ad");
  assert.equal(timeline(ssai(20)).mode, "programme");
});

test("SSAI after the ad: the programme's clock goes on from where the ad cut in", () => {
  assert.equal(timeline(ssai(20)).position, 8);
  assert.equal(timeline(ssai(25)).position, 13);
  assert.equal(timeline(ssai(28)).position, 16);
});

test("SSAI with two ads: each one is taken out of the programme's clock, and marked", () => {
  const two = { duration: 40, breaks: [{ start: 22, end: 30 }, { start: 5, end: 15 }] };
  assert.deepEqual(timeline({ ...two, time: 3 }), { mode: "programme", position: 3, duration: 22, marks: [5 / 22, 12 / 22] });
  assert.equal(timeline({ ...two, time: 18 }).position, 8);
  assert.equal(timeline({ ...two, time: 35 }).position, 17);
  assert.deepEqual(timeline({ ...two, time: 24 }), { mode: "ad", position: 2, duration: 8, marks: [] });
});

test("SGAI programme: the video is the programme, the interstitial is marked", () => {
  assert.deepEqual(timeline(sgai(2)), { mode: "programme", position: 2, duration: 16, marks: [0.5] });
});

test("SGAI in the interstitial: the video is the ad, so the bar is the ad's", () => {
  assert.deepEqual(timeline(sgaiAd(3)), { mode: "ad", position: 3, duration: 12, marks: [] });
});

test("the viewer can't tell the paths apart: the same moments give the same bar", () => {
  assert.deepEqual(timeline(ssai(2)), timeline(sgai(2)));
  assert.deepEqual(timeline(ssai(11)), timeline(sgaiAd(3)));
  assert.deepEqual(timeline(ssai(25)), timeline(sgai(13)));
});

test("no ads: the bar is the video's", () => {
  assert.deepEqual(timeline({ time: 4, duration: 10 }), { mode: "programme", position: 4, duration: 10, marks: [] });
});

test("a video with no duration yet has an empty bar", () => {
  assert.deepEqual(timeline({ time: 0, duration: NaN }), { mode: "programme", position: 0, duration: 0, marks: [] });
  assert.deepEqual(timeline({ time: 0, duration: NaN, interstitial: true }), { mode: "ad", position: 0, duration: 0, marks: [] });
});

test("a playlist that is all ad: the bar is the ad's from start to end", () => {
  const allAd = { duration: 12, breaks: [{ start: 0, end: 12 }] };
  assert.deepEqual(timeline({ ...allAd, time: 5 }), { mode: "ad", position: 5, duration: 12, marks: [] });
  // The video ended: time is the ad's end, and there is no programme
  assert.deepEqual(timeline({ ...allAd, time: 12 }), { mode: "programme", position: 0, duration: 0, marks: [] });
});

test("a mark outside the programme is left out", () => {
  assert.deepEqual(timeline({ time: 0, duration: 16, cues: [8, 40, -1] }).marks, [0.5]);
});

test("SSAI seek on the programme's bar, before the ad: the same second of the video", () => {
  assert.equal(seekTarget(ssai(2), 5), 5);
});

test("SSAI seek on the programme's bar, past the ad: the ad's length is added back", () => {
  assert.equal(seekTarget(ssai(2), 13), 25);
  assert.equal(seekTarget(ssai(2), 16), 28);
});

test("SSAI seek to the very point of the break lands after the ad, where the programme goes on", () => {
  // The seek guard then plays the ad first: that is its rule, not the bar's
  assert.equal(seekTarget(ssai(2), 8), 20);
});

test("SSAI seek on the programme's bar with two ads adds back each one before the point", () => {
  const two = { time: 0, duration: 40, breaks: [{ start: 22, end: 30 }, { start: 5, end: 15 }] };
  assert.equal(seekTarget(two, 3), 3);
  assert.equal(seekTarget(two, 8), 18);
  assert.equal(seekTarget(two, 17), 35);
});

test("SSAI seek on the ad's bar stays in the ad", () => {
  assert.equal(seekTarget(ssai(11), 0), 8);
  assert.equal(seekTarget(ssai(11), 7), 15);
});

test("SSAI seek to the ad's end on its own bar stops just short of it, still in the ad", () => {
  const to = seekTarget(ssai(11), 12);
  assert.ok(to < 20 && to >= 19.5, `got ${to}`);
});

test("SGAI seeks are the video's own seconds, in the programme and in the ad", () => {
  assert.equal(seekTarget(sgai(2), 13), 13);
  assert.equal(seekTarget(sgaiAd(3), 7), 7);
});

test("the clock is minutes and seconds", () => {
  assert.equal(clock(0), "0:00");
  assert.equal(clock(8.9), "0:08");
  assert.equal(clock(78), "1:18");
  assert.equal(clock(600), "10:00");
  assert.equal(clock(NaN), "0:00");
});

test("an ad at the programme's first or last instant is marked at the bar's ends", () => {
  assert.deepEqual(timeline({ time: 0, duration: 16, cues: [0, 16] }).marks, [0, 1]);
});

test("marks are placed on a programme shorter than a second too", () => {
  assert.deepEqual(timeline({ time: 0, duration: 0.5, cues: [0.25] }).marks, [0.5]);
});

test("a programme with no duration yet has no marks", () => {
  assert.deepEqual(timeline({ time: 0, duration: NaN, cues: [0] }).marks, []);
});

test("SSAI seek at the ad's first instant is on the ad's bar, at its end on the programme's", () => {
  assert.equal(seekTarget(ssai(8), 3), 11);
  assert.equal(seekTarget(ssai(20), 13), 25);
});
