// Turning a slide PDF into a draft lecture: the text part. pdf.js gives each page's text as small pieces with a position and a size;
// this file groups them into lines, picks each slide's title, turns the rest into points and drops page numbers and footers.
// No browser code here and no imports from ui.js, so tools/test_slides.mjs can run it in Node. The screen is js/slidesimport.js.
import { MARK, LIMITS, ICONS } from "./itemrules.js";

export const MAX_PAGES = 120, MAX_BYTES = 60 * 1024 * 1024, PICTURES_PER_CLASS = 400;
const TITLE_MAX = 150, POINT_MAX = 500, POINTS_MAX = 15, ALT_MAX = 200, LECTURE_TITLE_MAX = 100;

/* ---------- cleaning text ---------- */
// the characters the rules refuse (control, invisible spacing and direction characters, the reserved marker) plus a soft hyphen.
// Private-use characters are what symbol fonts (Wingdings and the like) give for bullets; they are dropped too.
const INVISIBLE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ue000-\uf8ff]/g;
const SPACES = /[\t\n\r\u00a0\u2028\u2029\u2000-\u200a\u202f\u205f\u3000]/g;
export function clean(s) {
  return String(s ?? "").replace(SPACES, " ").replace(INVISIBLE, "").split(MARK).join("").replace(/ {2,}/g, " ").trim();
}
// at most n characters (counted the way the database counts them), ending in "…" when something was cut
export function clip(s, n) {
  const a = Array.from(s);
  return a.length <= n ? s : a.slice(0, n - 1).join("").trimEnd() + "…";
}

/* ---------- pieces of text into lines ---------- */
// multiply two pdf.js transforms (the same sum as pdfjsLib.Util.transform)
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];

// page: { height } in PDF units, and optionally the viewport's transform (then rotated or cropped pages come out the right way up).
// Returns lines from top to bottom: { text, x, y, size } with y measured down from the top of the page. Pieces far apart on one
// line (two columns) become separate lines, marked gap, so their words are not run together.
export function toLines(items, page = {}) {
  const vt = Array.isArray(page.transform) ? page.transform : null, H = page.height || 0, sc = vt ? Math.hypot(vt[0], vt[1]) || 1 : 1;
  const bits = [];
  for (const it of items || []) {
    if (!it || typeof it.str !== "string" || !Array.isArray(it.transform) || !it.str.trim()) continue; // spaces between pieces are worked out from positions
    const m = vt ? mul(vt, it.transform) : it.transform;
    const size = Math.hypot(m[2], m[3]) || (it.height || 0) * sc || 1;
    bits.push({ str: it.str, x: m[4], y: vt ? m[5] : H - m[5], size, w: (it.width || 0) * sc });
  }
  bits.sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const b of bits) {
    const r = rows[rows.length - 1];
    if (r && Math.abs(b.y - r.y) <= Math.max(1, 0.45 * Math.max(b.size, r.size))) r.bits.push(b); // raised or lowered pieces (like the 2 in km²) stay on their line
    else rows.push({ y: b.y, size: b.size, bits: [b] });
  }
  const out = [];
  for (const r of rows) {
    r.bits.sort((a, b) => a.x - b.x);
    let seg = null;
    for (const b of r.bits) {
      const end = seg && (seg.last.w ? seg.last.x + seg.last.w : seg.last.x), gap = seg ? b.x - end : 0, size = Math.max(b.size, seg ? seg.size : 0);
      if (seg && gap > 4 * size) { out.push(seg); seg = null; }
      if (!seg) { seg = { str: b.str, x: b.x, y: r.y, size: b.size, last: b, gap: out.length > 0 && out[out.length - 1].y === r.y }; continue; }
      const space = (gap > 0.15 * size || !seg.last.w) && !/\s$/.test(seg.str) && !/^\s/.test(b.str);
      seg.str += (space ? " " : "") + b.str; seg.size = Math.max(seg.size, b.size); seg.last = b;
    }
    if (seg) out.push(seg);
  }
  // a private-use character at the start of a line is a symbol-font bullet: it becomes a plain bullet before cleaning drops the rest
  return out.map((s) => ({ text: clean(s.str.replace(/^\s*\p{Co}/u, "• ")), x: s.x, y: s.y, size: s.size, gap: s.gap })).filter((l) => l.text);
}

/* ---------- what to leave out ---------- */
// a page number ("12", "Page 3", "3 / 40", "Slide 7 of 20") or a line of nothing but symbols
const PAGE_NO = /^(page|slide|p\.?|pg\.?)?\s*#?\d{1,4}(\s*(\/|of|-)\s*\d{1,4})?$/i;
export const isNoise = (t) => PAGE_NO.test(t) || /^[\p{P}\p{S}\s]+$/u.test(t);
// lines that repeat on most slides (a course code, a copyright line, "Lecture 5, slide 12") are footers or headers. They are compared
// as they are, except that in the bottom eighth of the slide numbers are ignored (a footer often carries the slide number; a title like "Topic 3" must not count)
const keyOf = (l, height) => { const t = l.text.toLowerCase(); return height && l.y > 0.875 * height ? "~" + t.replace(/\d+/g, "#") : t; };
export function repeatedLines(deck, heights = []) {
  if (deck.length < 4) return new Set();
  const seen = new Map();
  deck.forEach((lines, i) => new Set(lines.map((l) => keyOf(l, heights[i]))).forEach((k) => seen.set(k, (seen.get(k) || 0) + 1)));
  return new Set([...seen].filter(([, n]) => n > deck.length / 2).map(([k]) => k));
}

/* ---------- one slide: its title and its points ---------- */
// a bullet at the start of a line: a symbol followed by a space (the symbol is taken off), or a number like "1." or "2)" (kept, it says the order)
const BULLET = /^([•◦▪▫●○■□◆◇►▶▸▹‣⁃∙·➢➣➤➔→⇒✓✔✗✘❖⦿⦾⚫⚪★☆♦❑❒◘◙]|[-–—*+>o](?=\s))\s*/;
const NUMBERED = /^(\d{1,2}|[a-z])[.)]\s/i;
const endsSentence = (t) => /[.!?:]["'”’)\]]*$/.test(t);

// lines (from toLines, already without page numbers and footers) into { title, bullets, chars }. height: the page's height, to know what is "near the top"
export function slideText(n, lines, height = 0) {
  const fallback = `Slide ${n}`;
  if (!lines.length) return { n, title: fallback, bullets: [], chars: 0, named: false };
  // the title: the largest text in the top part of the slide (the first such line when several are the same size), else the first line
  const top = lines.map((l, i) => i).filter((i) => !height || lines[i].y <= 0.45 * height);
  let ti = top.length ? top[0] : 0;
  for (const i of top) if (lines[i].size > lines[ti].size * 1.02) ti = i;
  // a long title wraps onto one or two more lines of the same size right below it
  const used = new Set([ti]); let title = lines[ti].text.replace(BULLET, "");
  for (let j = ti + 1; j < lines.length && j <= ti + 2; j++) {
    const a = lines[j - 1], b = lines[j];
    if (Math.abs(b.size - a.size) > 0.1 * a.size || b.y - a.y > 1.6 * a.size || b.gap || BULLET.test(b.text) || endsSentence(title)) break;
    title += " " + b.text; used.add(j);
  }
  // the points: a new one starts at a bullet, after a line that ends a sentence, at a clear change of size or a larger gap (a new paragraph);
  // otherwise the line carries on the point above (a long point wrapped over two lines)
  const points = []; let prev = null;
  lines.forEach((l, i) => {
    if (used.has(i)) return;
    const bullet = BULLET.test(l.text) || NUMBERED.test(l.text), t = l.text.replace(BULLET, "");
    if (!t) return;
    const cur = points[points.length - 1], lower = /^\p{Ll}/u.test(t);
    const fresh = !cur || !prev || bullet || l.gap || endsSentence(cur) || Math.abs(l.size - prev.size) > 0.2 * prev.size || (!lower && l.y - prev.y > 1.45 * Math.max(l.size, prev.size)) || l.y < prev.y || l.x < prev.x - 2 * l.size; // the last: back to a column further left
    if (fresh) points.push(t);
    else points[points.length - 1] = /\p{L}-$/u.test(cur) && /^\p{L}/u.test(t) ? cur + t : cur + " " + t; // "plate-" + "tectonics" keeps its hyphen
    prev = l;
  });
  // at most 15 points: the ones past the 15th are added to the end of the 15th (then cut at 500 characters), so short extras are kept
  if (points.length > POINTS_MAX) points.splice(POINTS_MAX - 1, points.length, points.slice(POINTS_MAX - 1).join(" "));
  const bullets = points.map((p) => clip(p, POINT_MAX)), cut = clip(clean(title), TITLE_MAX);
  return { n, title: cut || fallback, bullets, chars: Array.from(title + bullets.join("")).length, named: !!cut };
}

// the whole deck. pages: [{ items (from getTextContent), height, transform? }] in order. Returns one { n, title, bullets, chars } per page
export function readDeck(pages) {
  const deck = pages.map((p) => toLines(p.items, p).filter((l) => !isNoise(l.text)));
  const heights = pages.map((p) => p.height || 0), rep = repeatedLines(deck, heights);
  return deck.map((lines, i) => slideText(i + 1, lines.filter((l) => !rep.has(keyOf(l, heights[i]))), heights[i]));
}

/* ---------- what is saved ---------- */
export const altOf = (s) => clip(s.named ? `Slide ${s.n}: ${s.title}` : `Slide ${s.n}`, ALT_MAX);
// the note for one slide (run tidy() and problem() on it before saving, as for anything else)
export function noteBody(s, path) {
  const b = { title: s.title };
  if (s.bullets.length) b.bullets = s.bullets.slice();
  if (path) b.img = { path, alt: altOf(s) };
  return b;
}
export function lectureBody(title, label) {
  const b = { title: clip(clean(title), LECTURE_TITLE_MAX) || "Lecture from slides", icon: ICONS[0] };
  const c = clip(clean(label), 60); if (c) b.chapter = c;
  return b;
}
// a lecture title from the file's name: "Lecture_05_Plate Tectonics (1).pdf" -> "Lecture 05 Plate Tectonics"
export function titleFromFile(name) {
  let s = String(name || "").replace(/\.pdf$/i, "").replace(/\s*\(\d+\)\s*$/, "").replace(/_+/g, " ");
  if (!/\s/.test(s)) s = s.replace(/[-.]+/g, " "); // a name like plate-tectonics-week3
  s = clean(s);
  return s ? clip(s[0].toUpperCase() + s.slice(1), LECTURE_TITLE_MAX) : "Lecture from slides";
}

// a slide starts ticked unless it has almost no text and almost nothing drawn (ink: the share of the thumbnail that is not white)
export const keepByDefault = (s, ink) => s.chars >= 3 || ink >= 0.01;
// rgba pixels (canvas getImageData().data): the share that is clearly not white
export function inkShare(data) {
  let ink = 0; const n = Math.floor(data.length / 4);
  for (let i = 0; i < n * 4; i += 4) if (data[i + 3] > 16 && (data[i] < 230 || data[i + 1] < 230 || data[i + 2] < 230)) ink++;
  return n ? ink / n : 0;
}

// would adding a lecture of `slides` notes pass a class limit? Returns the reason in plain words, or null when it fits.
// items: what the class holds now; pictures: how many of them have a picture
export function roomFor({ items, pictures, slides, usePictures }) {
  const per = LIMITS.itemsPerLecture, cls = LIMITS.itemsPerClass, itemRoom = Math.max(0, cls - items - 1), picRoom = Math.max(0, PICTURES_PER_CLASS - pictures);
  if (slides > per) return `A lecture holds up to ${per} items and this would make ${slides} notes. Split the PDF into smaller parts.`;
  if (slides > itemRoom) return `A class holds up to ${cls} items. This class has room for ${itemRoom} more notes, and this would add ${slides}. Delete items you no longer need, leave out some slides, or split the PDF.`;
  if (usePictures && slides > picRoom) return `A class holds up to ${PICTURES_PER_CLASS} pictures. This class has room for ${picRoom} more, and this would add ${slides}. Leave out some slides, or untick "Use the slide pictures".`;
  return null;
}
