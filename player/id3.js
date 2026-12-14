// id3.js — the HAND IDs inside the ad's segments.
//
// ad-packaging/id3ts.py writes the ad's SVTA2053 payload (contract 3: the
// same base64 as the playlist's X-AD-CREATIVE-SIGNALING) into every segment
// as an ID3 TXXX frame with that attribute's name as its description. hls.js
// demuxes it and hands the frames over on FRAG_PARSING_METADATA as samples
// ({pts, data: Uint8Array, type}); this reads them. The payload is decoded
// by svta2053.js, as the playlist's is: one format, two carriers.
//
// No hls.js and no DOM here.

import { ATTRIBUTE, byScheme, decode } from "./svta2053.js";

export const DESCRIPTION = ATTRIBUTE;

const syncsafe = (d, i) => (d[i] << 21) | (d[i + 1] << 14) | (d[i + 2] << 7) | d[i + 3];
const plain = (d, i) => ((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0;
const isId3 = (d, i) => d[i] === 0x49 && d[i + 1] === 0x44 && d[i + 2] === 0x33; // "ID3"

// One TXXX body: encoding, description, NUL, value. UTF-8 or Latin-1 only:
// nobody in this chain writes UTF-16.
function txxx(body) {
  const encoding = body[0];
  if (encoding !== 0 && encoding !== 3) return null;
  const nul = body.indexOf(0, 1);
  if (nul < 0) return null;
  const text = new TextDecoder(encoding === 3 ? "utf-8" : "latin1");
  let end = body.length;
  while (end > nul + 1 && body[end - 1] === 0) end--;
  return { description: text.decode(body.subarray(1, nul)), value: text.decode(body.subarray(nul + 1, end)) };
}

// The TXXX frames of the ID3 tags in data: [{description, value}]
export function parseTxxx(data) {
  const out = [];
  let i = 0;
  while (i + 10 <= data.length && isId3(data, i)) {
    const version = data[i + 3];
    const end = Math.min(i + 10 + syncsafe(data, i + 6), data.length);
    let j = i + 10;
    while (j + 10 <= end && data[j] !== 0) {
      const id = String.fromCharCode(...data.subarray(j, j + 4));
      const size = version === 4 ? syncsafe(data, j + 4) : plain(data, j + 4);
      if (id === "TXXX") {
        const frame = txxx(data.subarray(j + 10, j + 10 + size));
        if (frame) out.push(frame);
      }
      j += 10 + size;
    }
    i = end;
  }
  return out;
}

// The IDs a segment carries, from the samples hls.js gave for it:
//   {payload, adId, hand, eidr}   as an ad read from the playlist has them
//   {error}                       a payload of ours that doesn't decode
//   null                          no payload of ours in the segment
export function segmentIds(samples, schemes) {
  const value = samples.flatMap((s) => parseTxxx(s.data)).find((f) => f.description === DESCRIPTION)?.value;
  if (value === undefined) return null;
  try {
    const payload = decode(value);
    return { payload, ...byScheme(payload.identifiers, schemes) };
  } catch (e) {
    return { error: e.message };
  }
}
