// The notes' arrows: the ones on the left and right side of the picture walk the pictures of a topic without moving the page, the ones at the top and
// Back/Next at the bottom change the topic (phone and laptop). There is no bar over the page. On a laptop the notes are beside the picture.
import path from "node:path";
import { launch, ensureSite, SHOTS } from "./common.mjs";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const chk = (name, ok, extra = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (extra ? "  " + extra : "")); if (!ok) fails++; };
const site = await ensureSite(), b = await launch(), errs = [];
try {
  for (const [size, width, height] of [["phone", 375, 740], ["laptop", 1366, 650]]) {
    const ctx = await b.createBrowserContext(), p = await ctx.newPage();
    p.on("pageerror", (e) => errs.push(e.message));
    await p.setViewport({ width, height });
    await p.goto(`${site.base}/?demo#/l/oceans/notes`, { waitUntil: "networkidle0" }); await wait(900);
    const state = () => p.evaluate(() => {
      const r = (s) => { const e = document.querySelector(s); if (!e) return null; const x = e.getBoundingClientRect(); return { top: x.top, bottom: x.bottom, left: x.left, right: x.right }; };
      const sel = document.querySelector("select[aria-label='Jump to topic']");
      return { l: r(".figwrap .side.l"), r: r(".figwrap .side.r"), fig: r(".fig"), txt: r(".steptxt"), topic: sel.selectedIndex, topics: sel.options.length, y: scrollY, parts: +(document.querySelector(".stepdots")?.dataset.parts || 1),
        pic: document.querySelector(".fig img")?.getAttribute("src") || "", over: document.documentElement.scrollWidth - innerWidth };
    });
    const tap = async (s, ms = 120) => { await p.evaluate((s) => document.querySelector(s).click(), s); await wait(ms); };
    let s = await state(); const pics = new Set(), off = []; let over = 0, moved = 0, beside = 0, both = 0, loops = 0, many = 0, shot = false;
    for (let t = 0; t < s.topics; t++) {
      s = await state(); const first = s.pic;
      for (let k = 0; k < s.parts; k++) {
        s = await state(); if (s.pic) pics.add(s.pic); over = Math.max(over, s.over);
        if (s.r) off.push(Math.max(s.l.right - s.fig.left, s.fig.right - s.r.left), s.l.left < 0 || s.r.right > width ? 999 : 0);
        if (s.fig && s.txt) { both++; if (s.txt.left >= (s.r || s.fig).right && Math.abs(s.txt.top - s.fig.top) < 30) beside++; }
        if (s.parts > 1) { await p.evaluate(() => window.scrollTo(0, 120)); await wait(40); const y = await p.evaluate(() => scrollY); if (!shot && s.r) { shot = true; await p.screenshot({ path: path.join(SHOTS, `notes_arrows_${size}.png`) }); } await tap(".side.r"); if ((await state()).y !== y) moved++; }
      }
      if (s.parts > 1) { many++; if ((await state()).pic === first) loops++; }
      if (t < s.topics - 1) await tap("button[aria-label='Next topic']", 200);
    }
    const all = await p.evaluate(async () => { const l = await (await fetch("content/oceans.json")).json(); return l.sections.flatMap((x) => (x.steps || []).map((t) => t.img?.src)).filter(Boolean); });
    chk(`${size}: the arrows reach every picture of every topic`, all.every((x) => pics.has(x)) && loops === many, `${all.length} pictures, ${many} topics with side arrows`);
    chk(`${size}: the side arrows stay on the screen and cover at most 3 px of the picture`, off.length > 0 && Math.max(...off) < 3.1, `${Math.max(...off)} px`);
    chk(`${size}: a side arrow does not move the page`, moved === 0, `${moved} times`);
    if (size === "laptop") chk("laptop: the notes are beside the picture", beside === both, `${beside} of ${both}`);
    chk(`${size}: no bar over the page`, await p.evaluate(() => !document.querySelector(".notebar")));
    await p.keyboard.press("ArrowLeft"); await wait(300); s = await state(); chk(`${size}: the keyboard arrows change the topic`, s.topic === s.topics - 2);
    const bottom = (t) => p.evaluate((t) => [...document.querySelectorAll("#view .btn")].find((x) => x.textContent.trim() === t).click(), t);
    await bottom("Back"); await wait(700); const back = (await state()).topic; await bottom("Next"); await wait(700); s = await state();
    chk(`${size}: Back and Next at the bottom change the topic and open it at the top`, back === s.topics - 3 && s.topic === s.topics - 2 && s.y < 5, `scroll ${s.y}`);
    chk(`${size}: nothing scrolls sideways`, over <= 0, `overflow ${over}`);
    await ctx.close();
  }
  chk("no page errors", errs.length === 0, errs.slice(0, 3).join(" | "));
} finally { await b.close(); await site.close(); }
process.exit(fails ? 1 : 0);
