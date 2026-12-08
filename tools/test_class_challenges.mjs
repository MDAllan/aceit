import { readFile } from "node:fs/promises";

// ERTH 209: the instructor's own example questions stay complete and in his order; every other test is a set of harder ones.
const erthTests = { "final-challenge": 35, "final-examples": 13, "second-midterm": 30, "second-examples": 14, "first-midterm": 30, "first-examples": 19,
  oceans: 24, globalchange: 24, glaciers: 24, groundwater: 24, streams: 24, resources: 24, "volcanic-eruptions": 20 };
const examples = { "first-examples": "first midterm examples", "second-examples": "second midterm examples", "final-examples": "final exam examples" };
const courses = {
  erth209: { tests: erthTests, examples, volcanicId: "volcanic-eruptions" },
  astr207: {
    tests: { challenge: 12 },
    order: { challenge: ["ts-40", "mo-49", "cv-30", "cv-31", "gr-50", "gr-51", "li-33", "li-34", "ma-44", "ma-45", "tel-25", "pln-25"] },
  },
};

let fails = 0;
const ok = (condition, message) => {
  if (!condition) {
    fails++;
    console.error("FAIL:", message);
  }
};

for (const [courseId, expected] of Object.entries(courses)) {
  const subject = JSON.parse(await readFile(new URL("../content/subjects.json", import.meta.url), "utf8"))
    .find((item) => item.id === courseId);
  const questions = new Map();
  for (const lectureId of subject.lectures) {
    const lecture = JSON.parse(await readFile(new URL(`../content/${lectureId}.json`, import.meta.url), "utf8"));
    for (const question of lecture.quiz) questions.set(question.id, question);
  }
  const exam = JSON.parse(await readFile(new URL(`../content/exams-${courseId}.json`, import.meta.url), "utf8"));
  for (const [testId, count] of Object.entries(expected.tests)) {
    const ids = exam.tests.find((item) => item.id === testId)?.questionIds || [];
    ok(ids.length === count && new Set(ids).size === count, `${courseId}: ${testId} has ${count} different questions (found ${ids.length})`);
    if (expected.order?.[testId]) ok(JSON.stringify(ids) === JSON.stringify(expected.order[testId]), `${courseId}: ${testId} stays in the intended order`);
    ids.forEach((id, k) => {
      const question = questions.get(id);
      ok(!!question, `${courseId}: ${id} is available in its course quiz pool`);
      if (!question) return;
      ok(question.options.length === 5 && Number.isInteger(question.answer) &&
        question.answer >= 0 && question.answer < question.options.length && question.why?.length > 20,
      `${courseId}: ${id} has a valid answer and a useful explanation`);
      const set = expected.examples?.[testId], source = (question.source || "").toLowerCase();
      if (set) ok(source.includes(set) && new RegExp(`question ${k + 1}([^0-9]|$)`).test(source), `${courseId}: ${testId} question ${k + 1} is the instructor's (${id}: ${question.source})`);
      else if (courseId === "erth209") ok(!Object.values(expected.examples).some((name) => source.includes(name)), `${courseId}: ${testId} has no example question (${id})`);
    });
  }
  if (expected.volcanicId) {
    const lecture = JSON.parse(await readFile(new URL(`../content/${expected.volcanicId}.json`, import.meta.url), "utf8"));
    ok(subject.lectures.includes(expected.volcanicId), `${courseId}: volcanic eruptions is a course unit`);
    ok(lecture.learningObjectives.length >= 5, `${courseId}: volcanic unit has learning objectives`);
    ok(lecture.sections.length >= 6 && lecture.sections.every((section) => section.steps?.length),
      `${courseId}: volcanic unit has structured study notes`);
    ok(lecture.cards.length >= 15, `${courseId}: volcanic unit has enough cards for games`);
    ok(["match", "memory", "blitz", "guess", "speed"].every((game) => lecture.games.includes(game)),
      `${courseId}: volcanic unit offers the card-based study games`);
  }
}

if (fails) process.exit(1);
console.log("Earth and astronomy challenge tests passed");
