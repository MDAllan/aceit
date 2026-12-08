const memory = {};
globalThis.localStorage = {
  getItem: (key) => memory[key] ?? null,
  setItem: (key, value) => { memory[key] = String(value); },
  removeItem: (key) => { delete memory[key]; },
};
globalThis.location = { hostname: "example.org", search: "", hash: "", pathname: "/", origin: "https://example.org" };
globalThis.addEventListener = () => {};

const S = await import("../js/store.js");
let fails = 0;
const ok = (condition, message) => {
  if (!condition) {
    fails++;
    console.error("FAIL:", message);
  }
};

const active = {
  title: "Practice exam",
  courseId: "biol305",
  questionIds: ["q1", "q2"],
  answers: { q1: 2 },
  index: 0,
  completed: false,
};
S.saveQuizRun("practice:biol305:all:2", active);
const stored = S.quizRun("practice:biol305:all:2");
ok(stored?.answers.q1 === 2 && stored.questionIds.join(",") === "q1,q2" && !stored.completed,
  "submitted answers and question order are saved for an unfinished run");
ok(JSON.parse(memory["erth209:progress:v1"]).quizRuns["practice:biol305:all:2"].answers.q1 === 2,
  "quiz runs persist in the existing local progress record");

const older = { ...active, updatedAt: "2026-01-01T00:00:00.000Z" };
const newer = { ...active, answers: { q1: 1 }, updatedAt: "2026-02-01T00:00:00.000Z" };
const merged = S.mergeProgress({ quizRuns: { run: older } }, { quizRuns: { run: newer, other: active } });
ok(merged.quizRuns.run.answers.q1 === 1 && merged.quizRuns.other.questionIds.length === 2,
  "the latest version of each in-progress run wins when local and cloud progress merge");
const completed = S.mergeProgress({ quizRuns: { run: { ...newer, completed: true, updatedAt: "2026-03-01T00:00:00.000Z" } } }, { quizRuns: { run: newer } });
ok(completed.quizRuns.run.completed, "completion status survives progress synchronization");

// the × beside an unfinished quiz deletes it for good, even when an older (or wrongly dated) copy comes back from the account or another device
const cloud = JSON.parse(memory["erth209:progress:v1"]);
cloud.quizRuns["practice:biol305:all:2"].updatedAt = S.quizRun("practice:biol305:all:2").updatedAt = new Date(Date.now() + 3600e3).toISOString();
S.removeQuizRun("practice:biol305:all:2");
const local = JSON.parse(memory["erth209:progress:v1"]);
for (const [name, m] of [["opening the app again", S.mergeProgress(local, cloud)], ["another device", S.mergeProgress(cloud, local)]])
  ok(m.quizRuns["practice:biol305:all:2"].completed && !m.quizRuns["practice:biol305:all:2"].questionIds, `a deleted quiz stays deleted: ${name}`);
S.saveQuizRun("practice:biol305:all:2", active);
ok(!S.quizRun("practice:biol305:all:2").completed, "the same quiz can be started again after it was deleted");

// a question the admin deletes or changes never blocks a started quiz
{
  const { resumableRun } = await import("../js/practice-questions.js");
  const run = { title: "x", questionIds: ["a", "b", "c", "d"], answers: { a: 1, b: 0, c: 3 }, index: 3 }, Q = (...ids) => new Map(ids.map((id) => [id, { id, options: ["1", "2", "3", "4"] }]));
  ok(resumableRun(run, Q("a", "b", "c", "d")).run === run, "an unchanged quiz goes on as it was saved");
  const gone = resumableRun(run, Q("a", "c", "d"));
  ok(gone.changed && gone.run.questionIds.join() === "a,c,d" && gone.run.index === 2 && !("b" in gone.run.answers) && gone.run.answers.c === 3 && run.questionIds.length === 4, "a deleted question is taken out and the place in the quiz is kept");
  const short = Q("a", "b", "c", "d"); short.get("c").options = ["1", "2"];
  ok(!("c" in resumableRun(run, short).run.answers) && resumableRun(run, short).run.answers.a === 1, "an answer that is no longer an option can be given again");
  ok(resumableRun(run, Q("z")) === null, "a quiz with no question left cannot be continued");
}

if (fails) process.exit(1);
console.log("quiz run tests passed");
