// Unit tests for "Make a lecture from slides (PDF)": how the text of each slide becomes a note (js/slides-core.js).
// The fake text pieces below have the shape pdf.js getTextContent() gives (str, transform, width, height, hasEOL), in PDF units
// (y goes up from the bottom of a 960 x 540 page). The last part runs the self-hosted pdf.js on a small PDF made here, to check that shape.
// Run: node tools/test_slides.mjs
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import { toLines, readDeck, slideText, clean, clip, isNoise, noteBody, lectureBody, titleFromFile, altOf, keepByDefault, inkShare, roomFor, MAX_PAGES, MAX_BYTES } from "../js/slides-core.js";
import { problem, tidy, MARK } from "../js/itemrules.js";
let fails = 0, n = 0;
const ok = (c, msg) => { n++; if (!c) { fails++; console.error("FAIL:", msg); } };
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), msg + "\n   got  " + JSON.stringify(a) + "\n   want " + JSON.stringify(b));
const ch = (c) => String.fromCharCode(c);

const H = 540;
// one text piece: about half the font size per character, like Helvetica
const T = (str, x, y, size = 24, o = {}) => ({ str, dir: "ltr", width: o.width ?? str.length * size * 0.5, height: size, transform: [size, 0, 0, size, x, y], fontName: "g_d0_f1", hasEOL: !!o.eol });
const EOL = (x, y, size = 24) => ({ str: "", dir: "ltr", width: 0, height: 0, transform: [size, 0, 0, size, x, y], fontName: "g_d0_f1", hasEOL: true });
const page = (items) => ({ items, height: H });
const one = (items) => readDeck([page(items)])[0];
const valid = (s) => problem("note", tidy("note", noteBody(s, "1b2c3d4e-0000-4000-8000-000000000000/ab12cd34.webp")));

/* ---------- lines ---------- */
{
  const lines = toLines([T("Plate", 60, 460, 36, { width: 90 }), T(" ", 150, 460, 36, { width: 10 }), T("Tectonics", 160, 460, 36, { width: 160 }), EOL(320, 460, 36), T("Second line", 60, 400)], { height: H });
  eq(lines.map((l) => l.text), ["Plate Tectonics", "Second line"], "pieces on one line join with one space, empty end-of-line pieces are ignored, lines come top to bottom");
  eq(toLines([T("Lith", 60, 300, 24, { width: 48 }), T("osphere", 108.5, 300, 24)], { height: H }).map((l) => l.text), ["Lithosphere"], "a word split by kerning is not given a space");
  eq(toLines([T("Area in km", 60, 300, 24, { width: 120 }), T("2", 181, 308, 14, { width: 8 })], { height: H }).map((l) => l.text), ["Area in km2"], "a raised piece stays on its line");
  eq(toLines([T("right", 500, 300), T("left", 60, 300)], { height: H }).map((l) => l.text), ["left", "right"], "two columns: left before right, as separate lines");
  const vt = [1, 0, 0, -1, 0, H];
  eq(toLines([T("Top", 60, 500), T("Bottom", 60, 40)], { height: H, transform: vt }).map((l) => [l.text, l.y]), [["Top", 40], ["Bottom", 500]], "with the viewport transform, y is measured down from the top");
  eq(toLines([{ type: "beginMarkedContent" }, null, T("Only text", 60, 300)], { height: H }).map((l) => l.text), ["Only text"], "pieces without text (marked content) are skipped");
}

/* ---------- the title ---------- */
{
  const s = one([T("Week 3 · Earth's interior", 60, 510, 14), T("Seismic waves", 60, 450, 40), T("P waves travel through solids and liquids.", 80, 360), T("S waves travel only through solids.", 80, 320)]);
  eq(s.title, "Seismic waves", "the title is the largest text near the top, even with a small line above it");
  eq(s.bullets, ["Week 3 · Earth's interior", "P waves travel through solids and liquids.", "S waves travel only through solids."], "the small line above stays as a point; sentences become separate points");
  const big = one([T("Small heading", 60, 480, 24), T("Body text", 60, 400, 24), T("HUGE NUMBER 42 AT THE BOTTOM", 60, 80, 60)]);
  eq(big.title, "Small heading", "large text low on the slide is not taken as the title");
  const same = readDeck([{ items: [T("First line here", 60, 480), T("second line", 60, 440)] }])[0];
  eq(same.title, "First line here", "when every line is the same size (and no page height is known) the first line is the title");
  const wrap = one([T("The rock cycle: how igneous, sedimentary", 60, 470, 36), T("and metamorphic rocks change", 60, 430, 36), T("Magma cools into igneous rock.", 80, 340)]);
  eq(wrap.title, "The rock cycle: how igneous, sedimentary and metamorphic rocks change", "a title that wraps onto a second line of the same size is joined");
  eq(wrap.bullets, ["Magma cools into igneous rock."], "the wrapped title line is not repeated as a point");
  eq(one([T("• Bulleted title", 60, 470, 36), T("text", 60, 400)]).title, "Bulleted title", "a bullet in front of the title is taken off");
}

/* ---------- points ---------- */
{
  const s = one([T("Minerals", 60, 470, 36),
    T("•", 70, 400), T("A mineral is a naturally occurring, inorganic", 95, 400), T("solid with a definite chemical composition", 95, 370),
    T("▪ Quartz", 70, 330), T("- Feldspar", 70, 300), T(ch(0xf0a7) + " Mica", 70, 270), T("✓ Calcite", 70, 240), T("➢ Halite", 70, 210), T("* Gypsum", 70, 180)]);
  eq(s.bullets, ["A mineral is a naturally occurring, inorganic solid with a definite chemical composition", "Quartz", "Feldspar", "Mica", "Calcite", "Halite", "Gypsum"],
    "bullet glyphs (including a symbol-font bullet) start a new point and are taken off; a wrapped line is joined to its point");
  const num = one([T("Steps", 60, 470, 36), T("1. Weathering breaks rock", 70, 400), T("2. Erosion moves it", 70, 370), T("a) wind", 90, 340), T("b) water", 90, 310)]);
  eq(num.bullets, ["1. Weathering breaks rock", "2. Erosion moves it", "a) wind", "b) water"], "numbered and lettered points start new points and keep their number");
  const hy = one([T("Title", 60, 470, 36), T("• Continental drift was proposed by Wegener in the early twentieth-", 70, 400), T("century using fossil evidence", 95, 372)]);
  eq(hy.bullets, ["Continental drift was proposed by Wegener in the early twentieth-century using fossil evidence"], "a line ending in a hyphen joins the next without a space");
  const lower = one([T("Title", 60, 470, 36), T("• Rocks are made of", 70, 400), T("minerals", 95, 330)]);
  eq(lower.bullets, ["Rocks are made of minerals"], "a line starting in lower case carries on the point even after a gap");
  const para = one([T("Title", 60, 470, 36), T("Earth has layers", 70, 400), T("The crust is thin", 70, 330)]);
  eq(para.bullets, ["Earth has layers", "The crust is thin"], "a larger gap before a capitalised line starts a new point");
  const sub = one([T("Title", 60, 470, 36), T("Key idea", 70, 400, 30), T("Heat flows outward", 70, 368, 20)]);
  eq(sub.bullets, ["Key idea", "Heat flows outward"], "a clear change of size starts a new point");
  const cols = one([T("Compare", 60, 470, 36), T("Oceanic crust", 60, 400), T("Continental crust", 520, 400), T("dense basalt", 60, 370), T("light granite", 520, 370)]);
  ok(cols.bullets.includes("Oceanic crust") && cols.bullets.includes("Continental crust"), "two columns are not run together into one point: " + JSON.stringify(cols.bullets));
  eq(one([T("Title", 60, 470, 36), T("•", 70, 400), T("—", 70, 360)]).bullets, [], "lines of nothing but symbols are dropped");
}

/* ---------- page numbers and footers ---------- */
{
  ok(["7", "12", "Page 3", "page 3 of 40", "3 / 40", "Slide 7", "p. 4", "#5", "—", "•"].every(isNoise), "page numbers and symbol-only lines are noise");
  ok(!["3 billion years ago", "Week 3", "2026 eruption", "H2O"].some(isNoise), "real text with numbers is kept");
  const deck = [1, 2, 3, 4, 5].map((i) => page([T(`Topic ${i}`, 60, 470, 36), T(`Point about topic ${i}.`, 70, 400), T("ERTH 209 – Fall 2026", 60, 30, 12), T(`Page ${i} of 5`, 820, 30, 12), T("© 2026 Example University", 360, 30, 12), T(String(i), 930, 520, 12)]));
  const out = readDeck(deck);
  eq(out.map((s) => s.title), ["Topic 1", "Topic 2", "Topic 3", "Topic 4", "Topic 5"], "titles survive footer removal");
  eq(out.map((s) => s.bullets), [1, 2, 3, 4, 5].map((i) => [`Point about topic ${i}.`]), "course code, copyright, 'Page N of 5' and lone digits are removed");
  const small = readDeck(deck.slice(0, 3));
  ok(small[0].bullets.includes("ERTH 209 – Fall 2026"), "with fewer than 4 slides nothing is treated as a footer");
  ok(!small[0].bullets.some((b) => /^Page \d/.test(b) || b === "1"), "page numbers go even in a short deck");
  const half = readDeck([1, 2, 3, 4].map((i) => page([T(`T${i}`, 60, 470, 36), T(i <= 2 ? "Shared line" : `Own line ${i}`, 70, 400)])));
  eq(half[0].bullets, ["Shared line"], "a line on exactly half the slides is kept (it must be on most of them)");
}

/* ---------- empty slides ---------- */
{
  const e = readDeck([page([]), page([EOL(10, 10), T("   ", 60, 300)]), page([T("12", 900, 20, 12)])]);
  eq(e.map((s) => [s.title, s.bullets, s.chars]), [["Slide 1", [], 0], ["Slide 2", [], 0], ["Slide 3", [], 0]], "a slide without text is called Slide N, with no points");
  ok(!keepByDefault(e[0], 0) && !keepByDefault(e[0], 0.004), "an empty white slide starts unticked");
  ok(keepByDefault(e[0], 0.2), "a slide that is only a picture starts ticked");
  ok(keepByDefault(one([T("Questions?", 300, 300, 40)]), 0), "a slide with a few words starts ticked");
  eq(altOf(e[0]), "Slide 1", "the picture description of a slide without a title");
  eq(noteBody(e[0], null), { title: "Slide 1" }, "an empty slide without its picture is a note with only a title");
  ok(valid(e[0]) === null, "an empty slide with its picture is a valid note");
}

/* ---------- very long text ---------- */
{
  const longTitle = "Plate tectonics ".repeat(15).trim(), longPoint = "Subduction zones recycle oceanic lithosphere into the mantle. ".repeat(12).trim();
  const many = Array.from({ length: 20 }, (_, i) => T(`• Point number ${i + 1}`, 70, 420 - i * 19, 16));
  const s = one([T(longTitle, 60, 480, 36, { width: 900 }), T("• " + longPoint, 70, 440, 16), ...many]);
  ok(Array.from(s.title).length === 150 && s.title.endsWith("…"), "a long title is cut to 150 characters, ending in …");
  ok(Array.from(s.bullets[0]).length === 500 && s.bullets[0].endsWith("…"), "a long point is cut to 500 characters, ending in …");
  eq(s.bullets.length, 15, "at most 15 points");
  eq(s.bullets[14], "Point number 14 Point number 15 Point number 16 Point number 17 Point number 18 Point number 19 Point number 20", "points past the 15th are added to the 15th");
  ok(valid(s) === null, "the long slide is still a valid note: " + valid(s));
  const al = altOf({ ...s, n: 101 });
  ok(Array.from(al).length <= 200 && al.startsWith("Slide 101: Plate tectonics"), "the picture description is 'Slide N: title', at most 200 characters");
  eq(clip("abc", 3), "abc", "clip leaves short text alone");
  eq(clip("abcdef", 4), "abc…", "clip cuts with …");
}

/* ---------- characters the rules refuse ---------- */
{
  const bad = [ch(1), ch(0x1f), ch(0x7f), ch(0x85), ch(0x200b), ch(0x200e), ch(0x202e), ch(0x2066), ch(0xfeff), ch(0xad), MARK];
  const dirty = "Ig" + bad.join("") + "neous\trock";
  const s = one([T("Ro" + ch(0x200b) + "cks" + MARK, 60, 470, 36), T("• " + dirty, 70, 400), T("Tab" + ch(9) + "and" + ch(0xa0) + "no-break" + ch(0x2028) + "line", 70, 330)]);
  eq(s.title, "Rocks", "invisible characters and the reserved marker are taken out of the title");
  eq(s.bullets, ["Igneous rock", "Tab and no-break line"], "control, zero-width, direction and other refused characters are taken out; tabs, odd spaces and line separators become one space");
  ok(valid(s) === null, "the cleaned slide passes the rules: " + valid(s));
  eq(clean("  a   b  "), "a b", "clean collapses spaces");
  ok(["Lecture", "Café – α, β, γ", "km² and °C", "日本語のスライド"].every((t) => clean(t) === t), "ordinary letters, accents, symbols and other scripts are kept");
  eq(one([T("x", 60, 470, 36), T("Δ" + ch(0xe001) + "T = 5 °C", 70, 400)]).bullets, ["ΔT = 5 °C"], "symbol-font characters inside a line are dropped");
}

/* ---------- the lecture, the title from the file name, limits, ink ---------- */
{
  eq(titleFromFile("Lecture_05_Plate Tectonics (1).pdf"), "Lecture 05 Plate Tectonics", "underscores and a copy number are taken out of the file name");
  eq(titleFromFile("plate-tectonics-week3.PDF"), "Plate tectonics week3", "a name without spaces is split at hyphens");
  eq(titleFromFile("Earth-Sun distance.pdf"), "Earth-Sun distance", "hyphens in a name with spaces are kept");
  eq(titleFromFile(".pdf"), "Lecture from slides", "an empty name gets a plain title");
  ok(Array.from(titleFromFile("x".repeat(300) + ".pdf")).length === 100, "the title from a file name fits a lecture (100 characters)");
  ok(problem("lecture", tidy("lecture", lectureBody("Week 5" + MARK + " Volcanoes", "Week 5"))) === null, "the lecture body passes the rules");
  eq(lectureBody("  ", "").title, "Lecture from slides", "an empty lecture title gets a plain one");
  ok(!("chapter" in lectureBody("A", "  ")), "an empty label is left out");
  ok(roomFor({ items: 10, pictures: 5, slides: 40, usePictures: true }) === null, "40 slides fit an almost empty class");
  ok(/room for 9 more notes/.test(roomFor({ items: 590, pictures: 0, slides: 40, usePictures: true }) || ""), "the class limit of 600 items counts the lecture too");
  ok(roomFor({ items: 559, pictures: 0, slides: 40, usePictures: false }) === null, "exactly 600 items fits");
  ok(/400 pictures.*room for 10 more/.test(roomFor({ items: 10, pictures: 390, slides: 40, usePictures: true }) || ""), "the 400 pictures limit");
  ok(roomFor({ items: 10, pictures: 390, slides: 40, usePictures: false }) === null, "without pictures the picture limit does not apply");
  ok(/up to 200/.test(roomFor({ items: 0, pictures: 0, slides: 201, usePictures: false }) || ""), "a lecture holds up to 200 items");
  ok(MAX_PAGES === 120 && MAX_BYTES === 60 * 1024 * 1024, "the PDF limits are 120 pages and 60 MB");
  const px = (rgba, k) => Uint8ClampedArray.from({ length: k * 4 }, (_, i) => rgba[i % 4]);
  eq(inkShare(px([255, 255, 255, 255], 100)), 0, "white is no ink");
  eq(inkShare(px([250, 248, 245, 255], 100)), 0, "off-white paper is no ink");
  eq(inkShare(px([20, 40, 200, 255], 10)), 1, "colour is ink");
  eq(inkShare(px([0, 0, 0, 0], 10)), 0, "transparent is no ink");
}

/* ---------- the real pdf.js on a small PDF ---------- */
// a PDF with Helvetica text: pages of [size, x, y, text]
function makePdf(pages) {
  const objs = [], add = (s) => objs.push(s);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"); add(null);
  const kids = [];
  for (const runs of pages) {
    const stream = runs.map(([s, x, y, t]) => `BT /F1 ${s} Tf ${x} ${y} Td (${t.replace(/[\\()]/g, (c) => "\\" + c)}) Tj ET`).join("\n") + "\n0 0 1 rg 600 60 200 120 re f\n";
    const c = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream`);
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Resources << /Font << /F1 1 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => k + " 0 R").join(" ")}] /Count ${kids.length} >>`;
  const cat = add("<< /Type /Catalog /Pages 2 0 R >>");
  let out = "%PDF-1.4\n"; const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out, "latin1")); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}
async function realPdf() {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "js", "vendor", "pdfjs");
  if (!Promise.withResolvers) Promise.withResolvers = function () { let resolve, reject; const promise = new this((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
  let lib;
  const log = console.log; console.log = () => {}; // pdf.js says to use its Node build; the test wants the browser file that is shipped
  try { lib = await import(pathToFileURL(path.join(dir, "pdf.min.mjs")).href); }
  catch (e) { console.log = log; if (+process.versions.node.split(".")[0] < 22) { console.log("  (skipped the pdf.js run: this Node is too old for the browser build: " + e.message + ")"); return; } throw e; }
  console.log = log;
  lib.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(dir, "pdf.worker.min.mjs")).href;
  const LAYER = ["crust", "mantle", "outer core", "inner core"], BUL = ch(0x95); // byte 0x95 is a bullet in the PDF's WinAnsi encoding
  const deck = [1, 2, 3, 4].map((i) => [[12, 60, 515, "ERTH 209 Fall 2026"], [36, 60, 450, `Topic ${i}: Earth's layers`], [24, 80, 380, `${BUL} The ${LAYER[i - 1]} is layer number ${i}`], [24, 104, 350, `counting down from the surface (week ${i}).`], [24, 80, 300, `${BUL} Fact ${i} about the ${LAYER[i - 1]}`], [12, 900, 20, String(i)]]);
  deck.push([]); // a slide with only a drawing
  const doc = await lib.getDocument({ data: makePdf(deck), isEvalSupported: false, verbosity: 0 }).promise;
  ok(doc.numPages === 5, "pdf.js reads the generated PDF");
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i), vp = p.getViewport({ scale: 1 }), tc = await p.getTextContent();
    if (i === 1) ok(tc.items.every((it) => typeof it.str === "string" && it.transform.length === 6 && typeof it.width === "number" && typeof it.hasEOL === "boolean"), "pdf.js text pieces have str, transform, width and hasEOL");
    pages.push({ items: tc.items, height: vp.height, transform: Array.from(vp.transform) });
  }
  await doc.destroy();
  const out = readDeck(pages);
  eq(out[0], { n: 1, title: "Topic 1: Earth's layers", bullets: ["The crust is layer number 1 counting down from the surface (week 1).", "Fact 1 about the crust"], chars: 113, named: true }, "a real PDF page becomes the expected note");
  eq(out[3].title, "Topic 4: Earth's layers", "the fourth page too");
  eq([out[4].title, out[4].bullets], ["Slide 5", []], "the page with only a drawing");
}
await realPdf();

console.log(fails ? `${fails} of ${n} slide tests FAILED` : `slides ok: ${n} tests`);
process.exit(fails ? 1 : 0);
