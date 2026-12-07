// pagestate.js — what the page shows, from what the player reports.
//
// The overlay on the video, the Content Credentials panel and the "How the
// IDs travel" section all read one state, so they can't disagree, and none
// of them shows a result the player has not reached. The page gives each
// thing that happens to next(state, event) and draws the state it returns.
//
// No DOM and no hls.js here. A state is
//   phase    "programme"    programme content, no ad yet
//            "checking"     an ad is playing and its check is running
//            "verified"     an ad is playing, every ID is the signed one
//            "notVerified"  an ad is playing, an ID is not the signed one
//            "adEnded"      back to the programme after an ad
//   ad       the ad that is playing, as adreader.js gave it to onAd, or null
//   ids      its HAND IDs, one row per ID it carries, by type:
//            {type, label, id, result, signed}. result is null while the
//            check runs, then "Match" or "Differs"; signed is the signed ID
//            of a row that differs, when the check knows it
//   verdict  the check's result in one sentence, or null
//   last     the result of the last ad checked, {verified, sentence}, kept
//            after the ad ends; null until a check finishes, and again while
//            the next ad is being checked, so no failure shows before a check
//   early    results of checks that finished before their ad started
//
// A check's result is {differs}: the types whose ID is not the signed one,
// each with the signed ID, or null when the check does not know it.

export const START = Object.freeze({ phase: "programme", ad: null, ids: [], verdict: null, last: null, early: [] });

// The events. The ad is the object onAd got: a result is matched to its ad
// by that object, since two ads may carry the same IDs.
export const adStarted = (ad) => ({ type: "adStarted", ad });
export const checkFinished = (ad, result) => ({ type: "checkFinished", ad, result });
export const adEnded = () => ({ type: "adEnded" });
export const reset = () => ({ type: "reset" }); // a new stream

const label = (type) => `Type ${type.slice("type".length)}`;
const types = (ad) => Object.keys(ad.hand ?? {}).sort();

const rows = (ad) =>
  types(ad).map((type) => ({ type, label: label(type), id: ad.hand[type], result: null, signed: null }));

const checkedRow = (differs) => (row) => (row.type in differs
  ? { ...row, result: "Differs", signed: differs[row.type] ?? null }
  : { ...row, result: "Match" });

const ids = (n) => (n === 1 ? "1 ID" : `${n} IDs`);

function sentences(checked) {
  const differing = checked.filter((r) => r.result === "Differs").length;
  if (!differing) {
    return { verdict: `All ${ids(checked.length)} match what was signed`,
             last: `Last ad: all ${ids(checked.length)} matched what was signed` };
  }
  return { verdict: `${ids(differing)} ${differing === 1 ? "does" : "do"} not match what was signed. Not verified`,
           last: `Last ad: ${ids(differing)} did not match. Not verified` };
}

const UNREADABLE = {
  verdict: "The ad's talent IDs could not be read. Not verified",
  last: "Last ad: its talent IDs could not be read. Not verified",
};

// The ad is playing and its check is done
const withVerdict = (state, verified, said, ids) => ({
  ...state, phase: verified ? "verified" : "notVerified", ids,
  verdict: said.verdict, last: { verified, sentence: said.last },
});

function checked(state, result) {
  const done = state.ids.map(checkedRow(result.differs));
  return withVerdict(state, done.every((r) => r.result === "Match"), sentences(done), done);
}

function onAdStarted(state, { ad }) {
  const early = state.early.find((e) => e.ad === ad);
  const playing = { ...state, phase: "checking", ad, ids: rows(ad), verdict: null, last: null,
                    early: state.early.filter((e) => e !== early) };
  // Nothing to check: there are no IDs to compare with the signed ones
  if (ad.error) return withVerdict(playing, false, UNREADABLE, []);
  return early ? checked(playing, early.result) : playing;
}

// A result for an ad that is not playing is kept for when it starts: checks
// start when the IDs are read, ahead of the ad. The result of an ad that
// already ended is kept too and never used: adreader.js gives each ad once.
function onCheckFinished(state, { ad, result }) {
  if (state.ad !== ad) return { ...state, early: [...state.early, { ad, result }] };
  return state.phase === "checking" ? checked(state, result) : state;
}

const onAdEnded = (state) =>
  (state.ad ? { ...state, phase: "adEnded", ad: null, ids: [], verdict: null } : state);

const HANDLERS = {
  adStarted: onAdStarted,
  checkFinished: onCheckFinished,
  adEnded: onAdEnded,
  reset: () => START,
};

// The state after an event. The state given is left as it was.
export function next(state, event) {
  const handler = HANDLERS[event.type];
  if (!handler) throw new Error(`unknown event: ${event.type}`);
  return handler(state, event);
}

// The check, until the player's real ones exist: the signed ad matches, the
// tampered one has one ID that differs (the last type it carries, which is
// the one ad packaging changes by default). The signed ID is not known here:
// it comes from the manifest, which only the real check reads.
export function mockCheck(ad, delivered) {
  const last = types(ad).at(-1);
  return { differs: delivered === "tampered" && last ? { [last]: null } : {} };
}
