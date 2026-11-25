// An instructor's fixes to a course lecture, for their own class only. No DOM and no imports, so Node tests it (tools/test_fixes.mjs).
//   diffBody(course, edited)  the list of changes an instructor made: [{ path, before, after }]
//   applyFixes(course, fixes) the lecture as that class sees it (a new object; the course body is never changed)
// A path names where the change is: object keys, list positions, and "#<id>" for an item of a list whose items all have an id (a topic,
// a question, a flashcard), so a fix still finds its question after the platform admin adds or moves others. "before" and "after" are left out
// when the value was (or became) missing. A fix is applied only while the course still says exactly what it said when the fix was made: once the
// platform admin changes that text, the admin's version wins and the fix is skipped.

const UNSAFE = new Set(["__proto__", "prototype", "constructor"]);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (isObj(a)) { if (!isObj(b)) return false; const ka = Object.keys(a), kb = Object.keys(b); return ka.length === kb.length && ka.every((k) => hasOwn(b, k) && same(a[k], b[k])); }
  return false;
}
// every item is an object with its own id, and no id repeats
const idList = (a) => Array.isArray(a) && a.length > 0 && a.every((x) => isObj(x) && (typeof x.id === "string" || typeof x.id === "number")) && new Set(a.map((x) => String(x.id))).size === a.length;
const ref = (id) => "#" + id;
const change = (path, a, b) => { const c = { path }; if (a !== undefined) c.before = a; if (b !== undefined) c.after = b; return c; };

export function diffBody(a, b, path = []) {
  if (same(a, b)) return [];
  if (Array.isArray(a) && Array.isArray(b)) {
    // items with ids: compare each item with the item of the same id. Items added or removed are not fixes (instructors cannot add or delete them here)
    if (idList(a) && idList(b)) {
      const byId = new Map(a.map((x) => [String(x.id), x]));
      return b.flatMap((x) => (byId.has(String(x.id)) ? diffBody(byId.get(String(x.id)), x, [...path, ref(x.id)]) : []));
    }
    if (a.length === b.length) return a.flatMap((x, i) => diffBody(x, b[i], [...path, i]));
    return [change(path, a, b)]; // a list that grew or shrank (answer options, points) is replaced as a whole
  }
  if (isObj(a) && isObj(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !UNSAFE.has(k));
    return keys.flatMap((k) => (hasOwn(a, k) && hasOwn(b, k) ? diffBody(a[k], b[k], [...path, k]) : [change([...path, k], hasOwn(a, k) ? a[k] : undefined, hasOwn(b, k) ? b[k] : undefined)]));
  }
  return [change(path, a, b)];
}

// the list (or object) a path segment points into, and the key or position inside it; null when it is not there any more
function step(cur, seg) {
  if (typeof seg === "string" && UNSAFE.has(seg)) return null;
  if (Array.isArray(cur)) {
    if (typeof seg === "string" && seg.startsWith("#")) { const i = cur.findIndex((x) => isObj(x) && String(x.id) === seg.slice(1)); return i < 0 ? null : i; }
    return Number.isInteger(seg) && seg >= 0 && seg < cur.length ? seg : null;
  }
  return isObj(cur) && typeof seg === "string" ? seg : null;
}
const ABSENT = Symbol("absent");

// answers { body, applied, already, skipped }: applied = fixes put in, already = the course already says what the fix says, skipped = the course changed
export function applyFixes(course, fixes) {
  const body = structuredCloneSafe(course), out = { body, applied: 0, already: 0, skipped: 0 };
  for (const f of Array.isArray(fixes) ? fixes : []) {
    if (!f || !Array.isArray(f.path) || !f.path.length) { out.skipped++; continue; }
    let cur = body, ok = true;
    for (const seg of f.path.slice(0, -1)) { const k = step(cur, seg); if (k === null || cur[k] === null || typeof cur[k] !== "object") { ok = false; break; } cur = cur[k]; }
    const last = f.path[f.path.length - 1];
    const k = ok ? (Array.isArray(cur) ? step(cur, last) : typeof last === "string" && !UNSAFE.has(last) && isObj(cur) ? last : null) : null;
    if (k === null) { out.skipped++; continue; }
    const now = hasOwn(cur, k) ? cur[k] : ABSENT, was = hasOwn(f, "before") ? f.before : ABSENT, will = hasOwn(f, "after") ? f.after : ABSENT;
    const eq = (x, y) => (x === ABSENT || y === ABSENT ? x === y : same(x, y));
    if (eq(now, was)) {
      if (will === ABSENT) { if (Array.isArray(cur)) { out.skipped++; continue; } delete cur[k]; } else cur[k] = structuredCloneSafe(will);
      out.applied++;
    } else if (eq(now, will)) out.already++;
    else out.skipped++;
  }
  return out;
}
const structuredCloneSafe = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// the fixes that still apply to the course as it is now (the rest are dropped when an instructor saves again)
export function liveFixes(course, fixes) {
  return (Array.isArray(fixes) ? fixes : []).filter((f) => { const r = applyFixes(course, [f]); return r.applied === 1; });
}

// a fix in plain words for the platform admin: where it is and what it says now
export function describeFix(body, f) {
  const p = f.path || [], find = (list, seg) => (Array.isArray(list) && typeof seg === "string" && seg.startsWith("#") ? list.find((x) => String(x?.id) === seg.slice(1)) : Array.isArray(list) && Number.isInteger(seg) ? list[seg] : null);
  const show = (v) => (v === undefined ? "(nothing)" : typeof v === "string" ? v : Array.isArray(v) && v.every((x) => typeof x === "string") ? v.join(" | ") : JSON.stringify(v));
  let where = p.join(" > ");
  if (p[0] === "quiz") { const q = find(body?.quiz, p[1]); where = `Question "${clip(q?.q || p[1], 70)}"` + (p[2] ? `: ${FIELD[p[2]] || p[2]}` : ""); }
  else if (p[0] === "cards") { const c = find(body?.cards, p[1]); where = `Flashcard "${clip(c?.front || p[1], 60)}"` + (p[2] ? `: ${FIELD[p[2]] || p[2]}` : ""); }
  else if (p[0] === "sections") { const s = find(body?.sections, p[1]); where = `Topic "${clip(s?.title || p[1], 60)}"` + (p.length > 2 ? `: ${p.slice(2).map((x) => FIELD[x] || (Number.isInteger(x) ? "#" + (x + 1) : x)).join(" ")}` : ""); }
  else if (p[0] === "intro") where = "Introduction";
  return { where, before: show(f.before), after: show(f.after) };
}
const FIELD = { q: "question", options: "answer options", answer: "correct answer", why: "explanation", front: "front", back: "back", short: "short version", title: "title", bullets: "point", steps: "picture step", boxes: "box", text: "text", term: "term", topic: "topic" };
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length <= n ? t : t.slice(0, n - 1) + "…"; };
