// draw.js — puts on the page what the other modules decided. It only draws:
// what to show comes from scenarios.js, overlay.js, journey.js and
// timeline.js, and page.js says when. The elements are index.html's.
//
// The IDs and every other value go in as text, never as markup.

import { clock, filled, spoken } from "./timeline.js";

export const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// --- The selectors

function drawOption({ label, available, href, current }) {
  const node = el(available ? "a" : "span", "", label);
  if (available) {
    node.href = href;
    node.setAttribute("aria-current", String(current));
  } else {
    node.setAttribute("aria-disabled", "true");
    node.title = "No stream for this scenario";
  }
  return node;
}

// options: what selectors() gives (scenarios.js)
export function drawSelectors({ path, scenario }) {
  $("path").replaceChildren(...path.map(drawOption));
  $("scenario").replaceChildren(...scenario.map(drawOption));
}

// --- The notice, the loader and the events

// A sentence in the middle of the video, for what stops the page from working
export function notice(text) {
  $("notice").textContent = text;
  $("notice").hidden = !text;
}

// The loader is over the video from the moment a stream is asked for until
// its first picture is there, or until hls.js gives up on it.
export const loading = (on) => { $("loader").hidden = !on; };

// The newest event goes first. time: the video's, in seconds
export function drawEvent(time, text, kind) {
  const line = el("div", "ev" + (kind ? ` ${kind}` : ""));
  line.append(el("span", "t", `t=${time.toFixed(2)}s `), text);
  $("events").prepend(line);
}

// --- Over the video while an ad plays (overlay.js): the chips, the CR icon
// and the Content Credentials panel

export function drawChips(chips) {
  for (const kind of ["clock", "path", "adId"]) {
    const chip = chips.find((c) => c.kind === kind);
    $(`chip-${kind}`).hidden = !chip;
    if (!chip) continue;
    if (kind === "adId") {
      $("chip-adId-text").textContent = chip.text;
      $("chip-adId-id").textContent = chip.id;
    } else if ($(`chip-${kind}`).textContent !== chip.text) {
      $(`chip-${kind}`).textContent = chip.text;
    }
  }
}

function drawValue(id, { text, missing }) {
  $(id).textContent = text;
  $(id).classList.toggle("missing", missing);
}

// A line under a row's own: another ID, or none, and what it is
function drawOther(id, text) {
  const line = el("div", "line signed");
  if (id) line.append(el("span", "id", id));
  line.append(el("span", "result", text));
  return line;
}

function drawRow(row) {
  const li = el("li", "row");
  li.dataset.tone = row.tone;
  const id = el(row.href ? "a" : "span", "id", row.id);
  if (row.href) Object.assign(id, { href: row.href, target: "_blank", rel: "noopener" });
  const line = el("div", "line");
  line.append(id, el("span", "result", row.result));
  li.append(el("span", "type", row.label), line);
  if (row.signed) li.append(drawOther(row.signed, "Signed"));
  // What the ad's segments carry, when they disagree with the playlist
  if (row.segment) li.append(drawOther(row.segment.id, row.segment.text));
  return li;
}

function drawPanel(panel) {
  $("banner").dataset.tone = panel.banner.tone;
  $("banner-text").textContent = panel.banner.text;
  for (const id of ["signer", "issuedOn", "app"]) drawValue(id, panel[id]);
  $("signature").textContent = panel.signature.text;
  $("signature").dataset.tone = panel.signature.tone;
  $("rows").replaceChildren(...panel.rows.map(drawRow));
  $("rows").parentElement.hidden = panel.rows.length === 0;
}

// The icon and the panel go away with the ad. If the keyboard's focus is on
// one of them it moves to the play button, not to the top of the page.
function keepFocus(view) {
  const leaving = [$("cr"), $("credentials")].filter((node, i) => (i === 0 ? !view : !view?.panel));
  if (leaving.some((node) => node.contains(document.activeElement))) $(view ? "cr" : "play").focus();
}

// view: what overlay() gives, null on programme content
export function drawOverlay(view) {
  keepFocus(view);
  const announce = view?.announce ?? "";
  if ($("announce").textContent !== announce) $("announce").textContent = announce;
  $("chips").hidden = !view;
  $("cr").hidden = !view;
  $("credentials").hidden = !view?.panel;
  if (!view) return;
  drawChips(view.chips);
  $("cr").dataset.state = view.icon.state;
  $("cr").setAttribute("aria-label", view.icon.label);
  $("cr").setAttribute("aria-expanded", String(view.icon.expanded));
  if (view.panel) drawPanel(view.panel);
}

// --- "How the IDs travel" (journey.js): three milestones, and the six steps
// behind them when "How it works" is open

// What a tone means, for who can't see its colour or its icon
const TONE = { ok: "Done", bad: "Problem", wait: "Waiting" };
const icon = (tone) => $(`icon-${tone}`).content.cloneNode(true);

function drawMilestone({ title, text, tone }) {
  const li = el("li", "milestone");
  li.dataset.tone = tone;
  const mark = el("span", "mark");
  mark.append(icon(tone), el("span", "visually-hidden", `${TONE[tone]}: `));
  const words = el("div", "words");
  words.append(el("span", "title", title), el("span", "text", text));
  li.append(mark, words);
  return li;
}

function drawStep({ n, title, text, carry, chip, tone }) {
  const li = el("li", "step");
  li.dataset.tone = tone;
  li.append(el("span", "n label", `Step ${n}`), el("span", "title", title), el("span", "text", text),
            el("span", "carry", carry), el("span", "state", chip));
  return li;
}

export function drawJourney({ milestones, steps }) {
  $("milestones").replaceChildren(...milestones.map(drawMilestone));
  $("steps").replaceChildren(...steps.map(drawStep));
}

export function openSteps(open) {
  $("steps").hidden = !open;
  $("steps-toggle").setAttribute("aria-expanded", String(open));
  $("steps-toggle").textContent = open ? "Hide the details" : "How it works";
}

// --- The controls

function drawMark(at) {
  const mark = el("span", "mark");
  mark.style.left = `${at * 100}%`;
  return mark;
}

// bar: what timeline() gives (timeline.js)
export function drawBar(bar, paused) {
  $("controls").dataset.mode = bar.mode;
  $("controls").dataset.playing = String(!paused);
  $("play").setAttribute("aria-label", paused ? "Play" : "Pause");
  $("position").textContent = clock(bar.position);
  $("duration").textContent = clock(bar.duration);
  $("fill").style.width = `${filled(bar) * 100}%`;
  $("seek").max = bar.duration;
  $("seek").value = bar.position;
  $("seek").setAttribute("aria-valuetext", spoken(bar));
  $("marks").replaceChildren(...bar.marks.map(drawMark));
}

export function drawSound(muted) {
  $("controls").dataset.muted = String(muted);
  $("mute").setAttribute("aria-label", muted ? "Unmute" : "Mute");
}
