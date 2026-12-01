// Students' own classes: the screens where a student makes a private class and fills its lectures (#/own/...).
//   #/own/new                         make a class
//   #/own/<class>                     the class: its lectures, add one, make one from a slide PDF
//   #/own/<class>/settings            name, subject, icon, colour, exam date; delete the class
//   #/own/<class>/pdf                 a new lecture from a slide PDF
//   #/own/<class>/<lecture>           the lecture: what it holds, and every way to add to it
//   #/own/<class>/<lecture>/edit/<note|card|question|lecture>/<id|new>
//   #/own/<class>/<lecture>/paste/<cards|notes|questions>
//   #/own/<class>/<lecture>/pdf       notes from a slide PDF, added to this lecture
//   #/own/<class>/<lecture>/find      flashcards found in the lecture's notes
// Everything is checked with the same rules as instructors' items (itemrules.js) and again by the database (supabase/patch10.sql).
// The quiz questions made from the flashcards are worked out by own-core.js; nothing here is AI.
import * as S from "./store.js";
import { h, ic, toast, openModal } from "./ui.js";
import { field, busy } from "./wsui.js";
import { problem, tidy } from "./itemrules.js";
import { parseQuestions } from "./bulk.js";
import { checkTerm } from "./glossaryrules.js";
import { LOOK_COLOURS } from "./classlook.js";
import { OWN_LIMITS, OWN_ICONS, parseTermList, parseNotes, suggestCards, lectureSummary, subjectId, lectureId } from "./own-core.js";

const LETTER = "ABCDE";
const NOUN = { note: "note", card: "flashcard", question: "question", lecture: "lecture" };
const go = (p) => { location.hash = "#/own" + (p ? "/" + p : ""); };
const crumb = (label, to) => h("button.crumb", { onclick: () => (location.hash = to) }, ic("left", 16), label);
const errBox = () => h("p.err", { role: "alert", "aria-live": "assertive", style: "min-height:1.4em;margin:6px 0 0" });
const byPos = (a, b) => (a.position || 0) - (b.position || 0) || String(a.created_at || "").localeCompare(String(b.created_at || "")) || String(a.id).localeCompare(String(b.id));
const itemsOf = (kid, kind, lec) => S.ownItems.filter((i) => i.class_id === kid && i.kind === kind && (lec === undefined || i.lecture_id === lec)).sort(byPos);
const inLecture = (lec) => S.ownItems.filter((i) => i.lecture_id === lec).length;
const plural = (n, w, many) => `${n} ${n === 1 ? w : many || w + "s"}`;
const cut = (s, n) => (Array.from(String(s || "")).length > n ? Array.from(String(s)).slice(0, n - 1).join("") + "…" : String(s || ""));
const built = (X, lec) => X.lectures().find((l) => l.itemId === lec.id);

export function viewOwn(v, parts, X) {
  if (!S.ownReady) return v.append(crumb("Home", "#/"), h(".card", h("h2", "Not switched on yet"), h("p", "Making your own classes will be available soon.")));
  const [a, b, c, d, e] = parts;
  if (!a || a === "new") return classForm(v, X, null);
  const cls = S.ownClasses.find((x) => x.id === a);
  if (!cls) return v.append(crumb("Home", "#/"), h(".card.empty", "That class was not found. It may have been deleted."));
  X.setCls(subjectId(cls.id));
  v.style.setProperty("--c", cls.colour || X.subjects().find((s) => s.classId === cls.id)?.color || "var(--brand)");
  if (b === "settings") return classForm(v, X, cls);
  if (b === "pdf") return pdfPage(v, X, cls, null);
  if (!b) return classPage(v, X, cls);
  const lec = S.ownItems.find((x) => x.id === b && x.class_id === cls.id && x.kind === "lecture");
  if (!lec) return v.append(crumb(cls.name, `#/own/${cls.id}`), h(".card.empty", "That lecture was not found. It may have been deleted."));
  if (c === "edit") return itemForm(v, X, cls, lec, d, e);
  if (c === "paste") return pastePage(v, X, cls, lec, d);
  if (c === "pdf") return pdfPage(v, X, cls, lec);
  if (c === "find") return findPage(v, X, cls, lec);
  return lecturePage(v, X, cls, lec);
}

/* ---------- a question before deleting ---------- */
function confirmDelete(what, detail, onYes) {
  let m = null;
  const yes = h("button.btn", { style: "--c:var(--bad)", onclick: () => busy(yes, async () => { if (await onYes()) m.close(); }) }, ic("trash", 16), "Delete");
  m = openModal(h("div", h("h2", `Delete ${what}?`), h("p", detail),
    h(".row", { style: "justify-content:flex-end;margin-top:12px" }, h("button.btn.alt", { autofocus: true, onclick: () => m.close() }, "Keep it"), yes)), { label: `Delete ${what}` });
}

/* ---------- the class: make one, change it, delete it ---------- */
function classForm(v, X, cls) {
  const editing = !!cls, f = cls ? { ...cls } : { name: "", title: "", icon: OWN_ICONS[0], colour: null, exam_name: "", exam_date: null };
  if (!editing && S.ownClasses.length >= OWN_LIMITS.classes) return v.append(crumb("Home", "#/"), h(".card", h("h2", "You have the most classes you can make"), h("p", `You can keep ${OWN_LIMITS.classes} classes of your own. Delete one you no longer use to make another.`)));
  const name = h("input", { value: f.name, maxlength: 40, autocomplete: "off", "aria-label": "Class name", placeholder: "For example CHEM 101" });
  const title = h("input", { value: f.title, maxlength: 80, autocomplete: "off", "aria-label": "Subject", placeholder: "For example Organic Chemistry" });
  const ename = h("input", { value: f.exam_name, maxlength: 60, autocomplete: "off", "aria-label": "Exam name", placeholder: "For example Midterm" });
  const edate = h("input", { type: "date", value: f.exam_date || "", "aria-label": "Exam date" });
  const icons = h(".row", { role: "radiogroup", "aria-label": "Icon", style: "gap:6px" });
  const drawIcons = () => icons.replaceChildren(...OWN_ICONS.map((i) => h("button.chip" + (i === f.icon ? ".on" : ""), { type: "button", role: "radio", "aria-checked": String(i === f.icon), "aria-label": "Icon " + i, onclick: () => { f.icon = i; drawIcons(); } }, i)));
  const colours = h(".row", { role: "radiogroup", "aria-label": "Colour", style: "gap:6px" });
  const drawColours = () => colours.replaceChildren(
    h("button.chip" + (!f.colour ? ".on" : ""), { type: "button", role: "radio", "aria-checked": String(!f.colour), onclick: () => { f.colour = null; drawColours(); } }, "Automatic"),
    ...LOOK_COLOURS.map(([hex, nm]) => h("button.chip" + (f.colour === hex ? ".on" : ""), { type: "button", role: "radio", "aria-checked": String(f.colour === hex), "aria-label": nm, title: nm, onclick: () => { f.colour = hex; drawColours(); } },
      h("span", { "aria-hidden": "true", style: `display:inline-block;width:18px;height:18px;border-radius:50%;background:${hex};vertical-align:middle` }), h("span", { style: "margin-left:6px" }, nm))));
  drawIcons(); drawColours();
  const err = errBox();
  const save = h("button.btn", { onclick: () => busy(save, async () => {
    err.textContent = "";
    const body = { ...f, name: name.value.trim(), title: title.value.trim(), exam_name: ename.value.trim(), exam_date: edate.value || null };
    if (Array.from(body.name).length < 2) { err.textContent = "Give the class a short name (2 to 40 characters), for example CHEM 101."; name.focus(); return; }
    const r = editing ? await S.updateOwnClass(cls.id, body) : await S.createOwnClass(body);
    if (r.error) { err.textContent = r.error.message; return; }
    if (editing) { toast("Saved"); go(cls.id); } else { toast(`${body.name} is ready. Add your first lecture.`); go(r.data); }
  }) }, ic("check", 16), editing ? "Save changes" : "Make the class");
  v.append(crumb(editing ? cls.name : "Home", editing ? `#/own/${cls.id}` : "#/"),
    h(".hero", h("h1", editing ? "Class settings" : "Make your own class"), h("p", editing ? "Only you can see this class." : "Any course, filled with your own notes and flashcards. Only you can see it.")),
    h(".card", field("Class name", name, "A short name, like the course code."), field("Subject (optional)", title),
      h("label", "Icon"), icons, h("label", { style: "margin-top:10px" }, "Colour"), colours,
      h("div", { style: "margin-top:10px" }, field("Exam (optional)", ename, "With an exam date you get a countdown and a study plan for your weakest lectures."), field("Exam date (optional)", edate)),
      err, h(".row", { style: "margin-top:8px" }, save)));
  if (editing) {
    const n = itemsOf(cls.id, "lecture").length;
    const del = h("button.btn.alt", { style: "--c:var(--bad)", onclick: () => confirmDelete(cls.name, `This deletes the class and ${plural(n, "lecture")} with all their notes, flashcards and questions. It cannot be undone.`, async () => {
      const r = await S.deleteOwnClass(cls.id); if (r.error) { toast(r.error.message); return false; }
      toast(`${cls.name} was deleted`); location.hash = "#/"; return true;
    }) }, ic("trash", 16), "Delete this class");
    v.append(h(".card", { style: "margin-top:12px" }, h("h3", "Delete the class"), h("p.src", "Your progress in it is kept on your profile, but its lectures are gone for good."), del));
  }
  if (!editing) setTimeout(() => name.focus(), 0);
}

function classPage(v, X, cls) {
  const sid = subjectId(cls.id), lecs = itemsOf(cls.id, "lecture"), cards = itemsOf(cls.id, "card").length;
  v.append(crumb("Home", "#/"),
    h(".hero", h(".row", { style: "flex-wrap:nowrap" }, h(".symtile", { style: `width:48px;height:48px;--tc:var(--c);font-size:25px`, "aria-hidden": "true" }, cls.icon || OWN_ICONS[0]),
      h("div", { style: "flex:1" }, h("h1", cls.name), h("p", cls.title ? `${cls.title}. Only you can see this class.` : "Your own class. Only you can see it.")))),
    h(".row", { style: "margin-bottom:12px" },
      lecs.length ? h("button.btn", { onclick: () => (location.hash = `#/s/${sid}`) }, ic("right", 16), "Study this class") : "",
      h("button.btn.alt", { onclick: () => go(`${cls.id}/settings`) }, ic("gear", 16), "Class settings")));
  // how it works, until there is enough to study
  if (cards < 4) v.append(h(".card", { style: "margin-bottom:12px;border-left:6px solid var(--c)" }, h("h3", "How it works"),
    h("ol", { style: "margin:4px 0 0 18px;padding:0" }, h("li", "Add a lecture."), h("li", "Add notes and flashcards: type them, paste a list, or read them from a slide PDF."), h("li", "With 4 or more flashcards, ACEIT makes quiz questions, games and a glossary from them."))));
  const list = h("div");
  const drawList = () => list.replaceChildren(...(lecs.length ? lecs.map((it, i) => {
    const l = built(X, it), b = it.body || {};
    const move = (dir) => async () => {
      const ids = lecs.map((x) => x.id), j = i + dir; [ids[i], ids[j]] = [ids[j], ids[i]];
      const r = await S.reorderOwnItems(cls.id, ids); if (r.error) toast(r.error.message); else X.route();
    };
    return h(".row.own-row", { style: "flex-wrap:nowrap;padding:8px 0;border-bottom:1px solid var(--line)" },
      h("button.card.lec", { style: "flex:1;margin:0;--tc:var(--c)", onclick: () => go(`${cls.id}/${it.id}`) }, h(".symtile", { style: "width:40px;height:40px;--tc:var(--c);font-size:21px", "aria-hidden": "true" }, b.icon || "\u{1F4D8}"),
        h("div", { style: "flex:1;text-align:left" }, h("b", b.title), h("small", { style: "display:block" }, l ? lectureSummary(l) : ""))),
      h(".row", { style: "flex-direction:column;gap:2px;flex-wrap:nowrap" },
        h("button.btn.alt.sm", { "aria-label": `Move ${b.title} up`, disabled: i === 0, onclick: move(-1) }, ic("up", 14)),
        h("button.btn.alt.sm", { "aria-label": `Move ${b.title} down`, disabled: i === lecs.length - 1, onclick: move(1) }, ic("down", 14))));
  }) : [h("p.src", "No lectures yet.")]));
  drawList();
  // a new lecture: a title and an icon, or straight from a slide PDF
  const t = h("input", { maxlength: 100, autocomplete: "off", "aria-label": "New lecture title", placeholder: "For example Week 1: Atoms" }), err = errBox();
  const add = h("button.btn", { onclick: () => busy(add, async () => {
    err.textContent = "";
    const body = tidy("lecture", { title: t.value, icon: cls.icon || OWN_ICONS[0] }), p = problem("lecture", body);
    if (p) { err.textContent = p; t.focus(); return; }
    const r = await S.saveOwnItem(cls.id, "lecture", null, body);
    if (r.error) { err.textContent = r.error.message; return; }
    toast("Lecture added"); go(`${cls.id}/${r.data}`);
  }) }, ic("plus", 16), "Add the lecture");
  t.onkeydown = (e) => { if (e.key === "Enter") add.click(); };
  const full = lecs.length >= OWN_LIMITS.lecturesPerClass;
  v.append(h(".card", h("h2", "Lectures"), list),
    h(".card", { style: "margin-top:12px" }, h("h3", "Add a lecture"),
      full ? h("p.src", `This class has ${OWN_LIMITS.lecturesPerClass} lectures, the most it can hold.`) : [h(".row", { style: "flex-wrap:nowrap" }, t, add), err,
        h(".row", { style: "margin-top:10px" }, h("button.btn.alt", { onclick: () => go(`${cls.id}/pdf`) }, ic("download", 16), "Make a lecture from a slide PDF"))]));
}

/* ---------- one lecture ---------- */
function lecturePage(v, X, cls, lec) {
  const l = built(X, lec), b = lec.body || {};
  const notes = itemsOf(cls.id, "note", lec.id), cards = itemsOf(cls.id, "card", lec.id), qs = itemsOf(cls.id, "question", lec.id);
  const classCards = itemsOf(cls.id, "card").length, auto = (l?.quiz || []).filter((q) => q.auto).length;
  const to = (tail) => () => go(`${cls.id}/${lec.id}/${tail}`);
  const full = inLecture(lec.id) >= OWN_LIMITS.itemsPerLecture;
  v.append(crumb(cls.name, `#/own/${cls.id}`),
    h(".hero", h("h1", b.title), h("p", l ? lectureSummary(l) : "")),
    h(".row", { style: "margin-bottom:12px" },
      h("button.btn", { onclick: () => (location.hash = `#/l/${lectureId(lec.id)}/notes`) }, ic("right", 16), "Study this lecture"),
      h("button.btn.alt", { onclick: to(`edit/lecture/${lec.id}`) }, ic("pencil", 16), "Rename"),
      h("button.btn.alt", { style: "--c:var(--bad)", onclick: () => confirmDelete(`"${b.title}"`, `This deletes the lecture with its ${plural(notes.length, "note")}, ${plural(cards.length, "flashcard")} and ${plural(qs.length, "question")}. It cannot be undone.`, async () => {
        const r = await S.deleteOwnItem(lec.id); if (r.error) { toast(r.error.message); return false; }
        toast("Lecture deleted"); go(cls.id); return true;
      }) }, ic("trash", 16), "Delete")));
  // what the app makes by itself
  v.append(h(".card", { style: "margin-bottom:12px;border-left:6px solid var(--c)" },
    classCards < 4 ? [h("b", "Quiz questions made for you"), h("p.src", { style: "margin:2px 0 0" }, `Add at least 4 flashcards to this class (it has ${classCards}) and ACEIT makes quiz questions from them: which term matches, what a term means, and fill in the blank from your notes.`)]
      : [h("b", auto ? `${plural(auto, "quiz question")} made from your flashcards` : "No quiz questions made yet"), h("p.src", { style: "margin:2px 0 0" }, auto ? "They change when you change your flashcards. The wrong answers come from your other flashcards in this class." : "Add flashcards to this lecture (a term and its meaning) and questions are made from them.")]));
  // every way to add
  const tile = (icon, label, sub, fn, off) => h("button.card.lec", { style: "margin:0;--tc:var(--c)", disabled: !!off, onclick: fn }, h(".symtile", { style: "width:40px;height:40px;--tc:var(--c)", "aria-hidden": "true" }, ic(icon, 20)),
    h("div", { style: "flex:1;text-align:left" }, h("b", label), h("small", { style: "display:block" }, sub)));
  v.append(h("h2", "Add to this lecture"), full ? h(".warnbox", `This lecture holds ${OWN_LIMITS.itemsPerLecture} items, the most it can. Make another lecture for the rest.`) : "",
    h(".grid", { style: "margin-bottom:14px" },
      tile("cards", "Write a flashcard", "A term and its meaning, or a question and its answer.", to("edit/card/new"), full),
      tile("list", "Paste a list of flashcards", "One per line: term - meaning. Works with two columns from a spreadsheet or Quizlet.", to("paste/cards"), full),
      tile("notes", "Write a note", "A title and up to 15 points.", to("edit/note/new"), full),
      tile("copy", "Paste your notes", "A title line, then the points. A blank line starts the next note.", to("paste/notes"), full),
      tile("download", "Notes from a slide PDF", "One note per slide: its title and its points (text only).", to("pdf"), full),
      tile("bulb", "Find flashcards in my notes", notes.length ? `Looks for definitions like "Magma is molten rock..." in your ${plural(notes.length, "note")}.` : "Add notes first.", to("find"), full || !notes.length),
      tile("quiz", "Write a question", "Your own multiple-choice question.", to("edit/question/new"), full),
      tile("list", "Paste questions", "Many multiple-choice questions at once.", to("paste/questions"), full)));
  // what the lecture holds
  const section = (kind, rows, label, text) => {
    const d = h("details.card.panel", { style: "margin-top:10px" }, h("summary", `${label} (${rows.length})`));
    if (rows.length && rows.length <= 40) d.open = true;
    const body = h("div", { style: "margin-top:8px" });
    rows.forEach((it, i) => {
      const move = (dir) => async () => {
        const ids = rows.map((x) => x.id), j = i + dir; [ids[i], ids[j]] = [ids[j], ids[i]];
        const r = await S.reorderOwnItems(cls.id, ids); if (r.error) toast(r.error.message); else X.route();
      };
      const nm = cut(text(it.body), 50);
      // on a phone the buttons go below the text, so the text keeps the whole width
      body.append(h(".row", { style: "flex-wrap:wrap;padding:6px 0;border-bottom:1px solid var(--line);gap:6px" },
        h("div", { style: "flex:1 1 220px;min-width:0;overflow-wrap:anywhere" }, text(it.body)),
        h(".row", { style: "flex-wrap:nowrap;gap:4px;margin-left:auto" },
        h("button.btn.alt.sm", { "aria-label": `Edit ${NOUN[kind]}: ${nm}`, onclick: to(`edit/${kind}/${it.id}`) }, ic("pencil", 14)),
        h("button.btn.alt.sm", { "aria-label": `Move up: ${nm}`, disabled: i === 0, onclick: move(-1) }, ic("up", 14)),
        h("button.btn.alt.sm", { "aria-label": `Move down: ${nm}`, disabled: i === rows.length - 1, onclick: move(1) }, ic("down", 14)),
        h("button.btn.alt.sm", { "aria-label": `Delete ${NOUN[kind]}: ${nm}`, onclick: () => confirmDelete(`this ${NOUN[kind]}`, cut(text(it.body), 160), async () => {
          const r = await S.deleteOwnItem(it.id); if (r.error) { toast(r.error.message); return false; }
          toast("Deleted"); X.route(); return true;
        }) }, ic("trash", 14)))));
    });
    if (!rows.length) body.append(h("p.src", "None yet."));
    d.append(body); return d;
  };
  v.append(section("card", cards, "Flashcards", (x) => `${x.front} — ${cut(x.back, 140)}`),
    section("note", notes, "Notes", (x) => `${x.title}${x.bullets?.length ? ` (${plural(x.bullets.length, "point")})` : ""}`),
    section("question", qs, "Your questions", (x) => x.q));
}

/* ---------- writing one note, flashcard, question, or renaming the lecture ---------- */
function itemForm(v, X, cls, lec, kind, id) {
  if (!NOUN[kind]) return v.append(crumb(lec.body.title, `#/own/${cls.id}/${lec.id}`), h(".card.empty", "That page doesn't exist."));
  const existing = kind === "lecture" ? lec : id && id !== "new" ? S.ownItems.find((i) => i.id === id && i.kind === kind && i.lecture_id === lec.id) : null;
  if (id && id !== "new" && !existing) return v.append(crumb(lec.body.title, `#/own/${cls.id}/${lec.id}`), h(".card.empty", "That item was not found. It may have been deleted."));
  const b = existing ? existing.body : {}, form = h("div"), err = errBox(), backTo = () => go(`${cls.id}/${lec.id}`);
  let collect, reset = null;
  if (kind === "question") {
    const q = h("textarea", { rows: 3, maxlength: 700, "aria-label": "Question" }); q.value = b.q || "";
    let opts = (b.options?.length ? b.options.slice() : ["", "", "", ""]).map(String), correct = b.answer ?? 0;
    const list = h("div", { role: "radiogroup", "aria-label": "Answer options. Choose the correct one." }), add = h("button.btn.alt.sm", { type: "button", onclick: () => { opts.push(""); draw(); } }, ic("plus", 16), "Add an option");
    const draw = () => { list.replaceChildren(...opts.map((t, i) => h(".row", { style: "flex-wrap:nowrap;margin:6px 0" }, h("input", { type: "radio", name: "correct", checked: i === correct, "aria-label": `Option ${LETTER[i]} is the correct answer`, onchange: () => { correct = i; } }),
      h("input", { value: t, maxlength: 300, "aria-label": `Option ${LETTER[i]}`, placeholder: `Option ${LETTER[i]}`, oninput: (e) => { opts[i] = e.target.value; } }),
      opts.length > 2 ? h("button.btn.alt.sm", { type: "button", "aria-label": `Remove option ${LETTER[i]}`, onclick: () => { opts.splice(i, 1); if (correct >= opts.length) correct = opts.length - 1; else if (correct > i) correct--; draw(); } }, ic("x", 16)) : ""))); add.hidden = opts.length >= 5; };
    draw();
    const why = h("textarea", { rows: 2, maxlength: 800, "aria-label": "Explanation" }); why.value = b.why || "";
    form.append(field("Question", q), h("label", "Answer options"), h(".src", { style: "margin:0 0 4px" }, "Tick the correct one. Use 2 to 5 options; empty ones are left out."), list, add, field("Why (optional)", why, "Shown after you answer."));
    collect = () => { const kept = []; let ans = -1; opts.forEach((t, i) => { if (t.trim()) { if (i === correct) ans = kept.length; kept.push(t); } }); return { q: q.value, options: kept, answer: ans, why: why.value }; };
    reset = () => { q.value = ""; why.value = ""; opts = ["", "", "", ""]; correct = 0; draw(); q.focus(); };
  } else if (kind === "card") {
    const front = h("input", { value: b.front || "", maxlength: 200, autocomplete: "off", "aria-label": "Front of the card" }), back = h("textarea", { rows: 3, maxlength: 800, "aria-label": "Back of the card" }); back.value = b.back || "";
    const gl = h(".src", { style: "margin:-6px 0 8px", "aria-live": "polite" });
    const hint = () => { const c = checkTerm(front.value); gl.textContent = !front.value.trim() ? "A term (up to 4 words) is also listed in the class glossary and used for quiz questions." : c.ok ? "A term: it goes in the glossary and quiz questions are made from it." : "A question card: quiz questions use its answer. " + c.why; };
    front.addEventListener("input", hint); hint();
    form.append(field("Front: a term or a question", front), gl, field("Back: its meaning or answer", back));
    collect = () => ({ front: front.value, back: back.value });
    reset = () => { front.value = ""; back.value = ""; hint(); front.focus(); };
  } else if (kind === "note") {
    const title = h("input", { value: b.title || "", maxlength: 150, autocomplete: "off", "aria-label": "Note title" }), pts = h("textarea", { rows: 7, maxlength: 7600, "aria-label": "Points" }); pts.value = (b.bullets || []).join("\n");
    form.append(field("Title", title), field("Points", pts, "One point per line, up to 15. Put two stars on each side of a key term to highlight it, like **magma**."));
    collect = () => ({ title: title.value, bullets: pts.value.split("\n") });
    reset = () => { title.value = ""; pts.value = ""; title.focus(); };
  } else {
    const title = h("input", { value: b.title || "", maxlength: 100, autocomplete: "off", "aria-label": "Lecture title" }), intro = h("textarea", { rows: 3, maxlength: 600, "aria-label": "Introduction" }); intro.value = b.intro || "";
    let icon = b.icon || OWN_ICONS[0]; const picker = h(".row", { role: "radiogroup", "aria-label": "Icon", style: "gap:6px" });
    const drawIcons = () => picker.replaceChildren(...OWN_ICONS.map((i) => h("button.chip" + (i === icon ? ".on" : ""), { type: "button", role: "radio", "aria-checked": String(i === icon), "aria-label": "Icon " + i, onclick: () => { icon = i; drawIcons(); } }, i))); drawIcons();
    form.append(field("Title", title), h("label", "Icon"), picker, field("Introduction (optional)", intro, "Shown at the start of the lecture's notes."));
    collect = () => ({ title: title.value, icon, intro: intro.value, ...(b.chapter ? { chapter: b.chapter } : {}) });
  }
  const save = async (again) => {
    err.textContent = "";
    const body = tidy(kind, collect()), p = problem(kind, body);
    if (p) { err.textContent = p; return; }
    if (!existing && inLecture(lec.id) >= OWN_LIMITS.itemsPerLecture) { err.textContent = `This lecture holds ${OWN_LIMITS.itemsPerLecture} items, the most it can. Make another lecture for the rest.`; return; }
    const r = await S.saveOwnItem(cls.id, kind, kind === "lecture" ? null : lec.id, body, existing ? existing.id : null);
    if (r.error) { err.textContent = r.error.message; return; }
    if (again && reset) { toast(`${NOUN[kind][0].toUpperCase() + NOUN[kind].slice(1)} added. Write the next one.`); reset(); return; }
    toast("Saved"); backTo();
  };
  const saveBtn = h("button.btn", { onclick: () => busy(saveBtn, () => save(false)) }, ic("check", 16), existing ? "Save changes" : "Save");
  const againBtn = !existing && reset ? h("button.btn.alt", { onclick: () => busy(againBtn, () => save(true)) }, ic("plus", 16), "Save and write another") : "";
  v.append(crumb(lec.body.title, `#/own/${cls.id}/${lec.id}`),
    h(".hero", h("h1", kind === "lecture" ? "Rename the lecture" : `${existing ? "Change" : "New"} ${NOUN[kind]}`), kind === "lecture" ? "" : h("p", `In: ${lec.body.title}`)),
    h(".card", form, err, h(".row", { style: "margin-top:8px" }, saveBtn, againBtn)));
  setTimeout(() => form.querySelector("input,textarea")?.focus(), 0);
}

/* ---------- many at once: a pasted list of flashcards, notes or questions ---------- */
// adds the list in parts of at most perPaste (the database adds each part whole, or none of it). Answers true when everything was added.
async function addMany(cls, lec, kind, list, err) {
  const room = OWN_LIMITS.itemsPerLecture - inLecture(lec.id);
  if (list.length > room) { err.textContent = `This lecture has room for ${plural(room, "more item")} (a lecture holds ${OWN_LIMITS.itemsPerLecture}). Add fewer, or make another lecture for the rest.`; return false; }
  for (let i = 0; i < list.length; i += OWN_LIMITS.perPaste) {
    const r = await S.saveOwnItems(cls.id, lec.id, kind, list.slice(i, i + OWN_LIMITS.perPaste));
    if (r.error) { err.textContent = (i ? `The first ${i} were added. ` : "") + r.error.message.replace(/^Item (\d+)/, (_, n) => `Item ${Number(n) + i}`); return false; }
  }
  return true;
}
const PASTE = {
  cards: { kind: "card", title: "Paste a list of flashcards", label: "Your list", rows: 10,
    help: "One flashcard per line: the term, then a dash, a colon or a tab, then its meaning. Two columns copied from a spreadsheet or exported from Quizlet work too.",
    example: "Magma - molten rock below the surface\nLava: molten rock that reached the surface\nBasalt\ta dark, fine-grained volcanic rock",
    parse: (t) => parseTermList(t), show: (x) => `${x.front} — ${cut(x.back, 120)}` },
  notes: { kind: "note", title: "Paste your notes", label: "Your notes", rows: 12,
    help: "The first line is the note's title; each line after it is a point. Leave a blank line before the next note. Bullets and numbers at the start of a line are taken off.",
    example: "Plate tectonics\n- The crust is broken into plates\n- Plates move a few centimetres a year\n\nVolcanoes\n- Most form at the edges of plates",
    parse: (t) => parseNotes(t), show: (x) => `${x.title}${x.bullets ? ` (${plural(x.bullets.length, "point")})` : ""}` },
  questions: { kind: "question", title: "Paste questions", label: "Your questions", rows: 12,
    help: "Leave a blank line between questions. Write the question, then each option on its own line starting with a) b) c). Put a star (*) after the right option, or add a line like Answer: b.",
    example: "Which rock forms from lava that cools quickly?\na) Granite\nb) Basalt *\nc) Marble\nWhy: fast cooling leaves small crystals.",
    parse: (t) => { const r = parseQuestions(t); return { items: r.items, errors: r.errors }; }, show: (x) => x.q },
};
function pastePage(v, X, cls, lec, which) {
  const P = PASTE[which];
  if (!P) return v.append(crumb(lec.body.title, `#/own/${cls.id}/${lec.id}`), h(".card.empty", "That page doesn't exist."));
  const box = h("textarea", { rows: P.rows, "aria-label": P.label, placeholder: P.example }), out = h("div", { "aria-live": "polite" }), err = errBox();
  let good = [];
  const check = () => {
    err.textContent = ""; const { items, errors } = P.parse(box.value), bad = [...errors.map((e) => e.message)];
    good = [];
    items.forEach((it, i) => { const body = tidy(P.kind, it), p = problem(P.kind, body); if (p) bad.push(`${P.kind === "note" ? "Note" : P.kind === "card" ? "Line" : "Question"} ${i + 1}: ${p}`); else good.push(body); });
    addBtn.disabled = !good.length; addBtn.lastChild.textContent = good.length ? `Add ${plural(good.length, NOUN[P.kind])}` : "Add";
    out.replaceChildren(
      good.length ? h("p", h("b", `${plural(good.length, NOUN[P.kind])} ready to add`)) : box.value.trim() ? h("p.src", "Nothing ready to add yet.") : "",
      good.length ? h("ul", { style: "margin:0 0 8px 18px;padding:0" }, ...good.slice(0, 8).map((x) => h("li", P.show(x))), good.length > 8 ? h("li", `and ${good.length - 8} more`) : "") : "",
      bad.length ? h(".warnbox", h("b", `${plural(bad.length, "line")} to fix (left out)`), h("ul", { style: "margin:4px 0 0 18px;padding:0" }, ...bad.slice(0, 8).map((m) => h("li", m)), bad.length > 8 ? h("li", `and ${bad.length - 8} more`) : "")) : "");
  };
  let timer = null; box.oninput = () => { clearTimeout(timer); timer = setTimeout(check, 250); };
  const addBtn = h("button.btn", { disabled: true, onclick: () => busy(addBtn, async () => {
    check(); if (!good.length) return;
    if (await addMany(cls, lec, P.kind, good, err)) { toast(`${plural(good.length, NOUN[P.kind])} added`); go(`${cls.id}/${lec.id}`); }
  }) }, ic("plus", 16), "Add");
  v.append(crumb(lec.body.title, `#/own/${cls.id}/${lec.id}`), h(".hero", h("h1", P.title), h("p", `Into: ${lec.body.title}`)),
    h(".card", field(P.label, box, P.help), out, err, h(".row", { style: "margin-top:8px" }, addBtn)));
  setTimeout(() => box.focus(), 0);
}

/* ---------- notes from a slide PDF (text only) ---------- */
let pdfLib = null;
function pdfjs() { // the PDF reader is ACEIT's own copy (js/vendor/pdfjs), fetched only on this page
  pdfLib ||= import("./vendor/pdfjs/pdf.min.mjs").then((m) => { m.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href; return m; })
    .catch((e) => { pdfLib = null; throw new Error("The PDF reader could not be loaded. Check your connection and try again. (" + (e.message || e) + ")"); });
  return pdfLib;
}
const pdfWhy = (e) => (e && e.name === "PasswordException" ? "This PDF is protected with a password. Save a copy without the password and choose that one."
  : e && e.name === "InvalidPDFException" ? "This file could not be read as a PDF. Export the slides again as a PDF and try once more."
  : (e && e.message) || String(e));
function pdfPage(v, X, cls, lec) {
  const back = lec ? [lec.body.title, `#/own/${cls.id}/${lec.id}`] : [cls.name, `#/own/${cls.id}`];
  pdfjs().catch(() => {});
  const core = import("./slides-core.js");
  const file = h("input", { type: "file", accept: "application/pdf,.pdf", "aria-label": "Choose a PDF of your slides" });
  const title = h("input", { maxlength: 100, autocomplete: "off", "aria-label": "Lecture title" }); let typed = false; title.oninput = () => { typed = true; };
  const err = errBox(), status = h("p.src", { role: "status", "aria-live": "polite", style: "margin:6px 0 0;min-height:1.4em" }), result = h("div");
  const read = h("button.btn", { type: "button" }, ic("eye", 16), "Read the slides");
  let slides = [];
  file.onchange = async () => {
    err.textContent = ""; status.textContent = ""; result.replaceChildren(); slides = [];
    const f = file.files[0]; if (!f) return;
    const C = await core;
    if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") { err.textContent = "Choose a PDF file. In PowerPoint, Keynote or Google Slides use File > Save as (or Download) > PDF."; file.value = ""; return; }
    if (f.size > C.MAX_BYTES) { err.textContent = `That file is ${Math.round(f.size / 1048576)} MB. Choose a PDF under ${C.MAX_BYTES / 1048576} MB, or split it into parts.`; file.value = ""; return; }
    if (!lec && (!typed || !title.value.trim())) title.value = C.titleFromFile(f.name);
  };
  read.onclick = () => busy(read, async () => {
    err.textContent = ""; result.replaceChildren(); slides = [];
    const f = file.files[0]; if (!f) { err.textContent = "Choose a PDF first."; file.focus(); return; }
    if (!Promise.withResolvers) { err.textContent = "Reading a PDF needs a newer browser. Update your browser and try again."; return; }
    let task = null;
    try {
      const [pdf, C] = await Promise.all([pdfjs(), core]);
      status.textContent = "Opening the PDF...";
      task = pdf.getDocument({ data: new Uint8Array(await f.arrayBuffer()), isEvalSupported: false });
      const doc = await task.promise, n = doc.numPages;
      if (n > C.MAX_PAGES) throw new Error(`This PDF has ${n} pages. Read up to ${C.MAX_PAGES} slides at a time, so split it into parts.`);
      const pages = [];
      for (let i = 1; i <= n; i++) {
        status.textContent = `Reading slide ${i} of ${n}...`;
        const page = await doc.getPage(i), vp = page.getViewport({ scale: 1 }), tc = await page.getTextContent();
        pages.push({ items: tc.items, height: vp.height, transform: Array.from(vp.transform) }); page.cleanup();
      }
      slides = C.readDeck(pages).map((s) => ({ ...s, keep: s.chars >= 3, body: C.noteBody(s) }));
      status.textContent = `${plural(n, "slide")} read. Untick the ones you don't need, then add them.`;
      drawSlides();
    } catch (e) { status.textContent = ""; err.textContent = pdfWhy(e); }
    finally { if (task) try { await task.destroy(); } catch {} }
  });
  const drawSlides = () => {
    const kept = () => slides.filter((s) => s.keep);
    const add = h("button.btn", { onclick: () => busy(add, async () => {
      err.textContent = "";
      const list = kept().map((s) => tidy("note", s.body)).filter((b) => !problem("note", b));
      if (!list.length) { err.textContent = "Tick at least one slide."; return; }
      let target = lec;
      if (!target) {
        const lb = tidy("lecture", { title: title.value || "Lecture from slides", icon: cls.icon || OWN_ICONS[0] }), p = problem("lecture", lb);
        if (p) { err.textContent = p; title.focus(); return; }
        const r = await S.saveOwnItem(cls.id, "lecture", null, lb); if (r.error) { err.textContent = r.error.message; return; }
        target = S.ownItems.find((i) => i.id === r.data);
      }
      if (await addMany(cls, target, "note", list, err)) {
        toast(`${plural(list.length, "note")} added`);
        go(`${cls.id}/${target.id}/find`); // next: the flashcards in those notes
      } else if (!lec) go(`${cls.id}/${target.id}`);
    }) }, ic("plus", 16), `Add ${plural(kept().length, "note")}`);
    const count = () => { add.lastChild.textContent = `Add ${plural(kept().length, "note")}`; add.disabled = !kept().length; };
    result.replaceChildren(h(".card", { style: "margin-top:12px" }, h("h3", "Slides"),
      ...slides.map((s) => {
        const cb = h("input", { type: "checkbox", checked: s.keep, onchange: () => { s.keep = cb.checked; count(); } });
        return h("label.check", { style: "border-bottom:1px solid var(--line);padding:6px 0" }, cb, h("span", h("b", s.title), s.bullets.length ? h("span.src", { style: "display:block;margin:2px 0 0" }, cut(s.bullets.join(" · "), 160)) : h("span.src", { style: "display:block;margin:2px 0 0" }, "No text on this slide")));
      }),
      h(".row", { style: "margin-top:10px" }, add)));
    count();
  };
  v.append(crumb(...back), h(".hero", h("h1", lec ? "Notes from a slide PDF" : "A lecture from a slide PDF"), h("p", "Each slide becomes a note with its title and its points. Only the text is kept; the PDF stays on your device.")),
    h(".card", field("Slide PDF", file, "From PowerPoint, Keynote or Google Slides: save or download as PDF."), lec ? "" : field("Lecture title", title), err, status, h(".row", { style: "margin-top:8px" }, read)), result);
}

/* ---------- flashcards found in the notes ---------- */
function findPage(v, X, cls, lec) {
  const notes = itemsOf(cls.id, "note", lec.id).map((i) => i.body), have = itemsOf(cls.id, "card").map((i) => i.body.front);
  const found = suggestCards(notes, have).map((c) => ({ ...c, body: tidy("card", { front: c.front, back: c.back }) })).filter((c) => !problem("card", c.body));
  const err = errBox();
  v.append(crumb(lec.body.title, `#/own/${cls.id}/${lec.id}`), h(".hero", h("h1", "Flashcards from your notes"), h("p", "These look like definitions. Tick the ones to keep; you can change any card afterwards.")));
  if (!found.length) return v.append(h(".card", h("p", notes.length ? "No definitions were found in this lecture's notes." : "This lecture has no notes yet."),
    h("p.src", "Points written like \"Magma is molten rock below the surface\", \"Magma: molten rock...\" or \"Molten rock is called magma\" become flashcards. You can also paste a list or write cards one by one."),
    h(".row", h("button.btn", { onclick: () => go(`${cls.id}/${lec.id}/paste/cards`) }, ic("list", 16), "Paste a list of flashcards"), h("button.btn.alt", { onclick: () => go(`${cls.id}/${lec.id}`) }, "Back to the lecture"))));
  const add = h("button.btn", { onclick: () => busy(add, async () => {
    const list = found.filter((c) => c.pick).map((c) => c.body);
    if (!list.length) { err.textContent = "Tick at least one card."; return; }
    if (await addMany(cls, lec, "card", list, err)) { toast(`${plural(list.length, "flashcard")} added`); go(`${cls.id}/${lec.id}`); }
  }) }, ic("plus", 16), "Add");
  const count = () => { const n = found.filter((c) => c.pick).length; add.lastChild.textContent = `Add ${plural(n, "flashcard")}`; add.disabled = !n; };
  v.append(h(".card", ...found.map((c) => {
    const cb = h("input", { type: "checkbox", checked: c.pick, onchange: () => { c.pick = cb.checked; count(); } });
    return h("label.check", { style: "border-bottom:1px solid var(--line);padding:6px 0" }, cb, h("span", h("b", c.body.front), h("span.src", { style: "display:block;margin:2px 0 0" }, cut(c.body.back, 200)), c.from === "title" ? h("span.src", { style: "display:block;margin:2px 0 0;font-style:italic" }, "From a note's title and points") : ""));
  }), err, h(".row", { style: "margin-top:10px" }, add, h("button.btn.alt", { onclick: () => go(`${cls.id}/${lec.id}`) }, "Skip"))));
  count();
}
