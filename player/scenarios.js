// The four demo scenarios: an ad path (SSAI or SGAI) and the ad delivered
// through it (the signed one or the tampered one). Which stream each one
// loads, which one the page's URL asks for, and what the page's two selectors
// show. No DOM here, so it runs under Node's test runner.

// In the order the selectors show them. The first path that has a stream is
// the one the page opens on.
const PATHS = [["ssai", "SSAI"], ["sgai", "SGAI"]];
const ADS = [["legit", "Signed ad"], ["tampered", "Tampered ad"]];
const DEFAULT_AD = ADS[0][0];

const oneOf = (options, value) => (options.some(([key]) => key === value) ? value : null);
// SGAI has a stream for every ad (scenarioSources), so one is always found.
const firstPathWith = (sources, ad) => PATHS.find(([path]) => sources[path][ad])[0];

// streams: the page's streams.json ({"ssai": {"legit": url, "tampered": url}},
// written by infra/upload.sh; {} without it). out: where the pipeline's
// output is, seen from the page.
export function scenarioSources(streams, out) {
  return {
    // MediaTailor: the ad stitched into the stream
    ssai: { ...streams.ssai },
    // sgai/make_sgai.py: the content playlist plus an interstitial (vast-2-sgai)
    sgai: { legit: `${out}/sgai/legit.m3u8`, tampered: `${out}/sgai/tampered.m3u8` },
  };
}

// What the page loads. ?src=<url> is none of the scenarios: path and ad are
// null. A scenario asked for by name that has no stream has src null.
export function pickScenario(params, sources) {
  const src = params.get("src");
  if (src) return { path: null, ad: null, src };
  const ad = oneOf(ADS, params.get("ad")) ?? DEFAULT_AD;
  const path = oneOf(PATHS, params.get("path")) ?? firstPathWith(sources, ad);
  return { path, ad, src: sources[path][ad] ?? null };
}

// The options of the two selectors. Each one is a link to the scenario that
// differs from the current one in that selector only.
export function selectors(current, sources) {
  const ad = current.ad ?? DEFAULT_AD;
  const path = current.path ?? firstPathWith(sources, ad);
  const option = (label, toPath, toAd, isCurrent) => ({
    label,
    href: `?path=${toPath}&ad=${toAd}`,
    current: isCurrent,
    available: Boolean(sources[toPath][toAd]),
  });
  return {
    path: PATHS.map(([key, label]) => option(label, key, ad, key === current.path)),
    ad: ADS.map(([key, label]) => option(label, path, key, key === current.ad)),
  };
}
