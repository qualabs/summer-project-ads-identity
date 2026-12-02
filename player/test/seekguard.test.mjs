// node --test "player/test/*.test.mjs"
//
// The SSAI seek guard's decision (player/seekguard.js): given the ad breaks of
// the stitched playlist, where playback was and where the viewer asked to go,
// what the player does with the seek. Times are seconds of the video.

import { test } from "node:test";
import assert from "node:assert/strict";
import { decideSeek, markPlayed } from "../seekguard.js";

// Content 0-8, ad 8-20, content 20-28: the shape of test/ssai.m3u8
const oneBreak = () => [{ start: 8, end: 20, played: false }];

test("a seek that crosses no break is allowed", () => {
  assert.deepEqual(decideSeek(oneBreak(), 1, 5), { action: "allow" });
  assert.deepEqual(decideSeek(oneBreak(), 26, 22), { action: "allow" });
  assert.deepEqual(decideSeek(oneBreak(), 26, 3), { action: "allow" });
});

test("with no breaks every seek is allowed", () => {
  assert.deepEqual(decideSeek([], 1, 25), { action: "allow" });
});

test("during an unplayed ad, a seek out of it is sent back to where playback was", () => {
  // forward out of the ad (also exactly to its end), and backward out of it
  for (const to of [25, 20, 2, 7.9]) {
    assert.deepEqual(decideSeek(oneBreak(), 12, to), { action: "block", to: 12 });
  }
});

// As in SGAI, where the seek bar is the ad's while it plays
test("during an unplayed ad, a seek within it is allowed, both ways", () => {
  for (const to of [15, 19.9, 9, 8]) {
    assert.deepEqual(decideSeek(oneBreak(), 12, to), { action: "allow" });
  }
});

test("the ad's first instant is inside the ad, its last is not", () => {
  assert.deepEqual(decideSeek(oneBreak(), 8, 25), { action: "block", to: 8 });
  assert.deepEqual(decideSeek(oneBreak(), 20, 25), { action: "allow" });
});

test("a seek from before the break to after it plays the ad first", () => {
  assert.deepEqual(decideSeek(oneBreak(), 2, 25),
    { action: "redirect", to: 8, resume: 25 });
  // exactly onto the first frame after the ad: still skipped it
  assert.deepEqual(decideSeek(oneBreak(), 2, 20),
    { action: "redirect", to: 8, resume: 20 });
});

test("a seek that lands inside an unplayed ad goes to the ad's start", () => {
  assert.deepEqual(decideSeek(oneBreak(), 2, 15), { action: "redirect", to: 8, resume: null });
  // from after the break too (playback started past an ad never played)
  assert.deepEqual(decideSeek(oneBreak(), 25, 15), { action: "redirect", to: 8, resume: null });
});

test("a seek to the ad's start is the ad playing from its start: allowed", () => {
  assert.deepEqual(decideSeek(oneBreak(), 2, 8), { action: "allow" });
});

test("once the ad has played, seeking works as before", () => {
  const played = [{ start: 8, end: 20, played: true }];
  assert.deepEqual(decideSeek(played, 2, 25), { action: "allow" });
  assert.deepEqual(decideSeek(played, 2, 15), { action: "allow" });
  assert.deepEqual(decideSeek(played, 12, 25), { action: "allow" });
});

test("a seek over two unplayed breaks stops at the first", () => {
  const two = [{ start: 30, end: 40, played: false }, { start: 8, end: 20, played: false }];
  assert.deepEqual(decideSeek(two, 2, 50), { action: "redirect", to: 8, resume: 50 });
  // and then, from the end of the first ad, at the second
  assert.deepEqual(decideSeek(two, 20, 50), { action: "redirect", to: 30, resume: 50 });
});

test("a seek over a played break and an unplayed one stops at the unplayed one", () => {
  const two = [{ start: 8, end: 20, played: true }, { start: 30, end: 40, played: false }];
  assert.deepEqual(decideSeek(two, 2, 50), { action: "redirect", to: 30, resume: 50 });
  assert.deepEqual(decideSeek(two, 2, 25), { action: "allow" });
});

test("a break is played when playback runs through its end", () => {
  const breaks = oneBreak();
  assert.deepEqual(markPlayed(breaks, 19.8, 20.05), [breaks[0]]);
  assert.equal(breaks[0].played, true);
});

test("a break is not played by playback inside it or outside it", () => {
  const breaks = oneBreak();
  assert.deepEqual(markPlayed(breaks, 12, 12.25), []);
  assert.deepEqual(markPlayed(breaks, 2, 2.25), []);
  assert.deepEqual(markPlayed(breaks, 22, 22.25), []);
  assert.equal(breaks[0].played, false);
});

test("a break already played is not reported again", () => {
  const breaks = [{ start: 8, end: 20, played: true }];
  assert.deepEqual(markPlayed(breaks, 19.8, 20.05), []);
});

// The edges of each comparison, where < and <= part ways

test("a seek back from after an unplayed ad to exactly its end is allowed", () => {
  // Its end is not inside the ad, so there is nothing to play first
  assert.deepEqual(decideSeek(oneBreak(), 26, 20), { action: "allow" });
});

test("a break is played by playback from exactly its start through its end", () => {
  const breaks = oneBreak();
  assert.deepEqual(markPlayed(breaks, 8, 20.05), [breaks[0]]);
});

test("a break is played by playback that reaches exactly its end", () => {
  const breaks = oneBreak();
  assert.deepEqual(markPlayed(breaks, 19.8, 20), [breaks[0]]);
});

test("playback that starts exactly at a break's end does not play it", () => {
  const breaks = oneBreak();
  assert.deepEqual(markPlayed(breaks, 20, 20.25), []);
  assert.equal(breaks[0].played, false);
});

// decideSeek's "from < b.start" (its first redirect check) has an equivalent mutant: with
// from === b.start the ad counts as playing (the check above it), so
// "from <= b.start" is never reached with that value and no test can tell
// the two apart.
