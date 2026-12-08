export function balancedQuestionSample(questions, count, shuffle, required = () => false) {
  const groups = new Map();
  for (const question of questions) {
    const key = question.lec || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(question);
  }

  const keys = shuffle([...groups.keys()]);
  const queues = new Map(keys.map((key) => [key, shuffle(groups.get(key).slice())]));
  const selected = [];
  while (selected.length < count) {
    let added = false;
    for (const key of keys) {
      const question = queues.get(key).pop();
      if (!question) continue;
      selected.push(question);
      added = true;
      if (selected.length === count) break;
    }
    if (!added) break;
  }
  const requiredQuestion = questions.find(required);
  if (requiredQuestion && selected.length && !selected.includes(requiredQuestion)) {
    const sameLecture = selected.findIndex((question) => question.lec === requiredQuestion.lec);
    if (sameLecture >= 0) selected[sameLecture] = requiredQuestion;
  }
  return shuffle(selected);
}

/* ---------- practice that goes round the learning objectives, most important first ----------
   Every quiz question belongs to one learning objective of its unit: the one named in content/question-goals.json (in the
   manifest, so it also works for lectures read from the database), or q.goal. A question without either (an instructor's own,
   for example) is placed under a notes topic (the topic its slide numbers belong to, otherwise the topic whose words it
   shares most) and every topic under an objective (by shared words, the topic's title counting twice, keeping the
   objectives in the order the topics teach them). An objective counts as more important when more of
   the unit teaches it (topics and questions) and, most of all, when the instructor's own questions test it: review and clicker
   questions, exam examples, challenge items and questions picked for the class's practice tests.
   Every set, of any size up to "All", is a circle (see circle): first one question for each objective, the most important
   objective of every unit first, then second questions, and so on, with the units kept even. A set smaller than the number of
   objectives takes as many as fit, and the next set goes on with the rest. A student who stops halfway has had the most important ones.
   What a student got right stays away while there are others left to ask; when too few are left to fill a set, passed ones fill
   it up ("All" has them at the end). Once everything has been passed the circle starts again. Missed questions may come back,
   the most important first, but fill at most MISSED_SHARE of a set while there are still new ones (more only when an objective
   has nothing else left). All of this is worked out from the saved answers (progress.quiz), so nothing extra is stored. */

const STOP = new Set(("about above after again against also among another because been before being below between both cannot could does doing down during each either else from further have having here into itself just like made make many more most much must only other over same should since some such than that their them then there these they this those through under until very were what when where which while whom whose will with within would your following true false describe explain identify understand compare define list name").split(" "));
export function words(text) {
  const out = new Set();
  for (let w of String(text || "").toLowerCase().replace(/\*\*/g, "").split(/[^a-z0-9]+/)) {
    if (w.length < 4 || STOP.has(w) || /^\d+$/.test(w)) continue;
    w = w.replace(/ies$/, "y").replace(/([^s])s$/, "$1");
    if (w.length > 6) w = w.replace(/(ing|ed)$/, "");
    out.add(w);
  }
  return out;
}

// slide numbers named in "3-5, 8 (69 is a review question)" style text
export function slideNumbers(text) {
  const out = new Set();
  for (const m of String(text || "").matchAll(/(\d+)\s*(?:-|–|to)\s*(\d+)|(\d+)/g)) {
    if (m[3]) out.add(+m[3]);
    else { const a = +m[1], b = +m[2]; if (b >= a && b - a < 120) for (let k = a; k <= b; k++) out.add(k); }
  }
  return out;
}

const EXAM_SOURCE = /\b(exam|challenge|midterm|clicker|review questions?|practice tests?|quiz \d+)\b/i;
const PRACTICE_TOPIC = /^(prof-q|slide-quiz|clicker)$/i;

// the topics of a lecture, each tied to its best learning objective
export function lectureTopics(lec) {
  const topics = (lec.sections || []).filter((s) => s && s.id).map((s) => {
    const slides = String(s.slides || ""), review = new Set();
    for (const m of slides.matchAll(/\(([^)]*)\)/g)) if (/review|clicker/i.test(m[1])) for (const n of slideNumbers(m[1])) review.add(n);
    const text = [s.title, ...(s.bullets || []), ...(s.steps || []).flatMap((t) => [t.title, ...(t.bullets || [])])].join(" ");
    return { id: s.id, words: words(text), title: words(s.title), slides: slideNumbers(slides), review, practice: PRACTICE_TOPIC.test(s.id) || /clicker/i.test(slides), goal: s.goal, obj: null };
  });
  const objectives = (lec.learningObjectives || []).filter((o) => o && o.id && o.text).map((o) => ({ id: o.id, words: words(o.text) }));
  const df = new Map();
  for (const doc of [...topics, ...objectives]) for (const w of doc.words) df.set(w, (df.get(w) || 0) + 1);
  const n = topics.length + objectives.length;
  const idf = (w) => Math.log(1 + n / (df.get(w) || n));
  const similarity = (a, b) => { let s = 0; for (const w of a) if (b.has(w)) s += idf(w); return s; };
  if (!objectives.length) { for (const t of topics) t.obj = "topic:" + t.id; return { topics, similarity }; }
  // Objectives are almost always listed in the order the topics teach them, so topics are lined up with objectives in order:
  // the best path through the objectives by shared words, where going back to an earlier objective costs BACK
  // (a topic sharing no words with any objective simply stays with its neighbours' objective).
  const BACK = 1.5;
  const fit = topics.map((t) => { const v = objectives.map((o) => similarity(t.title, o.words) + similarity(t.words, o.words)); const m = Math.max(0, ...v); return v.map((x) => (m > 0 ? x / m : 0)); });
  let score = fit[0] || [];
  const from = [];
  for (let i = 1; i < topics.length; i++) {
    const prev = score, row = [], links = [];
    for (let j = 0; j < objectives.length; j++) {
      let best = -Infinity, link = 0;
      for (let k = 0; k < objectives.length; k++) { const v = prev[k] - (j < k ? BACK : 0); if (v > best) { best = v; link = k; } }
      row.push(best + fit[i][j]); links.push(link);
    }
    score = row; from.push(links);
  }
  const path = [];
  let j = score.indexOf(Math.max(...score));
  for (let i = topics.length - 1; i >= 0; i--) { path[i] = j; if (i > 0) j = from[i - 1][j]; }
  // a unit whose objectives are not in topic order uses plain best matches: when the in-order path loses over 15% of the word
  // match, or squeezes the topics into fewer than three quarters of the objectives the best matches would use
  const kept = path.reduce((t, k, i) => t + fit[i][k], 0), free = fit.reduce((t, r) => t + Math.max(...r), 0);
  const freeUsed = new Set(fit.filter((r) => Math.max(...r) > 0).map((r) => r.indexOf(Math.max(...r)))).size;
  const inOrder = kept >= 0.85 * free && new Set(path).size >= Math.floor(0.75 * freeUsed);
  const named = new Set(objectives.map((o) => o.id));
  topics.forEach((t, i) => {
    const r = fit[i], best = r.indexOf(Math.max(...r));
    t.obj = named.has(t.goal) ? t.goal : objectives[inOrder ? path[i] : r[best] > 0 ? best : path[i]].id; // a topic may name its objective ("goal")
  });
  return { topics, similarity, inOrder: free ? kept / free : 1 };
}

// the topic a question belongs to: by its slide numbers first, then by shared words
export function topicOf(q, { topics, similarity }) {
  if (!topics.length) return null;
  const src = String(q.source || "").split("(")[0].replace(/\bpart\s+\d+\b/gi, ""); // "Part 2, slide 9": the 2 names the deck, not a slide
  const nums = /slide/i.test(src) ? slideNumbers(src) : new Set();
  let candidates = topics;
  if (nums.size) {
    const overlap = (t) => { let k = 0; for (const x of nums) if (t.slides.has(x)) k++; return k; };
    const most = Math.max(...topics.map(overlap));
    if (most > 0) candidates = topics.filter((t) => overlap(t) === most);
  }
  if (candidates.length === 1) return candidates[0];
  const qWords = words([q.q, q.options?.[q.answer], q.why].join(" "));
  let best = null, bestScore = 0;
  for (const t of candidates) { const s = similarity(qWords, t.words); if (s > bestScore) { best = t; bestScore = s; } }
  return best || (candidates !== topics ? candidates[0] : null);
}

// 3 for the instructor's own or exam-style questions, 1 for the rest
export function questionWeight(q, topic, examIds = new Set()) {
  if (examIds.has(q.id) || EXAM_SOURCE.test(String(q.source || "")) || topic?.practice) return 3;
  if (topic?.review.size) { const src = String(q.source || "").split("(")[0].replace(/\bpart\s+\d+\b/gi, ""); for (const n of /slide/i.test(src) ? slideNumbers(src) : []) if (topic.review.has(n)) return 3; }
  return 1;
}

// a fixed, well mixed order for questions that are otherwise equal (the same on every visit and every device)
const mix = (id) => { let x = 2166136261; for (const c of String(id)) x = Math.imul(x ^ c.codePointAt(0), 16777619); x = Math.imul(x ^ (x >>> 15), 2246822507); return (x ^ (x >>> 13)) >>> 0; };

// one unit's questions from most to least important, going round its objectives
// [{ q, weight, obj, turn, place }]  turn: the how-manieth question of its objective, place: the objective's rank in the unit (0 = most important)
export function rankedQuestions(lec, examIds = new Set()) {
  const quiz = (lec.quiz || []).filter((q) => q && q.id && Array.isArray(q.options));
  if (!quiz.length) return [];
  const plan = lectureTopics(lec), objectives = new Map(), named = new Set((lec.learningObjectives || []).map((o) => o.id));
  for (const raw of quiz) {
    const q = { ...raw, lec: lec.id }, topic = topicOf(q, plan), goal = q.goal || lec.questionGoals?.[q.id], key = named.has(goal) ? goal : topic ? topic.obj : "all";
    if (!objectives.has(key)) objectives.set(key, { key, items: [], topics: new Set(), important: 0 });
    const o = objectives.get(key), weight = questionWeight(q, topic, examIds);
    o.items.push({ q, weight, topic: topic?.id || "", mix: mix(q.id) });
    if (topic) o.topics.add(topic.id);
    if (weight > 1) o.important++;
  }
  const list = [...objectives.values()];
  for (const o of list) {
    o.score = o.items.length + 2 * o.topics.size + 6 * o.important;
    o.items.sort((a, b) => b.weight - a.weight || a.mix - b.mix);
    const seen = new Map(); // the how-manieth question of its topic: every topic gets a turn before any topic gets a second one
    for (const it of o.items) { const k = it.weight + ":" + it.topic; it.turn = seen.get(k) || 0; seen.set(k, it.turn + 1); }
    o.items.sort((a, b) => b.weight - a.weight || a.turn - b.turn || a.mix - b.mix);
  }
  list.sort((a, b) => b.score - a.score);
  const out = [];
  for (let k = 0; out.length < quiz.length; k++) list.forEach((o, place) => { const it = o.items[k]; if (it) out.push({ q: it.q, weight: it.weight, obj: lec.id + "|" + o.key, turn: k, place }); });
  return out;
}

// Puts questions in circle order. First lap: one question of every objective that is not in `before` yet. After that the next question
// always comes from the unit with the fewest so far (the weakest unit first), from that unit's objective with the fewest so far.
function circle(items, before = [], first = () => 0) {
  const units = new Map(), objs = new Map(), n = (m, k) => m.get(k) || 0, out = [];
  const take = (x) => { units.set(x.q.lec, n(units, x.q.lec) + 1); objs.set(x.obj, n(objs, x.obj) + 1); };
  before.forEach(take);
  const order = (a, b) => first(a, b) || a.turn - b.turn || a.place - b.place || b.need - a.need || a.tie - b.tie;
  let rest = [];
  for (const x of items.slice().sort(order)) if (n(objs, x.obj)) rest.push(x); else { take(x); out.push(x); }
  while (rest.length) {
    let best = rest[0];
    for (const x of rest) if ((n(units, x.q.lec) - n(units, best.q.lec) || best.need - x.need || n(objs, x.obj) - n(objs, best.obj) || order(x, best)) < 0) best = x;
    take(best); out.push(best); rest = rest.filter((x) => x !== best);
  }
  return out;
}

const MISSED_SHARE = 0.3;
const missed = (h) => h?.last === false;
const passes = (h) => (h?.last === true ? Math.max(1, h.correct || 0) : h?.correct || 0);

// where a student stands with these questions. round: how often every one of them has been passed; left: how many are
// still to be passed (all of them again once everything has been passed)
export function questionsLeft(questions, history = {}) {
  const round = questions.length ? Math.min(...questions.map((q) => passes(history[q.id]))) : 0;
  return { round, left: round ? questions.length : questions.filter((q) => !passes(history[q.id]) || missed(history[q.id])).length };
}

export function importantQuestionSample(lectures, count, { random = Math.random, history = {}, examIds = new Set(), unitNeed = () => 0 } = {}) {
  const pool = lectures.flatMap((lec) => {
    const need = Math.floor(unitNeed(lec) / 25), tie = random(); // weakest units first (in steps of 25 so small differences don't matter)
    return rankedQuestions(lec, examIds).map((x) => ({ ...x, need, tie, h: history[x.q.id] }));
  });
  const { round } = questionsLeft(pool.map((x) => x.q), history);
  const open = pool.filter((x) => missed(x.h) || passes(x.h) === round), done = pool.filter((x) => !open.includes(x));
  const leastRepeated = (a, b) => passes(a.h) - passes(b.h), ids = (list) => list.map((x) => x.q);
  if (count >= pool.length) return ids([...circle(open), ...circle(done, [], leastRepeated)]); // everything was asked for
  const fresh = open.filter((x) => !missed(x.h)), wrong = open.filter((x) => missed(x.h)), freshObjs = new Set(fresh.map((x) => x.obj));
  const again = [...circle(wrong.filter((x) => x.weight > 1)), ...circle(wrong.filter((x) => x.weight === 1))];
  const back = again.slice(0, Math.max(Math.ceil(count * MISSED_SHARE), count - fresh.length)), only = new Set(back.map((x) => x.obj));
  // an objective with no new question left is still covered, by one that was missed
  const extra = again.filter((x) => !back.includes(x) && !freshObjs.has(x.obj) && !only.has(x.obj) && only.add(x.obj));
  const picked = [...back, ...circle([...fresh, ...extra], back).slice(0, count - back.length)];
  return ids([...circle(picked), ...circle(done, picked, leastRepeated).slice(0, count - picked.length)]); // a set is never short: passed ones fill it
}

// A started quiz after the admin deleted or changed some of its questions (byId: the questions there are now). Deleted ones are taken out and an answer
// that is no longer an option can be given again, so the rest can always be finished. Answers { run, changed }, or null when no question is left.
export function resumableRun(saved, byId) {
  const ids = saved.questionIds || [], kept = ids.filter((id) => byId.has(id)), answers = { ...saved.answers };
  if (!kept.length) return null;
  let changed = kept.length < ids.length;
  for (const id of ids) {
    const a = answers[id];
    if (a !== undefined && !(byId.has(id) && Number.isInteger(a) && a >= 0 && a < byId.get(id).options.length)) { delete answers[id]; changed = true; }
  }
  return { changed, run: changed ? { ...saved, questionIds: kept, answers, index: ids.slice(0, saved.index || 0).filter((id) => byId.has(id)).length } : saved };
}
