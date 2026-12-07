// Unit tests of scenarios.js: which stream each of the four demo scenarios
// loads, which one the page's URL asks for, and what the two selectors show.
//
//   node --test player/test/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { pickScenario, scenarioSources, selectors } from "../scenarios.js";

const STREAMS = { ssai: { legit: "https://mt.example/legit.m3u8", tampered: "https://mt.example/tampered.m3u8" } };
const pick = (search, sources) => pickScenario(new URLSearchParams(search), sources);

test("the four scenarios: SSAI from streams.json, SGAI from the pipeline's output", () => {
  assert.deepEqual(scenarioSources(STREAMS, "../out"), {
    ssai: { legit: "https://mt.example/legit.m3u8", tampered: "https://mt.example/tampered.m3u8" },
    sgai: { legit: "../out/sgai/legit.m3u8", tampered: "../out/sgai/tampered.m3u8" },
  });
});

test("deployed, the SGAI playlists have no out/ level", () => {
  assert.equal(scenarioSources(STREAMS, "..").sgai.tampered, "../sgai/tampered.m3u8");
});

test("without streams.json there is no SSAI stream", () => {
  assert.deepEqual(scenarioSources({}, "..").ssai, {});
  assert.deepEqual(scenarioSources({ ssai: { legit: "u" } }, "..").ssai, { legit: "u" });
});

test("the URL picks the scenario", () => {
  const sources = scenarioSources(STREAMS, "..");
  assert.deepEqual(pick("path=sgai&ad=tampered", sources), { path: "sgai", ad: "tampered", src: "../sgai/tampered.m3u8" });
  assert.deepEqual(pick("path=ssai&ad=legit", sources), { path: "ssai", ad: "legit", src: "https://mt.example/legit.m3u8" });
});

test("with no parameters the page opens on SSAI with the signed ad", () => {
  assert.deepEqual(pick("", scenarioSources(STREAMS, "..")), { path: "ssai", ad: "legit", src: "https://mt.example/legit.m3u8" });
});

test("with no SSAI stream the page opens on SGAI", () => {
  assert.deepEqual(pick("", scenarioSources({}, "..")), { path: "sgai", ad: "legit", src: "../sgai/legit.m3u8" });
  assert.equal(pick("ad=tampered", scenarioSources({ ssai: { legit: "u" } }, "..")).path, "sgai");
});

test("a value that is not a path or an ad counts as not given", () => {
  const sources = scenarioSources(STREAMS, "..");
  assert.deepEqual(pick("path=dash&ad=missing", sources), pick("", sources));
});

test("a scenario asked for by name that has no stream loads nothing", () => {
  assert.deepEqual(pick("path=ssai", scenarioSources({}, "..")), { path: "ssai", ad: "legit", src: null });
});

test("?src= loads that URL and is none of the scenarios", () => {
  const sources = scenarioSources(STREAMS, "..");
  assert.deepEqual(pick("src=test/ssai.m3u8&path=sgai", sources), { path: null, ad: null, src: "test/ssai.m3u8" });
});

test("each selector marks the current option and links to the other scenarios", () => {
  const sources = scenarioSources(STREAMS, "..");
  const { path, ad } = selectors(pick("path=sgai&ad=tampered", sources), sources);
  assert.deepEqual(path, [
    { label: "SSAI", href: "?path=ssai&ad=tampered", current: false, available: true },
    { label: "SGAI", href: "?path=sgai&ad=tampered", current: true, available: true },
  ]);
  assert.deepEqual(ad, [
    { label: "Signed ad", href: "?path=sgai&ad=legit", current: false, available: true },
    { label: "Tampered ad", href: "?path=sgai&ad=tampered", current: true, available: true },
  ]);
});

test("an option whose scenario has no stream is not available", () => {
  const sources = scenarioSources({ ssai: { legit: "u" } }, "..");
  const { path, ad } = selectors(pick("path=sgai&ad=tampered", sources), sources);
  assert.equal(path[0].available, false); // SSAI with the tampered ad
  assert.equal(ad[0].available, true);
  assert.equal(selectors(pick("path=ssai", sources), sources).ad[1].available, false);
});

test("on a ?src= stream no option is current and each leads to a default scenario", () => {
  const sources = scenarioSources(STREAMS, "..");
  const { path, ad } = selectors(pick("src=test/sgai.m3u8", sources), sources);
  assert.deepEqual([...path, ...ad].map((o) => o.current), [false, false, false, false]);
  assert.deepEqual(path.map((o) => o.href), ["?path=ssai&ad=legit", "?path=sgai&ad=legit"]);
  assert.deepEqual(ad.map((o) => o.href), ["?path=ssai&ad=legit", "?path=ssai&ad=tampered"]);
});
