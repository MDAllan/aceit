// The ?demo preview of students' own classes: the same calls as supabase/patch10.sql, answered from memory with the same rules,
// starting with one sample class. Nothing is saved; reloading the page starts again.
import { problem } from "./itemrules.js";
import { OWN_LIMITS, OWN_COLOURS } from "./own-core.js";

const uuid = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-" + String(Date.now() + Math.random()).replace(/\D/g, "").slice(-12).padStart(12, "0"));
const now = () => new Date().toISOString();
let classes = [], items = [];
(function seed() {
  const K = "d0000000-0000-4000-8000-000000000001", L = "d0000000-0000-4000-8000-000000000002";
  classes = [{ id: K, name: "CHEM 101", title: "Intro Chemistry (sample)", icon: "⚗️", colour: "#0e7490", exam_name: "Midterm", exam_date: null, created_at: "2026-11-01T00:00:00Z" }];
  let n = 2;
  const row = (kind, body) => ({ id: `d0000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, class_id: K, kind, lecture_id: L, position: n, body, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z" });
  items = [
    { id: L, class_id: K, kind: "lecture", lecture_id: null, position: 1, body: { title: "Atoms and elements", icon: "\u{1F9EA}" }, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z" },
    row("note", { title: "Inside an atom", bullets: ["A proton is a positive particle in the nucleus", "Electrons move around the nucleus in shells", "The number of protons decides which element an atom is"] }),
    row("card", { front: "Proton", back: "A positive particle in the nucleus" }),
    row("card", { front: "Neutron", back: "A particle with no charge in the nucleus" }),
    row("card", { front: "Electron", back: "A negative particle that moves around the nucleus" }),
    row("card", { front: "Element", back: "A substance made of only one kind of atom" }),
    row("card", { front: "Isotope", back: "Atoms of one element with different numbers of neutrons" }),
  ];
})();
export const state = () => ({ classes: classes.map((c) => ({ ...c })), items: items.map((i) => ({ ...i, body: structuredClone(i.body) })) });

const fail = (m) => { throw new Error(m); };
const own = (kid) => classes.find((c) => c.id === kid) || fail("That class is not one of yours.");
const textOk = (s, lo, hi) => typeof s === "string" && s.trim() === s && Array.from(s).length >= lo && Array.from(s).length <= hi;
function classFields(a) {
  const nm = String(a.nm || "").trim(), ttl = String(a.ttl || "").trim(), col = String(a.col || "").trim().toLowerCase() || null, icn = String(a.icn || "").trim() || "\u{1F4D8}", ename = String(a.ename || "").trim();
  if (!textOk(nm, 2, 40)) fail("Give the class a short name (2 to 40 characters), for example CHEM 101.");
  if (!textOk(ttl, 0, 80)) fail("The subject can be up to 80 characters.");
  if (col && !OWN_COLOURS.includes(col)) fail("Choose one of the colours shown.");
  if (!textOk(icn, 1, 8)) fail("Pick an icon.");
  if (!textOk(ename, 0, 60)) fail("The exam name can be up to 60 characters.");
  return { name: nm, title: ttl, colour: col, icon: icn, exam_name: ename, exam_date: a.edate || null };
}
function itemOk(kid, k, lec, b) {
  if (!["lecture", "note", "card", "question"].includes(k)) fail("Unknown kind of item.");
  if (b && b.img) fail("Pictures cannot be added to your own classes yet.");
  const p = problem(k, b); if (p) fail(p);
  if (k === "lecture") { if (lec) fail("A lecture cannot be inside another lecture."); }
  else if (!lec) fail("Choose a lecture.");
  else if (!items.some((x) => x.id === lec && x.class_id === kid && x.kind === "lecture")) fail("That lecture is not in this class.");
}
function room(kid, k, lec, n) {
  if (k === "lecture" && items.filter((x) => x.class_id === kid && x.kind === "lecture").length + n > OWN_LIMITS.lecturesPerClass) fail(`This class already has ${OWN_LIMITS.lecturesPerClass} lectures, the most it can hold.`);
  if (k !== "lecture" && items.filter((x) => x.lecture_id === lec).length + n > OWN_LIMITS.itemsPerLecture) fail(`That lecture would have more than ${OWN_LIMITS.itemsPerLecture} items, the most it can hold.`);
  if (items.filter((x) => x.class_id === kid).length + n > OWN_LIMITS.itemsPerClass) fail(`This class would have more than ${OWN_LIMITS.itemsPerClass} items, the most it can hold.`);
}
const nextPos = (kid, k, lec) => Math.max(0, ...items.filter((x) => x.class_id === kid && x.kind === k && (x.lecture_id || null) === (lec || null)).map((x) => x.position)) + 1;

export function rpc(name, a) {
  if (name === "create_own_class") {
    const f = classFields(a);
    if (classes.length >= OWN_LIMITS.classes) fail(`You already have ${classes.length} classes of your own, the most you can make. Delete one you no longer use.`);
    const id = uuid(); classes.push({ id, ...f, created_at: now() }); return id;
  }
  if (name === "update_own_class") { const c = own(a.kid); Object.assign(c, classFields(a)); return null; }
  if (name === "delete_own_class") { own(a.kid); classes = classes.filter((c) => c.id !== a.kid); items = items.filter((i) => i.class_id !== a.kid); return null; }
  if (name === "save_own_item") {
    own(a.kid); itemOk(a.kid, a.k, a.lec, a.b);
    if (a.item_id) {
      const cur = items.find((i) => i.id === a.item_id && i.class_id === a.kid) || fail("That item is not in this class.");
      if (cur.kind !== a.k) fail("The kind of an item cannot change.");
      if ((a.lec || null) !== (cur.lecture_id || null)) room(a.kid, a.k, a.lec, 1);
      Object.assign(cur, { body: structuredClone(a.b), lecture_id: a.lec || null, updated_at: now() }); return cur.id;
    }
    room(a.kid, a.k, a.lec, 1);
    const id = uuid(); items.push({ id, class_id: a.kid, kind: a.k, lecture_id: a.lec || null, position: nextPos(a.kid, a.k, a.lec), body: structuredClone(a.b), created_at: now(), updated_at: now() }); return id;
  }
  if (name === "save_own_items") {
    own(a.kid);
    if (!["note", "card", "question"].includes(a.k)) fail("Only notes, flashcards and questions can be added as a list.");
    const list = Array.isArray(a.list) ? a.list : [];
    if (!list.length) fail("Nothing to add.");
    if (list.length > OWN_LIMITS.perPaste) fail(`Add at most ${OWN_LIMITS.perPaste} at a time.`);
    list.forEach((b, i) => { try { itemOk(a.kid, a.k, a.lec, b); } catch (e) { fail(`Item ${i + 1}: ${e.message}`); } });
    room(a.kid, a.k, a.lec, list.length);
    let p = nextPos(a.kid, a.k, a.lec) - 1;
    for (const b of list) items.push({ id: uuid(), class_id: a.kid, kind: a.k, lecture_id: a.lec, position: ++p, body: structuredClone(b), created_at: now(), updated_at: now() });
    return list.length;
  }
  if (name === "delete_own_item") {
    if (!items.some((i) => i.id === a.item_id)) fail("That item is not one of yours.");
    items = items.filter((i) => i.id !== a.item_id && i.lecture_id !== a.item_id); return null;
  }
  if (name === "reorder_own_items") {
    own(a.kid);
    if ((a.ids || []).some((id) => !items.some((i) => i.id === id && i.class_id === a.kid))) fail("Some of those items are not in this class.");
    (a.ids || []).forEach((id, i) => { items.find((x) => x.id === id).position = i + 1; }); return null;
  }
  fail("unknown call " + name);
}
