// page.js — index.html's script: it wires the player, the checks and the
// page's state (pagestate.js) to the elements. What to show is decided in
// modules with no DOM, and drawn by draw.js.

import { checkAd } from "./checks.js";
import {
  $, drawBar, drawChips, drawEvent, drawJourney, drawOverlay, drawSelectors, drawSound, loading, notice, openSteps,
} from "./draw.js";
import { adLine, checksLine, pageLines } from "./eventlog.js";
import { journey } from "./journey.js";
import { overlay } from "./overlay.js";
import { adEnded, adStarted, checkFinished, next, panelToggled, reset, segmentsRead, START } from "./pagestate.js";
import { createPlayer } from "./player.js";
import { outBase, pickScenario, scenarioSources, selectors } from "./scenarios.js";
import { loadSchemes } from "./svta2053.js";
import { seekTarget, timeline } from "./timeline.js";

const OUT = outBase(location.hostname);
// The streams MediaTailor stitched have URLs only the deployment knows:
// infra/upload.sh writes them in streams.json, next to this page. Without
// that file the SSAI options can't be picked.
const streams = await fetch("./streams.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
const sources = scenarioSources(streams, OUT);
const fromUrl = () => pickScenario(new URLSearchParams(location.search), sources);
// The scenario on the page. A selector changes it without reloading the page
// (show, at the end).
let scenario = fromUrl();
// ?debug=1 shows the events as they happen, and stays on from one scenario
// to the next.
const DEBUG = new URLSearchParams(location.search).has("debug");

function renderSelectors() {
  const debugToo = (options) => options.map((o) => ({ ...o, href: o.href + (DEBUG ? "&debug=1" : "") }));
  const { path, scenario: ads } = selectors(scenario, sources);
  drawSelectors({ path: debugToo(path), scenario: debugToo(ads) });
}

function onEvent(text, kind) {
  if (DEBUG) drawEvent($("video").currentTime, text, kind);
}
const log = ({ text, kind }) => onEvent(text, kind);

// The state of the page (pagestate.js): the one place that says whether the
// page is on the programme, checking an ad or showing a verdict. Everything
// the page draws reads it in render(); nothing else decides it.
let state = START;
// A result the page can't work out or draw must not pass in silence. Caught
// here, not where the check ends: one that ends before its ad is worked out
// when the ad starts.
function dispatch(event) {
  try {
    state = next(state, event);
    render(state);
  } catch (e) {
    console.error(e);
    notice("Couldn't check the ad: the page failed to show the result");
    onEvent(`Page: couldn't show the result: ${e.message}`, "bad");
  }
}

// The video's numbers for the overlay, once the player exists (showControls)
let videoNow = () => ({ bar: null, interstitial: false });
// The path is the selector's; a ?src= stream is no scenario, so there it is
// the way its last ad came.
let cameAsInterstitial = false;
const pathNow = () => scenario.path ?? (cameAsInterstitial ? "sgai" : "ssai");

// The phase is on the page's root for the styles, and with ?debug=1 it is a
// line of the events.
let shown = { phase: null, last: null };
function render(s) {
  window.__page = s;
  document.querySelector(".page").dataset.phase = s.phase;
  drawOverlay(overlay(s, videoNow()));
  drawJourney(journey(s, pathNow()));
  // Opening or closing the panel is not news for the events
  if (s.phase === shown.phase && s.last === shown.last) return;
  shown = s;
  pageLines(s).forEach(log);
}

$("steps-toggle").addEventListener("click", () => openSteps($("steps").hidden));

// The CR icon closes and reopens the panel; so does Escape, from the icon or
// from inside the panel, and the focus goes back to the icon.
$("cr").addEventListener("click", () => dispatch(panelToggled()));
for (const id of ["cr", "credentials"]) {
  $(id).addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || $("credentials").hidden) return;
    dispatch(panelToggled());
    $("cr").focus();
  });
}

// The checks start when the ad is read, before it plays (checks.js: the
// signature check and the HAND registry check, in parallel). Their result is
// what the page shows: the state keeps one that arrives before its ad starts,
// and the CR icon says "checking" for as long as the checks take. It is kept
// on the ad too (ad.checks), and with ?debug=1 it is a line of the events.
const checking = new WeakSet(); // the ads whose checks started
function onRead(ad) {
  if (ad.error || checking.has(ad)) return;
  checking.add(ad);
  checkAd(ad, { base: OUT }).then((r) => {
    ad.checks = r;
    dispatch(checkFinished(ad, r));
    log(checksLine(ad, r));
  });
}

// The ads as the player reported them. With ?debug=1 each one is a line of
// the events.
window.__ads = [];
function onAd(ad) {
  window.__ads.push(ad);
  // The checks usually started already, when the ad was read
  onRead(ad);
  cameAsInterstitial = videoNow().interstitial;
  dispatch(adStarted(ad));
  log(adLine(ad));
}

// The page's own controls. What the bar shows, and where a seek on it goes,
// is timeline.js: the programme's bar, or the ad's while an ad plays, the
// same on both paths. A seek only sets the video's time: the seek guard
// (SSAI) or hls.js (SGAI) decides whether the ad can be left.
function showControls(video, player) {
  const now = () => ({ time: video.currentTime, duration: video.duration, breaks: player.breaks,
                       interstitial: player.interstitial(), replaced: player.replaced() });
  // The ad's clock in its chip follows the bar
  videoNow = () => {
    const v = now();
    return { bar: timeline(v), interstitial: v.interstitial };
  };
  function renderBar() {
    const view = videoNow();
    const over = overlay(state, view);
    if (over) drawChips(over.chips);
    drawBar(view.bar, video.paused);
  }
  const toggle = () => (video.paused ? video.play() : video.pause());
  $("play").addEventListener("click", toggle);
  video.addEventListener("click", toggle);
  $("seek").addEventListener("input", () => { video.currentTime = seekTarget(now(), Number($("seek").value)); });
  // The sound: on when the page loads, and it stays as the viewer left it
  // from one scenario to the next (the video element is the same)
  const showSound = () => drawSound(video.muted);
  $("mute").addEventListener("click", () => { video.muted = !video.muted; });
  video.addEventListener("volumechange", showSound);
  showSound();
  for (const type of ["timeupdate", "durationchange", "play", "pause", "seeking", "seeked", "ended", "emptied"]) {
    video.addEventListener(type, renderBar);
  }
  $("controls").hidden = false;
  renderBar();
}

$("debug").hidden = !DEBUG;
// Without the schemes no ID can be read, so no stream is loaded: an ad would
// play with nothing said about it. The script stops here, and the selectors
// stay plain links: picking an option loads the page again.
const schemes = await loadSchemes("../ids.json").catch((e) => {
  renderSelectors();
  render(state);
  notice("Couldn't load what the player needs to check the talent IDs. Reload the page to try again.");
  throw e;
});
$("video").addEventListener("loadeddata", () => loading(false));
const player = createPlayer($("video"), {
  schemes, onRead, onAd, onEvent,
  // A notice about an ad goes away with it
  onAdEnd: () => { notice(""); dispatch(adEnded()); },
  // The ad's segments carry IDs too: the page compares them with the playlist's
  onSegments: (ad) => dispatch(segmentsRead(ad)),
  onFatal: () => loading(false),
});
showControls($("video"), player);

// Puts one scenario on the page: the one of the URL when the page opens, and
// then each one picked in a selector or reached with back / forward. Only the
// player loads again. What the page showed of the stream before goes back to
// the start; a check of that stream still running finds its ad gone
// (pagestate.js) and shows nothing.
function show(picked) {
  scenario = picked;
  renderSelectors();
  // The new stream waits for the viewer's play, like the page when it opens
  $("video").pause();
  loading(Boolean(scenario.src));
  // The player first, so the video's time is the new stream's in the events
  if (scenario.src) player.load(scenario.src);
  else player.unload();
  // After the player: unloading an ad may end it, which clears the notice
  notice(scenario.src ? "" : "No stream for this scenario");
  window.__hls = player.hls;
  $("events").replaceChildren();
  window.__ads = [];
  cameAsInterstitial = false;
  shown = { phase: null, last: null };
  // The steps close: the ones left open were the other scenario's
  openSteps(false);
  dispatch(reset());
}

// A selector's option is a link, so it opens in a new tab like any other. A
// plain click stays on the page: the URL changes and the scenario is shown.
for (const nav of [$("path"), $("scenario")]) {
  nav.addEventListener("click", (e) => {
    const link = e.target.closest("a");
    if (!link || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (link.getAttribute("aria-current") !== "true") {
      history.pushState(null, "", link.href);
      show(fromUrl());
    }
    // The options were drawn again: the focus stays on the one picked
    nav.querySelector('[aria-current="true"]')?.focus();
  });
}
addEventListener("popstate", () => show(fromUrl()));

show(scenario);
