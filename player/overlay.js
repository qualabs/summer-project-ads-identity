// overlay.js — what is drawn over the video while an ad plays: the chips,
// the CR icon and the Content Credentials panel.
//
// It only words and arranges what the page state (pagestate.js) already
// decided: no result is worked out here. No DOM, so it runs under Node's
// test runner; index.html draws what overlay() returns.
//
//   overlay(state, video) → null on programme content, or
//     chips  [{kind, text, id?}]: the ad's clock, its path and its Ad-ID
//     icon   {state, label, expanded}: the CR icon. state is the phase:
//            "checking", "verified", "notVerified" or "couldntCheck"
//     panel  null while the check runs or when the viewer closed it, or
//            {banner, signer, issuedOn, app, signature, rows}
//     announce  the verdict in words for a screen reader, once the check
//            finishes; "" before. The same with the panel open or closed
//
// video is {bar, interstitial}: the control bar as timeline.js gives it, and
// whether an interstitial has the video (SGAI).
//
// A tone is how a result looks: "ok" (teal), "bad" (red), "neutral" (grey:
// the check could not run) or "plain".

import { COULDNT_CHECK, MATCH } from "./pagestate.js";
import { clock } from "./timeline.js";

const TONE = { verified: "ok", notVerified: "bad", couldntCheck: "neutral" };
const ICON = {
  checking: "checking this ad",
  verified: "verified",
  notVerified: "not verified",
  couldntCheck: "could not be checked",
};
const SIGNATURE = {
  valid: { text: "Valid", tone: "plain" },
  invalid: { text: "Not valid", tone: "bad" },
  unknown: { text: COULDNT_CHECK, tone: "neutral" },
};

// --- The chips

// The clock is the ad's own bar. An ad the bar does not follow (SSAI with no
// position in the video) has none.
const adClock = (bar) => (bar?.mode === "ad" ? `Ad · ${clock(bar.position)} / ${clock(bar.duration)}` : "Ad");

function chips(ad, { bar, interstitial }) {
  return [
    { kind: "clock", text: adClock(bar) },
    { kind: "path", text: interstitial ? "SGAI · HLS Interstitial" : "SSAI · MediaTailor" },
    // Not in the panel: the Ad-ID is not in the signed manifest
    ...(ad.adId ? [{ kind: "adId", text: "Ad-ID", id: ad.adId }] : []),
  ];
}

// --- The panel

const DATE = { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" };

// "Jan 1, 2026" for a date the manifest gives; anything else as it is
function day(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-US", DATE);
}

// Why the manifest's values are not shown, when they are not: nothing it
// claims is shown unless its signature is valid.
const WITHHELD = { invalid: "Signature not valid", unknown: "Manifest not read" };

function manifestValue(signature, value, format = (v) => v) {
  if (signature !== "valid") return { text: WITHHELD[signature] ?? WITHHELD.unknown, missing: true };
  return value ? { text: format(value), missing: false } : { text: "Not in the manifest", missing: true };
}

const rowTone = (result) => (result === MATCH ? "ok" : result === COULDNT_CHECK ? "neutral" : "bad");

// Each ID is a link to its HAND record. An ID the producer signed that the
// stream does not carry has none. segment: {id, text}, what the ad's segments
// carry when they disagree with the playlist (id is null when it is nothing),
// or null.
function segmentLine({ segment, notInSegments }) {
  if (notInSegments) return { id: null, text: "Not in the segments" };
  return segment ? { id: segment, text: "In the segments" } : null;
}

const row = ({ label, id, result, signed, ...segments }) => ({
  label, id: id ?? "Not in the stream", href: id ? `https://doi.org/${id}` : null,
  result, tone: rowTone(result), signed, segment: segmentLine(segments),
});

function panel(state) {
  const manifest = state.manifest ?? {};
  const signature = state.signature ?? "unknown";
  return {
    banner: { tone: TONE[state.last.verdict], text: state.last.banner },
    signer: manifestValue(signature, manifest.signer),
    issuedOn: manifestValue(signature, manifest.issuedOn, day),
    app: manifestValue(signature, manifest.app),
    signature: SIGNATURE[signature],
    rows: state.ids.map(row),
  };
}

export function overlay(state, video) {
  if (!state.ad) return null;
  const shown = Boolean(state.last) && state.panelOpen;
  const label = `Content Credentials: ${ICON[state.phase]}`;
  return {
    chips: chips(state.ad, video),
    icon: { state: state.phase, label, expanded: shown },
    panel: shown ? panel(state) : null,
    announce: state.last ? `${label}. ${state.last.banner}` : "",
  };
}
