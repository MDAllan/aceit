// The class look: the colours and symbols the page offers are exactly the ones the database accepts, every colour keeps white text readable,
// and every symbol is an icon the app can draw.
//   node tools/test_class_look.mjs
import { readFileSync } from "node:fs";
import { LOOK_COLOURS, LOOK_SYMBOLS, whiteContrast, lookForCourse } from "../js/classlook.js";

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL:", m); } };
const sql = readFileSync(new URL("../supabase/patch9.sql", import.meta.url), "utf8");
const list = (fn) => [...sql.match(new RegExp(`function public\\.${fn}\\(\\)[\\s\\S]*?array\\[([^\\]]*)\\]`))[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
ok(JSON.stringify(list("look_colours")) === JSON.stringify(LOOK_COLOURS.map((c) => c[0])), "the colours match the database: " + list("look_colours"));
ok(JSON.stringify(list("look_symbols")) === JSON.stringify(LOOK_SYMBOLS.map((c) => c[0])), "the symbols match the database");
for (const [hex, name] of LOOK_COLOURS) ok(/^#[0-9a-f]{6}$/.test(hex) && whiteContrast(hex) >= 4.5, `${name} ${hex} keeps white text readable (${whiteContrast(hex).toFixed(2)} to 1)`);
const ui = readFileSync(new URL("../js/ui.js", import.meta.url), "utf8");
for (const [sym] of LOOK_SYMBOLS) ok(new RegExp(`\\n\\s*${sym}: "`).test(ui), `the app can draw the ${sym} symbol`);
ok(new Set(LOOK_COLOURS.map((c) => c[1])).size === LOOK_COLOURS.length && new Set(LOOK_SYMBOLS.map((c) => c[1])).size === LOOK_SYMBOLS.length, "every choice has its own name");
const rows = [{ class_id: "m", course_id: "astr207", role: "manager" }, { class_id: "a", course_id: "astr207", role: "student" }, { class_id: "b", course_id: "erth209", role: "teacher" }];
const looks = new Map([["m", { colour: "#be185d" }], ["a", { colour: "#2563eb", symbol: "atom" }]]);
ok(lookForCourse("astr207", rows, looks)?.symbol === "atom", "a student gets their own class's look, not one of a class they only manage");
ok(lookForCourse("erth209", rows, looks) === null && lookForCourse("biol305", rows, looks) === null, "no look: the course's own");
console.log(`${pass} class look checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
