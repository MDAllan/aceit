// Students' own classes: reading pasted term lists and notes, finding flashcards in notes, the quiz questions made from flashcards,
// and turning the database rows into classes and lectures (js/own-core.js). Also checks the limits and colours match supabase/patch10.sql.
//   node tools/test_own.mjs
import { readFileSync } from "node:fs";
import { OWN_LIMITS, OWN_COLOURS, OWN_ICONS, parseTermList, parseNotes, definitionIn, suggestCards, makeQuestions, buildOwn, lectureSummary, subjectId, lectureId } from "../js/own-core.js";
import { LOOK_COLOURS } from "../js/classlook.js";
import { problem, MARK } from "../js/itemrules.js";

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL:", m); } };
const unmark = (s) => String(s).split(MARK).join("");

// ---- the same numbers as the database ----
const sql = readFileSync(new URL("../supabase/patch10.sql", import.meta.url), "utf8");
const lim = JSON.parse(/own_limits\(\)[\s\S]*?select '([^']+)'::jsonb/.exec(sql)[1]);
ok(JSON.stringify(lim) === JSON.stringify(OWN_LIMITS), "the limits match public.own_limits(): " + JSON.stringify(lim));
ok(JSON.stringify(OWN_COLOURS) === JSON.stringify(LOOK_COLOURS.map((c) => c[0])), "the colours are the class look colours the database accepts");
ok(OWN_ICONS.every((i) => Array.from(i).length >= 1 && Array.from(i).length <= 8) && new Set(OWN_ICONS).size === OWN_ICONS.length, "every icon fits the 1 to 8 characters the database allows, and none repeats");

// ---- pasted term lists ----
{
  const { items, errors } = parseTermList([
    "Magma - molten rock below the surface",
    "Lava: molten rock that reached the surface",
    "Basalt\tA dark, fine-grained volcanic rock",
    "• Mid-ocean ridge – an underwater mountain range",
    "1. Granite = a coarse-grained intrusive rock",
    "- Subduction - one plate sinks below another",
    "",
    "Pumice | a light rock full of holes",
    "this line has no separator",
    "Ion: ",
  ].join("\n"));
  ok(items.length === 7, "seven cards from seven good lines: " + JSON.stringify(items.map((i) => i.front)));
  ok(items[0].front === "Magma" && items[0].back === "molten rock below the surface", "a dash between term and meaning");
  ok(items[1].front === "Lava" && items[2].front === "Basalt" && items[2].back.startsWith("A dark"), "a colon, and a tab (two columns from a spreadsheet or Quizlet)");
  ok(items[3].front === "Mid-ocean ridge", "a hyphen inside the term is kept, the bullet is dropped: " + items[3].front);
  ok(items[4].front === "Granite" && items[5].front === "Subduction" && items[6].front === "Pumice", "numbers and dashes at the start are dropped, = and | work");
  ok(errors.length === 2 && errors[0].line === 9 && /dash, a colon or a tab/.test(errors[0].message) && errors[1].line === 10, "a line without a separator and a line without a meaning are reported with their line numbers");
  ok(items.every((c) => problem("card", c) === null), "every card passes the flashcard rules");
  const long = parseTermList("Term - " + "x".repeat(900)).items[0];
  ok(Array.from(long.back).length === 800 && problem("card", long) === null, "a meaning that is too long is cut to fit");
  ok(parseTermList("Plate tectonics: the theory: plates move").items[0].back === "the theory: plates move", "the first separator on the line counts");
}

// ---- pasted notes ----
{
  const { items, errors } = parseNotes("Plate tectonics\n- The crust is broken into plates\n- Plates move a few cm a year\n\nVolcanoes:\nForm at plate edges\n\nJust a title");
  ok(items.length === 3 && items[0].title === "Plate tectonics" && items[0].bullets.length === 2 && items[0].bullets[0] === "The crust is broken into plates", "notes: a title line, then the points (bullets dropped)");
  ok(items[1].title === "Volcanoes" && items[2].title === "Just a title" && !items[2].bullets && errors.length === 0, "a colon after the title is dropped; a note can be just a title");
  const big = parseNotes("Big\n" + Array.from({ length: 20 }, (_, i) => "Point " + i).join("\n")).items;
  ok(big.length === 2 && big[0].bullets.length === 15 && big[1].title === "Big (continued)" && big[1].bullets.length === 5, "more than 15 points carry on in a second note");
  ok([...items, ...big].every((n) => problem("note", n) === null), "every note passes the note rules");
}

// ---- flashcards found in notes ----
{
  const t = (s) => definitionIn(s);
  ok(t("Magma is molten rock found below the surface")?.front === "Magma", "X is ... -> X");
  ok(t("The mantle is the thick layer between the crust and the core")?.front === "Mantle", "the article is dropped from the term");
  ok(t("Weathering: the breaking down of rock at the surface")?.back === "The breaking down of rock at the surface", "X: ... -> X, with the meaning starting with a capital");
  ok(t("Molten rock that reaches the surface is called lava.")?.front === "Lava", "... is called X -> X");
  ok(t("Photosynthesis refers to how plants make sugar from light")?.front === "Photosynthesis", "refers to");
  ok(t("This is important because it explains earthquakes") === null, "a sentence about 'this' is not a definition");
  ok(t("What is magma and where does it form?") === null, "a question is not a definition");
  ok(t("Objectives: learn the rock cycle and its stages") === null, "a slide heading like Objectives is not a term");
  ok(t("Short") === null && t("The very long name of something that goes on and on is a thing") === null, "too short, or a 'term' of many words, is not a definition");
  const notes = [{ title: "Magma", bullets: ["Molten rock below the surface"] }, { title: "Igneous rocks", bullets: ["Basalt is a dark volcanic rock", "Granite: a coarse-grained rock that cools slowly"] }, { title: "Outline", bullets: ["Rocks"] }];
  const s = suggestCards(notes, ["granite"]);
  ok(s.some((c) => c.front === "Basalt" && c.from === "point" && c.pick) && !s.some((c) => c.front === "Granite"), "definitions in points are suggested and ticked; a term the lecture already has is left out");
  ok(s.some((c) => c.front === "Magma" && c.from === "title" && !c.pick) && !s.some((c) => c.front === "Outline"), "a note whose title is a term is suggested but not ticked; 'Outline' is not a term");
  ok(s.every((c) => problem("card", { front: c.front, back: c.back }) === null), "every suggestion passes the flashcard rules");
}

// ---- quiz questions made from flashcards ----
const CARDS = [
  { key: "c1", front: "Magma", back: "Molten rock below the surface" },
  { key: "c2", front: "Lava", back: "Molten rock that reached the surface" },
  { key: "c3", front: "Basalt", back: "A dark, fine-grained volcanic rock" },
  { key: "c4", front: "Granite", back: "A light, coarse-grained intrusive rock" },
  { key: "c5", front: "Why do volcanoes erupt?", back: "Gas pressure builds up in the magma" },
  { key: "c6", front: "Name the main gas in volcanic eruptions", back: "Water vapour" },
];
const NOTES = [{ key: "n1", bullets: ["Basalt forms when lava cools quickly at the surface", "short one", "Granite forms deep underground where magma cools slowly over thousands of years"] }];
{
  const qs = makeQuestions({ cards: CARDS, notes: NOTES });
  const fromCards = qs.filter((q) => q.kind !== "blank"), blanks = qs.filter((q) => q.kind === "blank");
  ok(fromCards.length === 6, "one question for every flashcard: " + fromCards.length);
  ok(qs.every((q) => q.options[q.answer] && new Set(q.options.map((o) => o.toLowerCase())).size === q.options.length && q.options.length >= 3 && q.options.length <= 4), "each question has 3 or 4 different options and the right one is among them");
  ok(qs.every((q) => problem("question", { q: q.q, options: q.options, answer: q.answer, why: q.why }) === null), "every made question passes the same rules as a written one");
  const term = fromCards.find((q) => q.kind === "term"), mean = fromCards.find((q) => q.kind === "meaning");
  ok(term && /Which term matches/.test(term.q) && ["Magma", "Lava", "Basalt", "Granite"].includes(term.options[term.answer]) && term.options.every((o) => !/\?$/.test(o)), "'which term matches': the options are terms, never questions");
  ok(mean && /What does/.test(mean.q) && CARDS.some((c) => c.back === mean.options[mean.answer]), "'what does X mean': the options are meanings");
  const ans = fromCards.find((q) => q.key === "c5:answer");
  ok(ans && ans.q === "Why do volcanoes erupt?" && ans.options[ans.answer] === "Gas pressure builds up in the magma", "a card whose front is a question becomes that question, answered by its back");
  ok(fromCards.find((q) => q.key === "c6:answer")?.q === "Which answer goes with “Name the main gas in volcanic eruptions”?", "a front that is an instruction is asked as 'which answer goes with'");
  ok(blanks.length === 2 && blanks[0].q.startsWith("Fill in the blank: _____ forms") && blanks[0].options[blanks[0].answer] === "Basalt", "fill in the blank from the notes, using the class's terms: " + blanks.map((b) => b.q).join(" | "));
  ok(!blanks.some((b) => /short one/.test(b.q)), "a point that is too short is not used");
  ok(JSON.stringify(makeQuestions({ cards: CARDS, notes: NOTES })) === JSON.stringify(qs), "the same flashcards always make the same questions, in the same order with the same answer places");
  const places = new Set(qs.map((q) => q.answer));
  ok(places.size >= 2, "the right answer is not always in the same place");
  ok(makeQuestions({ cards: CARDS.slice(0, 2) }).length === 0, "two flashcards are not enough for a question (it needs at least two wrong answers)");
  ok(makeQuestions({ cards: CARDS.slice(0, 1) }, CARDS.slice(1, 4)).filter((q) => q.kind === "term").length + makeQuestions({ cards: CARDS.slice(0, 1) }, CARDS.slice(1, 4)).filter((q) => q.kind === "meaning").length === 1, "a lecture with one card borrows wrong answers from the class's other lectures");
  const longCard = [{ key: "L", front: "Rock cycle", back: "x ".repeat(120).trim() }, ...CARDS.slice(0, 4)];
  ok(makeQuestions({ cards: longCard }).find((q) => q.key.startsWith("L:"))?.kind === "term", "a long meaning is never an option: its card is asked the other way round");
}

// ---- rows into classes and lectures ----
{
  const K = "11111111-1111-1111-1111-111111111111", K2 = "22222222-2222-2222-2222-222222222222", L1 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", L2 = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  const classes = [{ id: K2, name: "BIO 110", title: "", icon: "\u{1F9EC}", colour: null, exam_name: "", exam_date: null, created_at: "2026-11-02" },
    { id: K, name: "GEOL 101", title: "Physical Geology", icon: "\u{1F30D}", colour: "#047857", exam_name: "Final", exam_date: "2026-12-12", created_at: "2026-11-01" }];
  let n = 0; const row = (kind, lec, body, cls = K) => ({ id: `00000000-0000-0000-0000-${String(++n).padStart(12, "0")}`, class_id: cls, kind, lecture_id: lec, position: n, body, created_at: "2026-11-03" });
  const items = [
    { id: L2, class_id: K, kind: "lecture", lecture_id: null, position: 2, body: { title: "Rocks" } },
    { id: L1, class_id: K, kind: "lecture", lecture_id: null, position: 1, body: { title: "Volcanoes", icon: "\u{1F30B}" } },
    ...CARDS.slice(0, 4).map((c) => row("card", L1, { front: c.front, back: c.back })),
    row("card", L2, { front: "Shale", back: "A rock made of mud" }),
    row("note", L1, { title: "Eruptions", bullets: NOTES[0].bullets }),
    row("question", L1, { q: "Which is hotter?", options: ["Lava", "Ice"], answer: 0 }),
    row("card", "cccccccc-cccc-cccc-cccc-cccccccccccc", { front: "Orphan", back: "No lecture" }),
  ];
  const { subjects, lectures, exams } = buildOwn(classes, items);
  ok(subjects.length === 2 && subjects[0].name === "GEOL 101" && subjects[1].name === "BIO 110", "one class each, oldest first");
  ok(subjects[0].id === subjectId(K) && /^my[0-9a-f]{10}$/.test(subjects[0].id) && subjects[0].own && subjects[0].color === "#047857" && subjects[0].title === "Physical Geology", "the class keeps its colour, subject and a stable id");
  ok(subjects[1].title === "Your own class" && OWN_COLOURS.includes(subjects[1].color), "a class without a subject or a colour gets a default");
  ok(exams[subjects[0].id]?.exam_date === "2026-12-12" && !exams[subjects[1].id], "the exam date of a class that has one");
  ok(JSON.stringify(subjects[0].lectures) === JSON.stringify([lectureId(L1), lectureId(L2)]), "the lectures in their order");
  const v = lectures.find((l) => l.itemId === L1);
  ok(v && v.subject === subjects[0].id && v.own && v._full && v.cards.length === 4 && v.sections.length === 1 && unmark(v.title) === "Volcanoes" && v.icon === "\u{1F30B}", "a lecture with its flashcards and notes");
  ok(v.quiz[0].source === "Your own question" && v.quiz.filter((q) => q.auto).length >= 4 && v.quiz.filter((q) => q.auto).every((q) => q.source === "Made from your flashcards"), "the student's own question first, then the ones made from the flashcards");
  ok(v.quiz.every((q) => typeof q.id === "string" && q.id.length > 3) && new Set(v.quiz.map((q) => q.id)).size === v.quiz.length, "every question has its own id");
  ok(v.quiz.every((q) => q.q.startsWith(MARK) && q.options.every((o) => o.startsWith(MARK))), "the student's words carry the marker, so the study screens leave them as written");
  ok(!lectures.some((l) => l.cards.some((c) => unmark(c.front) === "Orphan")), "an item whose lecture is gone is not shown");
  const r = lectures.find((l) => l.itemId === L2);
  ok(r.quiz.filter((q) => q.auto).length === 1, "a lecture with one card still gets a question, borrowing wrong answers from the class's other lecture");
  ok(JSON.stringify(buildOwn(classes, items).lectures.map((l) => l.quiz.map((q) => q.id + q.answer))) === JSON.stringify(lectures.map((l) => l.quiz.map((q) => q.id + q.answer))), "building again gives the same ids and answers (progress stays attached)");
  ok(/1 note, 4 flashcards, \d+ quiz questions \(\d+ made from your flashcards\)/.test(lectureSummary(v)), "a summary in words: " + lectureSummary(v));
  ok(buildOwn([], []).subjects.length === 0 && buildOwn(null, null).lectures.length === 0, "no classes: nothing");
}

console.log(`${pass} own class checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
