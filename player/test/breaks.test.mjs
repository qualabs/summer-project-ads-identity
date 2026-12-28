// node --test player/test/
//
// Whether a time is inside an ad break (player/breaks.js).

import { test } from "node:test";
import assert from "node:assert/strict";
import { inBreak } from "../breaks.js";

const AD = { start: 10, end: 20 };

test("a break has its start and what follows, up to its end", () => {
  assert.equal(inBreak(AD, 10), true);
  assert.equal(inBreak(AD, 19.99), true);
});

test("a break has neither what comes before it nor its own end", () => {
  assert.equal(inBreak(AD, 9.99), false);
  assert.equal(inBreak(AD, 20), false);
});

test("an empty break has no time in it", () => {
  assert.equal(inBreak({ start: 10, end: 10 }, 10), false);
});
