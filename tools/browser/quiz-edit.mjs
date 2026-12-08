// The platform admin edits or deletes the question on the screen in any quiz, practice or practice test, without switching Edit mode on first.
// A deleted question can be put back, never blocks a practice test or a started quiz, and students and "View as a student" see no buttons.
import path from "node:path";
import { launch, ensureSite, SHOTS } from "./common.mjs";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const chk = (name, ok, extra = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (extra ? "  " + extra : "")); if (!ok) fails++; };
const site = await ensureSite(), b = await launch(), errs = [];
const open = async (url) => {
  const ctx = await b.createBrowserContext(), p = await ctx.newPage(); p.on("pageerror", (e) => errs.push(e.message));
  await p.setViewport({ width: 390, height: 820 }); await p.goto(site.base + url, { waitUntil: "networkidle0" }); await wait(800);
  const api = {
    p, close: () => ctx.close(), go: async (hash) => { await p.evaluate((x) => { location.hash = x; }, hash); await wait(1800); },
    has: (t) => p.evaluate((t) => [...document.querySelectorAll("button")].some((e) => e.offsetParent && e.textContent.trim() === t), t),
    tap: async (t, ms = 500, within = "body") => { const ok = await p.evaluate((t, w) => { const x = [...document.querySelectorAll(w + " button")].filter((e) => e.offsetParent && e.textContent.trim() === t).pop(); x?.click(); return !!x; }, t, within); if (!ok) console.log("  no button: " + t); await wait(ms); return ok; },
    q: () => p.evaluate(() => document.querySelector("#view .card > .q")?.innerText || ""),
    where: () => p.evaluate(() => (document.querySelector("#view").innerText.match(/Question \d+ of \d+/) || [""])[0]),
    run: (key) => p.evaluate(async (key) => { const s = await import("/js/store.js"); return s.quizRun(key); }, key),
    save: async (text) => { await p.evaluate((text) => { const t = document.querySelector(".ed-sheet textarea"); t.value = text; t.dispatchEvent(new Event("input", { bubbles: true })); }, text); await api.tap("Save question", 900); },
    remove: async () => { await api.tap("Delete question"); await api.tap("Delete", 900, ".ed-sheet"); },
    startTest: async (title) => { await p.evaluate((title) => { [...document.querySelectorAll(".grid .card")].find((c) => c.querySelector("b")?.textContent === title).querySelector("button.btn.alt").previousElementSibling.click(); }, title); await wait(2200); },
  };
  return api;
};
try {
  const a = await open("/?demo&role=admin#/s/erth209");
  await a.go("#/practice"); await a.tap("10 questions", 900);
  chk("practice: the admin sees Edit and Delete without Edit mode", (await a.has("Edit question")) && (await a.has("Delete question")) && !(await a.p.evaluate(() => document.querySelector(".editpill.on"))));
  await a.p.screenshot({ path: path.join(SHOTS, "quiz_edit.png"), fullPage: true });
  await a.tap("Edit question", 900); await a.p.screenshot({ path: path.join(SHOTS, "quiz_edit_form.png") });
  await a.save("My better question?");
  chk("practice: an edited question shows at once", (await a.q()) === "My better question?" && (await a.where()) === "Question 1 of 10", await a.where());
  await a.remove();
  chk("practice: a deleted question leaves the quiz", (await a.q()) !== "My better question?" && (await a.where()) === "Question 1 of 9" && (await a.has("Undo")), await a.where());
  await a.p.screenshot({ path: path.join(SHOTS, "quiz_edit_undo.png") });
  await a.tap("Undo", 900);
  chk("practice: Undo puts it back", (await a.q()) === "My better question?" && (await a.where()) === "Question 1 of 10" && !(await a.has("Undo")), await a.where());

  await a.go("#/s/erth209"); await a.startTest("Chapter 15 Oceans and Coasts Practice");
  chk("practice test: opens", (await a.where()) === "Question 1 of 24", await a.where());
  const first = (await a.run("exam:erth209:oceans")).questionIds;
  await a.remove(); await a.go("#/l/oceans/quiz"); await a.go("#/s/erth209"); await a.startTest("Chapter 15 Oceans and Coasts Practice");
  chk("practice test: still opens without the deleted question", (await a.where()) === "Question 1 of 23" && !(await a.run("exam:erth209:oceans")).questionIds.includes(first[0]), await a.where());
  // a quiz started before the question was deleted
  await a.p.evaluate(async (ids) => { const s = await import("/js/store.js"); s.saveQuizRun("exam:erth209:oceans", { title: "Started before", courseId: "erth209", exam: true, questionIds: ids, answers: {}, index: 3, completed: false }); }, first);
  await a.go("#/practice"); await a.p.evaluate(() => [...document.querySelectorAll(".resume-row")].find((r) => r.innerText.includes("Started before")).querySelector("button").click()); await wait(1500);
  chk("a quiz started before the deletion goes on at the same question", (await a.where()) === "Question 3 of 23", await a.where());

  await a.go("#/s/astr207"); await a.startTest("Practice Test 1");
  const q1 = await a.q(); await a.tap("Edit question", 900); await a.save("Edited test question?");
  chk("a practice test's own question can be edited", (await a.q()) === "Edited test question?" && q1 !== "Edited test question?" && (await a.where()) === "Question 1 of 24");
  await a.remove(); const left = await a.where(); await a.tap("Undo", 900);
  chk("a practice test's own question can be deleted and put back", left === "Question 1 of 23" && (await a.where()) === "Question 1 of 24" && (await a.q()) === "Edited test question?", left);
  await a.remove(); await a.go("#/"); await a.go("#/s/astr207"); await a.startTest("Practice Test 1");
  chk("the change stays after leaving the test", (await a.where()) === "Question 1 of 23" && (await a.q()) !== "Edited test question?", await a.where());

  await a.p.evaluate(async () => { const s = await import("/js/store.js"); s.setPref("student", true); }); await a.go("#/practice"); await a.tap("10 questions", 900);
  chk("View as a student hides the buttons", !!(await a.q()) && !(await a.has("Edit question")) && !(await a.has("Delete question")));
  await a.p.screenshot({ path: path.join(SHOTS, "quiz_student_view.png") });
  const wide = await a.p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  await a.tap("Student view", 1500); await a.tap("Start new (10)", 900);
  chk("the Student view button in the top bar brings them back", wide <= 0 && (await a.has("Edit question")) && !(await a.has("Student view")), `overflow ${wide}`);
  await a.close();
  for (const role of ["", "&role=teacher"]) {
    const s = await open(`/?demo${role}#/s/biol305`); await s.go("#/practice"); await s.tap("10 questions", 900);
    chk(`${role ? "an instructor outside quick edit" : "a student"} sees no buttons`, !!(await s.q()) && !(await s.has("Edit question")) && !(await s.has("Delete question")) && !(await s.has("Student view")));
    await s.close();
  }
  chk("no page errors", errs.length === 0, errs.slice(0, 3).join(" | "));
} finally { await b.close(); await site.close(); }
process.exit(fails ? 1 : 0);
