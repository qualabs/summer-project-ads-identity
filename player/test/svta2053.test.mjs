// node --test player/test/
//
// The SVTA2053 decoder (player/svta2053.js, CONTRACTS.md contract 3): which
// EXT-X-DATERANGEs are the signal, what a payload decodes to, and how the
// identifiers are sorted by scheme. Payloads are built here; the schemes come
// from ids.json and the HAND IDs are placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ATTRIBUTE, CLASSES, isSignal } from "../svta2053.js";

const ids = JSON.parse(readFileSync(new URL("../../ids.json", import.meta.url)));
const schemes = ids.svta2053.schemes;

// A DATERANGE as hls.js hands it to the player: its CLASS and its attributes.
const dateRange = (cls, attr = { [ATTRIBUTE]: "eyJ9" }) => ({ class: cls, attr });

test("a DATERANGE of each accepted CLASS with the attribute is the signal", () => {
  assert.equal(CLASSES.length, 3);
  for (const cls of CLASSES) assert.equal(isSignal(dateRange(cls)), true, cls);
});

test("a DATERANGE of another CLASS is not the signal, even with the attribute", () => {
  assert.equal(isSignal(dateRange("urn:example:other")), false);
  assert.equal(isSignal(dateRange(undefined)), false);
});

test("a DATERANGE of an accepted CLASS without the attribute is not the signal", () => {
  assert.equal(isSignal(dateRange(CLASSES[0], {})), false);
  assert.equal(isSignal(dateRange(CLASSES[0], { [ATTRIBUTE]: "" })), false);
});

test("a DATERANGE with no attributes at all is not the signal, and does not throw", () => {
  assert.equal(isSignal({ class: CLASSES[0] }), false);
});
