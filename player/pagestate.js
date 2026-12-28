// pagestate.js — what the page shows, from what the player reports.
//
// The overlay on the video, the Content Credentials panel and the "How the
// IDs travel" section all read one state, so they can't disagree, and none
// of them shows a result the player has not reached. The page gives each
// thing that happens to next(state, event) and draws the state it returns.
//
// No DOM and no hls.js here. A state is
//   phase      "programme"     programme content, no ad yet
//              "checking"      an ad is playing and its check is running
//              "verified"      an ad is playing and every check passed
//              "notVerified"   an ad is playing and a check failed
//              "couldntCheck"  an ad is playing, nothing failed, but a check
//                              could not run: neither of the two above
//              "adEnded"       back to the programme after an ad
//   ad         the ad that is playing, as adreader.js gave it to onAd, or null
//   ids        its HAND IDs, one row per type the stream or the manifest
//              has: {type, label, id, result, signed, segment, notInSegments}. result is
//              null while the check runs, then MATCH, NOT_IN_HAND, DIFFERS
//              or COULDNT_CHECK; signed is the signed ID of a row that
//              differs, when the check knows it; segment is the ID the ad's
//              segments carry when it is not the playlist's, null when they
//              agree or have no ID to show; notInSegments is true when the
//              segments carry IDs, but none of a type the playlist has
//   signature  the manifest's signature: "valid", "invalid" or "unknown";
//              null until the check finishes
//   manifest   {signer, issuedOn, app} of the manifest, each a value or null
//   problems   the checks' reasons, as they gave them
//   last       what the last ad checked came to, kept after the ad ends so
//              the "How the IDs travel" section stays as it was; null until a
//              check finishes, and again while the next ad is being checked,
//              so no failure shows before a check:
//                verdict   "verified", "notVerified" or "couldntCheck"
//                count     how many HAND IDs the ad had; 0 if unreadable
//                signature the manifest's signature, as above ("unknown"
//                          for an unreadable ad: nothing was checked). Here
//                          too because the state's own is cleared with the ad
//                banner    the panel's sentence
//                delivery  {state, sentence, chip}: did the IDs travel intact
//                          (milestone 2, steps 4 and 5). state is "kept",
//                          "changed" or "unknown"
//                check     {sentence, after, step: {text, note, chip}}:
//                          milestone 3 during the ad and after it, and step 6
//   results    the checks that finished in this stream, {ad, result}: one
//              that finishes before its ad starts is there when it does,
//              and an ad played again shows the result it had
//   panelOpen  whether the Content Credentials panel shows once the check
//              is done. Open for every ad, so it shows by itself; the CR
//              icon closes and reopens it, but not while the check runs
//
// What a check's result has, and how it becomes rows and a verdict, is
// verdict.js; the sentences are sentences.js.

import { outcomeOf, UNREADABLE } from "./sentences.js";
import { judge, waitingRows } from "./verdict.js";

export const START = Object.freeze({
  phase: "programme", ad: null, ids: [], signature: null, manifest: null, problems: [], last: null, results: [],
  panelOpen: true,
});

// The events. The ad is the object onAd got: a result is matched to its ad
// by that object, since two ads may carry the same IDs.
export const adStarted = (ad) => ({ type: "adStarted", ad });
export const checkFinished = (ad, result) => ({ type: "checkFinished", ad, result });
export const adEnded = () => ({ type: "adEnded" });
export const panelToggled = () => ({ type: "panelToggled" }); // a click on the CR icon
export const reset = () => ({ type: "reset" }); // a new stream
export const segmentsRead = (ad) => ({ type: "segmentsRead", ad }); // ad.segments was just read

// The ad is playing and its check is done
function checked(state, result) {
  const judged = judge(state.ad, result);
  const { error } = state.ad.segments ?? {};
  return {
    ...state, phase: judged.verdict, ids: judged.rows,
    signature: result.signature, manifest: result.manifest ?? null,
    problems: [...(result.problems ?? []), ...(error ? [`the IDs in the segments couldn't be read: ${error}`] : [])],
    last: outcomeOf(judged, result.signature),
  };
}

const NO_AD = { ad: null, ids: [], signature: null, manifest: null, problems: [] };

const resultOf = (state, ad) => state.results.find((e) => e.ad === ad);

// The first time or again (adreader.js gives an ad again when it plays again)
function onAdStarted(state, { ad }) {
  const done = resultOf(state, ad);
  const playing = { ...state, ...NO_AD, phase: "checking", ad, ids: waitingRows(ad), last: null, panelOpen: true };
  if (ad.error) return { ...playing, phase: UNREADABLE.verdict, ids: [], last: UNREADABLE };
  return done ? checked(playing, done.result) : playing;
}

// Each result is kept for the stream: checks start when the IDs are read,
// ahead of the ad, and an ad played again is not checked again. An ad has
// one result: a second changes nothing.
function onCheckFinished(state, { ad, result }) {
  if (resultOf(state, ad)) return state;
  const kept = { ...state, results: [...state.results, { ad, result }] };
  return state.ad === ad && state.phase === "checking" ? checked(kept, result) : kept;
}

// The ad's segments were read. The ad playing gets its rows again: worked
// out with them if its check is done, or listed while it runs.
function onSegmentsRead(state, { ad }) {
  if (state.ad !== ad || ad.error) return state;
  const done = resultOf(state, ad);
  if (done) return checked(state, done.result);
  return state.phase === "checking" ? { ...state, ids: waitingRows(ad) } : state;
}

const onAdEnded = (state) => (state.ad ? { ...state, ...NO_AD, phase: "adEnded" } : state);

// The CR icon is there only while an ad plays. While the check runs there
// is no panel to close: a click then must not keep it from opening by itself.
const onPanelToggled = (state) =>
  (state.ad && state.phase !== "checking" ? { ...state, panelOpen: !state.panelOpen } : state);

const HANDLERS = {
  adStarted: onAdStarted,
  checkFinished: onCheckFinished,
  adEnded: onAdEnded,
  segmentsRead: onSegmentsRead,
  panelToggled: onPanelToggled,
  reset: () => START,
};

// The state after an event. The state given is left as it was.
export function next(state, event) {
  const handler = HANDLERS[event.type];
  if (!handler) throw new Error(`unknown event: ${event.type}`);
  return handler(state, event);
}
