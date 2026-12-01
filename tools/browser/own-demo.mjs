// Students' own classes, in the local preview with sample data (no database): making a class, adding lectures, the templates,
// pasting lists, finding flashcards in notes, the quiz questions made from flashcards, studying, the phone layout, and deleting.
import { launch, SHOTS, ensureSite } from "./common.mjs";
import path from "node:path";

const site = await ensureSite(), BASE = site.base;
const b = await launch();
const p = await b.newPage(); const errs = [];
p.on("pageerror", (e) => errs.push("PAGEERR " + e.message)); p.on("console", (m) => { if (m.type() === "error") errs.push("CONSOLE " + m.text().slice(0, 200)); });
await p.setViewport({ width: 375, height: 812, deviceScaleFactor: 1, isMobile: true });
await p.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0; const chk = (name, ok, extra = "") => { if (!ok) bad++; console.log((ok ? "PASS " : "FAIL ") + name + (extra ? "  " + extra : "")); };
const txt = () => p.evaluate(() => document.querySelector("#view")?.innerText || "");
const hash = () => p.evaluate(() => location.hash);
const click = (sel, text) => p.evaluate((sel, text) => { const el = [...document.querySelectorAll(sel)].find((x) => !text || x.textContent.trim().includes(text)); if (el && !el.disabled) el.click(); return !!el && !el.disabled; }, sel, text);
const set = (sel, value) => p.evaluate((sel, value) => { const el = document.querySelector(sel); el.value = value; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }, sel, value);
const noOverflow = () => p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const goTo = async (h) => { await p.evaluate((h) => { location.hash = h; }, h); await wait(600); };

await p.goto(`${BASE}/?demo#/`, { waitUntil: "networkidle0" }); await wait(900);
let t = await txt();
chk("Home offers to make your own class", /Make your own class/.test(t) && /Only you can see it/.test(t));
chk("the sample own class is listed with the joined ones, marked as your own", /CHEM 101/.test(t) && /Your own class/.test(t));
await p.screenshot({ path: path.join(SHOTS, "own_home.png"), fullPage: true });

// making a class
await click("button", "Make a class"); await wait(500);
chk("the form opens", (await hash()) === "#/own/new" && /Make your own class/.test(await txt()));
await click("button", "Make the class"); await wait(300);
chk("a class needs a name", /Give the class a short name/.test(await txt()));
await set("input[aria-label='Class name']", "BIO 110"); await set("input[aria-label='Subject']", "Cell Biology");
await click("button[role=radio]", "\u{1F9EC}"); await click("button[role=radio]", "Green");
chk("no horizontal overflow (class form)", await noOverflow());
await click("button", "Make the class"); await wait(800);
let h = await hash(); const KID = h.split("/")[2];
t = await txt();
chk("the class is made and opens on its own page", /^#\/own\/[0-9a-f-]{36}$/.test(h) && /BIO 110/.test(t) && /Cell Biology/.test(t) && /No lectures yet/.test(t), h);
chk("the class page says how it works", /How it works/.test(t) && /4 or more flashcards/.test(t));

// a lecture
await click("button", "Add the lecture"); await wait(300);
chk("a lecture needs a title", /Give the lecture a title/.test(await txt()));
await set("input[aria-label='New lecture title']", "Week 1: The cell"); await click("button", "Add the lecture"); await wait(800);
h = await hash(); const LID = h.split("/")[3];
t = await txt();
chk("the lecture is added and opens", /^#\/own\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(h) && /Week 1: The cell/.test(t) && /Add to this lecture/.test(t), h);
chk("it says questions come once there are 4 flashcards", /Add at least 4 flashcards/.test(t));
chk("finding flashcards needs notes first", await p.evaluate(() => [...document.querySelectorAll("button.card.lec")].find((x) => x.textContent.includes("Find flashcards")).disabled));
chk("no horizontal overflow (lecture page)", await noOverflow());

// a pasted list of flashcards
await click("button.card.lec", "Paste a list of flashcards"); await wait(500);
await set("textarea[aria-label='Your list']", "Nucleus - holds the cell's DNA\nMitochondrion: makes energy for the cell\nRibosome\tbuilds proteins\nCell membrane = the thin layer around the cell\nno separator here\nCytoplasm - the jelly that fills the cell");
await wait(500); t = await txt();
chk("the list is checked as you type: 5 ready, 1 to fix", /5 flashcards ready to add/.test(t) && /1 line to fix/.test(t) && /Line 5: put a dash/.test(t));
await click("button", "Add 5 flashcards"); await wait(900); t = await txt();
chk("the flashcards are added and the lecture shows them", (await hash()) === `#/own/${KID}/${LID}` && /Flashcards \(5\)/.test(t) && /Nucleus/.test(t));
chk("quiz questions are made from them", /quiz questions? made from your flashcards/.test(t), (t.match(/\d+ quiz questions? made[^\n]*/) || [""])[0]);

// pasted notes, then flashcards found in them
await goTo(`#/own/${KID}/${LID}/paste/notes`);
await set("textarea[aria-label='Your notes']", "Organelles\n- The nucleus controls the cell\n- A vacuole is a sac that stores water and food\n- Chloroplasts are where photosynthesis happens\n\nCell theory\n- All living things are made of cells");
await wait(500);
await click("button", "Add 2 notes"); await wait(900); t = await txt();
chk("pasted notes are added", /Notes \(2\)/.test(t) && /Organelles/.test(t));
await click("button.card.lec", "Find flashcards"); await wait(600); t = await txt();
chk("definitions in the notes are suggested", /Vacuole/.test(t) && /Chloroplasts/.test(t));
await click("button", "Add 2 flashcards"); await wait(900); t = await txt();
chk("the suggested flashcards are added", /Flashcards \(7\)/.test(t) && /Vacuole/.test(t));

// one written question, one written flashcard with "Save and write another"
await goTo(`#/own/${KID}/${LID}/edit/question/new`);
await set("textarea[aria-label='Question']", "Which organelle makes energy?");
await set("input[aria-label='Option A']", "Nucleus"); await set("input[aria-label='Option B']", "Mitochondrion");
await p.evaluate(() => document.querySelector("input[aria-label='Option B is the correct answer']").click());
await click("button", "Save"); await wait(900); t = await txt();
chk("a written question is saved", /Your questions \(1\)/.test(t) && /Which organelle makes energy/.test(t));
await goTo(`#/own/${KID}/${LID}/edit/card/new`);
await set("input[aria-label='Front of the card']", "Golgi body"); await set("textarea[aria-label='Back of the card']", "Packs proteins to send out of the cell");
await click("button", "Save and write another"); await wait(800);
chk("save and write another keeps the form open and empty", (await hash()).endsWith("/edit/card/new") && (await p.evaluate(() => document.querySelector("input[aria-label='Front of the card']").value)) === "");
await goTo(`#/own/${KID}/${LID}`); t = await txt();
chk("...and the card was saved", /Flashcards \(8\)/.test(t) && /Golgi body/.test(t));

// studying it like any other class
await goTo(`#/own/${KID}`); await click("button", "Study this class"); await wait(800); t = await txt();
chk("the class opens like a joined class, with an edit button", /BIO 110: Cell Biology/.test(t) && /Edit this class/.test(t) && /Week 1: The cell/.test(t) && !/Added by your instructor/.test(t));
const lecId = await p.evaluate(() => { const b = [...document.querySelectorAll("button.card.lec")].find((x) => x.textContent.includes("Week 1")); b.click(); return location.hash.split("/")[2]; }); await wait(800);
t = await txt();
chk("its notes open", /Organelles|The nucleus controls/.test(t), (await hash()));
await goTo(`#/l/${lecId}/quiz`); t = await txt();
const nQ = Number((t.match(/(\d+) questions/) || [])[1] || 0);
chk("its quiz has the written question and the ones made from flashcards", nQ >= 8, nQ + " questions");
await click("button", "Start quiz"); await wait(700); t = await txt();
chk("the quiz runs: a question with its options", await p.evaluate(() => document.querySelectorAll("#view button").length >= 4) && /\?|_____/.test(t));
await p.screenshot({ path: path.join(SHOTS, "own_quiz.png") });
await goTo(`#/l/${lecId}/cards`); t = await txt();
chk("its flashcards open", /Nucleus|Golgi|Vacuole|Ribosome|Cytoplasm|Mitochondrion|Cell membrane|Chloroplasts/.test(t));
await goTo(`#/l/${lecId}/games`); t = await txt();
chk("its games open", t.length > 40 && !/Couldn't load/.test(t));
await goTo("#/glossary"); t = await txt();
chk("the class glossary lists its terms", /Nucleus/.test(t) && /Ribosome/.test(t));
await goTo("#/practice"); t = await txt();
chk("the practice exam uses its questions", /questions available/.test(t) && /BIO 110/.test(t));
chk("no horizontal overflow (practice)", await noOverflow());
await p.screenshot({ path: path.join(SHOTS, "own_practice.png") });

// changing and deleting
await goTo(`#/own/${KID}/settings`);
await set("input[aria-label='Class name']", "BIO 111"); await click("button", "Save changes"); await wait(800);
chk("the class is renamed", /BIO 111/.test(await txt()));
await goTo(`#/own/${KID}/${LID}`);
await p.evaluate(() => [...document.querySelectorAll("button")].find((x) => x.getAttribute("aria-label")?.startsWith("Delete flashcard: Golgi")).click()); await wait(300);
chk("deleting asks first", /Delete this flashcard\?/.test(await p.evaluate(() => document.querySelector(".mdl-card")?.innerText || "")));
await p.evaluate(() => [...document.querySelectorAll(".mdl-card button")].find((x) => x.textContent.includes("Delete")).click()); await wait(800);
chk("a flashcard is deleted", /Flashcards \(7\)/.test(await txt()) && !/Golgi body/.test(await txt()));
await p.screenshot({ path: path.join(SHOTS, "own_lecture.png"), fullPage: true });
await goTo(`#/own/${KID}/settings`);
await click("button", "Delete this class"); await wait(300);
await p.evaluate(() => [...document.querySelectorAll(".mdl-card button")].find((x) => x.textContent.includes("Delete")).click()); await wait(900);
t = await txt();
chk("the class is deleted and Home no longer lists it", (await hash()) === "#/" && !/BIO 111/.test(t) && /CHEM 101/.test(t));
await goTo(`#/own/${KID}`);
chk("its old address says it is gone", /That class was not found/.test(await txt()));

chk("no page errors", errs.length === 0, errs.join(" | "));
await b.close();
await site.close();
console.log(bad ? `${bad} own class browser checks failed` : "all own class browser checks passed");
process.exit(bad ? 1 : 0);
