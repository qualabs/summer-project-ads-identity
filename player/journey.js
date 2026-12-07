// journey.js — the "How the IDs travel" section: three milestones in plain
// language and the six technical steps behind them.
//
// It only words and arranges what the page state (pagestate.js) already
// decided: the delivery and the check are state.last, and until a check
// finishes there is none, so nothing here can show a failure early. No DOM,
// so it runs under Node's test runner; index.html draws what journey()
// returns.
//
//   journey(state, path) → {milestones, steps}
//     milestones  [{title, text, tone}] × 3: signed, delivered, checked
//     steps       [{n, title, text, carry, chip, tone}] × 6. carry is what
//                 holds the IDs at that step
//   path is "ssai" or "sgai": the fourth and fifth steps differ.
//
// A tone is "ok" (teal), "bad" (red) or "wait" (grey, with a clock): not
// reached yet, or it could not be checked.
//
// The first milestone and the first three steps are the signing side. They
// do not depend on the delivery, so they are "ok" from the start. Once a
// check has read the manifest they follow its signature, as the Content
// Credentials panel does: the two can't disagree about the same ad.

const PATHS = {
  ssai: {
    name: "SSAI",
    step4: ["MediaTailor", "Stitches the ad into the stream on the server and copies the IDs along.", "custom_vast_data"],
    step5: "The IDs sit in the stitched playlist the player loads.",
  },
  sgai: {
    name: "SGAI",
    step4: ["vast-2-sgai", "Turns the VAST into an HLS Interstitial. The player fetches the ad itself.", "asset list → ad playlist"],
    step5: "The IDs sit in the playlist of the ad, loaded for the interstitial.",
  },
};

const DELIVERY_TONE = { kept: "ok", changed: "bad", unknown: "wait" };
const VERDICT_TONE = { verified: "ok", notVerified: "bad", couldntCheck: "wait" };

const ids = (n) => (n === 1 ? "1 ID" : `${n} IDs`);

// With no result to show: no ad yet, the ad is here and being checked, or
// the ad ended before its check finished
const PENDING = {
  delivery: { text: "The ad has not reached the player yet.", chip: "Pending", tone: "wait" },
  check: {
    text: "Runs when the ad break starts.", chip: "Waiting", tone: "wait",
    step: "Reads the IDs and compares them with the signed manifest.", carry: "received vs signed",
  },
};
const CHECKING = {
  delivery: { ...PENDING.delivery, text: "The ad reached the player. Its IDs are being checked." },
  check: { ...PENDING.check, text: "Checking the IDs of this ad." },
};

const UNCHECKED = {
  delivery: { ...PENDING.delivery, text: "The last ad reached the player.", chip: "Not checked" },
  check: { ...PENDING.check, text: "Last ad: it ended before its check finished.", chip: "Not checked" },
};

function waiting(state) {
  if (state.ad) return CHECKING;
  return state.phase === "adEnded" ? UNCHECKED : PENDING;
}

// The delivery and the check as the section shows them. After the ad, the
// check's sentence says it is the last ad's.
function results(state) {
  const { last } = state;
  if (!last) return waiting(state);
  return {
    delivery: { text: last.delivery.sentence, chip: last.delivery.chip, tone: DELIVERY_TONE[last.delivery.state] },
    check: {
      text: state.ad ? last.check.sentence : last.check.after, chip: last.check.step.chip,
      tone: VERDICT_TONE[last.verdict], step: last.check.step.text, carry: last.check.step.note,
    },
  };
}

const SEALED = "The talent IDs are sealed inside the ad.";

// The signing side: green until a check says otherwise, then what the
// manifest's signature is. Its chip is how many IDs, once a valid one says so.
function signing(last) {
  if (!last) return { text: SEALED, chip: "Signed", tone: "ok" };
  if (last.signature === "invalid") return { text: "The manifest's signature is not valid.", chip: "Not valid", tone: "bad" };
  if (last.signature !== "valid") {
    return { text: "The manifest's signature could not be checked.", chip: "Couldn't check", tone: "wait" };
  }
  return { text: SEALED, chip: last.count ? ids(last.count) : "Signed", tone: "ok" };
}

export function journey(state, path) {
  const { name, step4, step5 } = PATHS[path];
  const { delivery, check } = results(state);
  const signed = signing(state.last);
  const sealed = { chip: signed.chip, tone: signed.tone };
  const travelling = { chip: delivery.chip, tone: delivery.tone };
  const step = (n, title, text, carry, look) => ({ n, title, text, carry, ...look });
  return {
    milestones: [
      { title: "Signed by the producer", text: signed.text, tone: signed.tone },
      { title: `Delivered through ${name}`, text: delivery.text, tone: delivery.tone },
      { title: "Checked in the player", text: check.text, tone: check.tone },
    ],
    steps: [
      step(1, "Signed ad", "The producer signs the mezzanine. The talent IDs are inside the C2PA manifest.", "C2PA manifest", sealed),
      step(2, "Bridge", "Verifies the signature and extracts the IDs. No valid signature, no ad.", "hand_ids.json", sealed),
      step(3, "Ad server", "Builds the VAST from the bridge output. It never opens the video.", "VAST <Extension>", sealed),
      step(4, ...step4, travelling),
      step(5, "Playlist signal", step5, "EXT-X-DATERANGE", travelling),
      step(6, "Player", check.step, check.carry, { chip: check.chip, tone: check.tone }),
    ],
  };
}
