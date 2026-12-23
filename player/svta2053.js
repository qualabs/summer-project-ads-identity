// svta2053.js — reads the SVTA2053 signal of CONTRACTS.md contract 3.
//
// An EXT-X-DATERANGE whose CLASS is one of CLASSES carries the payload in
// X-AD-CREATIVE-SIGNALING: base64 of {"version": 1, "identifiers": [...]}.
// Identifiers are matched by scheme, never by position; unknown schemes are
// ignored (contract 3), and a scheme that appears twice makes the payload
// unreadable rather than picking one value. The HAND schemes come from ids.json (nothing here
// hardcodes them).

// The normative CLASS (what we write), the one in the spec's examples, and
// the one MediaTailor emits ("sva", the SVTA's former name).
export const CLASSES = [
  "urn:svta:advertising-wg:ad-creative-signaling",
  "urn:svta:advertising-wg:ad-id-signaling",
  "urn:sva:advertising-wg:ad-id-signaling",
];
export const ATTRIBUTE = "X-AD-CREATIVE-SIGNALING";

export function isSignal(dateRange) {
  return CLASSES.includes(dateRange.class) && Boolean(dateRange.attr?.[ATTRIBUTE]);
}

// Decode one payload. Throws on anything that isn't a version 1 payload with
// identifiers: vast-2-sgai's asset list uses the same attribute name for a
// version 2 tracking object, which is not this signal.
export function decode(b64) {
  const obj = parse(b64);
  // MediaTailor writes one identifier, the Ad-ID, and copies the VAST's
  // creative_signaling extension into its custom_vast_data. Ours is a payload
  // of the same shape with the HAND IDs: its identifiers join the list.
  // Anything else in there is another ad server's data, and is ignored.
  const carried = [];
  for (const i of obj.identifiers) {
    if (!i.custom_vast_data) continue;
    let inner;
    try { inner = parse(i.custom_vast_data); } catch { continue; }
    carried.push(...inner.identifiers);
  }
  return { ...obj, identifiers: [...obj.identifiers, ...carried] };
}

function parse(b64) {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const obj = JSON.parse(new TextDecoder().decode(bytes));
  if (obj.version !== 1 || !Array.isArray(obj.identifiers)) {
    throw new Error(`not a version 1 payload with identifiers (version ${obj.version})`);
  }
  for (const i of obj.identifiers) {
    if (!i.scheme || !i.value) throw new Error("identifier without scheme or value");
  }
  return obj;
}

// The schemes of ids.json, at url. Throws when they can't be had: without them
// no ID can be read, so the page has to say so rather than play on.
export async function loadSchemes(url, fetchImpl = fetch) {
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const schemes = (await res.json())?.svta2053?.schemes;
  if (!Object.keys(schemes ?? {}).length) throw new Error(`${url} has no SVTA2053 schemes`);
  return schemes;
}

// schemes: ids.json's svta2053.schemes, e.g. {ad_id: "urn:smpte:…", type01: "urn:hand-id:type01"}
// Returns {adId, hand: {type01, type02, type04}, eidr}: eidr is the EIDR of
// the programme the ad plays in, not an ID of the ad. Throws on a repeated scheme:
// the permission check must not run on an ID chosen arbitrarily.
export function byScheme(identifiers, schemes) {
  const kindOf = Object.fromEntries(Object.entries(schemes).map(([k, v]) => [v, k]));
  const out = { adId: null, hand: {}, eidr: null };
  const seen = new Set();
  for (const { scheme, value } of identifiers) {
    if (seen.has(scheme)) throw new Error(`scheme ${scheme} appears more than once`);
    seen.add(scheme);
    const kind = kindOf[scheme];
    if (kind === "ad_id") out.adId = value;
    else if (kind === "eidr") out.eidr = value;
    else if (kind?.startsWith("type")) out.hand[kind] = value;
  }
  return out;
}
