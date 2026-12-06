// The notes' Back/Next bar: it stays in one place above the menu, walks every picture and then the next topic, and each tap opens the picture
// right under the tabs (phone and laptop). On a laptop the notes are beside the picture.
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
      const r = (s) => { const e = document.querySelector(s); if (!e) return null; const x = e.getBoundingClientRect(); return { top: Math.round(x.top), bottom: Math.round(x.bottom), left: Math.round(x.left), right: Math.round(x.right) }; };
      const sel = document.querySelector("select[aria-label='Jump to topic']");
      return { next: r(".notebar .btn:last-child"), bar: r(".notebar"), nav: r(".nav"), tabs: r(".tabs"), page: r(".page"), split: r(".split"), fig: r(".fig"), txt: r(".steptxt"), topic: sel.selectedIndex, topics: sel.options.length,
        label: document.querySelector(".notebar .btn:last-child").textContent, where: document.querySelector(".where").innerText, pic: document.querySelector(".fig img")?.getAttribute("src") || "", over: document.documentElement.scrollWidth - innerWidth };
    });
    const tap = async (n) => { await p.evaluate((n) => document.querySelector(`.notebar .btn:${n}-child`).click(), n); await wait(330); };
    let s = await state();
    chk(`${size}: the bar shows as soon as the notes open`, s.bar.bottom <= s.nav.top && s.bar.top > s.tabs.bottom, s.where.replace(/\n/g, ", "));
    const pics = new Set([s.pic]), tops = new Set(), spots = []; let taps = 0, over = s.over, textSeen = 0, textParts = 0;
    while (s.label !== "Cards" && taps < 200) {
      await p.evaluate(() => window.scrollBy(0, 260)); await wait(60); // reading further down
      await tap("last"); taps++; s = await state(); pics.add(s.pic); tops.add(s.next.top); over = Math.max(over, s.over);
      spots.push((s.topic === 0 ? s.split.top : s.page.top) - s.tabs.bottom);
      if (s.txt && s.fig) { textParts++; if (s.txt.top < s.bar.top - 40) textSeen++; }
      if (taps === 5) await p.screenshot({ path: path.join(SHOTS, `notes_bar_${size}.png`) });
    }
    const all = await p.evaluate(async () => { const l = await (await fetch("content/oceans.json")).json(); return l.sections.flatMap((x) => (x.steps || []).map((t) => t.img?.src)).filter(Boolean); });
    chk(`${size}: Next alone goes through every picture of every topic`, s.topic === s.topics - 1 && all.every((x) => pics.has(x)), `${taps} taps, ${all.length} pictures`);
    chk(`${size}: the Next button never moves`, tops.size === 1, [...tops].join(", "));
    chk(`${size}: every tap opens right under the tabs`, spots.every((x) => Math.abs(x) <= 2), `off by ${Math.min(...spots)} to ${Math.max(...spots)} px`);
    chk(`${size}: the notes start on the same screen as the picture`, textSeen === textParts, `${textSeen} of ${textParts}`);
    if (size === "laptop") { await tap("first"); s = await state(); chk("laptop: the notes are beside the picture", s.txt.left >= s.fig.right && Math.abs(s.txt.top - s.fig.top) < 30); }
    else await tap("first");
    s = await state(); const before = s.topic; await p.keyboard.press("ArrowLeft"); await wait(300); s = await state();
    chk(`${size}: Back and the arrow keys work`, s.topic <= before && s.label === "Next");
    chk(`${size}: nothing scrolls sideways`, over <= 0, `overflow ${over}`);
    await ctx.close();
  }
  chk("no page errors", errs.length === 0, errs.slice(0, 3).join(" | "));
} finally { await b.close(); await site.close(); }
process.exit(fails ? 1 : 0);
