# Player: one player for both ad paths

**Question:** can one player read the HAND IDs of an ad whichever path it came
through, SSAI (MediaTailor stitches it) or SGAI (an HLS Interstitial)?

## What it does

`index.html` plays a stream with hls.js 1.6 and reads every SVTA2053
`EXT-X-DATERANGE` it finds (CONTRACTS.md contract 3):

| Path | Where the DATERANGE is | How the player gets it |
|---|---|---|
| SSAI | The playlist it loads: the ad is stitched into it | `LEVEL_LOADED` of the main player |
| SGAI | The ad's own playlist, inside an interstitial | hls.js plays each interstitial asset in a separate player; we hook it (`INTERSTITIAL_ASSET_PLAYER_CREATED`, then that player's `LEVEL_LOADED`) |

For each ad it reads the Ad-ID, the HAND IDs and, when the payload has it,
the EIDR of the programme (SSAI only: on SGAI the content playlist's
interstitial carries it, and the player doesn't read it there), matched by
`scheme` (from `ids.json`, not hardcoded). It accepts both `CLASS` values
(`ad-creative-signaling`, `ad-id-signaling`, and MediaTailor's
`urn:sva:…:ad-id-signaling`) and only version 1 payloads
with `identifiers`, so vast-2-sgai's asset list `X-AD-CREATIVE-SIGNALING`
(version 2, tracking) is never mistaken for it. Unknown schemes are ignored;
a scheme that appears twice makes the payload unreadable.

MediaTailor's payload has one identifier, the Ad-ID. The HAND IDs are inside
its `custom_vast_data`, a payload of the same shape that the ad server put in
the VAST: the player decodes it and adds its identifiers to the list.

### The IDs inside the segments

The ad's segments carry the same payload too (#166, CONTRACTS.md contract
3, "In the segments"): an ID3 `TXXX` frame named `X-AD-CREATIVE-SIGNALING`
in every TS segment. hls.js demuxes it and fires `FRAG_PARSING_METADATA`
with the frame; the player listens on the main player (SSAI) and on each
interstitial asset's (SGAI). `id3.js` reads the frame and decodes it with
`svta2053.js`, and `adreader.js` gives it to its ad as `ad.segments`: the
asset's ad on SGAI, the main playlist's ad whose dates hold the fragment on
SSAI (on SGAI too when an asset holds more than one, its first ad when the
fragment has no date). Once per ad, from its first segment that has it;
then `onSegments(ad)`.

The DATERANGE stays the source of the IDs the page shows and checks. The
segments' HAND IDs are compared with them, per HAND type (see "From the
result to the page"; the Ad-ID is not compared, and the segments carry no EIDR): a disagreement is the tampered ad's case, where only the text
playlist was edited and the video still carries the real IDs.

| Path | IDs in the segments |
|---|---|
| SGAI | Yes: the ad's own TS segments, written by `ad-packaging/` |
| SSAI | No: MediaTailor transcodes the ad and drops them (`ad-packaging/README.md`, "What we found"). The row compares nothing, and that is not a failure |

Each ad is read once: per DATERANGE `ID` and `START-DATE`, in the main
playlist or in one interstitial asset. Not per playlist URL, since a
multi-variant stream (MediaTailor's output) loads one playlist per rendition.
It is shown each time it plays: an ad played again (a seek back into it) is
given to the page again, the same ad.

## The page

`index.html` is being rebuilt to the demo's design (the Qualabs design
system), one part at a time. What it has today:

- **Header**: the Qualabs logo and "Ads identity demo", the title, and two
  selectors: **Ad path** (SSAI / SGAI) and **Scenario** (Legitimate ad /
  Non-existent HAND ID / Swapped HAND ID). The six combinations are the six
  demo scenarios (see "The three scenarios").
- **Player**: the video at full width, with the page's own controls over its
  bottom edge: play or pause, the clock, the seek bar and the duration (see
  "The controls"). Its height is limited to what is left of the window
  under the header (never over 640 px, never under 280 px), so the whole
  player shows without scrolling; in a short window the picture has dark
  bars at its sides.

Each option of a selector is a link (`?path=sgai&scenario=swapped`). Picking
one does not reload the page: the URL changes, the same player loads that
scenario's stream, paused at its start, and what the page showed of the
stream before (chips, verdict, panel, "How the IDs travel", the events of
`?debug=1`) goes back to the start. Only the video waits, with a loader over
it until the first picture is there; the header, the selectors and the rest
of the page stay as they are. Back and forward move between the scenarios
visited, and a link opened in a new tab opens that scenario. With no
parameters the page opens on SSAI with the legitimate ad, or on SGAI when there
is no `streams.json`. An option whose scenario has no stream can't be picked.

The options are written in `index.html` too, so the selectors are on the page
from its first paint, on a reload as well: the page's script draws them only
after it has loaded its modules and fetched `streams.json`. Until then a small
inline script marks the option the URL asks for (the first one of each
selector with no parameters; no scenario on an old `?ad=` link, since only
`scenarios.js` knows which one it opens). Unit tests keep the written options
equal to the ones `scenarios.js` gives, and that script from marking another
option than the module will.
`?src=<url>` still loads any other stream; then no option is marked. A link
from when the page had two ads still works: `?ad=legit` opens the legitimate
ad and `?ad=tampered` opens "Swapped HAND ID", the one that shows an ID that
differs as the tampered ad did.

When the page itself can't do its work, a notice in the middle of the video
says so (#205):

- `ids.json` doesn't load, or has no SVTA2053 schemes: no ID can be read, so
  no stream is loaded either. The selectors are plain links then: picking an
  option loads the page again.
- The page fails while it works out or draws an ad's result, whether the
  result came before the ad or during it. The error is in the console, and
  the notice goes away when the ad ends.

A check that fails to run is not one of these: the ad's own panel says
"Couldn't check" (see "The result per ID"). That includes a check that
crashes, on a manifest with a shape nobody expected for example; what the
other check found still counts.

- **Over the video, while an ad plays** (see "Over the video"): chips with
  the ad's clock, its path and its Ad-ID, the CR icon, and the Content
  Credentials panel.

- **How the IDs travel**, under the player (see its section): three
  milestones in plain language, and a "How it works" button that opens the
  six technical steps.

The ads the player reported are in `window.__ads`, and **`?debug=1`** adds an Events list under
the video: every event as it happens, each ad with its IDs when it starts,
and the checks' reasons. It stays on from one scenario to the next.

The page keeps one state (`pagestate.js`, see "The state of the page"), in
`window.__page`, with its phase on the page's root (`data-phase`) and, with
`?debug=1`, a "Page: …" line in the Events list at each change.

What the state shows of an ad is what the player's checks found in it: the
permission check (HAND registry) and the signature check (remote C2PA
manifest), joined into one result (`checks.js`). They start from
`onRead(ad)`, which the player calls as soon as an ad's IDs are read, ahead
of the ad (see "Permission check" and "The signature check"), so the result
is usually there when the ad starts; if it is not, the CR icon says
"checking" until it is. Nothing on the page comes from the scenario picked
in the selector: it only chooses the stream (see "Where each value comes
from").

- `scenarios.js`: the six scenarios. Which stream each one loads, which one
  the page's URL asks for, and what the two selectors show. No DOM
- `page.css`: the page's styles. The design system's colours, spacing, radii
  and fonts are its CSS variables (Poppins for the title and the text,
  Manrope for the small labels, a monospace face for the IDs)
- `qualabs-logo.svg`: the logo
- `page.js`: the script of `index.html`, which has only the markup and the
  small inline script of the selectors. It wires the player, the checks and
  the state to the page
- `draw.js`: the page's DOM. It draws what the modules with no DOM decided
- `eventlog.js`: the lines of `?debug=1`'s Events list. No DOM
- `player.js`: the hls.js wiring of the two paths. It hands each playlist
  hls.js loads to `adreader.js` and tells `seekguard.js` where the ads are
- `adreader.js`: reads the ads of a playlist, each one once. It calls
  `onRead(ad)` as soon as an ad is read and `onAd(ad)` (same object) each
  time the ad starts playing. It takes the playlist as plain objects, so it runs
  without hls.js
- `checks.js`: both checks for one ad, joined into the result per ID the page
  state takes (see "The result per ID"). No DOM
- `hand.js`: the permission check (see "Permission check")
- `handtypes.js`: the HAND types the player checks (see "The HAND types")
- `seekguard.js`: on SSAI, what a seek does around the ad (see "The ad can't
  be skipped"): the decision, and `guardSeeks`, which applies it to the video
- `svta2053.js`: loads the schemes from `ids.json`, decodes the payload and
  sorts the identifiers by scheme
- `timeline.js`: what the control bar shows (the programme's bar, or the
  ad's) and where in the video a seek on it goes. No DOM and no hls.js
- `breaks.js`: whether a time is inside an ad break, for the three modules
  that ask it (`timeline.js`, `seekguard.js`, `adreader.js`)
- `pagestate.js`: what the page shows, from what the player reports (see
  "The state of the page"). No DOM and no hls.js
- `verdict.js`: what the checks' result makes of an ad: its rows, the verdict
  and why. The only place with that rule. No DOM
- `sentences.js`: the words for it: the panel's banner, the delivery and the
  check. No DOM
- `signature.js`: the signature check (see "The signature check"). No DOM;
  c2pa-js is loaded only when a manifest is read
- `overlay.js`: what is drawn over the video while an ad plays, worded from
  the page state (see "Over the video"). No DOM
- `journey.js`: the milestones and the steps of "How the IDs travel", worded
  from the page state. No DOM
- `test/`: hand-written playlists with placeholder IDs (`10.23/AAAA-…`, not in
  HAND, so their permission check fails), and the unit tests of the modules
  above, all but `player.js`, `page.js` and `draw.js`

## The three scenarios

The second selector picks what happened to the ad's HAND IDs. What differs
between the three is whether an ID changed on the way, and whether HAND has
it:

| Scenario | What happened | Delivery | Check |
|---|---|---|---|
| **Legitimate ad** | The IDs that arrive are the signed ones, and HAND has them | kept | verified |
| **Non-existent HAND ID** | The IDs that arrive are the signed ones, but HAND does not have one of them | kept | not verified |
| **Swapped HAND ID** | One ID was replaced on the way by another one HAND has | changed | not verified |

There are two packaged ads today (the signed one and the tampered one), so
both failing scenarios load the tampered ad's stream and **the page shows
the same for both**. The tampered ad is neither of the two: its changed ID
is not the signed one **and** is not in HAND, so its row says "Not in HAND",
the delivery is "changed" and the verdict "not verified" (the state has that
case, see below). The two rows of the table above are what the page will
show once each scenario has an ad of its own (#145).

## The state of the page

The new page (the overlay on the video, the Content Credentials panel, the
"How the IDs travel" section) shows one state, so its parts can't disagree
and none shows a result the player has not reached. `pagestate.js` decides
it: the page gives each thing that happens to `next(state, event)` and draws
the state it gets back. The verdict in it is `verdict.js`'s, and its
sentences are `sentences.js`'s.

| Event | Where it comes from | Phase after it |
|---|---|---|
| `adStarted(ad)` | `onAd(ad)` | `checking`; `notVerified` at once if the ad's IDs can't be read; the verdict at once if the ad's check already finished (it started early, or the ad is playing again) |
| `checkFinished(ad, result)` | the checks of that ad | `verified`, `notVerified` or `couldntCheck` |
| `adEnded()` | `onAdEnd()` of `createPlayer` | `adEnded` |
| `panelToggled()` | a click on the CR icon, or Escape | the same; `panelOpen` flips once the ad's check is done |
| `reset()` | the page loads another stream | `programme`, as at the start |

### The result the state takes

One object per ad, with what the checks say about each ID. It is what
`checkAd` gives (`checks.js`, #113), and the page passes it on as it comes:

```js
{
  signature: "valid" | "invalid" | "unknown",   // the manifest's signature
  ids: {                                         // one entry per type the stream or the manifest has
    type01: { id: "10.23/AAAA-…", signed: "10.23/AAAA-…", match: true, inHand: true },
    type02: { … },
    type04: { … },
  },
  permission: "ok" | "failed" | "unknown",      // consent and the Type 02's links in HAND
  problems: ["the Type 04 is not in HAND", …],   // the checks' reasons
  manifest: { signer, issuedOn, app },           // each a value or null
}
```

`id` is the ID the stream carried (null if only the manifest has that type),
`signed` the one in the signed manifest. The rows show the ID the player read
from the DATERANGE, never the result's `id`. `match` is null when they were not
compared (the signature is invalid or unknown), `inHand` is null when the
registry did not answer.

The state is worked out from these facts only, never from the name of the
scenario.

### From the result to the page

**Each row** (`ids`: `{type, label, id, result, signed, segment,
notInSegments}`), first rule that applies. A known failure wins over a check that did not run:

| `match` | `inHand` | Row |
|---|---|---|
| any | `false` | Not in HAND |
| `false` | `true` or `null` | Differs, with the signed ID when the check knows it |
| any | `true` or `null`, and the segments carry another ID, or none of that type | Differs |
| `null` | `true` or `null` | Couldn't check |
| `true` | `null` | Couldn't check |
| `true` | `true` | Match |

`segment` is the ID the ad's segments carry for that type when it is not
the playlist's, and null when they agree or no segment carried IDs.
`notInSegments` is true when the segments carry IDs but none of that type,
and the playlist has one. A type only the segments carry gets a row of its
own, with no ID: "Differs". Whatever the row's result, the panel shows the
disagreement on a line of its own: the ID with "In the segments", or just
"Not in the segments". Segments
whose payload can't be read are a problem in `problems`, not a failure.
Segments read after the check finished (`segmentsRead(ad)`) update the ad
that is playing, on purpose: a verdict already shown (Verified, or Couldn't
check) turns to Not verified if they disagree. It can happen on SGAI after a
seek into the break, when the first fragment loads after the checks. A
disagreement found late is still one, and the page never shows red before
the checks finish.

An ID the producer signed that the stream does not carry gets a row with no
ID, "Differs" and the signed one. An ID of the ad the result says nothing
about is "Couldn't check".

**The whole ad** (`last`, kept after the ad ends):

| Part | Values | Rule |
|---|---|---|
| `delivery.state` (milestone 2, steps 4 and 5) | `kept` | every `match` is true |
| | `changed` | a `match` is false (also when none of the signed IDs arrived: "3 IDs missing"), the segments carry another ID, or the only IDs are in the segments and can't be read |
| | `unknown` | neither: something was not compared |
| `verdict`, also the phase (CR icon, banner, milestone 3, step 6) | `verified` | the signature is valid, every ID matches and is in HAND, and the permission is ok |
| | `notVerified` | anything failed. An ad with no HAND IDs is here too: with no Type 02 the permission check fails |
| | `couldntCheck` | nothing failed, but something could not run |

So the delivery and the check are two results: "Non-existent HAND ID" is
`kept` and `notVerified`.

`last` also has the sentences: `banner` (the panel), `delivery.sentence` and
`delivery.chip` (milestone 2, steps 4 and 5), `check.sentence` and
`check.after` (milestone 3, during the ad and after it) and `check.step`
(step 6: `text`, `note`, `chip`). Those of the three scenarios are the
design's (#118, #119). Of several failures the sentences name the first one
the checks meet: the signature, an ad with no IDs (neither in the playlist nor
in the segments; if the segments' can't be read, the sentences are those of an
unreadable ad, since it may have some), the comparison, the look-up in HAND, the segments, the
permission. The segments come after HAND so that the three scenarios keep the
design's sentences when the segments disagree too (on SGAI the tampered ad's
do). When only the permission fails, the banner calls the IDs "the signed
ones" only if the signature is valid and every ID matches; if they were not
compared, it says that could not be checked.

The state also passes on `signature`, `manifest` and `problems` for the
panel, while the ad plays.

- **No failure before the check.** While an ad is `checking` no row has a
  result and `last` is empty, so the page has nothing red to show, in any
  scenario.
- **A result is matched to its ad** by the object `onAd` gave, not by its
  IDs: two ads may carry the same ones. A result for an ad that is not
  playing is kept and shown when that ad starts, since a check may start
  when the IDs are read, ahead of the ad.
- **The result is the real checks'**: `onRead` dispatches
  `checkFinished(ad, result)` with what `checkAd` gave for that ad. No
  result is made up for a scenario, and a `?src=` stream is checked like
  any other.

**Not in the design**, and so to be agreed (#144's "to decide"):

- `couldntCheck` is a third state, neither green nor red. What the CR icon
  and the banner look like in it is for #118 and #119.
- An ID changed on the way to one HAND does not have (today's tampered ad):
  the row says "Not in HAND", the delivery is `changed` ("One ID was changed
  on the way to one that does not exist in HAND.").
- The sentences for an invalid signature, an ad with no IDs, a failed
  permission, a check that could not run and an unreadable ad are ours,
  written after the design's.
- With an invalid signature the state still passes on `manifest`: whether
  the panel shows "Signed by" then is for #118.

## Over the video

While an ad plays the page draws three things over the video. `overlay.js`
takes the page state and the video's bar and says what they show;
`draw.js` only draws that, every value as text. On programme content,
before an ad or after it, there is nothing.

- **Chips**, top left: the ad's clock ("Ad · 0:12 / 1:18", the same bar as
  the controls'), the ad path ("SSAI · MediaTailor" or "SGAI · HLS
  Interstitial") and the Ad-ID. The Ad-ID is a chip and not a row of the
  panel because it is not in the signed manifest.
- **The CR icon**, top right, with a badge for the phase: three dots while
  the check runs, a check when verified, a cross when not verified, a
  question mark when the check could not run. It is a button: it closes and
  reopens the panel, and so does Escape. While the check runs a click does
  nothing, so it can't keep the panel from opening by itself.
- **The Content Credentials panel**, which opens by itself when the check
  finishes (`panelOpen` is true again for every ad): the banner with the
  verdict in one sentence, "Signed by", "Issued on", "App or device used",
  "Manifest signature", and one row per HAND ID. A row is the ID as a link
  to its HAND record (`https://doi.org/<id>`) and its result, teal for
  "Match", red for "Not in HAND" and "Differs", grey for "Couldn't check". A
  row that differs has the signed ID on a second line, marked "Signed",
  when the check knows it.

For the keyboard and a screen reader: the verdict is also written to a
status region that is always in the page (`overlay().announce`), since a
panel that appears is not announced by itself. When the ad ends with the
focus on the icon or inside the panel, the focus goes to the play button.

Where this is not the design:

- **No "Programme" chip.** The design draws one on programme content; the
  ticket (#118) says there are no chips then.
- **The chips have a dark ground.** The design's are white at 14 %, drawn
  on a dark screen; over a bright picture they could not be read.
- **"Couldn't check"** is not in the design: the badge and the banner are
  grey.
- **Nothing the manifest claims is shown unless its signature is valid.**
  With an invalid signature the three values say "Signature not valid";
  with a manifest that could not be read, "Manifest not read". A value a
  valid manifest lacks says "Not in the manifest".
- **No "Test certificate: signer identity not verified" note** under
  "Signed by": since #111 a signature is valid only if its certificate
  chains to the demo root CA, so "Signed by" always shows a trusted signer
  ("Qualabs" for the signed ad). A manifest signed with any other
  certificate fails, and the values say "Signature not valid".
- **The checks' reasons** (`problems`) are not in the panel, as in the
  design. With `?debug=1` each is a "Check: …" line of the events.
- **At phone width** (600 px or less) the video is too short for the panel
  under the icon (the design's rule leaves it about 57 px). There the panel
  takes the whole video above the controls and scrolls inside, and the icon
  stays over its corner to close it.

### Where each value comes from

Everything the page shows of an ad is read from that ad's stream or worked
out by the player's checks. The scenario picked in the selector only
chooses the stream.

| On the page | Comes from |
|---|---|
| The HAND IDs of the rows, the Ad-ID chip | The SVTA2053 `EXT-X-DATERANGE` of the stream (`adreader.js`), on both paths |
| The ad's clock and path chips | The video and how the ad came (`timeline.js`, an interstitial or not) |
| "Manifest signature" | The signature check: the remote manifest `<Ad-ID>.c2pa` validated with c2pa-js (`signature.js`) |
| "Signed by", "Issued on", "App or device used" | The same manifest: its certificate's issuer, its signing time and its claim generator. "Not in the manifest" when it has no such value (ours has no signing time) |
| "Match" / "Differs", and the signed ID under a row that differs | The stream's ID compared with the manifest's, only when the signature is valid (`signature.js`) |
| "Not in HAND" | The look-up of each ID in the HAND registry (`hand.js`) |
| "Couldn't check" | A check that could not run: the manifest or the registry did not answer |
| The banner, the CR icon, the milestones and the steps | `verdict.js` and `sentences.js`, from those facts and the permission the registry gives (`hand.js`) |

## How the IDs travel

The card under the player says what happened to the IDs on the way.
`journey.js` takes the page state and the ad path and says what it shows;
`draw.js` only draws that.

- **Three milestones**: Signed by the producer, Delivered through SSAI (or
  SGAI, as the selector says) and Checked in the player. Each is teal with a
  check, red with a cross, or grey with a clock.
- **"How it works"** opens the six steps behind them (closed when the page
  loads, and again when the path or the scenario changes): signed ad,
  bridge, ad server, MediaTailor or vast-2-sgai, playlist signal, player.
  Each has what carries the IDs there (`hand_ids.json`,
  `EXT-X-DATERANGE`, …) and a chip with its state.

What follows the state:

| | Before a check finishes | Once it does, and after the ad |
|---|---|---|
| Milestone 1, steps 1 to 3 (the signing side) | teal, "Signed" | `last.signature`: teal with the number of IDs ("3 IDs") if valid, red ("Not valid") if not, grey if it could not be checked |
| Milestone 2, steps 4 and 5 (the delivery) | grey, "Pending" | `last.delivery`: teal if kept, red if changed |
| Milestone 3, step 6 (the check) | grey, "Waiting" | `last.verdict`: teal if verified, red if not |

The signing side does not depend on the delivery, but it does on the
signature: with "Manifest signature: Not valid" in the panel, this section
can't say the IDs were signed and sealed. `last.signature` keeps it after
the ad, when the state's own `signature` is cleared.

So nothing is red before the check finishes, in any scenario, with the
steps open or closed; the milestones, the steps and the CR icon change
together, since all read `last`; and in "Non-existent HAND ID" the delivery
is teal while the check is red. After the ad everything stays, and the third
milestone says "Last ad: …". When the next ad starts it all waits again. An
ad that ended before its check finished leaves it grey, saying so ("Last
ad: it ended before its check finished.", "Not checked").

**An ad played again** (a seek back into it, on either path) shows what it
showed the first time: the chips, the CR icon and the same verdict, with the
panel open by itself as for every ad. It is not checked again: the state keeps
each ad's result for the stream. The Events list (`?debug=1`) has an "Ad
playing" line for each time it starts, and one "Checks" line.

Where this is not the design or the ticket:

- **"Signed", not "3 IDs", until a check finishes.** The ticket has the
  signing side saying "3 IDs" from the start. The page does not know how
  many IDs an ad has until it reads one, and no ID or count is written in
  the code, so the chip says "Signed" first. The number is `last.count`.
- **While the ad is being checked** the two grey milestones say so ("The ad
  reached the player. Its IDs are being checked.", "Checking the IDs of this
  ad."). The design keeps "The ad has not reached the player yet." there,
  which is no longer true once the ad plays.
- **The steps never scroll sideways.** The design has the six in one row,
  1180 px wide, scrolling. Here they are six in a row from 1280 px, three
  below that and one below 900 px, where the milestones stack too. The
  arrows show only when the cards are in one row.
- **Grey for "could not be checked"**, for the delivery or for the check:
  not in the design.
- **On a `?src=` stream**, which is no scenario, the path is the way its
  last ad came: SGAI if as an interstitial, SSAI if not (SSAI before any).

`onAdEnd()` is called when the interstitial ends (SGAI) or when playback
runs through the end of the ad's DATERANGE (SSAI: the seek guard knows where
the ad is). On SSAI an ad with no position in the video (a playlist without
`EXT-X-PROGRAM-DATE-TIME`) is not guarded, so nothing says it ended.

## The controls

The page has its own control bar instead of the browser's, so that the
viewer can't tell the two paths apart by it: a play or pause button, the
position, a seek bar, the duration and a mute button. The video starts with
sound, and stays muted or not as the viewer left it from one scenario to the
next. The bar has no volume slider or full-screen button (the design has
none).

The bar is the programme's, and while an ad plays it is the ad's: the clock
counts from 0 to the ad's duration and the played part is orange. On the
programme's bar an orange dot marks where each ad is. `timeline.js` gives
the same bar for the same moment on both paths, from two different videos:

| Path | The video | The programme's bar | The ad's bar |
|---|---|---|---|
| SSAI | One video, the ad stitched in | The video's time without the ads (`player.breaks`, the seek guard's) | The time since the ad's start |
| SGAI | The programme, with what each interstitial replaces still in it (the break's filler); during an interstitial the element is the ad's alone (`player.interstitial()`) | The video's time without what the interstitials replace (`player.replaced()`, from hls.js's list of interstitials: each one's start and `X-RESUME-OFFSET`) | The video's own |

The seek bar is a range input (mouse, touch and keyboard: the arrow keys
move it one second), drawn over by the track, the played part and the marks.
A seek only sets the video's time (`seekTarget`): whether the ad can be left
is still decided by `seekguard.js` on SSAI and by hls.js on SGAI. On the
ad's own bar a seek to the very end stops a quarter of a second short of
it, so it stays in the ad and the ad then ends by playing. A click on the
video plays or pauses it.

## Permission check (HAND registry)

For each ad, the player looks up the Type 02 in the HAND registry with a DOIP
Retrieve (`https://registry.hand-id.org/doip?operationId=0.DOIP/Op.Retrieve&targetId=<Type 02>`)
and passes the ad only if:

- the record is a Type 02 (`type` `LicensedHumanLikeness`)
- its `productionEntity` is the Type 04 that came with the ad
- its `licensedHuman` is the Type 01 that came with the ad (when one did)
- its `consent.consentStatus` is `consented`

Every ID the ad carries is looked up, in parallel (three Retrieves for an ad
with a Type 01, 02 and 04), and the result says for each whether HAND has it
(`inHand`: true, false, or null when the registry didn't answer for it). So
when the Type 04 doesn't match, the result says which it is: "the Type 04 is
not in HAND" (an ID HAND doesn't have, like the tampered ad's) or "the Type 04
is in HAND, but it is not the Type 02's productionEntity" (a real ID that
belongs to something else). If only the Type 02 can't be looked up, the
check is "couldn't check", and `inHand` still says what the other lookups
found.

The check starts when the IDs are read (`onRead`), not when the ad starts
(`onAd`), so in SGAI it has as long as hls.js buffers ahead (about 30 s on the
deployed stream) and in SSAI the whole programme before the break. The ad
plays either way. Its result goes into the result per ID (see below).

## The signature check

Did the producer sign the HAND IDs that came with the ad? `signature.js`
downloads the ad's C2PA manifest and checks it in two steps (CONTRACTS.md
contract 4):

1. **The signature**, with c2pa-js (`@contentauth/c2pa-web` 0.17.1, our own
   copy, loaded the first time a manifest is read: "Our copy of c2pa-web"
   below). It passes when the claim
   signature validates (`claimSignature.validated`), the signer's certificate
   chains to the Qualabs demo root CA (`signingCredential.trusted`, #111) and
   nothing fails but one expected code: `assertion.bmffHash.mismatch` (the
   hash is of the mezzanine, and the player only has the detached manifest).
   The root CA is the only trust anchor (`trustanchors.js`): a manifest
   signed with any other certificate, the c2patool test one too, fails as
   `signingCredential.untrusted`. So does one signed with a certificate of
   the demo CA that has expired, even with a time stamp:
   `signingCredential.expired` and `signingCredential.untrusted` (#162,
   "Signer certificates over time" below).
2. **The IDs**: the Type 01, 02 and 04 of the manifest's
   `org.hand-id.identity` assertion are the ones the stream carried, no more
   and no fewer. Only if the signature passed; otherwise "not compared".

The manifest is at `<out>/c2pa/<Ad-ID>.c2pa` (`../out/c2pa/` served locally,
`../c2pa/` deployed), and the player builds that URL from the Ad-ID: no URL
comes from the stream, so a changed stream can't point it at another
manifest. The tampered ad has the legit ad's Ad-ID, so it is compared with the
manifest the producer signed: signature ✓, IDs ✗. No Ad-ID, or no manifest
for it (404), or a file c2pa-js can't read: "couldn't check", not ✗.

The result also gives the IDs the manifest has (`signed`, even when the
signature failed: they are then not compared) and what the panel shows of the
manifest (`manifest`): "Signed by" is the certificate's issuer, "App or device
used" the claim generator's name and version, and "Issued on" the
signature's time. The signature carries no time (signed with no timestamp
authority), so "Issued on" is null for the signed ad today. It starts in
`onRead`, like the permission check, and its result goes into the result per
ID.

### Our copy of c2pa-web (#203)

c2pa-web decides whether the signature is valid, so the player doesn't run
whatever a CDN serves in its place:

- **The code** is `vendor/c2pa-web.js`: the package and its dependencies in
  one file, uploaded with the player. `vendor/build.sh` writes it from the
  packages in `vendor/package-lock.json`, each checked against its hash, and
  the same lock gives the same file.
- **The wasm** (9 MB, not in the repository) comes from jsdelivr. c2pa-web
  has its SHA-512 in its own code and passes it to `fetch` as `integrity`: a
  changed file is refused before any of it runs, and the check says
  "couldn't check".

To update c2pa-web: change its version in `vendor/package.json` and in
`C2PA_WEB_VERSION` (`signature.js`), then

```bash
npm install --prefix player/vendor --package-lock-only
player/vendor/build.sh
node --test player/test/*.test.mjs
```

and read the signer cases again ("How to run"). A new version may have other
dependencies: `build.sh` has the list of the ones whose licence goes in the
file. Don't run a plain `npm install` in `vendor/`: `infra/upload.sh` uploads
every `*.js` under `player/`, `node_modules/` too.

### Signer certificates over time, and with many sources (#162)

The demo has one signer and one trust anchor. What it would take beyond that,
from what the signer tests showed ("What we found"):

- **Expiry.** A manifest signed with a certificate that has expired fails in
  c2pa-web 0.17.1, with or without a time stamp. The ad's manifest is signed
  with the demo producer certificate, valid until 6 December 2028 (the
  intermediate CA until 6 December 2031, the root until 4 December 2036).
  Before that day it has to be signed again with a new producer certificate,
  or the legitimate ad shows "Not valid". A producer with a catalogue of
  signed ads signs all of them again at each renewal, unless the reader
  accepts a time stamp from before the expiry, which c2pa-web 0.17.1 did not.
- **Many sources.** The player trusts only the roots in `trustanchors.js`. A
  distributor that receives ads from many producers needs the root of every
  CA they sign with, and a new player release each time one is added or
  removed, or a common trust list that all of them chain to.
- **Revocation.** The demo CA's certificates name no CRL or OCSP responder,
  and the player asks none: a leaked producer key signs manifests that pass
  until its certificate expires.
- **The keys.** The demo's producer and CA keys are plain key files. A
  producer signing at volume would keep its key in an HSM or a cloud KMS,
  and a CA that issues certificates to others needs a process for who gets
  one.

The panel says only "Not valid" when the signature fails: it does not tell an
expired signer from one the player doesn't know.

## The HAND types

`handtypes.js` has the one list of the HAND types the player checks: each
type and its field in the manifest's `org.hand-id.identity`. The signature
check, the look-up in HAND, the result per ID and the labels all use it, so
to the player a new type is one line there (#200).

Two things about a type are outside it:

- Its scheme in the stream is in `ids.json`, which the pipeline reads too. A
  unit test fails when the two don't have the same types. An ID in the
  stream whose type is only in `ids.json` is shown as "Couldn't check", and
  its ad is not verified. If the producer signed that ID and it was dropped
  on the way, the player doesn't notice: it only looks for the types of its
  list.
- What the Type 02's record says about the others (its `licensedHuman` and
  `productionEntity`) is a rule of the permission check, in `hand.js`. A new
  type is looked up in HAND, but has no such rule until one is written.

The pipeline reads the manifest with a list of its own
(`pipeline/extract_hand.py`): a new type has to be added there to reach the
stream.

## The result per ID

`checks.js` runs both checks for one ad in parallel (`checkAd(ad, {base})`)
and joins them into the result `pagestate.js` takes (see "The state of the
page"), with the facts per HAND ID:

```js
{
  signature: "valid" | "invalid" | "unknown",
  ids: { type04: { id, signed, match, inHand }, … },   // each type the stream or the manifest has
  permission: "ok" | "failed" | "unknown",
  problems: [ … ],                                      // the checks' reasons, and why one couldn't run
  manifest: { signer, issuedOn, app },
}
```

| Field | Comes from | null when |
|---|---|---|
| `signature` | step 1 of the signature check | ("unknown") the manifest couldn't be fetched or read |
| `ids[t].id` | the SVTA2053 `EXT-X-DATERANGE` | only the manifest has that type |
| `ids[t].signed` | the manifest's `org.hand-id.identity` | the manifest wasn't read, or has no such type |
| `ids[t].match` | `id` is `signed` | not compared: the signature is invalid or unknown |
| `ids[t].inHand` | the registry lookup of `id` | the registry didn't answer, or the stream has no such ID |
| `permission` | the permission check | ("unknown") the registry didn't answer for the Type 02 |
| `manifest` | the manifest's signature info and claim generator | each value the manifest doesn't have |

No verdict here: the page state works out the rows, the delivery and the
verdict from these facts. What the three scenarios give:

| Scenario | `match` | `inHand` | Rows in the page state |
|---|---|---|---|
| Legitimate ad | all true | all true | Match ×3 |
| Non-existent HAND ID (the tampered ad: its Type 04 changed to one HAND doesn't have) | Type 04 false | Type 04 false | Match, Match, Not in HAND |
| Swapped HAND ID (another talent's real, consistent IDs) | all false | all true | Differs ×3, each with its signed ID |

The result is kept on the ad (`ad.checks`, in `window.__ads`), and with
`?debug=1` it is a line of the Events list ("Checks: signature valid;
permission failed; Type 04 ≠ signed, not in HAND; …", with the reasons). It
is also what the page shows: `onRead` dispatches `checkFinished(ad,
result)` with it, and the page state keeps a result that arrives before its
ad starts.

## The ad can't be skipped

In SGAI hls.js does it: the interstitial has `X-RESTRICT="JUMP"`, and during
the ad the seek bar is the ad's. In SSAI the ad is part of the one video the
player loads, and nothing in the stream stops a seek over it, so the player
does. It knows where the ad is from the same SVTA2053 `EXT-X-DATERANGE` it
reads the IDs from: hls.js places it on the video's timeline (`startTime`,
from the playlist's `EXT-X-PROGRAM-DATE-TIME`) and `DURATION` gives its end.

On the video's `seeking` event, `seekguard.js` decides:

| The seek | What happens |
|---|---|
| During an ad that has not played, to another point of the ad | Allowed, forward or back |
| During an ad that has not played, out of it | Sent back to where playback was |
| From before the ad to after it | The ad plays from its start, then playback goes on to the position asked for |
| Into the middle of an ad that has not played | The ad plays from its start |
| Anything else, and any seek once the ad has played | Allowed |

It is what SGAI does: there the seek bar is the ad's while it plays, so the
viewer can move inside the ad and not out of it. As there, a seek to just
before the ad's end leaves the rest of it unseen: what neither path allows is
reaching the content past the break without entering the ad.

An ad has played once playback runs through its end. Played again, it ends
again when playback runs through its end or the viewer seeks out of it: the
page clears it as the first time. The Events list
(`?debug=1`) shows each decision ("Seek out of the ad blocked", "Seek over the ad", "Ad
played").

Limits:

- **The client enforces it, not the stream.** In SSAI VOD every content
  segment is in the playlist from the start, so another player, or this one
  with the guard removed, can still skip the ad.
- A seek over an ad from the programme's bar is not prevented but answered:
  the ad plays first. During the ad the bar is the ad's on both paths, so
  there is nowhere on it to leave the ad to.
- A playlist without `EXT-X-PROGRAM-DATE-TIME` gives the DATERANGE no position
  in the video: the ad is not guarded, and the Events list says so.
- An ad's own playlist loaded by `?src=` is all ad: no seeking until it has
  played once.

## How to run

Serve the repository root (the player fetches `../ids.json`):

```bash
python player/test/make_test_media.py        # synthetic segments in out/test-media/
python -m http.server 8090 --bind ::1
```

Open `http://localhost:8090/player/`. The two selectors pick the scenario:

| Ad path | Source (the signed ad, the tampered ad) | What it shows |
|---|---|---|
| SSAI | `ssai.legit`, `ssai.tampered` in `streams.json` | The content stream with the ad stitched by MediaTailor. [infra/upload.sh](../infra/upload.sh) writes `streams.json` next to the page (`{"ssai": {"legit": "<url>", "tampered": "<url>"}}`, git-ignored); without it the SSAI options can't be picked. The URL has `aws.adSignalingEnabled=true`, without which MediaTailor writes no DATERANGE (see "What we found"), and `ads.ad=legit` or `ads.ad=tampered`, which picks the ad: the tampered one has a changed HAND ID in the VAST, so in the DATERANGE |
| SGAI | `../out/sgai/legit.m3u8`, `../out/sgai/tampered.m3u8` | The SGAI path ([sgai/](../sgai/README.md)): the content stream with an interstitial → vast-2-sgai → the packaged ad's playlist with the DATERANGE. Needs vast-2-sgai and the ad server reachable |

Everything else loads by `?src=<url>`, with no option marked. Add `&debug=1`
to see the events and the IDs:

| `?src=` | What it tests |
|---|---|
| `../out/ad/legit/index.m3u8` | The packaged ad (`ad-packaging/`), loaded on its own |
| `../out/ad/tampered/index.m3u8` | Same ad with a changed HAND ID |

The content stream as it is, colour bars in the break, also loads that way:
`?src=../out/content/index.m3u8`.

By `?src=test/ssai.m3u8`: a hand-written stitched playlist
(content, ad with the DATERANGE, content) that uses the `ad-id-signaling`
CLASS. And `?src=test/ssai-mediatailor.m3u8`: the same, with the DATERANGE as
MediaTailor writes it (its CLASS, at the end of the playlist, the HAND IDs in
`custom_vast_data`).

By `?src=test/sgai.m3u8`: content with an interstitial
→ `test/asset-list.json` → `test/sgai-ad.m3u8` with the DATERANGE. It needs
neither AWS nor vast-2-sgai (local asset list, synthetic segments), so it
tells a player problem from an infra one.

Unit tests (Node 22, no dependencies): the scenarios and the selectors'
options, the seek guard's decisions, the guard
on a stand-in video, the reading of a playlist's ads, the state of the page
(`pagestate.test.mjs`: each phase, each change from one to the next, every
row result, the three scenarios with their sentences, and that nothing
reports a failure before the check finishes, the panel opening and closing),
the list of HAND types (`handtypes.test.mjs`: a type added to it is
compared and looked up, an ID in the stream of a type missing from it is
"Couldn't check"),
what is drawn over the video
(`overlay.test.mjs`: each phase, the three scenarios, a manifest's missing
values, an invalid signature, nothing on programme content), the "How the
IDs travel" section (`journey.test.mjs`: nothing red before the check, the
three scenarios, both paths, the result kept after the ad), the control bar
(`timeline.test.mjs`: the programme's and the ad's bar on both paths, the
marks, where a seek goes), and the SVTA2053
decoder (`svta2053.test.mjs`: which DATERANGEs are the signal, the payloads
it accepts and refuses, MediaTailor's `custom_vast_data`, the sorting by
scheme), the permission check (`hand.test.mjs`, with a stand-in for the
registry: every ID looked up, `inHand` per ID), the signature check
(`signature.test.mjs`, with a stand-in for c2pa-js: which codes pass, the
comparison, legit, tampered, swapped, the signed IDs and the manifest's
details, and each "couldn't check"), our copy of c2pa-web (`vendor.test.mjs`:
no code from another site, and a changed wasm is not run), the result per ID
(`checks.test.mjs`:
the three scenarios, each "couldn't check", an ID only the stream or only the
manifest has, and each scenario's result read by `pagestate.js`) and the test
playlists (`playlists.test.mjs`: their Ad-ID is the one in `ids.json` and
their HAND IDs are placeholders).

A new Ad-ID in `ids.json` makes `playlists.test.mjs` fail. For each playlist
it prints the `X-AD-CREATIVE-SIGNALING` value to paste in: nothing to encode
by hand.

The signature check needs a manifest in `out/c2pa/`: `package_ad.py` writes
the signed ad's. The test playlists carry the same Ad-ID with placeholder
IDs, so against it they show every ID ≠ signed and not in HAND. To see the
signed ad's own result with the real registry, run in the browser's console
on the page, served locally:

```js
const { checkAd } = await import("/player/checks.js");
const { hand } = await (await fetch("/out/bridge/hand_ids.json")).json();
await checkAd({ adId: "QLAB0000002H", hand }, { base: "/out" });
// and the tampered ad's: /out/bridge/tampered/hand_ids.json
```

To see both ✓ with the test playlists, sign a
manifest with the test playlists' IDs and put it there (`c2patool <any mp4>
-m <manifest with them> -s -o x.mp4` writes `x.c2pa`), then run
`package_ad.py` again to put the real one back.

```bash
node --test player/test/*.test.mjs
python -m unittest discover player/test   # make_signer_cases.py, with stand-ins for its tools
```

The signer cases (#162) check what those unit tests can't: that the real
c2pa-web still gives the codes they stand in for. Run them again when
c2pa-web or the trust anchors change. `make_signer_cases.py` signs a 1 s clip
once per signer and writes each detached manifest to `out/signer-cases/`;
`test/signer-cases.html` reads them with `signature.js` and says, per case,
whether the check agrees with what the case expects:

```bash
python player/test/make_signer_cases.py                       # another CA, copied names
python player/test/make_signer_cases.py --ca <demo CA folder>  # also the producer and the expired ones
python -m http.server 8090 --bind ::1
```

Open `http://localhost:8090/player/test/signer-cases.html`. The expired
cases say "not expired yet" until about two minutes after the script ran;
reload then. It needs `openssl`, `c2patool` and `ffmpeg`; for `--ca`, an
`openssl` whose `x509` has `-not_before` and `-not_after` (the script
checks). Without `--ca` it needs no key of the demo CA. With it, the demo CA
folder (outside the repository: the script refuses one inside this checkout
or, from a worktree, the main one) gives the producer certificate and its
key, and the intermediate CA issues one certificate valid for three
minutes. Every key the script makes is deleted once its case is signed, and
any left if a step fails or the run is stopped; the CA's own keys are read
in place, never copied. The time-stamped cases
send a hash of the signature to DigiCert's public time stamp authority
(`--tsa` for another, `--no-tsa` to skip them).

`player.js` itself has none: it needs hls.js and a video. It is checked in
the browser with the three test playlists above. Two more have
none: `page.js`, which wires the page, and `draw.js`, which only draws what
`scenarios.js`, `overlay.js`, `journey.js` and `timeline.js` decided.

The player has no `package.json`, so for crapper and mutator the coverage
comes from Node's own test runner, written as LCOV where they read it. Node
does not create the folder of `--test-reporter-destination` (without it, it
exits 7), hence the `mkdir`:

```bash
mkdir -p coverage
node --test --experimental-test-coverage --test-reporter=lcov --test-reporter-destination=coverage/lcov.info "player/test/*.test.mjs"
../crapper/.venv/bin/python -m crapper --use-existing-coverage player/svta2053.js
../mutator/.venv/bin/python -m mutator --use-existing-coverage --test-command 'node --test "player/test/*.test.mjs"' player/svta2053.js
```

On Windows the paths are `.venv\Scripts\python`, and mutator needs Windows
Developer Mode: its workers are built with symlinks.

Deployed (see [infra/](../infra/README.md)) `out/` has no level of its own
(`../ad/`, `../content/`): the page picks the path from the hostname.

## What we found

- Up to v0.7.1 the player's files had no `Cache-Control`, so Chrome used its
  copies of them for a while without asking. With v0.7.1's modules cached, a
  new page that imports something they don't export stops with a
  `SyntaxError` before anything runs (tried in headless Chrome). The upload
  now says `no-cache`, and the import map in `index.html` gives those modules
  a new URL (`?v=2`) for the browsers that still hold the old ones. It doesn't
  need a new number at each version. The desktop app's built-in browser
  doesn't show this: it always fetches again.

- In SGAI the main player never sees the ad's playlist: the IDs have to be read
  from the interstitial's asset player. The ad's playlist is preloaded, so the
  IDs arrive before the ad starts, in time for a permission check. How early
  depends on hls.js's buffering: in the SGAI test (ad at 8 s) we saw them at
  5 s in one run and at 0.1 s in another; on the deployed SGAI stream (break
  at 60 s, 30 s of forward buffer by default) at about 30 s. So the player
  keeps what it read and calls `onAd(ad)` when the ad starts: on
  `INTERSTITIAL_ASSET_STARTED` for an interstitial asset, and when playback
  reaches the DATERANGE's `START-DATE` for the main playlist. The Events list
  shows both moments ("SVTA2053 read from …", then "Ad playing").
- The HAND registry needs no credentials for a Retrieve, and its CORS allows
  any origin (it echoes the request's `Origin`), so the player calls it
  directly: no proxy. An ID it doesn't know comes back as 401 with
  `{"message": "Unauthenticated"}`, not 404; `hand.js` reads only that as
  "not in HAND". Any other answer is "couldn't check": another 401 (if the
  registry started asking for a token), or a 404, which is a wrong URL (the
  server answers it with an HTML page).
- hls.js 1.6.15 resolves a relative `URI` in the asset list against the page,
  not against the asset list's URL. vast-2-sgai returns absolute URLs; the test
  asset list uses a path from the server root.
- One hls.js does not load a second stream while it plays an interstitial:
  attaching the video again from the middle of an SGAI ad left it with no
  media (hls.js 1.6.15). So `player.js` makes a new hls.js for each stream
  and destroys the one before; the seek guard and the ad reader stay and are
  reset.
- hls.js turns DATERANGEs into metadata cues only if the media is attached when
  the playlist arrives: attach first, then load.
- During an interstitial, `video.currentTime` counts from 0 (the ad's own
  clock), and the seek bar is the ad's. That is because the player sets
  `interstitialAppendInPlace: false`: otherwise hls.js appends the ad into the
  programme's buffer (our break resumes exactly where the ad ends) and
  ignores `X-RESTRICT="JUMP"`, so a seek past the break skips the ad and its
  HAND IDs ([sgai/README.md](../sgai/README.md)).
- The playlist MediaTailor stitches has no SVTA2053 `EXT-X-DATERANGE` unless
  the session is opened with `?aws.adSignalingEnabled=true`. It transcodes the
  MP4 and never reads the ad's own playlist: what it writes comes from the
  VAST (the `Creative` `id` and the `creative_signaling` extension).
- With that parameter the deployed stream has the DATERANGE and the player
  finds it, with CLASS `urn:sva:advertising-wg:ad-id-signaling`. Against the
  ad server deployed before this change it is unreadable (empty Ad-ID, empty
  `custom_vast_data`). `test/ssai-mediatailor.m3u8`, the same tag filled in by
  hand, shows the Ad-ID and the three HAND IDs. With the new VAST (a
  static file, a temporary playback configuration) the player shows the Ad-ID
  and the three HAND IDs of the stitched ad. Still to be seen on the deployed
  demo, once the ad server is.
- The seek guard, tried in the browser on `test/ssai.m3u8` and
  `test/ssai-mediatailor.m3u8` (ad at 8–20 s): a seek from 2 s to 25 s plays
  the ad from 8 s and then jumps to 25 s; during the ad, seeks to 15 s and
  10 s land where asked and seeks to 25 s and 2 s come back; once the ad has
  played, seeks to 2 s, 15 s and 26 s land where asked.
  `test/sgai.m3u8` behaves as before (no ad in the main playlist, so nothing to
  guard). There, during the interstitial, seeks inside the ad go through in
  both directions (`X-RESTRICT="JUMP"` only stops the jump over the break), so
  the SSAI guard allows them too.
- hls.js moves `currentTime` by itself over small gaps (a stitched ad starts
  and ends at a discontinuity), which also fires `seeking`. The guard ignores
  a seek shorter than 0.5 s, or it would send those back and stall.
- `createPlayer` was the most complex function in the repository
  (complexity 53 in ub-mode's crapper, no tests). Split into `adreader.js`,
  `guardSeeks` and the hls.js wiring, it is at 2 and no function of the
  player is over 9; the two moved parts have unit tests. The three test
  playlists give the same events, IDs and seek results as before the split.
  What is left without a unit test is the hls.js wiring in `player.js`.
- On the deployed MediaTailor stream the player finds the ad at 60–138 s from
  the DATERANGE. Seeking there is not tried yet: the segments' CloudFront
  sends no CORS header to a page on `localhost`, so that stream only plays
  from the deployed page.
- `svta2053.js` was only checked by hand in the browser until its unit
  tests (2 December 2026). With them, crapper (coverage from Node's test
  runner) puts its four functions at CRAP 3–6, down from 12–42, and mutator
  kills its 13 mutants (0 before). dryer reads TypeScript but not `.js` or
  `.mjs`, so it does not see the player; run on `.ts` copies of
  `svta2053.js`, its tests and `seekguard.js`, it finds no duplicates.
- The page with the design's layout (7 December 2026), served locally: at
  1440 px and at 375 px nothing overflows, the selectors sit under the title
  and each option is 44 px high. Each of the four selector combinations
  loads its stream's URL. `test/ssai-mediatailor.m3u8` and `test/sgai.m3u8`
  with `?debug=1` give the same events and the same IDs as the old page, and
  the seek over the ad is still sent back to it. **Not seen yet:** the four
  scenarios playing, which needs the deployed page (the MediaTailor stream
  does not play from `localhost`, and there was no `out/sgai/` locally).
- `scenarios.js` under ub-mode's tools: crapper puts its functions at CRAP
  1–5. mutator found a fallback no input could reach (a default path for
  when no path has a stream; SGAI always has one), now removed. Its five
  other survivors are all `??` → `||`, which give the same answer here: the
  values are a URL, a name from the list, or nothing, never an empty string.
- mutator (ub-mode's tools) kills every mutant of `decideSeek` and
  `markPlayed` (in `seekguard.js`) but one, which no test can kill:
  `from < b.start` → `<=` in `decideSeek`. With `from === b.start` the ad
  already counts as playing (the check before it), so the two never give
  different answers. The tests sit on every other edge.
- `pagestate.js` and `onAdEnd`, tried in the browser with `?debug=1`:
  `?src=test/ssai.m3u8` gives "Page: checking" when the ad starts (8.3 s),
  "verified" 1.5 s later and "adEnded" at 21.0 s, just past the ad's end,
  with the last ad's sentence. A copy of `test/sgai.m3u8` in the place of
  the SGAI tampered stream (`?path=sgai&ad=tampered`) gives "checking" with
  no result on any row, then "notVerified" with one ID that differs, then
  "adEnded" when the interstitial ends. The real tampered streams are not
  tried: they need the deployment. crapper puts every function of
  `pagestate.js` at CRAP 3 or less; mutator kills its mutants but one, which
  no test can kill (`ad.hand ?? {}` → `||`: `hand` is an object or missing,
  never another falsy value).
- The three scenarios (#144), tried in the browser with `?debug=1` on SGAI,
  with a copy of `test/sgai.m3u8` in the place of `out/sgai/legit.m3u8` and
  `tampered.m3u8`. Legitimate ad: "checking" when the ad starts, "verified"
  1.5 s later with three rows "Match" and the delivery kept, then "adEnded"
  with "Last ad: all 3 IDs matched what was signed.". Non-existent HAND ID:
  "notVerified" with the last row "Not in HAND" and the delivery kept.
  Swapped HAND ID: "notVerified" with the last row "Differs", no signed ID
  (the mock has none) and the delivery changed. At 375 px the three options
  of the selector wrap to two lines inside it; nothing overflows. **Not
  seen:** SSAI and the real streams, which need the deployment. Nothing
  draws the state yet (#118, #119), so this is `window.__page` and the
  Events list, not the page's look.
- The overlay (#118), tried in the browser on the same local SGAI stream.
  The chips and the CR icon with its three dots appear when the ad starts;
  1.5 s later the badge turns and the panel opens by itself: teal with
  three "Match" rows for the legitimate ad, red with "Not in HAND" on one
  line for the non-existent ID, red with "Differs" for the swapped one. A
  click on the icon closes and reopens the panel; Escape from a link inside
  it closes it and puts the focus back on the icon. When the ad ends all
  three go away. At 375 px the panel is inside the video, above the
  controls (133 px high, so it scrolls), and nothing overflows the page.
  A click on the icon while it shows the three dots changes nothing and
  the panel still opens; with the focus on a link of the panel when the ad
  ends, it lands on the play button.
  **Not seen:** SSAI and the real streams, a screen reader, and the grey
  "couldn't check" look, which the mock never gives (the unit tests have
  it).
- "How the IDs travel" (#119), tried in the browser on the same local SGAI
  stream with the non-existent ID: before the ad the signing side is teal
  ("Signed") and the rest grey ("Pending", "Waiting"); while the check runs
  it is still grey, with the checking sentences; when it finishes the
  delivery turns teal ("3 IDs") and the check red ("Not verified", "ID not
  found in HAND"), together with the CR icon; after the ad the steps are
  the same and the third milestone says "Last ad: 1 ID did not exist in
  HAND. Validation failed.". The button opens and closes the steps. Six
  steps in a row with arrows at 1360 px, three at 1024 px, one at 375 px
  with the milestones stacked; nothing overflows. **Not seen in the
  browser:** the other two scenarios in this section (the unit tests have
  them), SSAI and the real streams.
- A review found the signing side green next to "Manifest signature: Not
  valid" in the panel: it was always "ok". It now follows the signature
  once there is a result. Only the unit tests have it: the mock always
  gave a valid signature, and so do the two packaged ads.
- The real checks on the page (#120), tried in the browser: this page served
  locally, on the deployed streams and manifests, SGAI and SSAI, with
  `?debug=1`. The entries above that say "1.5 s later" and "the mock" are
  from before it. Legitimate ad: "verified", three "Match" rows, "Signed by"
  and "App or device used" with the manifest's values and "Issued on" "Not
  in the manifest". Non-existent and Swapped HAND ID, both the tampered ad:
  "notVerified", the last row "Not in HAND", the delivery "One ID was
  changed on the way to one that does not exist in HAND." In each the page
  agrees with the "Checks:" line of the events. The result came before the
  ad started every time, so the three dots of "checking" were not seen.
  Before the ad nothing is red. **Not seen:** the deployed page itself
  (it needs a release), a scenario that differs from the other (#145), a
  check that could not run and an invalid signature (the unit tests have
  both).
- The player's height follows the window, tried in the browser: 526 px in
  a 1440 × 780 window and 296 px in a 1000 × 550 one, both with the controls
  inside the window; still 640 px in a 1440 × 1000 one, and 16:9 at 375 px.
  In the 550 px window the Content Credentials panel is 160 px high, so it
  scrolls. The header's height is a number in the rule (230 px, its height
  on one line): where the selectors wrap, the player ends a little below
  the window.
- The page's own controls, tried in the browser at 800 px and at 375 px
  (nothing overflows, the button and the bar are 44 px high). On
  `test/ssai.m3u8` the programme's bar is 0:16 long (the video is 28 s), with
  the dot at its half; a seek to 0:13 on it plays the ad first, on the ad's
  bar (0:00 to 0:12), and then goes on to 0:13. Space on the button plays,
  and the right arrow on the bar moves one second. On `test/sgai.m3u8` the
  same bar and dot; a seek to 0:13 starts the interstitial and the bar
  becomes the ad's, seeks inside the ad land where asked, and a seek to its
  end ends it. Touch was not tried: the bar is a range input, which the
  browser handles, but no touch device was used.
- **The programme's bar was 78 s longer on SGAI** (#156, found on the
  deployed v0.5.0): 13:32 against 12:14 on SSAI, and the clock went from
  1:00 to 2:18 when the ad ended. The SGAI content playlist keeps the
  break's filler, which the interstitial replaces (`X-RESUME-OFFSET` is the
  break's duration, `sgai/README.md`); `test/sgai.m3u8` has
  `X-RESUME-OFFSET=0`, so it never showed. The bar now leaves out what each
  interstitial replaces. Checked with this player served locally on the
  deployed streams (8 December 2026, hls.js 1.6.15, Chromium): both paths
  show 12:14 with the dot at 8.17 % of the bar, and on SGAI the clock reads
  1:01 a second after the ad ends. Not checked on the deployed player until
  this change is released.
- One difference between the paths is left: after an ad started by a seek
  over it, SSAI goes on to the position asked for (the seek guard's
  `resume`), and SGAI resumes at the break (hls.js). The controls don't
  change either rule.
- hls.js lists the interstitials before any of them plays
  (`hls.interstitialsManager.events`, each with its `startTime` on the
  programme's timeline): that is where the SGAI marks come from.
- crapper puts every function of `timeline.js` at CRAP 4 or less; mutator
  kills its mutants.
- The signature check in the browser (7 December 2026, served locally, c2pa-web
  0.17.1 from jsdelivr), with `?src=test/sgai.m3u8&debug=1` and
  `test/ssai-mediatailor.m3u8`: against the signed ad's manifest, signature ✓
  and IDs ✗ (the test playlists' placeholder IDs aren't the signed ones);
  against a test manifest signed with those IDs, both ✓; with one byte of its
  Type 04 changed, signature ✗ (`assertion.hashedURI.mismatch`) and IDs not
  compared; with no manifest, "couldn't check" (404). **Not seen yet:** the
  real streams, legit and tampered, with the manifest published: the deployed
  ad playlist sends no CORS header to `localhost`, so SGAI doesn't play there,
  and the manifest isn't uploaded until `upload.sh media` runs.
- **c2pa-web can't be loaded from jsdelivr with an integrity hash** (#203, 29
  December 2026). `+esm` is a bundle jsdelivr makes itself: its own header
  says "Do NOT use SRI with dynamically generated files", and it imports two
  more of them. So the code is our own copy. Read in the browser, it gives
  the same manifest store as the `+esm` one, for two manifests; the two
  signer cases that need no demo CA agree; a manifest whose CA is made the
  trust anchor passes, and with its Type 04 changed the IDs don't match. With
  one bit of the wasm changed the browser blocks it and the check says
  "couldn't check the signature: couldn't read the manifest: Failed to
  fetch". **Not seen:** the signed ad's own manifest with this copy.
- **Signers the player must refuse** (#162, 14 December 2026). A 1 s clip
  with placeholder IDs, signed once per signer with c2patool 0.27.22; each
  detached manifest read in the browser by `signature.js` (c2pa-web 0.17.1,
  `trustanchors.js` as the only anchor). `test/make_signer_cases.py` and
  `test/signer-cases.html` make and read them again ("How to run"); the
  codes are in `test/signature.test.mjs`. The script makes neither of the
  last row's certificates: c2patool would not sign with them, and one valid
  in 2030 from the demo CA is better not issued at all.

  | Signer | c2pa-web gives | The check |
  |---|---|---|
  | The demo producer certificate (control) | `signingCredential.trusted`; only `assertion.bmffHash.mismatch` fails | Passes |
  | A chain from another CA | `signingCredential.untrusted` | Fails, the IDs not compared |
  | Another CA with the demo CA's names (O=Qualabs, the same CNs), other keys | `signingCredential.untrusted` | Fails. The manifest's issuer is "Qualabs", but the panel shows "Signature not valid" in its place (`overlay.js`) |
  | Issued by the demo intermediate CA for three minutes, signed while valid, read after | `signingCredential.untrusted`, `signingCredential.expired` | Fails. Read before it expired, it passed |
  | The same with an RFC 3161 time stamp (DigiCert's TSA) | `timeStamp.validated`, and still `untrusted` and `expired` | Fails |
  | Valid only from 2030, or only in 2025 | Nothing: c2patool won't sign, "the certificate was not valid at time of signing" | Not tried |

  c2patool reads the expired ones differently: it keeps
  `signingCredential.trusted` and adds `signingCredential.expired`. Both
  refuse them. **Not tried:** a certificate that is not valid yet when the
  player reads it (it needs the reader's clock set back, or a tool that
  signs without that check; changing `Date` in the page does not reach
  c2pa-web), revocation (the demo CA publishes none), and the time stamp
  authority in the trust list. The panel with these signers was not seen on
  the page: the `overlay.js` behaviour is from its unit tests.
