// The six demo scenarios: an ad path (SSAI or SGAI) and what happened to the
// ad's HAND IDs (nothing, one that HAND does not have, one swapped on the
// way). Which stream each one loads, which one the page's URL asks for, and
// what the page's two selectors show. No DOM here, so it runs under Node's
// test runner.

// In the order the selectors show them. The first path that has a stream is
// the one the page opens on.
const PATHS = [["ssai", "SSAI"], ["sgai", "SGAI"]];
const SCENARIOS = [
  ["legit", "Legitimate ad"],
  ["nonexistent", "Non-existent HAND ID"],
  ["swapped", "Swapped HAND ID"],
];
const DEFAULT_SCENARIO = SCENARIOS[0][0];
// The ad each scenario plays. There are two packaged ads today, so both
// failing scenarios play the tampered one and the page shows the same for
// both: what the checks find in that ad. An ad of its own for each is #145.
const AD = { legit: "legit", nonexistent: "tampered", swapped: "tampered" };

// The page's ?ad= of when it had two ads, so a link from then still opens a
// scenario of its kind: the tampered ad showed one ID that differs.
const FORMER_AD = new Map([["legit", "legit"], ["tampered", "swapped"]]);

const oneOf = (options, value) => (options.some(([key]) => key === value) ? value : null);
const stream = (sources, path, scenario) => sources[path][AD[scenario]] ?? null;
// SGAI has a stream for every ad (scenarioSources), so one is always found.
const firstPathWith = (sources, scenario) => PATHS.find(([path]) => stream(sources, path, scenario))[0];

// What the pipeline wrote is in out/ when the repo is served locally, and at
// the root once infra/upload.sh published it (the bucket has no out/ level).
const LOCAL = ["localhost", "127.0.0.1", "[::1]"];
export const outBase = (hostname) => (LOCAL.includes(hostname) ? "../out" : "..");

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

// What the page loads. ?src=<url> is none of the scenarios: path and scenario
// are null. A scenario asked for by name that has no stream has src null.
export function pickScenario(params, sources) {
  const src = params.get("src");
  if (src) return { path: null, scenario: null, src };
  const scenario = oneOf(SCENARIOS, params.get("scenario")) ?? FORMER_AD.get(params.get("ad")) ?? DEFAULT_SCENARIO;
  const path = oneOf(PATHS, params.get("path")) ?? firstPathWith(sources, scenario);
  return { path, scenario, src: stream(sources, path, scenario) };
}

// The options of the two selectors. Each one is a link to the scenario that
// differs from the current one in that selector only.
export function selectors(current, sources) {
  const scenario = current.scenario ?? DEFAULT_SCENARIO;
  const path = current.path ?? firstPathWith(sources, scenario);
  const option = (label, toPath, toScenario, isCurrent) => ({
    label,
    href: `?path=${toPath}&scenario=${toScenario}`,
    current: isCurrent,
    available: Boolean(stream(sources, toPath, toScenario)),
  });
  return {
    path: PATHS.map(([key, label]) => option(label, key, scenario, key === current.path)),
    scenario: SCENARIOS.map(([key, label]) => option(label, path, key, key === current.scenario)),
  };
}
