// ACEIT service worker: lets the app open offline and load faster.
// App code is "network first" (always fresh when online, cached copy when offline).
// Every fetch asks the server whether the file changed (cache: "no-cache"), so an update shows on the next open, not 10 minutes later.
// Lectures and pictures are "network first" so updates appear immediately when online and saved copies work offline.
const VERSION = "aceit-v31";
const SHELL = ["./", "index.html", "css/style.css", "js/main.js", "js/lecture-source.js", "js/ui.js", "js/stills.js", "js/survey.js", "js/fixes-core.js", "js/classlook.js", "js/store.js", "js/games.js", "js/srs.js", "js/admin.js", "js/staff.js", "js/staffapi.js", "js/demo.js", "js/mfa.js", "js/author.js", "js/wsui.js", "js/itemrules.js", "js/classcontent.js", "js/bulk.js", "js/own-core.js", "js/ownclass.js", "js/vendor/supabase.js", "js/profile.js", "js/support.js", "js/admintools.js", "js/account.js", "js/glossary.js", "js/glossaryrules.js", "js/share.js", "js/notify.js", "js/legal.js", "js/legal-text.js", "js/badges.js", "js/badges-core.js", "css/badges.css", "badges/badges.json", "js/editmode.js", "js/editmode-core.js", "css/edit.css", "css/fonts.css", "fonts/lexend-latin.woff2", "fonts/nunito-latin.woff2", "config.js", "content/subjects.json", "content/manifest.json", "manifest.webmanifest"];

self.addEventListener("install", (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return; // never touch login or database calls
  const lazy = /\/(content|img|exams|icons)\//.test(url.pathname) && !/(subjects|manifest)\.json$/.test(url.pathname);
  if (lazy) {
    e.respondWith(caches.open(VERSION).then(async (c) => {
      const hit = await c.match(req);
      return fetch(req, { cache: "no-cache" }).then((r) => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => hit || Promise.reject(new Error("Resource is unavailable offline")));
    }));
  } else {
    e.respondWith(fetch(req, { cache: "no-cache" }).then((r) => { const copy = r.clone(); if (r.ok) caches.open(VERSION).then((c) => c.put(req, copy)); return r; }).catch(() => caches.match(req).then((m) => m || caches.match("index.html"))));
  }
});
