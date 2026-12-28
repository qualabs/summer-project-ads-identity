// breaks.js — whether a time is inside an ad break. The control bar
// (timeline.js), the seek guard (seekguard.js) and the ad reader
// (adreader.js) all ask it, and have to agree on the edges.
//
// A break is {start, end}, in the unit of the time asked about: its start is
// in it, its end is not.

export const inBreak = ({ start, end }, time) => time >= start && time < end;
