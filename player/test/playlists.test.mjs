// node --test "player/test/*.test.mjs"
//
// The hand-written playlists of this folder against ids.json (#202). Their
// SVTA2053 payloads are base64, so a stale Ad-ID in one can't be seen by eye:
// here they are read with the player's own decoder. After a change of the
// Ad-ID in ids.json the failure prints the value to paste into each playlist.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { HAND_FIELDS } from "../handtypes.js";
import { ATTRIBUTE, byScheme, decode, isSignal } from "../svta2053.js";

const ids = JSON.parse(readFileSync(new URL("../../ids.json", import.meta.url)));
const PLACEHOLDER = /^10\.23\/AAAA-AAAA-AAAA-AAAA-\d{4}$/;

// The one with no signal: on SGAI the IDs are only in the ad's own playlist
// (contract 3), sgai-ad.m3u8.
const WITHOUT_SIGNAL = ["sgai.m3u8"];

const playlists = readdirSync(new URL(".", import.meta.url)).filter((f) => f.endsWith(".m3u8"));

// The base64 payload of each SVTA2053 DATERANGE of a playlist
function signals(file) {
  return readFileSync(new URL(file, import.meta.url), "utf8").split("\n")
    .filter((line) => line.startsWith("#EXT-X-DATERANGE:"))
    .map((line) => Object.fromEntries(
      [...line.matchAll(/([A-Z0-9-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value])))
    .filter((attr) => isSignal({ class: attr.CLASS, attr }))
    .map((attr) => attr[ATTRIBUTE]);
}

// The same payload with another Ad-ID. The JSON is edited as text, so the rest
// of what MediaTailor writes stays as it came.
function withAdId(payload, from, to) {
  const json = Buffer.from(payload, "base64").toString();
  return Buffer.from(json.replaceAll(JSON.stringify(from), JSON.stringify(to))).toString("base64");
}

test("the playlists are found, the one without a signal among them", () => {
  for (const file of [...WITHOUT_SIGNAL, "sgai-ad.m3u8", "ssai-mediatailor.m3u8", "ssai.m3u8"]) {
    assert.ok(playlists.includes(file), file);
  }
});

for (const file of playlists) {
  if (WITHOUT_SIGNAL.includes(file)) {
    test(`${file} has no SVTA2053 signal`, () => assert.deepEqual(signals(file), []));
    continue;
  }

  test(`${file} has one signal, with the Ad-ID of ids.json and placeholder HAND IDs`, () => {
    const found = signals(file);
    assert.equal(found.length, 1, `${file}: SVTA2053 DATERANGEs`);
    const { adId, hand } = byScheme(decode(found[0]).identifiers, ids.svta2053.schemes);

    assert.ok(adId, `${file}: no identifier with the Ad-ID scheme of ids.json`);
    assert.equal(adId, ids.ad_id.id,
      `${file} has the Ad-ID ${adId}, ids.json ${ids.ad_id.id}. Set its ${ATTRIBUTE} to:\n` +
      withAdId(found[0], adId, ids.ad_id.id));

    assert.deepEqual(Object.keys(hand).sort(), Object.keys(HAND_FIELDS).sort(), `${file}: HAND types`);
    for (const [type, id] of Object.entries(hand)) {
      // Not the value: a real ID must not end up in a public CI log
      assert.ok(PLACEHOLDER.test(id), `${file}: its ${type} is not a placeholder (10.23/AAAA-…)`);
    }
  });
}
