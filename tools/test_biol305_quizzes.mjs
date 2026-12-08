import { readFile } from "node:fs/promises";

const files = ["digestive", "respiratory", "cardio"];
const quizzes = new Map();
for (const file of files) {
  const content = JSON.parse(await readFile(new URL(`../content/${file}.json`, import.meta.url), "utf8"));
  for (const question of content.quiz) quizzes.set(question.id, question);
}

const expected = new Map([
  ["gi-31", "Segmentation"],
  ["gi-32", "Parietal cells"],
  ["gi-33", "Bile"],
  ["gi-34", "Chemical digestion"],
  ["gi-35", "identical in every person"],
  ["gi-36", "None of the above"],
  ["rs-31", "both bronchi and bronchioles"],
  ["rs-32", "Both A and B"],
  ["rs-33", "PO₂ of oxygenated blood is higher"],
  ["cs-31", "O+"],
  ["cs-32", "Into the left atrium"],
  ["cs-33", "de novo from blood islands"],
]);
let fails = 0;
for (const [id, answer] of expected) {
  const question = quizzes.get(id);
  const correct = question && question.options[question.answer];
  if (!question || question.options.length !== 6 || !correct.toLowerCase().includes(answer.toLowerCase()) || !question.why) {
    fails++;
    console.error(`FAIL: ${id} is missing, malformed, or has the wrong answer/explanation`);
  }
}
if (quizzes.size < expected.size) {
  fails++;
  console.error("FAIL: expected quiz questions are not all in the biology lecture pools");
}

// replaced questions are kept so a quiz started before the change can still be finished; they must be complete and must not share an id with a live question
const subjects = JSON.parse(await readFile(new URL("../content/subjects.json", import.meta.url), "utf8"));
const live = new Set();
for (const id of subjects.flatMap((subject) => subject.lectures)) for (const question of JSON.parse(await readFile(new URL(`../content/${id}.json`, import.meta.url), "utf8")).quiz || []) live.add(question.id);
const retired = JSON.parse(await readFile(new URL("../content/retired-questions.json", import.meta.url), "utf8")).questions, seen = new Set();
for (const question of retired) {
  if (live.has(question.id) || seen.has(question.id) || !question.q || !question.options?.[question.answer]) {
    fails++;
    console.error(`FAIL: retired question ${question.id} is incomplete, repeated or still in use`);
  }
  seen.add(question.id);
}

if (fails) process.exit(1);
console.log("BIOL 305 quiz key tests passed");
