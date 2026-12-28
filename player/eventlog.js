// eventlog.js — the lines of the Events list, which the page shows with
// ?debug=1. No DOM. A line is {text, kind}: kind is "ad", "bad" (red) or
// undefined (plain).

import { typeLabel } from "./handtypes.js";
import { judge } from "./verdict.js";

const fact = (v, yes, no) => (v === true ? yes : v === false ? no : "?");

// The checks' result for one ad (checks.js): the signature, the permission,
// and per ID whether it is the signed one and whether HAND has it (? when not
// known), then the reasons.
function summary(r) {
  const ids = Object.entries(r.ids).map(([type, f]) =>
    `${typeLabel(type)} ${fact(f.match, "= signed", "≠ signed")}, ${fact(f.inHand, "in HAND", "not in HAND")}`);
  return [`signature ${r.signature}`, `permission ${r.permission}`, ...ids].join("; ")
    + (r.problems.length ? ` (${r.problems.join("; ")})` : "");
}

// "couldn't check" is not a failure: plain style, not red
const KIND = { verified: "ad", notVerified: "bad", couldntCheck: undefined };

// The kind follows the verdict on the ad as it is now: its segments may not
// have been read yet. If they disagree later, the page's own line says so.
export const checksLine = (ad, result) =>
  ({ text: `Checks: ${summary(result)}`, kind: KIND[judge(ad, result).verdict] });

// An ad that starts playing, as the player reported it
export function adLine(ad) {
  if (ad.error) return { text: `Ad unreadable (${ad.path}): ${ad.error}`, kind: "bad" };
  const eidr = ad.eidr ? `, content EIDR ${ad.eidr}` : "";
  return { text: `Ad (${ad.path}): Ad-ID ${ad.adId ?? "—"}, HAND ${JSON.stringify(ad.hand)}${eidr}`, kind: "ad" };
}

// What the page's state (pagestate.js) says, then each of its problems
export function pageLines({ phase, ad, last, problems }) {
  const said = last && (ad ? `${last.delivery.sentence} ${last.check.sentence}` : last.check.after);
  return [
    { text: `Page: ${phase}${said ? `. ${said}` : ""}`, kind: phase === "notVerified" ? "bad" : undefined },
    ...problems.map((problem) => ({ text: `Check: ${problem}`, kind: "bad" })),
  ];
}
