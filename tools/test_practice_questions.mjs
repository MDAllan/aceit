import { readFileSync } from "node:fs";
import { balancedQuestionSample, importantQuestionSample, lectureTopics, topicOf, questionWeight, rankedQuestions, questionsLeft } from "../js/practice-questions.js";

let seed = 305;
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 0x100000000;
};
const shuffle = (items) => {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};
const questions = ["unit-a", "unit-b"].flatMap((lec) => Array.from({ length: 30 }, (_, i) => ({ id: `${lec}-${i}`, lec })));
const selected = balancedQuestionSample(questions, 20, shuffle);
const count = (lec) => selected.filter((question) => question.lec === lec).length;
if (selected.length !== 20 || count("unit-a") !== 10 || count("unit-b") !== 10) {
  console.error("FAIL: 20-question practice samples are not balanced across selected units", count("unit-a"), count("unit-b"));
  process.exit(1);
}
const eightUnits = Array.from({ length: 8 }, (_, unit) => Array.from({ length: 30 }, (_, i) => ({ id: `${unit}-${i}`, lec: `unit-${unit}`, options: [] }))).flat();
const required = eightUnits.find((question) => question.id === "0-29");
required.options = ["A only", "Both A and B"];
const cumulative = balancedQuestionSample(eightUnits, 24, shuffle, (question) => question.options.includes("Both A and B"));
if (cumulative.length !== 24 || Array.from({ length: 8 }, (_, unit) => cumulative.filter((question) => question.lec === `unit-${unit}`).length).some((amount) => amount !== 3) || !cumulative.includes(required)) {
  console.error("FAIL: cumulative practice does not take three questions from each of eight units");
  process.exit(1);
}

/* ---------- picking by importance ---------- */
let fails = 0;
const ok = (condition, message) => { if (!condition) { fails++; console.error("FAIL:", message); } };
const WORDS = ["granite", "basalt", "marble", "quartz", "feldspar", "olivine"];
// a unit with one topic per objective; topic k covers slides 10k+1..10k+5 and the third topic owns a review question (slide 99)
function makeUnit(u, nObj = 4, perObj = 5) {
  const sections = [], objectives = [], quiz = [];
  for (let k = 0; k < nObj; k++) {
    const w = WORDS[k];
    sections.push({ id: `s${k}`, title: `The ${w} story`, slides: `${10 * k + 1}-${10 * k + 5}` + (k === 2 ? " (99 is a review question)" : ""), steps: [{ title: w, bullets: [`All about ${w} crystals and ${w} outcrops.`] }] });
    objectives.push({ id: `goal-0${k + 1}`, text: `Explain ${w} crystals and ${w} outcrops.` });
    for (let i = 0; i < perObj; i++) quiz.push({ id: `${u}-${k}-${i}`, q: `Question about ${w}?`, options: ["a", "b", "c", "d", "e"], answer: 0, why: `Because of ${w}.`, source: `Slide ${10 * k + 1 + (i % 5)}` });
  }
  quiz.push({ id: `${u}-review`, q: "A review question?", options: ["a", "b", "c", "d", "e"], answer: 0, why: "Review.", source: "Slide 99" });
  return { id: `unit-${u}`, sections, learningObjectives: objectives, quiz };
}
const objOf = (lec, q) => topicOf(q, lectureTopics(lec))?.obj;
const twelve = Array.from({ length: 12 }, (_, u) => makeUnit(u));
const byId = new Map(twelve.map((l) => [l.id, l]));
{
  const ten = importantQuestionSample(twelve, 10, { shuffle, random });
  ok(ten.length === 10 && new Set(ten.map((q) => q.lec)).size === 10, "10 questions come from 10 different units");
  ok(ten.every((q) => q.id.endsWith("-review")), "each unit's first question is its instructor's review question (the most important objective)");
}
{
  const thirty = importantQuestionSample(twelve, 30, { shuffle, random });
  const perUnit = new Map(); for (const q of thirty) perUnit.set(q.lec, [...(perUnit.get(q.lec) || []), q]);
  ok(thirty.length === 30 && perUnit.size === 12 && [...perUnit.values()].every((l) => l.length >= 2 && l.length <= 3), "30 questions cover all 12 units before any unit gets a third");
  ok([...perUnit.entries()].every(([lec, qs]) => new Set(qs.map((q) => objOf(byId.get(lec), q))).size === qs.length), "a unit's questions in one practice exam test different objectives");
}
{
  const lec = makeUnit(0, 1, 3); lec.quiz = lec.quiz.filter((q) => !q.id.endsWith("review"));
  const history = { "0-0-0": { attempts: 3, correct: 3, last: true }, "0-0-1": { attempts: 2, correct: 2, last: true } };
  const one = importantQuestionSample([lec], 1, { shuffle, random, history });
  ok(one[0]?.id === "0-0-2", "inside an objective, a question not answered yet comes before ones already mastered");
  const wrong = importantQuestionSample([lec], 1, { shuffle, random, history: { ...history, "0-0-2": { attempts: 4, correct: 4, last: true }, "0-0-0": { attempts: 3, correct: 2, last: false } } });
  ok(wrong[0]?.id === "0-0-0", "a question missed last time comes back before mastered ones");
}
{
  const need = (l) => (["unit-3", "unit-7"].includes(l.id) ? 100 : 0);
  const two = importantQuestionSample(twelve, 2, { shuffle, random, unitNeed: need });
  ok(two.map((q) => q.lec).sort().join() === "unit-3,unit-7", "with few questions, the weakest units are covered first");
}
{
  const lec = makeUnit(0); const plan = lectureTopics(lec);
  ok(questionWeight({ id: "x", source: "admin-only: final exam challenge set" }, null) === 3 && questionWeight({ id: "y", source: "Slide 3" }, topicOf({ source: "Slide 3", q: "", options: [] }, plan)) === 1, "exam and challenge sources weigh more than ordinary questions");
  ok(questionWeight({ id: "z", source: "Slide 2" }, null, new Set(["z"])) === 3, "questions picked for an exam-style practice test weigh more");
  const named = makeUnit(0); named.sections[0].goal = "goal-04"; named.sections[1].goal = "goal-99";
  const t = lectureTopics(named).topics;
  ok(t[0].obj === "goal-04" && t[1].obj === "goal-02", "a topic that names its learning objective keeps it; an unknown name is ignored");
}
/* ---------- sitting after sitting ---------- */
// answers a set like the app does (store.js recordAnswer)
const answer = (history, qs, right = () => true) => { for (const q of qs) { const x = (history[q.id] ||= { attempts: 0, correct: 0, last: null }), good = right(q); x.attempts++; if (good) x.correct++; x.last = good; } };
const idsOf = (qs) => qs.map((q) => q.id);
{
  const lec = makeUnit(0, 6, 5); lec.quiz = lec.quiz.filter((q) => !q.id.endsWith("review")); // 30 questions
  const ranking = rankedQuestions(lec).map((x) => x.q.id), history = {}, sit = (n = 10) => importantQuestionSample([lec], n, { shuffle, random, history });
  const sets = [1, 2, 3].map(() => { const s = sit(); answer(history, s); return idsOf(s); });
  ok(sets.flat().join() === ranking.join(), "30 questions, three quizzes of 10: the top 10, the next 10, the last 10, most important first and nothing repeated");
  ok(new Set(sets[0].slice(0, 6).map((id) => id.split("-")[1])).size === 6, "a short quiz covers every objective before any objective gets a second question");
  ok(questionsLeft(lec.quiz, history).round === 1 && idsOf(sit()).join() === sets[0].join(), "once everything is passed, it starts again from the most important");
  answer(history, sit(), (q) => q.id !== sets[0][4]);
  const next = idsOf(sit());
  ok(next.length === 10 && next.includes(sets[0][4]) && next.filter((id) => sets[0].includes(id)).length === 1, "the second time round: new ones again, plus the one that was missed");
}
{
  const lec = makeUnit(0, 4, 5), history = {}, sit = () => importantQuestionSample([lec], 10, { shuffle, random, history }); // 21 questions
  const first = sit(); answer(history, first, () => false);
  const second = sit(), repeated = second.filter((q) => first.some((f) => f.id === q.id));
  ok(second.length === 10 && repeated.length === 3 && repeated.some((q) => q.id.endsWith("review")), "after ten wrong answers the next 10 are 7 new ones and the 3 most important misses");
  answer(history, second);
  const third = sit();
  ok(third.length === 10 && third.every((q) => history[q.id]?.last !== true) && third.filter((q) => !history[q.id]).length === 4, "when new ones run out, missed ones fill the quiz, never passed ones");
  answer(history, third);
  const last = sit(), open = lec.quiz.filter((q) => history[q.id]?.last !== true);
  ok(open.length === 1 && last.length === 10 && last.some((q) => q.id === open[0].id) && last.some((q) => q.id.endsWith("review")), "the last quiz is never short: what is left, filled up with the most important passed ones");
}
{
  const history = {}; let all = [];
  for (let k = 0; k < 4; k++) { const s = importantQuestionSample(twelve, 10, { shuffle, random, history }); answer(history, s); all.push(...s); }
  ok(new Set(idsOf(all)).size === 40, "several units: four practices of 10 repeat nothing");
  ok(new Set(all.slice(0, 12).map((q) => q.lec)).size === 12, "...and reach every unit before any unit comes up twice");
}
// every real unit, 10 at a time, with every question answered right
{
  const root = new URL("../content/", import.meta.url), read = (f) => JSON.parse(readFileSync(new URL(f, root), "utf8"));
  const wrong = [];
  for (const subject of read("subjects.json")) for (const id of subject.lectures) {
    const lec = read(`${id}.json`), history = {}, seen = [];
    if (lec.quiz.length <= 10) continue;
    for (let k = 0; k < Math.ceil(lec.quiz.length / 10); k++) { const s = importantQuestionSample([lec], 10, { shuffle, random, history }); if (s.length !== 10) wrong.push(id + " (short quiz)"); answer(history, s); seen.push(...s); }
    const whole = lec.quiz.length - (lec.quiz.length % 10);
    if (!questionsLeft(lec.quiz, history).round || new Set(idsOf(seen.slice(0, whole))).size !== whole || new Set(idsOf(seen)).size !== lec.quiz.length) wrong.push(id);
    const plan = lectureTopics(lec), objs = (qs) => new Set(qs.map((q) => topicOf(q, plan)?.obj)).size;
    if (objs(seen.slice(0, 10)) < Math.min(10, objs(lec.quiz))) wrong.push(id + " (first 10 not varied)");
  }
  ok(!wrong.length, "every unit is finished 10 at a time, repeating only to fill the last quiz, starting with different objectives: " + wrong.join(", "));
}
// the real ERTH 209 course
{
  const root = new URL("../content/", import.meta.url), read = (f) => JSON.parse(readFileSync(new URL(f, root), "utf8"));
  const erth = read("subjects.json").find((s) => s.id === "erth209");
  const lectures = erth.lectures.map((id) => read(`${id}.json`));
  const examIds = new Set(read("exams-erth209.json").tests.filter((t) => /\b(final|midterm|exam|challenge|quiz \d+)\b/i.test(t.title)).flatMap((t) => t.questionIds || []));
  const ten = importantQuestionSample(lectures, 10, { shuffle, random, examIds });
  ok(ten.length === 10 && new Set(ten.map((q) => q.lec)).size === 10, "ERTH 209: a 10-question practice spans 10 lectures");
  const thirty = importantQuestionSample(lectures, 30, { shuffle, random, examIds });
  ok(thirty.length === 30 && new Set(thirty.map((q) => q.lec)).size === lectures.length, `ERTH 209: a 30-question practice reaches all ${lectures.length} lectures`);
  ok(new Set(thirty.map((q) => q.id)).size === 30, "ERTH 209: no question repeats in one practice exam");
  const glaciers = lectures.find((l) => l.id === "glaciers"), first = importantQuestionSample([glaciers], 1, { shuffle, random, examIds })[0];
  ok(questionWeight(first, topicOf(first, lectureTopics(glaciers)), examIds) === 3, "ERTH 209: the first glaciers question is an exam-style one");
  let mapped = 0, total = 0;
  for (const l of lectures) { const plan = lectureTopics(l); for (const q of l.quiz) { total++; if (String(topicOf(q, plan)?.obj || "").startsWith("goal")) mapped++; } }
  ok(mapped / total > 0.95, `ERTH 209: questions are tied to a learning objective (${mapped}/${total})`);
}
// topics line up with the right learning objectives, and no unit squeezes its topics into a few objectives
{
  const root = new URL("../content/", import.meta.url), read = (f) => JSON.parse(readFileSync(new URL(f, root), "utf8"));
  const interior = lectureTopics(read("interior.json")).topics, objOfTopic = (id) => interior.find((t) => t.id === id)?.obj;
  const expected = { chemical: "goal-02", physical: "goal-03", waves: "goal-05", shadow: "goal-06", gravity: "goal-07", isostasy: "goal-08", magnetic: "goal-10", reflection: "goal-11" };
  ok(Object.entries(expected).every(([topic, goal]) => objOfTopic(topic) === goal), "Earth's interior: topics are matched to their learning objectives " + JSON.stringify(Object.fromEntries(interior.map((t) => [t.id, t.obj]))));
  const narrow = [];
  for (const subject of read("subjects.json")) for (const id of subject.lectures) {
    const lec = read(`${id}.json`), topics = lectureTopics(lec).topics, n = (lec.learningObjectives || []).length;
    if (n && new Set(topics.map((t) => t.obj)).size < Math.min(n, topics.length) * 0.6) narrow.push(id);
  }
  ok(!narrow.length, "every unit spreads its topics over at least 60% of its learning objectives: " + narrow.join(", "));
}
/* ---------- the circle round the learning objectives, in the three real courses ---------- */
{
  const root = new URL("../content/", import.meta.url), read = (f) => JSON.parse(readFileSync(new URL(f, root), "utf8"));
  const map = read("question-goals.json"), problems = [];
  for (const subject of read("subjects.json")) {
    const lectures = subject.lectures.map((id) => {
      const lec = read(`${id}.json`), goals = map[id] || {}, listed = Object.values(goals).flat(), ids = new Set(idsOf(lec.quiz)), known = new Set(idsOf(lec.learningObjectives));
      if (listed.length !== new Set(listed).size || listed.some((q) => !ids.has(q))) problems.push(`${id}: a question is listed twice or does not exist`);
      if (ids.size !== listed.length) problems.push(`${id}: not in question-goals.json: ${[...ids].filter((q) => !listed.includes(q)).join(" ")}`);
      if (Object.keys(goals).some((g) => !known.has(g)) || [...known].some((g) => !goals[g]?.length)) problems.push(`${id}: an objective is unknown or has no question`);
      return { ...lec, questionGoals: Object.fromEntries(Object.entries(goals).flatMap(([g, qs]) => qs.map((q) => [q, g]))) };
    });
    const goalOf = new Map(lectures.flatMap((l) => Object.entries(l.questionGoals).map(([q, g]) => [q, l.id + "|" + g])));
    const total = lectures.reduce((n, l) => n + l.learningObjectives.length, 0), pool = lectures.flatMap((l) => l.quiz).length;
    const goals = (qs) => new Set(qs.map((q) => goalOf.get(q.id))).size, units = (qs) => new Set(qs.map((q) => q.lec)).size, name = subject.id;
    const take = (n, history = {}, from = lectures) => importantQuestionSample(from, n, { random, history });
    for (const n of [10, 20, 30, 40, 100]) ok(goals(take(n)) === Math.min(n, total), `${name}: ${n} questions test ${Math.min(n, total)} different objectives`);
    const all = take(pool);
    ok(all.length === pool && new Set(idsOf(all)).size === pool, `${name}: "All" has every question once`);
    ok(goals(all.slice(0, total)) === total, `${name}: "All" starts with one question for each of the ${total} objectives`);
    ok(units(all.slice(0, lectures.length)) === lectures.length && units(take(20)) === Math.min(20, lectures.length), `${name}: the first questions reach every unit`);
    const history = {}, seen = [];
    while (seen.length < total) { const set = take(20, history); answer(history, set); seen.push(...set); }
    ok(goals(seen) === total && new Set(idsOf(seen)).size === seen.length, `${name}: practices of 20 go on with the objectives not asked yet until all ${total} are covered`);
    const later = take(pool, history);
    ok(later.slice(-seen.length).every((q) => history[q.id]) && later.length === pool, `${name}: "All" leaves what was already passed for the end`);
    for (const lec of lectures) { const k = lec.learningObjectives.length; if (goals(take(Math.min(20, lec.quiz.length), {}, [lec])) !== k) problems.push(`${lec.id}: 20 questions don't cover its ${k} objectives`); }
  }
  ok(!problems.length, "question-goals.json is complete: " + problems.join("; "));
}
{
  // an objective whose only question was missed is still covered, even when the missed questions' share is used up
  const lec = makeUnit(0, 5, 6); lec.quiz = lec.quiz.filter((q) => !q.id.endsWith("review") && !/^0-4-[1-5]$/.test(q.id));
  const history = {}; answer(history, lec.quiz.filter((q) => /-[0-1]$/.test(q.id)), () => false);
  const set = importantQuestionSample([lec], 10, { random, history });
  ok(set.length === 10 && set.slice(0, 5).some((q) => q.id === "0-4-0") && new Set(set.slice(0, 5).map((q) => q.id.split("-")[1])).size === 5, "missed questions: the first five still test all five objectives");
}
if (fails) process.exit(1);
console.log("practice question tests passed");
