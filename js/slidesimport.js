// "Make a lecture from slides (PDF)", in the Workspace (class page > Class content). The teacher chooses a slide PDF; this browser reads it
// with pdf.js (served by ACEIT itself and loaded only when this page opens, so students never download it) and makes a DRAFT lecture:
// one note per slide with the slide's picture, title and points. Nothing is published here, and nothing leaves the browser except
// what is saved. How the text is read is in slides-core.js (tested in Node by tools/test_slides.mjs).
import * as A from "./staffapi.js";
import { h, ic, toast } from "./ui.js";
import { go, field, busy, plural, crumb, warn } from "./wsui.js";
import { problem, tidy } from "./itemrules.js";
import { readDeck, noteBody, lectureBody, titleFromFile, keepByDefault, inkShare, roomFor, MAX_PAGES, MAX_BYTES } from "./slides-core.js";

const pageOf = (cls, tail) => go(`class/${cls.class_id}/content${tail ? "/" + tail : ""}`);
const THUMB = 240, PICTURE = 1280;

// pdf.js, fetched once. isEvalSupported: false is passed with every document so it never compiles code (the page's security policy forbids it anyway)
let lib = null;
function pdfjs() {
  lib ||= import("./vendor/pdfjs/pdf.min.mjs").then((m) => { m.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href; return m; })
    .catch((e) => { lib = null; throw new Error("The PDF reader could not be loaded. Check your connection and try again. (" + (e.message || e) + ")"); });
  return lib;
}

// one page drawn on a canvas `width` pixels wide, on white
async function draw(page, width) {
  const base = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: width / base.width });
  const cv = document.createElement("canvas"); cv.width = Math.max(1, Math.round(vp.width)); cv.height = Math.max(1, Math.round(vp.height));
  const g = cv.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvasContext: g, viewport: vp }).promise;
  return cv;
}
// a canvas as a picture under 1 MB (WebP, or JPEG where the browser cannot make WebP), made smaller until it fits; the same steps as for a chosen picture
async function shrink(cv) {
  for (const [width, quality] of [[PICTURE, 0.82], [1000, 0.75], [760, 0.7], [560, 0.65]]) {
    let src = cv;
    if (cv.width > width) { src = document.createElement("canvas"); src.width = width; src.height = Math.max(1, Math.round(cv.height * width / cv.width)); const g = src.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, src.width, src.height); g.drawImage(cv, 0, 0, src.width, src.height); }
    let blob = await new Promise((r) => src.toBlob(r, "image/webp", quality)); if (!blob || blob.type !== "image/webp") blob = await new Promise((r) => src.toBlob(r, "image/jpeg", quality));
    if (src !== cv) src.width = src.height = 0;
    if (blob && blob.size <= 1000000) return blob;
  }
  throw new Error("The slide's picture is still too large after shrinking.");
}
const why = (e) => (e && e.name === "PasswordException" ? "This PDF is protected with a password. Save a copy without the password and choose that one."
  : e && e.name === "InvalidPDFException" ? "This file could not be read as a PDF. Export the slides again as a PDF and try once more."
  : (e && e.message) || String(e));

export function pdfPage(ctx) {
  const { c, cls, items } = ctx, v = c.v;
  pdfjs().catch(() => {}); // start fetching the reader while the teacher picks a file
  const pictures = items.filter((i) => i.body && i.body.img).length;
  const st = { task: null, doc: null, slides: [], stop: false, working: false };
  const closeDoc = async () => { const t = st.task; st.task = st.doc = null; st.slides = []; if (t) try { await t.destroy(); } catch {} };
  // leaving the page lets go of the PDF
  const leave = () => { if (!document.body.contains(root)) { closeDoc(); removeEventListener("hashchange", check); } }, check = () => setTimeout(leave, 0);
  addEventListener("hashchange", check);

  const file = h("input", { type: "file", accept: "application/pdf,.pdf", "aria-label": "Choose a PDF of your slides" });
  const title = h("input", { maxlength: 100, "aria-label": "Lecture title" }); let typed = false; title.oninput = () => { typed = true; };
  const label = h("input", { maxlength: 60, "aria-label": "Label" });
  const usePics = h("input", { type: "checkbox", checked: true });
  const err = h("p.err", { role: "alert", style: "min-height:1.4em;margin:6px 0 0" });
  const status = h("p.src", { role: "status", "aria-live": "polite", style: "margin:6px 0 0;min-height:1.4em" });
  const readBtn = h("button.btn", { type: "button" }, ic("eye", 16), "Read the slides");
  const cancelBtn = h("button.btn.alt", { type: "button", hidden: true }, ic("x", 16), "Cancel");
  const preview = h("div"), result = h("div");
  const say = (t) => { status.textContent = t; }, oops = (t) => { err.textContent = t; };

  file.onchange = async () => {
    oops(""); say(""); result.replaceChildren(); preview.replaceChildren(); await closeDoc();
    const f = file.files[0]; if (!f) return;
    if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") { oops("Choose a PDF file. In PowerPoint, Keynote or Google Slides use File > Save as (or Download) > PDF."); file.value = ""; return; }
    if (f.size > MAX_BYTES) { oops(`That file is ${Math.round(f.size / 1048576)} MB. Choose a PDF under ${MAX_BYTES / 1048576} MB, or split it into parts.`); file.value = ""; return; }
    if (!typed || !title.value.trim()) title.value = titleFromFile(f.name);
  };

  cancelBtn.onclick = () => { st.stop = true; say("Stopping..."); if (!st.doc && st.task) closeDoc(); };
  const working = (on, stopLabel) => { st.working = on; readBtn.disabled = on; file.disabled = on; cancelBtn.hidden = !on; cancelBtn.lastChild.textContent = stopLabel || "Cancel"; };

  readBtn.onclick = async () => {
    oops(""); result.replaceChildren(); preview.replaceChildren();
    const f = file.files[0]; if (!f) { oops("Choose a PDF first."); file.focus(); return; }
    if (!Promise.withResolvers) { oops("Reading a PDF needs a newer browser. Update your browser (or use the latest Chrome, Edge, Firefox or Safari) and try again."); return; }
    st.stop = false; working(true); say("Opening the PDF...");
    try {
      const pdf = await pdfjs(); await closeDoc();
      st.task = pdf.getDocument({ data: new Uint8Array(await f.arrayBuffer()), isEvalSupported: false });
      const doc = await st.task.promise; st.doc = doc;
      const n = doc.numPages;
      if (n > MAX_PAGES) throw new Error(`This PDF has ${n} pages. A lecture can be made from up to ${MAX_PAGES} slides at a time, so split it into parts.`);
      const full = roomFor({ items: items.length, pictures, slides: n, usePictures: usePics.checked }); if (full) throw new Error(full);
      const pages = [], thumbs = [];
      for (let i = 1; i <= n; i++) {
        if (st.stop) { await closeDoc(); say("Stopped. Nothing was saved."); return; }
        say(`Reading slide ${i} of ${n}...`);
        const page = await doc.getPage(i), vp = page.getViewport({ scale: 1 }), tc = await page.getTextContent();
        pages.push({ items: tc.items, height: vp.height, transform: Array.from(vp.transform) });
        // a slide whose drawing fails still shows its text (and starts ticked); its picture is tried again when saving
        let thumb; try { const cv = await draw(page, THUMB); thumb = { cv, ink: inkShare(cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data) }; } catch { thumb = { cv: h("canvas", { width: THUMB, height: Math.round(THUMB * vp.height / vp.width) || 1 }), ink: 1 }; }
        thumbs.push(thumb);
        page.cleanup();
      }
      st.slides = readDeck(pages).map((s, i) => ({ ...s, keep: keepByDefault(s, thumbs[i].ink), thumb: thumbs[i].cv }));
      showPreview(); say(`Read ${plural(n, "slide")}. Check them below.`);
    } catch (e) { if (st.stop) say("Stopped. Nothing was saved."); else { say(""); oops(why(e)); } await closeDoc(); }
    finally { working(false); }
  };

  // the list of slides, each with a tick box; the teacher leaves out the ones not wanted (a title slide, references...)
  function showPreview() {
    const count = h("p.src", { "aria-live": "polite", style: "margin:0 0 8px" });
    const recount = () => { const k = st.slides.filter((s) => s.keep).length; count.textContent = `${k} of ${plural(st.slides.length, "slide")} will become notes.`; makeBtn.disabled = !k; };
    const boxes = [];
    const rows = st.slides.map((s) => {
      const box = h("input", { type: "checkbox", checked: s.keep, "aria-label": `Use slide ${s.n}: ${s.title}`, onchange: () => { s.keep = box.checked; recount(); } }); boxes.push(box);
      // the row wraps, so on a phone the text goes under the picture
      s.thumb.setAttribute("aria-hidden", "true"); s.thumb.style.cssText = "width:160px;max-width:40vw;height:auto;border:1px solid var(--line);border-radius:8px;flex:none";
      return h(".card.itemrow", h(".row", { style: "flex-wrap:wrap;align-items:flex-start;gap:10px" }, box, s.thumb,
        h("div", { style: "flex:1 1 200px;min-width:0;word-break:break-word" }, h(".src", { style: "margin:0" }, `Slide ${s.n}`), h("b", s.title), s.bullets.length ? h("ul", { style: "margin:4px 0 0;padding-left:18px" }, s.bullets.map((b) => h("li", b))) : h(".src", { style: "margin:2px 0 0" }, s.chars ? "No points." : "No text on this slide."))));
    });
    const all = (on) => () => { st.slides.forEach((s, i) => { s.keep = on; boxes[i].checked = on; }); recount(); };
    const makeBtn = h("button.btn", { type: "button", onclick: () => busy(makeBtn, create) }, ic("check", 16), "Create draft lecture");
    const head = h("h2", { tabindex: "-1", style: "margin:0 0 4px;font-size:1.2rem" }, "Check the slides");
    preview.replaceChildren(h(".card", { style: "margin-top:12px" }, head,
      h(".src", { style: "margin:0 0 8px" }, "Untick the slides you do not want, such as a title slide or a list of references. You can change every title and point after the lecture is made."),
      count, h(".row", { style: "gap:6px;margin-bottom:8px" }, h("button.btn.alt.sm", { type: "button", onclick: all(true) }, "Tick all"), h("button.btn.alt.sm", { type: "button", onclick: all(false) }, "Untick all")),
      h(".stack", rows), h(".row", { style: "margin-top:12px" }, makeBtn), result));
    recount(); head.focus();
  }

  // make the lecture, then one note per ticked slide. On a problem it stops, says which slide, and keeps what was saved (they are drafts)
  async function create() {
    oops(""); result.replaceChildren();
    const kept = st.slides.filter((s) => s.keep), pics = usePics.checked;
    if (!st.doc || !kept.length) { oops(st.doc ? "Tick at least one slide." : "Read the slides again first."); return; }
    if (!title.value.trim()) { oops("Give the lecture a title."); title.focus(); return; }
    const full = roomFor({ items: items.length, pictures, slides: kept.length, usePictures: pics }); if (full) { oops(full); return; }
    const lec = tidy("lecture", lectureBody(title.value, label.value)), lp = problem("lecture", lec); if (lp) { oops(lp); return; }
    st.stop = false; working(true, "Stop"); say("Creating the lecture...");
    let id = null, done = 0, failed = null;
    try {
      const r = await A.saveItem(cls.class_id, "lecture", null, lec, null); if (r.error) throw r.error; id = r.data;
      for (const s of kept) {
        if (st.stop) break;
        say(`Saving slide ${done + 1} of ${kept.length}...`);
        let path = null;
        try {
          if (pics) {
            const page = await st.doc.getPage(s.n), cv = await draw(page, PICTURE), blob = await shrink(cv); cv.width = cv.height = 0; page.cleanup();
            const up = await A.uploadPicture(cls.class_id, blob); if (up.error) throw up.error; path = up.path;
          }
          const body = tidy("note", noteBody(s, path)), p = problem("note", body); if (p) throw new Error(p);
          const r2 = await A.saveItem(cls.class_id, "note", id, body, null); if (r2.error) throw r2.error;
          done++;
        } catch (e) { if (path) await A.removePictures([path]); failed = { n: s.n, msg: why(e) }; break; }
      }
    } catch (e) { failed = { n: 0, msg: why(e) }; }
    finally { working(false); }
    if (id) await c.X.refreshExtras();
    if (!id) { say(""); oops("The lecture could not be made: " + failed.msg); return; }
    if (!failed && !st.stop) { toast(`Draft lecture made with ${plural(done, "note")}. Check it, add questions, then publish.`); await closeDoc(); pageOf(cls, "lecture/" + id); return; }
    say("");
    const open = h("button.btn.sm", { type: "button", onclick: () => pageOf(cls, "lecture/" + id) }, ic("edit", 16), "Open the draft lecture");
    result.replaceChildren(warn(h("b", failed ? `Stopped at slide ${failed.n}.` : "Stopped."), h("p", { style: "margin:4px 0 0" }, (failed ? failed.msg + " " : "") +
      `The lecture and ${plural(done, "note")} before that were saved as drafts. Open the lecture to check them; add the rest by hand or delete the lecture and try again.`), h("div", { style: "margin-top:8px" }, open)));
    open.focus();
  }

  const root = h("div",
    crumb("Class content", `class/${cls.class_id}/content`),
    h(".hero", h("h1", "Make a lecture from slides"), h("p", `${cls.name}. Choose a PDF of your slides. Each slide becomes a note with the slide's picture, its title and its text as points. It is saved as a draft: students see nothing until you publish.`)),
    h(".card", field("Slides (PDF, up to 60 MB and 120 slides)", file, "In PowerPoint, Keynote or Google Slides: File > Save as (or Download) > PDF."),
      field("Lecture title", title, "Taken from the file name. Change it if you like."),
      field("Label (optional)", label, `For example "Week 3". Leave empty to show the class name.`),
      h("label.check", usePics, "Use the slide pictures"), h(".src", { style: "margin:-4px 0 8px" }, "Each note shows its slide as a picture. Untick to make notes with text only."),
      h(".row", { style: "margin-top:8px" }, readBtn, cancelBtn), status, err),
    preview,
    h(".card.src", { style: "margin-top:12px" }, h("b", "Next steps. "), "After the lecture is made: check each note's text (slides do not always read perfectly), add questions with Paste many on the lecture page, then press Publish."),
    h(".card.src", { style: "margin-top:12px" }, "Only upload slides you have the right to use. The PDF is read on this device; only the notes and pictures you create are saved."));
  v.append(root);
}
