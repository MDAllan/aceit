// Students' own classes: the rows of own_classes and own_items (supabase/patch10.sql) turned into the classes and lectures the study screens
// already understand, and the rules (no AI) that make study material from what the student typed:
//   - flashcards from a pasted list ("term - meaning" on each line) or found in their notes ("Magma is molten rock...")
//   - notes from pasted text (a title line, then the points)
//   - quiz questions made from the flashcards and notes: "which term matches?", "what does X mean?" and fill in the blank,
//     with the wrong answers taken from the student's other flashcards. They are worked out here every time and never stored.
// No browser code here: tools/test_own.mjs runs it in Node.
import { mark } from "./classcontent.js";
import { isTerm } from "./glossaryrules.js";

// the most one student may keep: the same numbers as public.own_limits() in supabase/patch10.sql (tools/test_own.mjs compares them)
export const OWN_LIMITS = { classes: 12, lecturesPerClass: 60, itemsPerLecture: 300, itemsPerClass: 2000, itemsPerPerson: 6000, perPaste: 150 };
export const OWN_GAMES = ["match", "memory", "blitz", "guess", "speed"];
// the colours a class can have (the class look list, each keeps white text readable) and the icons
export const OWN_COLOURS = ["#2563eb", "#7c3aed", "#c0392b", "#b45309", "#047857", "#0e7490", "#be185d", "#a21caf"];
export const OWN_ICONS = ["\u{1F4D8}", "\u{1F4D7}", "\u{1F4D9}", "\u{1F4D5}", "\u{1F9EA}", "\u{1F52C}", "\u{1F9EC}", "\u{1F30D}", "\u{1F4D0}", "\u{1F4CA}", "\u{1F9E0}", "\u{1F4A1}", "\u{2697}\u{FE0F}", "\u{1F3DB}\u{FE0F}", "\u{1F3A8}", "\u{1F4BB}"];

/* ---------- stable short names (the same on every device) ---------- */
const fnv = (str, seed) => { let x = seed >>> 0; for (let i = 0; i < str.length; i++) { x ^= str.charCodeAt(i); x = Math.imul(x, 16777619) >>> 0; } return x; };
const hex = (s, n) => (fnv(String(s), 2166136261).toString(16).padStart(8, "0") + fnv(String(s), 0x9747b28c).toString(16).padStart(8, "0")).slice(0, n);
const h32 = (s) => fnv(String(s), 2166136261);
export const subjectId = (classId) => "my" + hex(classId, 10);   // a class of one's own, in addresses and in progress
export const lectureId = (rowId) => "o" + hex(rowId, 12);
export const itemId = (rowId) => "ox" + hex(rowId, 10);
const autoId = (key) => "oq" + hex(key, 10);

const trim = (s) => String(s ?? "").replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
const norm = (s) => trim(s).toLowerCase().replace(/\s+/g, " ");
const clip = (s, n) => (Array.from(s).length > n ? Array.from(s).slice(0, n - 1).join("").trimEnd() + "…" : s);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const order = (a, b) => (a.position || 0) - (b.position || 0) || String(a.created_at || "").localeCompare(String(b.created_at || "")) || String(a.id).localeCompare(String(b.id));

/* ---------- reading what the student pastes ---------- */
// a bullet or a number at the start of a line ("- ", "• ", "1. ", "a) ") is not part of the text
const LEAD = /^\s*(?:[•◦▪●○■□◆►▶▸‣⁃∙·➢➤→✓✔*+-]|\d{1,3}[.)]|[a-z][.)])\s+/i;
const unbullet = (s) => trim(String(s).replace(LEAD, ""));
// between a term and its meaning: a tab, " | ", " - ", " – ", " — ", ": ", " = " (the first one on the line counts)
const SEPS = ["\t", " | ", " - ", " – ", " — ", ": ", " = ", " -- "];

// One flashcard per line: "Magma - molten rock below the surface", "Magma: molten rock...", or two columns copied from a spreadsheet or Quizlet.
// Returns { items: [{ front, back }], errors: [{ line, message }] }
export function parseTermList(raw) {
  const items = [], errors = [];
  String(raw ?? "").replace(/\r/g, "").split("\n").forEach((line, i) => {
    if (!trim(line)) return;
    const text = line.replace(/^\s*(?:[•◦▪●○■□◆►▶▸‣⁃∙·➢➤→✓✔*+–—-]|\d{1,3}[.)])\s+/, "");
    let at = -1, len = 0;
    for (const s of SEPS) { const k = text.indexOf(s); if (k > 0 && (at < 0 || k < at)) { at = k; len = s.length; } }
    if (at < 0) { errors.push({ line: i + 1, message: `Line ${i + 1}: put a dash, a colon or a tab between the term and its meaning.` }); return; }
    const front = trim(text.slice(0, at)), back = trim(text.slice(at + len).replace(/^[\t|]+/, ""));
    if (!front || !back) { errors.push({ line: i + 1, message: `Line ${i + 1}: both the term and its meaning are needed.` }); return; }
    items.push({ front: clip(front, 200), back: clip(back, 800) });
  });
  return { items, errors };
}

// Notes pasted as text: a blank line between notes. The first line of each is its title, the other lines are its points.
// A note with more than 15 points carries on in a second note with the same title. Returns { items: [{ title, bullets }], errors }
export function parseNotes(raw) {
  const items = [], errors = [];
  String(raw ?? "").replace(/\r/g, "").split(/\n\s*\n/).map(trim).filter(Boolean).forEach((block, bi) => {
    const lines = block.split("\n").map(unbullet).filter(Boolean);
    let title = lines.shift() || "";
    title = title.replace(/[:]$/, "");
    if (!title) { errors.push({ block: bi + 1, message: `Note ${bi + 1}: the title is missing.` }); return; }
    const pts = lines.map((p) => clip(p, 500));
    if (!pts.length) { items.push({ title: clip(title, 150) }); return; }
    for (let k = 0; k < pts.length; k += 15) items.push({ title: clip(k ? `${title} (continued)` : title, 150), bullets: pts.slice(k, k + 15) });
  });
  return { items, errors };
}

/* ---------- flashcards found in notes ---------- */
// "Magma is molten rock", "Plate tectonics refers to...", "Weathering: the breaking down of rock", "Molten rock is called magma."
const ARTICLE = /^(?:an?|the)\s+/i;
const DEFINE = /^(.{2,60}?)\s+(?:is|are|refers to|refer to|means|mean|is defined as|are defined as|is known as|is called)\s+(.{8,})$/i;
const CALLED = /^(.{8,}?)\s+(?:is|are)\s+(?:called|known as|termed)\s+(.{2,60}?)[.]?$/i;
const COLON = /^(.{2,60}?)\s*(?::|\s[–—-])\s+(.{8,})$/;
// slide titles that name the slide, not a term
const NOT_TERMS = /^(?:learning )?(?:objectives?|outline|agenda|overview|summary|review|questions?|announcements?|today|contents|references|readings?|homework|reminders?|lab|quiz|exam|midterm|final|introduction|conclusions?|key (?:points|terms|ideas)|recap|chapter|lecture|unit|week|part|section|slide)\b/i;
// words that start a sentence about something, not the name of a thing ("This is important", "They are...")
const POINTERS = /^(?:this|that|these|those|it|its|they|them|there|here|he|she|we|you|i|which|each|both|one|some|many|most|all|every|another|such|our|your|their)\b/i;
const termy = (t) => isTerm(t) && !NOT_TERMS.test(t) && !POINTERS.test(t) && !/^\d/.test(t) && /\p{L}/u.test(t);

// one point of a note as a flashcard { front, back }, or null
export function definitionIn(point) {
  const p = unbullet(point).replace(/\s+/g, " ");
  if (p.length < 12 || p.length > 600) return null;
  let m = COLON.exec(p);
  if (m && termy(trim(m[1]))) return { front: cap(trim(m[1])), back: cap(trim(m[2])) };
  m = DEFINE.exec(p);
  if (m) { const t = trim(m[1].replace(ARTICLE, "")); if (termy(t)) return { front: cap(t), back: cap(trim(m[2])) }; }
  m = CALLED.exec(p);
  if (m) { const t = trim(m[2].replace(ARTICLE, "")); if (termy(t)) return { front: cap(t), back: cap(trim(m[1])) }; }
  return null;
}

// Flashcards the student might want, from their notes: definitions found in the points (ticked to start with), and notes whose title is a term
// with only a few short points (not ticked to start with). Leaves out terms the lecture already has a card for.
// notes: [{ title, bullets }], have: the fronts of the cards the lecture has. Returns [{ front, back, from: "point" | "title", pick }]
export function suggestCards(notes, have = []) {
  const seen = new Set(have.map(norm)), out = [];
  const add = (c, from) => {
    const k = norm(c.front); if (!k || seen.has(k)) return;
    seen.add(k); out.push({ front: clip(c.front, 200), back: clip(c.back, 800), from, pick: from === "point" });
  };
  const found = new Set(); // notes that already gave a definition are not also suggested as a whole
  for (const n of notes || []) for (const b of n.bullets || []) { const c = definitionIn(b); if (c) { add(c, "point"); found.add(n); } }
  const joined = (pts) => pts.map((p, i) => (i < pts.length - 1 && !/[.!?;:]$/.test(p) ? p + ";" : p)).join(" ");
  for (const n of notes || []) {
    const t = trim(String(n.title || "").replace(/\s*\(continued\)$/, "")), pts = (n.bullets || []).map(unbullet).filter(Boolean);
    if (!found.has(n) && termy(t) && pts.length >= 1 && pts.length <= 3 && joined(pts).length <= 600) add({ front: cap(t), back: cap(joined(pts)) }, "title");
  }
  return out;
}

/* ---------- quiz questions made from the flashcards and notes ---------- */
const LONG = 160; // a meaning longer than this makes a poor answer option
// up to n distinct answers from the candidates (the lecture's own first, then the rest of the class), never one that matches the right answer.
// Which ones is decided by the question's key, so a question is the same every time and on every device.
function pick(key, right, near, far, n, ...more) {
  const bad = new Set([norm(right)]), out = [];
  for (const list of [near, far, ...more]) {
    const sorted = [...new Set(list)].filter(Boolean).sort((a, b) => h32(key + "|" + norm(a)) - h32(key + "|" + norm(b)));
    for (const c of sorted) { if (out.length >= n) break; const k = norm(c); if (bad.has(k)) continue; bad.add(k); out.push(c); }
  }
  return out;
}
// the right answer among the wrong ones, at a place decided by the key
function place(key, right, wrong) {
  const options = wrong.slice(), at = h32(key + "@") % (wrong.length + 1);
  options.splice(at, 0, right);
  return { options, answer: at };
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// lecture: { key, cards: [{ key, front, back }], notes: [{ key, bullets }] }; others: the cards of the class's other lectures.
// Returns [{ key, q, options, answer, why, kind: "term" | "meaning" | "answer" | "blank" }]
export function makeQuestions(lecture, others = []) {
  const out = [], cards = lecture.cards || [];
  const terms = (list) => list.filter((c) => termy(c.front)).map((c) => c.front);
  const meanings = (list) => list.filter((c) => Array.from(c.back).length <= LONG).map((c) => c.back);
  for (const c of cards) {
    const isT = termy(c.front), short = Array.from(c.back).length <= LONG;
    let kind = isT ? (short && h32(c.key) % 2 ? "meaning" : "term") : short ? "answer" : null;
    if (!kind) continue;
    const key = c.key + ":" + kind, why = `${c.front}: ${c.back}`;
    if (kind === "term") {
      const wrong = pick(key, c.front, terms(cards), terms(others), 3);
      if (wrong.length < 2) continue;
      out.push({ key, kind, q: `Which term matches this description? “${clip(c.back, 400)}”`, ...place(key, c.front, wrong), why });
    } else {
      const sameKind = (list) => meanings(list.filter((x) => termy(x.front) === isT));
      const wrong = pick(key, c.back, sameKind(cards), sameKind(others), 3, meanings(cards), meanings(others)); // answers to the same kind of card first
      if (wrong.length < 2) continue;
      const q = kind === "meaning" ? `What does “${c.front}” mean?` : /\?$/.test(c.front) ? c.front : `Which answer goes with “${c.front}”?`;
      out.push({ key, kind, q, ...place(key, c.back, wrong), why });
    }
  }
  // fill in the blank: a point of the lecture's notes that uses one of the class's terms, with that term taken out
  const all = [...cards, ...others].filter((c) => termy(c.front) && c.front.length >= 3);
  const byLength = [...new Map(all.map((c) => [norm(c.front), c])).values()].sort((a, b) => b.front.length - a.front.length);
  const used = new Set(); let blanks = 0;
  for (const n of lecture.notes || []) for (const [bi, b] of (n.bullets || []).entries()) {
    if (blanks >= 12) break;
    const text = unbullet(b);
    if (text.length < 30 || text.length > 300) continue;
    for (const c of byLength) {
      if (used.has(norm(c.front))) continue;
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${esc(c.front)})(?=$|[^\\p{L}\\p{N}])`, "iu"), m = re.exec(text);
      if (!m) continue;
      const blanked = text.slice(0, m.index + m[1].length) + "_____" + text.slice(m.index + m[0].length);
      if (!/\p{L}{3}/u.test(blanked.replace("_____", ""))) continue;
      const key = n.key + ":" + bi + ":blank", right = c.front;
      const wrong = pick(key, right, terms(cards), terms(others), 3);
      if (wrong.length < 2) continue;
      used.add(norm(c.front)); blanks++;
      out.push({ key, kind: "blank", q: `Fill in the blank: ${blanked}`, ...place(key, right, wrong), why: `${c.front}: ${c.back}` });
      break;
    }
  }
  return out;
}

/* ---------- the rows as classes and lectures ---------- */
// classes: rows of own_classes; items: rows of own_items. Returns
//   subjects: one per class, shaped like an entry of content/subjects.json (plus own: true, classId),
//   lectures: shaped like the lectures instructors add (see classcontent.js), with the questions made from the flashcards added to each quiz,
//   exams:    subject id -> { exam_name, exam_date } for the classes that have an exam date
export function buildOwn(classes, items) {
  const subjects = [], lectures = [], exams = {};
  const cls = [...(classes || [])].sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")) || String(a.id).localeCompare(String(b.id)));
  const byClass = new Map(cls.map((c) => [c.id, []]));
  for (const it of items || []) byClass.get(it.class_id)?.push(it);
  cls.forEach((c, ci) => {
    const sid = subjectId(c.id), rows = byClass.get(c.id).sort(order);
    const sj = { id: sid, classId: c.id, own: true, name: c.name, title: c.title || "Your own class", icon: c.icon || OWN_ICONS[0], color: c.colour || OWN_COLOURS[ci % OWN_COLOURS.length], lectures: [] };
    subjects.push(sj);
    if (c.exam_date) exams[sid] = { class_id: sid, exam_name: c.exam_name || "Exam", exam_date: c.exam_date };
    const raw = new Map();
    for (const it of rows.filter((x) => x.kind === "lecture")) {
      const b = it.body || {};
      const l = { id: lectureId(it.id), itemId: it.id, classId: c.id, className: c.name, subject: sid, own: true, custom: true,
        title: mark(b.title), chapter: mark(b.chapter || c.name), icon: b.icon || "\u{1F4D8}", intro: mark(b.intro || ""), learningObjectives: [],
        sections: [], cards: [], quiz: [], games: OWN_GAMES.slice(), _full: true };
      raw.set(it.id, { l, cards: [], notes: [] }); lectures.push(l); sj.lectures.push(l.id);
    }
    for (const it of rows) {
      const r = raw.get(it.lecture_id); if (!r) continue;
      const b = it.body || {};
      if (it.kind === "note") {
        r.l.sections.push({ id: itemId(it.id), title: mark(b.title), bullets: (b.bullets || []).map(mark), custom: true, own: true });
        r.notes.push({ key: it.id, title: b.title, bullets: b.bullets || [] });
      } else if (it.kind === "card") {
        r.l.cards.push({ id: itemId(it.id), front: mark(b.front), back: mark(b.back), short: mark(b.short || clip(b.back, 60)), custom: true, own: true });
        r.cards.push({ key: it.id, front: b.front, back: b.back });
      } else if (it.kind === "question") {
        r.l.quiz.push({ id: itemId(it.id), q: mark(b.q), options: b.options.map(mark), answer: b.answer, why: mark(b.why || ""), source: "Your own question", custom: true, own: true });
      }
    }
    const every = [...raw.values()];
    for (const r of every) {
      const others = every.filter((x) => x !== r).flatMap((x) => x.cards);
      for (const g of makeQuestions(r, others))
        r.l.quiz.push({ id: autoId(g.key), q: mark(g.q), options: g.options.map(mark), answer: g.answer, why: mark(g.why), source: "Made from your flashcards", custom: true, own: true, auto: true });
    }
  });
  return { subjects, lectures, exams };
}

// what a lecture holds, in words, for the class's own page: "12 notes, 30 flashcards, 41 quiz questions (35 made from your flashcards)"
export function lectureSummary(l) {
  const n = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`, auto = (l.quiz || []).filter((q) => q.auto).length;
  return [n(l.sections.length, "note"), n(l.cards.length, "flashcard"), n(l.quiz.length, "quiz question") + (auto ? ` (${auto} made from your flashcards)` : "")].join(", ");
}
