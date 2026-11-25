// Tests for js/fixes-core.js: instructors' fixes to a course lecture for their own class.
//   node tools/test_fixes.mjs
import { diffBody, applyFixes, liveFixes, describeFix, same } from "../js/fixes-core.js";

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL:", m); } };
const clone = (x) => JSON.parse(JSON.stringify(x));
const course = {
  id: "motion", intro: "Things move.",
  sections: [{ id: "s1", title: "Speed", bullets: ["Speed is distance over time.", "Units: m/s"], boxes: [{ type: "why", text: "Because." }], steps: [{ title: "A car", bullets: ["fast"], img: { src: "img/a.webp", alt: "car" } }] },
    { id: "s2", title: "Velocity", bullets: ["Speed with a direction."] }],
  cards: [{ id: "c1", front: "Speed", back: "Distance per time", short: "dist/time" }, { id: "c2", front: "Velocity", back: "Speed and direction" }],
  quiz: [{ id: "q1", q: "What is speed?", options: ["a", "b", "c"], answer: 0, why: "Because a." }, { id: "q2", q: "Unit of speed?", options: ["m/s", "kg"], answer: 0 }],
};

// 1. editing nothing makes no fixes
ok(diffBody(course, clone(course)).length === 0, "no change, no fixes");

// 2. the kinds of changes an instructor makes
const ed = clone(course);
ed.quiz[0].q = "What is speed, exactly?"; ed.quiz[0].options = ["a", "b", "c", "d"]; ed.quiz[0].answer = 3; delete ed.quiz[0].why;
ed.cards[1].back = "Speed in a given direction"; ed.cards[1].short = "speed + direction";
ed.sections[0].bullets[1] = "Units: metres per second"; ed.sections[0].steps[0].title = "A fast car"; ed.intro = "Everything moves.";
const fx = diffBody(course, ed);
ok(fx.length === 9, "nine separate fixes: " + JSON.stringify(fx.map((f) => f.path)));
ok(fx.some((f) => same(f.path, ["quiz", "#q1", "q"]) && f.after === "What is speed, exactly?"), "a question is named by its id");
ok(fx.some((f) => same(f.path, ["quiz", "#q1", "options"]) && f.after.length === 4), "a list that grew is replaced as a whole");
ok(fx.some((f) => same(f.path, ["quiz", "#q1", "why"]) && f.before === "Because a." && !("after" in f)), "a removed field has no 'after'");
ok(fx.some((f) => same(f.path, ["cards", "#c2", "short"]) && !("before" in f)), "an added field has no 'before'");
ok(fx.some((f) => same(f.path, ["sections", "#s1", "bullets", 1])), "a point is named by its position inside its topic");
ok(JSON.parse(JSON.stringify(fx)).length === fx.length, "the fixes survive being saved as JSON");

// 3. applying them gives exactly the edited lecture, and the course body is untouched
const before = JSON.stringify(course), r = applyFixes(course, fx);
ok(same(r.body, ed) && r.applied === 9 && r.skipped === 0, "applying the fixes gives the edited lecture");
ok(JSON.stringify(course) === before, "the course body itself is never changed");

// 4. the platform admin adds and moves questions afterwards: the fixes still find their items
const moved = clone(course); moved.quiz.unshift({ id: "q0", q: "New?", options: ["x", "y"], answer: 1 }); moved.cards.reverse(); moved.sections.push({ id: "s3", title: "New topic" });
const r2 = applyFixes(moved, fx);
ok(r2.applied === 9 && r2.body.quiz[1].q === "What is speed, exactly?" && r2.body.quiz[0].q === "New?", "fixes still apply after the admin adds and reorders items");

// 5. the platform admin changes the same text: the admin wins and that fix is skipped
const adminEd = clone(course); adminEd.quiz[0].q = "Define speed."; adminEd.cards = adminEd.cards.filter((c) => c.id !== "c2");
const r3 = applyFixes(adminEd, fx);
ok(r3.body.quiz[0].q === "Define speed." && r3.skipped === 3 && r3.applied === 6, "a fix to text the admin changed (or deleted) is skipped: " + JSON.stringify(r3));
ok(liveFixes(adminEd, fx).length === 6, "liveFixes keeps only the ones that still apply");

// 6. the admin made the same fix for everyone: counted as already done, not as a conflict
const adopted = applyFixes(course, fx).body, r4 = applyFixes(adopted, fx);
ok(r4.already === 9 && r4.skipped === 0 && same(r4.body, adopted), "once the admin adopts a fix it counts as already done");

// 7. bad or hostile fixes are ignored
const evil = [{ path: ["__proto__", "x"], after: 1 }, { path: ["constructor"], after: 1 }, { path: [], after: 1 }, { nope: 1 }, null, { path: ["quiz", "#nope", "q"], before: "x", after: "y" }, { path: ["quiz", 99, "q"], before: "x", after: "y" }];
const r5 = applyFixes(course, evil);
ok(r5.applied === 0 && r5.skipped === evil.length && ({}).x === undefined, "fixes with odd paths are skipped and nothing leaks into objects");
ok(applyFixes(course, "nonsense").applied === 0 && applyFixes(course, undefined).applied === 0, "a broken fixes list is ignored");

// 8. descriptions for the admin
const d = describeFix(course, fx.find((f) => same(f.path, ["quiz", "#q1", "q"])));
ok(d.where === 'Question "What is speed?": question' && d.before === "What is speed?" && d.after === "What is speed, exactly?", "a fix is described in words: " + JSON.stringify(d));
ok(describeFix(course, fx.find((f) => f.path[0] === "cards" && f.path[2] === "back")).where.startsWith('Flashcard "Velocity"'), "a flashcard fix names the card");
ok(describeFix(course, fx.find((f) => f.path[0] === "sections" && f.path[2] === "bullets")).where === 'Topic "Speed": point #2', "a point is described by topic and number");

console.log(`${pass} fix checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
