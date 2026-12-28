// Unit tests of scenarios.js: which stream each of the six demo scenarios
// loads, which one the page's URL asks for, and what the two selectors show.
//
//   node --test player/test/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { outBase, pickScenario, scenarioSources, selectors } from "../scenarios.js";

const STREAMS = { ssai: { legit: "https://mt.example/legit.m3u8", tampered: "https://mt.example/tampered.m3u8" } };
const pick = (search, sources) => pickScenario(new URLSearchParams(search), sources);

test("the streams of the two ads: SSAI from streams.json, SGAI from the pipeline's output", () => {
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
  assert.deepEqual(pick("path=sgai&scenario=swapped", sources),
                   { path: "sgai", scenario: "swapped", src: "../sgai/tampered.m3u8" });
  assert.deepEqual(pick("path=ssai&scenario=legit", sources),
                   { path: "ssai", scenario: "legit", src: "https://mt.example/legit.m3u8" });
});

test("both failing scenarios play the tampered ad's stream, the legitimate one the signed ad's", () => {
  const sources = scenarioSources(STREAMS, "..");
  const src = (scenario) => pick(`path=ssai&scenario=${scenario}`, sources).src;
  assert.equal(src("legit"), STREAMS.ssai.legit);
  assert.equal(src("nonexistent"), STREAMS.ssai.tampered);
  assert.equal(src("swapped"), STREAMS.ssai.tampered);
});

test("with no parameters the page opens on SSAI with the legitimate ad", () => {
  assert.deepEqual(pick("", scenarioSources(STREAMS, "..")),
                   { path: "ssai", scenario: "legit", src: "https://mt.example/legit.m3u8" });
});

test("with no SSAI stream the page opens on SGAI", () => {
  assert.deepEqual(pick("", scenarioSources({}, "..")), { path: "sgai", scenario: "legit", src: "../sgai/legit.m3u8" });
  assert.equal(pick("scenario=nonexistent", scenarioSources({ ssai: { legit: "u" } }, "..")).path, "sgai");
});

test("a value that is not a path or a scenario counts as not given", () => {
  const sources = scenarioSources(STREAMS, "..");
  assert.deepEqual(pick("path=dash&scenario=missing", sources), pick("", sources));
  assert.deepEqual(pick("ad=constructor", sources), pick("", sources));
});

test("a link from when the page had two ads still opens a scenario of its kind", () => {
  const sources = scenarioSources(STREAMS, "..");
  // The tampered ad showed one ID that differs, as "Swapped HAND ID" does
  assert.deepEqual(pick("path=sgai&ad=tampered", sources), pick("path=sgai&scenario=swapped", sources));
  assert.deepEqual(pick("path=sgai&ad=legit", sources), pick("path=sgai&scenario=legit", sources));
  // ?scenario= wins over it
  assert.equal(pick("scenario=nonexistent&ad=legit", sources).scenario, "nonexistent");
});

test("a scenario asked for by name that has no stream loads nothing", () => {
  assert.deepEqual(pick("path=ssai", scenarioSources({}, "..")), { path: "ssai", scenario: "legit", src: null });
});

test("?src= loads that URL and is none of the scenarios", () => {
  const sources = scenarioSources(STREAMS, "..");
  assert.deepEqual(pick("src=test/ssai.m3u8&path=sgai", sources), { path: null, scenario: null, src: "test/ssai.m3u8" });
});

test("each selector marks the current option and links to the other scenarios", () => {
  const sources = scenarioSources(STREAMS, "..");
  const { path, scenario } = selectors(pick("path=sgai&scenario=swapped", sources), sources);
  assert.deepEqual(path, [
    { label: "SSAI", href: "?path=ssai&scenario=swapped", current: false, available: true },
    { label: "SGAI", href: "?path=sgai&scenario=swapped", current: true, available: true },
  ]);
  assert.deepEqual(scenario, [
    { label: "Legitimate ad", href: "?path=sgai&scenario=legit", current: false, available: true },
    { label: "Non-existent HAND ID", href: "?path=sgai&scenario=nonexistent", current: false, available: true },
    { label: "Swapped HAND ID", href: "?path=sgai&scenario=swapped", current: true, available: true },
  ]);
});

test("an option whose scenario has no stream is not available", () => {
  const sources = scenarioSources({ ssai: { legit: "u" } }, "..");
  const { path, scenario } = selectors(pick("path=sgai&scenario=swapped", sources), sources);
  assert.equal(path[0].available, false); // SSAI has no tampered ad
  assert.equal(scenario[0].available, true);
  assert.deepEqual(selectors(pick("path=ssai", sources), sources).scenario.map((o) => o.available), [true, false, false]);
});

test("on a ?src= stream no option is current and each leads to a default scenario", () => {
  const sources = scenarioSources(STREAMS, "..");
  const { path, scenario } = selectors(pick("src=test/sgai.m3u8", sources), sources);
  assert.deepEqual([...path, ...scenario].map((o) => o.current), [false, false, false, false, false]);
  assert.deepEqual(path.map((o) => o.href), ["?path=ssai&scenario=legit", "?path=sgai&scenario=legit"]);
  assert.deepEqual(scenario.map((o) => o.href),
                   ["?path=ssai&scenario=legit", "?path=ssai&scenario=nonexistent", "?path=ssai&scenario=swapped"]);
});

// index.html has the options written in it, so the selectors are on the page
// before this module runs (and on every reload). They must be the ones the
// module draws.
test("the options written in index.html are the ones selectors() gives", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const written = (id) => {
    const nav = html.match(new RegExp(`<nav[^>]*id="${id}"[^>]*>([\\s\\S]*?)</nav>`))[1];
    return [...nav.matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)]
      .map(([, href, label]) => ({ label, href: href.replaceAll("&amp;", "&") }));
  };
  const sources = scenarioSources(STREAMS, "..");
  const drawn = selectors(pick("src=test/sgai.m3u8", sources), sources);
  const linkOf = ({ label, href }) => ({ label, href });
  assert.deepEqual(written("path"), drawn.path.map(linkOf));
  assert.deepEqual(written("scenario"), drawn.scenario.map(linkOf));
});

// The options index.html's inline script marks before the module has loaded,
// on a stand-in for the two navs
function markedEarly(search) {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const { path, scenario } = selectors(pick("", scenarioSources(STREAMS, "..")), scenarioSources(STREAMS, ".."));
  const link = ({ label, href }) => ({ label, search: href, setAttribute(_, value) { this.current = value === "true"; } });
  const navs = { path: { children: path.map(link) }, scenario: { children: scenario.map(link) } };
  runInNewContext(script, { URLSearchParams, location: { search }, document: { getElementById: (id) => navs[id] } });
  const marked = (id) => navs[id].children.filter((a) => a.current).map((a) => a.label);
  return { path: marked("path"), scenario: marked("scenario") };
}

test("until the module loads, the option marked is the one it will mark", () => {
  const sources = scenarioSources(STREAMS, "..");
  for (const search of ["", "?path=sgai", "?path=sgai&scenario=swapped", "?scenario=nonexistent&ad=legit", "?src=x.m3u8"]) {
    const drawn = selectors(pick(search, sources), sources);
    const marked = (options) => options.filter((o) => o.current).map((o) => o.label);
    assert.deepEqual(markedEarly(search), { path: marked(drawn.path), scenario: marked(drawn.scenario) }, search);
  }
});

test("until the module loads, a link from when the page had two ads marks no scenario, never a wrong one", () => {
  for (const ad of ["legit", "tampered"]) {
    assert.deepEqual(markedEarly(`?path=sgai&ad=${ad}`), { path: ["SGAI"], scenario: [] });
  }
});

test("the pipeline's output is in out/ on this machine, and at the root once deployed", () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) assert.equal(outBase(host), "../out");
  assert.equal(outBase("demo.example.com"), "..");
});
