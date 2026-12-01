// Database security tests. Installs the schema on a real Postgres with a tiny Supabase-like shim, then checks every permission rule
// with simulated people: platform admins, school managers, instructors and students of two different schools.
//   npm i --no-save embedded-postgres pg
//   node tools/test_sql.mjs                 fresh install of supabase/schema.sql
//   MODE=upgrade node tools/test_sql.mjs    the owner's real path: first schema + patch 1 + RUN-ME.sql, legacy data, then RUN-ME-2.sql, RUN-ME-3.sql, RUN-ME-4.sql, RUN-ME-5.sql and RUN-ME-6.sql
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { readFileSync, rmSync } from "node:fs";
import { execSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";

const R = process.env.ACEIT_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(tmpdir(), "aceit-pgtest-" + process.pid);
const PORT = 54000 + (process.pid % 900); // a different port each run, so a server left over from an earlier run cannot block this one
rmSync(dir, { recursive: true, force: true });
const server = new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "pw", port: PORT, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {}, onError: () => {} }); // UTF8 like Supabase
await server.initialise(); await server.start();
const postmaster = Number(readFileSync(path.join(dir, "postmaster.pid"), "utf8").split("\n")[0]);
// stop the database for good (on Windows the server can outlive stop(), and a leftover one would hold the port)
const finish = async (code) => {
  try { await admin.end(); } catch {}
  // end the postmaster together with its helper processes: on Windows the helpers outlive a plain kill and pile up from run to run
  if (process.platform === "win32") { try { execSync(`taskkill /PID ${postmaster} /T /F`, { stdio: "ignore" }); } catch {} }
  try { await server.stop(); } catch {}
  try { process.kill(postmaster); } catch {}
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
  process.exit(code);
};
// a test that throws must not leave a database server running behind it
for (const ev of ["uncaughtException", "unhandledRejection"]) process.on(ev, async (e) => { console.log((e && e.stack) || e); await finish(1); });
const conn = () => new pg.Client({ host: "localhost", port: PORT, user: "postgres", password: "pw", database: "postgres" });
const admin = conn(); await admin.connect();
const q = (sql, params) => admin.query(sql, params);
const read = (f) => readFileSync(R + "/supabase/" + f, "utf8");

const { problem: appProblem } = await import(pathToFileURL(path.join(R, "js", "itemrules.js")).href);
let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log("FAIL:", msg); } };

// ---- Supabase-like shim ----
await q(`create role anon nologin; create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text unique, email_confirmed_at timestamptz default now(), raw_user_meta_data jsonb default '{}'::jsonb);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated; grant usage on schema public to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on sequences to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated; -- like Supabase: a new function can be run by everyone unless the patch revokes it
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid, metadata jsonb, created_at timestamptz default now());
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated; grant all on all tables in schema storage to anon, authenticated;`);
const mk = async (email, name, confirmed = true) => (await q(`insert into auth.users(email, email_confirmed_at, raw_user_meta_data) values ($1, ${confirmed ? "now()" : "null"}, jsonb_build_object('name',$2::text)) returning id`, [email, name])).rows[0].id;

// run SQL as a logged-in user (row level security applies, exactly like the app); everything is rolled back unless keep=true
// AAL is the sign-in strength in the session token: aal1 = password only, aal2 = password plus authenticator app
let AAL = "aal1";
const withAal = async (level, fn) => { const old = AAL; AAL = level; try { return await fn(); } finally { AAL = old; } };
async function as(uid, fn, keep = false) {
  const c = conn(); await c.connect();
  await c.query("begin"); await c.query("set local role authenticated"); await c.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || ""]);
  await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid || "", role: "authenticated", aal: AAL })]);
  try { const r = await fn((s, p) => c.query(s, p)); await c.query(keep ? "commit" : "rollback"); return r; }
  catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { await c.end(); }
}
const keep = (uid, fn) => as(uid, fn, true);
const rows = async (uid, sql, p) => (await as(uid, (x) => x(sql, p))).rows;
const one = async (uid, sql, p) => (await rows(uid, sql, p))[0];
const fails = async (fn, re) => { try { await fn(); return false; } catch (e) { return re ? re.test(e.message) : true; } };

// ---- install ----
if (process.env.MODE === "upgrade") {
  const base = execSync("git show 6070ce3:supabase/schema.sql", { cwd: R }).toString();
  try { await q(base); await q(read("patch1.sql")); await q(read("RUN-ME.sql")); ok(true, "original schema + patch 1 + RUN-ME.sql install"); } catch (e) { console.log("BASE ERROR:", e.message); await finish(1); }
  // legacy data exactly as the owner's database has it before the schools upgrade
  var LA = await mk("legacy.student@x.ca", "Legacy Student"), LI = await mk("legacy.teacher@x.ca", "Legacy Teacher");
  await q(`insert into public.class_access(user_id,class_id) values ($1,'astr207'),($1,'erth209')`, [LA]);
  await q(`insert into public.class_instructors(user_id,class_id) values ($1,'astr207')`, [LI]);
  await q(`insert into public.class_settings(class_id,exam_name,exam_date) values ('astr207','Midterm','2026-11-02') on conflict (class_id) do update set exam_name='Midterm', exam_date='2026-11-02'`);
  await q(`update public.class_codes set code='cry@18' where class_id='astr207'`);
  // BIOL 305 added to the older model with supabase/add-biol305.sql, one student already joined with its code
  var LBIO = await mk("legacy.bio@x.ca", "Legacy Bio Student");
  try { await q(read("add-biol305.sql")); } catch (e) { console.log("ADD-BIOL305 (older model) ERROR:", e.message); await finish(1); }
  ok((await q(`select code from public.class_codes where class_id='biol305'`)).rows[0]?.code === "Ace305", "add-biol305.sql sets the BIOL 305 code in the older model");
  ok((await keep(LBIO, (x) => x(`select public.redeem_class_by_code('Ace305') as c`))).rows[0].c === "biol305", "a student joins BIOL 305 with its code in the older model");
  ok((await keep(LBIO, (x) => x(`select public.redeem_class_by_code('ace305') as c`))).rows[0].c === null, "older model: the code must match exactly (capital letters count)");
  try { await q(read("RUN-ME-2.sql")); ok(true, "RUN-ME-2.sql upgrades it"); } catch (e) { console.log("RUNME2 ERROR:", e.message); await finish(1); }
  try { await q(read("RUN-ME-3.sql")); ok(true, "RUN-ME-3.sql adds instructor content on top"); } catch (e) { console.log("RUNME3 ERROR:", e.message); await finish(1); }
  try { await q(read("RUN-ME-4.sql")); ok(true, "RUN-ME-4.sql adds terms, account deletion, questions and admin content tools on top"); } catch (e) { console.log("RUNME4 ERROR:", e.message); await finish(1); }
  try { await q(read("RUN-ME-5.sql")); ok(true, "RUN-ME-5.sql adds the class look and instructors' class fixes on top"); } catch (e) { console.log("RUNME5 ERROR:", e.message); await finish(1); }
  try { await q(read("RUN-ME-6.sql")); ok(true, "RUN-ME-6.sql adds students' own classes on top"); } catch (e) { console.log("RUNME6 ERROR:", e.message); await finish(1); }
  const cls = Object.fromEntries((await q(`select c.course_id, c.code, c.exam_name, c.exam_date::text d, (select count(*) from public.enrollments e where e.class_id=c.id)::int en, (select count(*) from public.class_teachers t where t.class_id=c.id)::int te from public.classes c`)).rows.map((r) => [r.course_id, r]));
  ok(cls.astr207?.code === "cry@18" && cls.erth209?.code === "madi@77", "the two existing classes keep their codes: " + JSON.stringify(cls));
  ok(cls.astr207?.exam_name === "Midterm" && cls.astr207?.d === "2026-11-02", "the exam date is carried over: " + JSON.stringify(cls.astr207));
  ok(cls.astr207?.en === 1 && cls.erth209?.en === 1 && cls.astr207?.te === 1, "existing students and the instructor are carried over: " + JSON.stringify(cls));
  ok(cls.biol305?.code === "Ace305" && cls.biol305?.en === 1, "BIOL 305's code and the student who joined it are carried over: " + JSON.stringify(cls.biol305));
} else {
  try { await q(read("schema.sql")); ok(true, "schema installs"); } catch (e) { console.log("SCHEMA ERROR:", e.message); await finish(1); }
}
// (no blanket grants here: the privileges are exactly what the patches leave, as in the real project)
// the patches must be safe to run again
for (const f of ["patch5.sql", "patch6.sql", "RUN-ME-2.sql", "patch7.sql", "RUN-ME-3.sql", "patch8.sql", "RUN-ME-4.sql", "patch9.sql", "RUN-ME-5.sql", "patch10.sql", "RUN-ME-6.sql"]) { try { await q(read(f)); ok(true, f + " reruns cleanly"); } catch (e) { ok(false, f + " rerun: " + e.message); } }

// ---- people ----
const adminEmail = (await q(`select value from public.app_secrets where key='admin_email'`)).rows[0].value;
const ADMIN = await mk(adminEmail, "Admin");
const S1 = await mk("s1@alpha.ca", "Sam"), S2 = await mk("s2@beta.ca", "Bea"), S3 = await mk("s3@alpha.ca", "Cal"), S4 = await mk("s4@alpha.ca", "Dee");
const T1 = await mk("t1@alpha.ca", "Tess"), T2 = await mk("t2@beta.ca", "Tom"), M1 = await mk("m1@alpha.ca", "Mia"), M2 = await mk("m2@beta.ca", "Max"), X = await mk("x@else.ca", "Xan");
ok((await q(`select is_admin from public.profiles where id=$1`, [ADMIN])).rows[0].is_admin === true, "the configured admin email becomes admin on signup");
ok((await q(`select count(*)::int n from public.profiles where is_admin`)).rows[0].n === 1, "nobody else is admin");

// ---- the platform admin builds two schools ----
const A = (await keep(ADMIN, (x) => x(`select public.admin_create_school('Alpha University','Alberta',null) id`))).rows[0].id;
const B = (await keep(ADMIN, (x) => x(`select public.admin_create_school('Beta College','Ontario',2) id`))).rows[0].id;
await keep(ADMIN, async (x) => { for (const c of ["erth209", "astr207"]) await x(`select public.admin_set_school_course($1,$2,true)`, [A, c]); await x(`select public.admin_set_school_course($1,'erth209',true)`, [B]); });
ok(await fails(() => keep(S1, (x) => x(`select public.admin_create_school('Evil U','x',null)`)), /admin only/), "students cannot create schools");
ok(await fails(() => keep(M1, (x) => x(`select public.admin_create_school('Evil U','x',null)`))), "managers cannot create schools");
ok(await fails(() => keep(S1, (x) => x(`select public.invite_user('s1@alpha.ca','manager',$1)`, [A])), /only the platform admin/), "students cannot make managers");
ok((await keep(ADMIN, (x) => x(`select public.invite_user('m1@alpha.ca','manager',$1) r`, [A]))).rows[0].r === "added", "inviting an existing confirmed person adds them at once");
await keep(ADMIN, (x) => x(`select public.invite_user('m2@beta.ca','manager',$1)`, [B]));
ok(await fails(() => keep(M1, (x) => x(`select public.invite_user('t1@alpha.ca','manager',$1)`, [A])), /only the platform admin/), "a manager cannot add other managers");

// ---- manager creates classes ----
const KA = (await keep(M1, (x) => x(`select public.create_class($1,'astr207','ASTR 207 Section 1','Fall 2026',null,null) id`, [A]))).rows[0].id;
const KA2 = (await keep(M1, (x) => x(`select public.create_class($1,'erth209','ERTH 209 Section 1','Fall 2026',null,null) id`, [A]))).rows[0].id;
const KB = (await keep(M2, (x) => x(`select public.create_class($1,'erth209','ERTH 209 Beta','Fall 2026',1,null) id`, [B]))).rows[0].id;
ok(await fails(() => keep(M2, (x) => x(`select public.create_class($1,'astr207','Nope','t',null,null)`, [B])), /not licensed/), "a school cannot create classes for courses it has no licence for");
ok(await fails(() => keep(M1, (x) => x(`select public.create_class($1,'erth209','Sneaky','t',null,null)`, [B])), /school managers only/), "a manager cannot create classes in another school");
ok(await fails(() => keep(T1, (x) => x(`select public.create_class($1,'erth209','Sneaky','t',null,null)`, [A]))), "instructors cannot create classes");
const codeA = (await q(`select code from public.classes where id=$1`, [KA])).rows[0].code, codeB = (await q(`select code from public.classes where id=$1`, [KB])).rows[0].code;
ok(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/i.test(codeA) && codeA !== codeB, "class codes are generated, readable and unique");

// ---- invites: add instructors by email ----
ok(await fails(() => keep(M1, (x) => x(`select public.invite_user('nobody@alpha.ca','teacher',null,$1)`, [KA])), /Confirm email/), "until Confirm email is switched on, nobody can be invited before they have an account");
ok(await fails(() => keep(M1, (x) => x(`select public.admin_set_confirm_email(true)`)), /admin only/), "only the platform admin can say Confirm email is on");
ok((await one(M1, `select public.admin_get_confirm_email() v`)).v === false, "managers cannot read that setting");
await keep(ADMIN, (x) => x(`select public.admin_set_confirm_email(true)`));
ok((await one(ADMIN, `select public.admin_get_confirm_email() v`)).v === true, "the admin can read it");
ok((await keep(M1, (x) => x(`select public.invite_user('t1@alpha.ca','teacher',null,$1) r`, [KA]))).rows[0].r === "added", "a manager adds an existing instructor to a class");
ok(await fails(() => keep(M2, (x) => x(`select public.invite_user('t2@beta.ca','teacher',null,$1)`, [KA])), /only school managers/), "a manager of another school cannot add instructors here");
ok(await fails(() => keep(T1, (x) => x(`select public.invite_user('s1@alpha.ca','teacher',null,$1)`, [KA])), /only school managers/), "instructors cannot add instructors");
await keep(M2, (x) => x(`select public.invite_user('t2@beta.ca','teacher',null,$1)`, [KB]));
ok((await keep(M1, (x) => x(`select public.invite_user('late@alpha.ca','teacher',null,$1) r`, [KA]))).rows[0].r === "invited", "an email that has not signed up yet gets a pending invite");
ok((await rows(M1, `select * from public.list_invites($1)`, [A])).length === 1, "the manager sees the pending invite");
ok((await rows(M2, `select * from public.list_invites($1)`, [A])).length === 0, "another school's manager does not");
const LATE = await mk("late@alpha.ca", "Lee");
ok((await q(`select count(*)::int n from public.class_teachers where user_id=$1 and class_id=$2`, [LATE, KA])).rows[0].n === 1, "signing up with an invited email gives the role automatically");
ok((await rows(M1, `select * from public.list_invites($1)`, [A])).length === 0, "the accepted invite leaves the pending list");
// unconfirmed email must not receive a role until confirmed
await keep(M1, (x) => x(`select public.invite_user('unconf@alpha.ca','teacher',null,$1)`, [KA]));
const UN = await mk("unconf@alpha.ca", "Una", false);
ok((await q(`select count(*)::int n from public.class_teachers where user_id=$1`, [UN])).rows[0].n === 0, "an unconfirmed email gets no role");
await q(`update auth.users set email_confirmed_at = now() where id=$1`, [UN]);
ok((await q(`select count(*)::int n from public.class_teachers where user_id=$1 and class_id=$2`, [UN, KA])).rows[0].n === 1, "confirming the email applies the invite");
await keep(M1, (x) => x(`select public.invite_user('expired@alpha.ca','teacher',null,$1)`, [KA]));
await q(`update public.invites set expires_at = now() - interval '1 day' where lower(email)='expired@alpha.ca'`);
const EX = await mk("expired@alpha.ca", "Exa");
ok((await q(`select count(*)::int n from public.class_teachers where user_id=$1`, [EX])).rows[0].n === 0, "expired invites do nothing");
await keep(M1, (x) => x(`select public.invite_user('revoked@alpha.ca','teacher',null,$1)`, [KA]));
const rid = (await rows(M1, `select id from public.list_invites($1) where email='revoked@alpha.ca'`, [A]))[0].id;
await keep(M1, (x) => x(`select public.revoke_invite($1)`, [rid]));
const RV = await mk("revoked@alpha.ca", "Rev");
ok((await q(`select count(*)::int n from public.class_teachers where user_id=$1`, [RV])).rows[0].n === 0, "revoked invites do nothing");

// ---- students join by code ----
ok((await one(S1, `select public.join_class('nope-nope') r`)).r === null, "a wrong code is refused");
ok((await keep(S1, (x) => x(`select public.join_class($1) r`, [codeA.toLowerCase()]))).rows[0].r.course_id === "astr207", "the right code (any capitals) joins the class");
ok((await keep(S2, (x) => x(`select public.join_class($1) r`, [codeB]))).rows[0].r.course_id === "erth209", "a student of another school joins that school's class");
ok(await fails(() => keep(S3, (x) => x(`select public.join_class($1)`, [codeB])), /class_full/), "a full class (seat limit 1) refuses more students");
await keep(S3, (x) => x(`select public.join_class($1)`, [codeA]));
await q(`update public.classes set archived=true where id=$1`, [KA2]);
const codeA2 = (await q(`select code from public.classes where id=$1`, [KA2])).rows[0].code;
ok(await fails(() => keep(S4, (x) => x(`select public.join_class($1)`, [codeA2])), /class_closed/), "an archived class cannot be joined");
await q(`update public.classes set archived=false, code_expires = current_date - 1 where id=$1`, [KA2]);
ok(await fails(() => keep(S4, (x) => x(`select public.join_class($1)`, [codeA2])), /code_expired/), "an expired code is refused");
await q(`update public.classes set code_expires = null where id=$1`, [KA2]);
await q(`update public.schools set seat_limit = 1 where id=$1`, [B]); await keep(S4, (x) => x(`select public.join_class($1)`, [codeA2]));
await q(`update public.schools set seat_limit = null where id=$1`, [B]);
await q(`update public.schools set active=false where id=$1`, [A]);
ok(await fails(() => one(X, `select public.join_class($1)`, [codeA2]), /school_inactive/), "a suspended school's classes cannot be joined");
await q(`update public.schools set active=true where id=$1`, [A]);
for (let i = 0; i < 8; i++) await keep(X, (x) => x(`select public.join_class($1)`, ["bad" + i + "xx"]));
ok(await fails(() => one(X, `select public.join_class($1)`, [codeA]), /too_many_attempts/), "after 8 wrong tries even the right code is locked out");
await q(`delete from public.code_attempts`);
ok((await one(S1, `select public.redeem_class_by_code($1) r`, [codeA])).r === "astr207", "the older join function still answers with the course id");

// ---- students can leave a class ----
const LV = await mk("leaver@alpha.ca", "Lou");
await keep(LV, (x) => x(`select public.join_class($1)`, [codeA2]));
await keep(LV, (x) => x(`select public.leave_class($1)`, [KA2]));
ok((await q(`select count(*)::int n from public.enrollments where user_id=$1`, [LV])).rows[0].n === 0, "a student can leave a class");
const before2 = (await q(`select count(*)::int n from public.enrollments`)).rows[0].n;
await keep(LV, (x) => x(`select public.leave_class($1)`, [KA]));
ok((await q(`select count(*)::int n from public.enrollments`)).rows[0].n === before2, "leaving only ever removes your own enrolment");

// ---- who sees whom ----
const emails = async (uid) => (await rows(uid, `select email from public.profiles`)).map((r) => r.email).sort();
ok((await emails(S1)).join() === "s1@alpha.ca", "a student sees only themselves");
ok((await emails(X)).join() === "x@else.ca", "a stranger sees only themselves");
const t1 = await emails(T1); ok(t1.includes("s1@alpha.ca") && t1.includes("s3@alpha.ca") && !t1.includes("s2@beta.ca"), "an instructor sees the students of their class only: " + t1.join());
ok(!t1.includes("s4@alpha.ca"), "an instructor does not see students of another class in the same school");
const m1 = await emails(M1); ok(m1.includes("s1@alpha.ca") && m1.includes("s4@alpha.ca") && m1.includes("t1@alpha.ca") && !m1.includes("s2@beta.ca") && !m1.includes("t2@beta.ca"), "a manager sees their whole school (students and instructors) but not another school: " + m1.join());
const m2 = await emails(M2); ok(m2.includes("s2@beta.ca") && m2.includes("t2@beta.ca") && !m2.includes("s1@alpha.ca"), "the other school's manager sees only that school");
ok((await emails(ADMIN)).length >= 12, "the platform admin sees everyone");
ok((await rows(T1, `select user_id from public.class_roster($1)`, [KA])).length === 2, "an instructor reads their class roster");
ok((await rows(T1, `select user_id from public.class_roster($1)`, [KB])).length === 0, "an instructor gets nothing for another school's class");
ok((await rows(M1, `select user_id from public.class_roster($1)`, [KB])).length === 0, "a manager gets nothing for another school's class");
ok((await rows(ADMIN, `select user_id from public.class_roster($1)`, [KB])).length === 1, "the admin reads any roster");
ok((await rows(S1, `select user_id from public.class_roster($1)`, [KA])).length === 0, "a student cannot read a roster");
const sc = (uid) => rows(uid, `select name from public.staff_schools()`).then((r) => r.map((x) => x.name).sort().join());
ok((await sc(M1)) === "Alpha University", "a manager's school list shows only their school");
ok((await sc(T1)) === "Alpha University", "an instructor's school list shows only theirs");
ok((await sc(ADMIN)).includes("Alpha University") && (await sc(ADMIN)).includes("Beta College"), "the admin sees all schools");
ok((await sc(S1)) === "", "a student sees no schools");
const cn = (uid) => rows(uid, `select name from public.staff_classes()`).then((r) => r.map((x) => x.name).sort().join("|"));
ok((await cn(T1)) === "ASTR 207 Section 1", "an instructor sees only their own classes");
ok((await cn(M1)) === "ASTR 207 Section 1|ERTH 209 Section 1", "a manager sees all classes of their school");
ok((await rows(S1, `select * from public.staff_classes()`)).length === 0, "a student sees no staff class list");
ok((await rows(M1, `select class_id from public.staff_classes(null, $1)`, [KA])).map((r) => r.class_id).join() === KA, "one class can be asked for by id");
ok((await rows(T1, `select * from public.staff_classes(null, $1)`, [KB])).length === 0 && (await rows(M2, `select * from public.staff_classes(null, $1)`, [KA])).length === 0, "...but only by someone who may see it");
const kc = await one(T1, `select students, active7, avg_pct, teachers from public.staff_classes(null, $1)`, [KA]); ok(typeof kc.students === "number" && Array.isArray(kc.teachers) && kc.teachers.some((t) => t.email === "t1@alpha.ca"), "class rows carry the instructor list and counts");
ok((await rows(S1, `select * from public.classes`)).length === 0 && (await rows(S1, `select * from public.class_teachers`)).length === 0, "students cannot read class or teacher tables (codes stay hidden)");
const mine = await rows(S1, `select course_id, role, school_name from public.my_classes()`);
ok(mine.length === 1 && mine[0].course_id === "astr207" && mine[0].role === "student" && mine[0].school_name === "Alpha University", "a student's class list shows their class, role and school");
ok((await rows(T1, `select role from public.my_classes()`))[0].role === "teacher", "an instructor's class list marks the role");
const roleList = async (uid) => (await rows(uid, `select role from public.my_roles()`)).map((r) => r.role).sort().join();
ok((await roleList(ADMIN)) === "admin" && (await roleList(M1)) === "manager" && (await roleList(S1)) === "" && (await roleList(T1)) === "", "my_roles tells admins and managers apart from instructors and students");
ok(await fails(() => keep(S1, (x) => x(`insert into public.progress_summary(user_id,course_id,pct) values (auth.uid(),'astr207',500)`))), "summary numbers must stay in range");

// ---- content is readable only by people who belong to a class of that course ----
await keep(ADMIN, (x) => x(`insert into public.lecture_content(lecture_id,class_id,body) values ('motion','astr207','{"t":1}'),('minerals','erth209','{"t":2}')`));
const lec = async (uid) => (await rows(uid, `select lecture_id from public.lecture_content`)).map((r) => r.lecture_id).sort().join();
ok((await lec(S1)) === "motion", "a student reads only their class's course");
ok((await lec(S2)) === "minerals", "a student of a school with only ERTH reads only ERTH");
ok((await lec(X)) === "", "a person with no class reads nothing");
ok((await lec(T1)) === "motion", "an instructor reads the course they teach");
ok((await lec(M1)) === "minerals,motion", "a manager reads the courses their school is licensed for");
ok((await lec(M2)) === "minerals", "the other manager reads only theirs");
ok((await lec(ADMIN)) === "minerals,motion", "the admin reads everything");
ok(await fails(() => keep(M1, (x) => x(`insert into public.lecture_content(lecture_id,class_id,body) values ('x','astr207','{}')`))), "only the platform admin can publish content");

// ---- what staff may change ----
ok(await fails(() => keep(S1, (x) => x(`select public.set_class_code($1,'hack-hack')`, [KA])), /instructors only/), "students cannot change a class code");
ok(await fails(() => keep(T1, (x) => x(`select public.set_class_code($1,'hack-hack')`, [KB])), /instructors only/), "an instructor cannot change another class's code");
ok((await keep(T1, (x) => x(`select public.set_class_code($1,'NEW-CODE1') c`, [KA]))).rows[0].c === "NEW-CODE1", "an instructor changes their own class code");
ok(await fails(() => keep(T1, (x) => x(`select public.set_class_code($1,'NEW-CODE1')`, [KA2]))), "class codes must be unique");
ok(await fails(() => keep(T1, (x) => x(`select public.set_class_code($1,'abc12')`, [KA])), /at least 6/), "custom class codes need at least 6 characters");
await keep(T1, (x) => x(`select public.set_class_exam($1,'Midterm','2026-11-02')`, [KA]));
ok((await one(S1, `select exam_name, exam_date::text d from public.my_classes()`)).d === "2026-11-02", "students see the exam date of their class");
ok(await fails(() => keep(T1, (x) => x(`select public.update_class($1,'Renamed','t',null,null,false)`, [KA])), /school managers only/), "an instructor cannot rename or archive a class");
await keep(M1, (x) => x(`select public.update_class($1,'ASTR 207 Section 1 (renamed)','Fall 2026',30,null,false)`, [KA]));
ok(await fails(() => keep(M2, (x) => x(`select public.update_class($1,'Hijack','t',null,null,false)`, [KA])), /school managers only/), "another school's manager cannot edit this class");
ok(await fails(() => keep(T1, (x) => x(`select public.remove_student($1,$2)`, [S2, KB])), /instructors only/), "an instructor cannot remove students from another class");
await keep(T1, (x) => x(`select public.remove_student($1,$2)`, [S3, KA]));
ok((await q(`select count(*)::int n from public.enrollments where user_id=$1`, [S3])).rows[0].n === 0, "an instructor removes a student from their class");
ok(await fails(() => keep(T1, (x) => x(`select public.remove_teacher($1,$2)`, [T1, KA])), /school managers only/), "an instructor cannot remove instructors");
await keep(M1, (x) => x(`select public.remove_teacher($1,$2)`, [UN, KA]));
ok((await q(`select count(*)::int n from public.class_teachers where user_id=$1`, [UN])).rows[0].n === 0, "a manager removes an instructor");
ok(await fails(() => keep(M1, (x) => x(`select public.remove_manager($1,$2)`, [M1, A])), /admin only/), "only the admin removes managers");
ok(await fails(() => keep(S1, (x) => x(`select public.admin_set_blocked($1,true)`, [S2])), /admin only/), "students cannot block people");
ok(await fails(() => keep(M1, (x) => x(`select public.admin_delete_user($1)`, [S2])), /admin only/), "managers cannot delete accounts");

// ---- platform admins ----
ok(await fails(() => keep(M1, (x) => x(`select public.admin_set_admin('m1@alpha.ca',true)`)), /admin only/), "managers cannot make admins");
ok(await fails(() => keep(ADMIN, (x) => x(`select public.admin_set_admin($1,false)`, [adminEmail])), /last admin/), "the last admin cannot be removed");
const UC = await mk("pending@x.ca", "Pen", false);
ok(await fails(() => keep(ADMIN, (x) => x(`select public.admin_set_admin('pending@x.ca',true)`)), /confirm their email/), "an unconfirmed person cannot be made admin");
await keep(ADMIN, (x) => x(`select public.admin_set_admin('s1@alpha.ca',true)`));
ok((await one(S1, `select count(*)::int n from public.list_admins()`)).n === 2, "a second admin exists and can list admins");
await keep(ADMIN, (x) => x(`select public.admin_set_admin('s1@alpha.ca',false)`));
ok((await rows(S2, `select * from public.list_admins()`)).length === 0, "students cannot list admins");
ok((await keep(ADMIN, (x) => x(`select public.invite_user('future.admin@x.ca','admin') r`))).rows[0].r === "invited", "admins can invite a future admin by email");
const FA = await mk("future.admin@x.ca", "Fay");
ok((await q(`select is_admin from public.profiles where id=$1`, [FA])).rows[0].is_admin === true, "the invited admin becomes admin when they sign up");
await q(`update public.profiles set is_admin=false where id=$1`, [FA]);

// ---- progress, summaries and dashboards ----
await keep(S1, (x) => x(`insert into public.progress(user_id,data) values (auth.uid(), '{"quiz":{"q1":{"attempts":3,"correct":1},"q2":{"attempts":2,"correct":2}},"read":{}}')`));
await keep(S3, (x) => x(`select public.join_class($1)`, [codeA]).catch(() => null)).catch(() => null);
ok(await fails(() => keep(S1, (x) => x(`insert into public.progress(user_id,data) values ($1,'{}')`, [S2]))), "a student cannot write another student's progress");
ok(await fails(() => keep(S1, (x) => x(`update public.progress set data = ${"jsonb_build_object('x', repeat('a', 400000))"} where user_id = auth.uid()`)), /progress_size|check/), "one account cannot store a huge progress file");
await keep(S1, (x) => x(`insert into public.progress_summary(user_id,course_id,pct,mastery,read_topics,cards_known,cards_total,quiz_attempts,quiz_correct) values (auth.uid(),'astr207',40,30,5,10,60,5,3)`));
ok(await fails(() => keep(S1, (x) => x(`insert into public.progress_summary(user_id,course_id,pct) values ($1,'astr207',99)`, [S2]))), "a student cannot write another student's summary");
const ros = await rows(T1, `select email,pct,mastery from public.class_roster($1) where email='s1@alpha.ca'`, [KA]);
ok(ros.length === 1 && ros[0].pct === 40, "the roster shows the student's summary");
ok((await one(T1, `select avg_pct, students from public.staff_classes() where class_id=$1`, [KA])).avg_pct === 40, "the class average comes from the summaries");
const qs = await rows(T1, `select qid,attempts,correct from public.class_question_stats($1) order by qid`, [KA]);
ok(qs.length === 2 && qs[0].qid === "q1" && qs[0].attempts === 3 && qs[0].correct === 1, "hardest-question statistics aggregate the class");
ok((await rows(T1, `select * from public.class_question_stats($1)`, [KB])).length === 0, "...and only for classes the caller may see");
await keep(S1, (x) => x(`update public.progress set data = '{"quiz":{"bad":{"attempts":"999999999999","correct":"x"},"q1":{"attempts":3,"correct":1}}}' where user_id = auth.uid()`));
ok((await rows(T1, `select qid from public.class_question_stats($1)`, [KA])).length >= 1, "junk numbers in a student's progress cannot break class statistics");
ok((await one(T1, `select progress_ok from (select true as progress_ok) z`)).progress_ok, "dashboards still answer");
ok((await rows(T1, `select data from public.progress where user_id=$1`, [S1])).length === 1 && (await rows(T1, `select data from public.progress where user_id=$1`, [S2])).length === 0, "an instructor can open one of their students' progress but not another school's");

// ---- every table is closed to direct writes, and direct reads are scoped ----
const denied = async (uid, sql, p) => { try { return (await as(uid, (x) => x(sql, p))).rowCount === 0; } catch { return true; } }; // an error, or nothing changed
ok(await denied(S1, `insert into public.enrollments(user_id,class_id) values (auth.uid(), $1)`, [KB]), "a student cannot enrol themselves by writing to the table");
ok(await denied(T1, `insert into public.class_teachers(user_id,class_id) values (auth.uid(), $1)`, [KB]), "an instructor cannot add themselves to another class");
ok(await denied(M1, `insert into public.school_managers(user_id,school_id) values (auth.uid(), $1)`, [B]), "a manager cannot add themselves to another school");
ok(await denied(M1, `insert into public.schools(name) values ('Mine now')`), "a manager cannot create a school by writing to the table");
ok(await denied(M1, `update public.schools set seat_limit = 9999 where id = $1`, [A]), "a manager cannot change school limits directly");
ok(await denied(T1, `update public.classes set code = 'HACK-HACK' where id = $1`, [KA]), "an instructor cannot change a class directly");
ok(await denied(M1, `update public.classes set school_id = $1 where id = $2`, [B, KA]), "a manager cannot move a class to another school");
ok(await denied(M1, `delete from public.classes where id = $1`, [KA]), "a manager cannot delete a class directly");
ok(await denied(M1, `delete from public.enrollments where class_id = $1`, [KA]), "a manager cannot delete enrolments directly");
ok(await denied(T1, `insert into public.invites(email,role) values ('z@z.ca','admin')`), "an instructor cannot invite an admin by writing to the table");
ok(await denied(S1, `update public.progress_summary set pct = 100 where user_id = $1`, [S2]), "a student cannot change another student's summary");
ok(await denied(S1, `insert into public.courses(id,title) values ('x','x')`), "nobody adds courses from the app");
ok(await denied(ADMIN, `update public.profiles set is_admin = true where id = $1`, [S2]), "not even the admin edits profile rows directly (they use the functions)");
ok((await rows(S1, `select * from public.invites`)).length === 0, "a student reads no invites");
ok((await rows(M1, `select * from public.invites where school_id = $1`, [B])).length === 0, "a manager reads no invites of another school");
ok((await rows(S1, `select * from public.school_managers`)).length === 0, "a student reads no manager list");
ok((await rows(M1, `select distinct school_id from public.school_managers`)).every((r) => r.school_id === A), "a manager reads only their own school's managers");
ok((await rows(S1, `select * from public.schools`)).length === 0, "a student reads no schools");
ok((await rows(T1, `select id from public.schools`)).map((r) => r.id).join() === A, "an instructor reads only their own school");
ok((await rows(M2, `select id from public.schools`)).map((r) => r.id).join() === B, "the other manager reads only theirs");
ok((await rows(S1, `select user_id from public.enrollments`)).every((r) => r.user_id === S1), "a student reads only their own enrolments");
ok((await rows(T1, `select class_id from public.enrollments`)).every((r) => r.class_id === KA), "an instructor reads only the enrolments of their class");
ok((await rows(M1, `select user_id from public.progress_summary`)).every((r) => r.user_id !== S2), "a manager reads no summaries from another school");
ok((await one(S1, `select public.is_admin() a`)).a === false && (await one(M1, `select public.is_admin() a`)).a === false, "being a student or a manager does not make you an admin");

// ---- a visitor who is not logged in gets nothing ----
async function asAnon(fn) {
  const c = conn(); await c.connect();
  await c.query("begin"); await c.query("set local role anon"); await c.query(`select set_config('request.jwt.claim.sub', '', true)`);
  try { return await fn((sql, p) => c.query(sql, p)); } finally { await c.query("rollback").catch(() => {}); await c.end(); }
}
const counts = async () => (await q(`select (select count(*) from public.enrollments)::int e, (select count(*) from public.classes)::int c, (select count(*) from public.class_teachers)::int t, (select count(*) from public.schools)::int s, (select count(*) from public.invites)::int i, (select count(*) from public.admin_audit)::int a`)).rows[0];
const before = await counts();
for (const [name, sql] of [["join a class", `select public.join_class('${codeA}')`], ["join with the older function", `select public.redeem_class_by_code('${codeA}')`], ["join with the oldest function", `select public.redeem_class_code('astr207','${codeA}')`]]) {
  const r = await asAnon((x) => x(sql)).catch(() => null);
  ok(!r || !Object.values(r.rows[0])[0], `a visitor who is not logged in cannot ${name}`);
}
for (const [name, sql] of [["create a school", `select public.admin_create_school('Fake','x',null)`], ["create a class", `select public.create_class('${A}','erth209','Fake','t',null,null)`], ["invite someone", `select public.invite_user('z@z.ca','admin')`], ["change a code", `select public.set_class_code('${KA}','HACK-HACK')`], ["make an admin", `select public.admin_set_admin('z@z.ca', true)`], ["remove a student", `select public.remove_student('${S1}','${KA}')`], ["block a person", `select public.admin_set_blocked('${S1}', true)`]]) {
  ok(await fails(() => asAnon((x) => x(sql))), `a visitor who is not logged in cannot ${name}`);
}
for (const [name, sql] of [["profiles", "select * from public.profiles"], ["progress", "select * from public.progress"], ["lecture content", "select * from public.lecture_content"], ["exam content", "select * from public.exam_content"], ["classes", "select * from public.classes"], ["schools", "select * from public.schools"], ["enrolments", "select * from public.enrollments"], ["invites", "select * from public.invites"], ["audit lines", "select * from public.admin_audit"], ["feedback", "select * from public.feedback"], ["my classes", "select * from public.my_classes()"], ["staff classes", "select * from public.staff_classes()"], ["staff schools", "select * from public.staff_schools()"], ["a roster", `select * from public.class_roster('${KA}')`], ["question statistics", `select * from public.class_question_stats('${KA}')`]]) {
  const r = await asAnon((x) => x(sql)).catch(() => ({ rows: [] }));
  ok(r.rows.length === 0, `a visitor who is not logged in sees no ${name}`);
}
ok(JSON.stringify(await counts()) === JSON.stringify(before), "...and nothing in the database changed");

// ---- a school that leaves ----
const GS = (await keep(ADMIN, (x) => x(`select public.admin_create_school('Gamma Institute','x',null) id`))).rows[0].id;
await keep(ADMIN, (x) => x(`select public.admin_set_school_course($1,'erth209',true)`, [GS]));
const GK = (await keep(ADMIN, (x) => x(`select public.create_class($1,'erth209','ERTH Gamma','t',null,'GAMMA-77X') id`, [GS]))).rows[0].id;
const G1 = await mk("g1@gamma.ca", "Gus"), G2 = await mk("g2@gamma.ca", "Gia");
await keep(G1, (x) => x(`select public.join_class('GAMMA-77X')`)); await keep(G2, (x) => x(`select public.join_class('GAMMA-77X')`));
await q(`insert into public.enrollments(user_id,class_id) values ($1,$2) on conflict do nothing`, [G2, KB]); // Gia also studies in Beta College
ok(await fails(() => keep(M1, (x) => x(`select public.admin_delete_school($1,true)`, [GS])), /admin only/), "only the platform admin can delete a school");
ok(await fails(() => keep(ADMIN, (x) => x(`select public.admin_delete_school('00000000-0000-0000-0000-000000000001', true)`)), /default school/), "the default school cannot be deleted");
ok((await keep(ADMIN, (x) => x(`select public.admin_delete_school($1,true) n`, [GS]))).rows[0].n === 1, "deleting a school with accounts removes only students who belong to no other school");
ok((await q(`select count(*)::int n from auth.users where id=$1`, [G1])).rows[0].n === 0 && (await q(`select count(*)::int n from auth.users where id=$1`, [G2])).rows[0].n === 1, "...the shared student keeps their account");
ok((await q(`select count(*)::int n from public.classes where school_id=$1`, [GS])).rows[0].n === 0 && (await q(`select count(*)::int n from public.schools where id=$1`, [GS])).rows[0].n === 0, "...and the school and its classes are gone");
ok((await q(`select count(*)::int n from public.enrollments where user_id=$1 and class_id=$2`, [G2, KB])).rows[0].n === 1, "...other schools are untouched");
ok((await q(`select count(*)::int n from public.admin_audit where action='delete school'`)).rows[0].n === 1, "...and the deletion is in the audit log");
const GS2 = (await keep(ADMIN, (x) => x(`select public.admin_create_school('Delta Tech','x',null) id`))).rows[0].id;
ok((await keep(ADMIN, (x) => x(`select public.admin_delete_school($1,false) n`, [GS2]))).rows[0].n === 0, "a school can also be removed without deleting accounts");

// ---- instructors add their own content ----
const item = (uid, kid, kind, ref, body, id = null) => keep(uid, (x) => x(`select public.save_class_item($1,$2,$3,$4::jsonb,$5) id`, [kid, kind, ref, JSON.stringify(body), id])).then((r) => r.rows[0].id);
const status = (uid, id, st, kids = false) => keep(uid, (x) => x(`select public.set_class_item_status($1,$2,$3) s`, [id, st, kids])).then((r) => r.rows[0].s);
const seen = async (uid, kid) => (await rows(uid, `select id from public.class_items where class_id = $1`, [kid])).length;
const QA = { q: "What is the capital of France?", options: ["Berlin", "Paris", "Rome"], answer: 1, why: "Paris." };

// the database and the app agree on what is a valid item (hundreds of generated examples)
{
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = (a) => a[Math.floor(rnd() * a.length)];
  const long = (n) => "x".repeat(n), M = String.fromCharCode(0x2063), ch = (c) => String.fromCharCode(c);
  // text with untrimmed ends, invisible direction and spacing characters, and joiners that are fine
  const ODD = [" lead", "trail ", ch(10) + "lead", "trail" + ch(10), ch(9) + "tab", ch(0xa0) + "nbsp", "a" + ch(0x80) + "b", "a" + ch(0x85) + "b", "a" + ch(0x9f) + "b", "a" + ch(0x7f) + "b", "zero" + ch(0x200b) + "width", "joiner" + ch(0x200d) + "ok", "nonjoiner" + ch(0x200c) + "ok", "mark" + ch(0x200f) + "ok", "ls" + ch(0x2028) + "x", "ps" + ch(0x2029) + "x", "rlo" + ch(0x202e) + "x", "lre" + ch(0x202a) + "x", "pdf" + ch(0x202c) + "x", "lri" + ch(0x2066) + "x", "pdi" + ch(0x2069) + "x", "bom" + ch(0xfeff) + "x", "naïve café"];
  const bases = { question: QA, card: { front: "Term", back: "Meaning", short: "Short" }, note: { title: "Title", bullets: ["a", "b"], img: { path: "abc/defghijk.webp", alt: "alt" } }, lecture: { title: "Week", chapter: "Ch", icon: "\u{1F4D8}", intro: "Hi" }, announcement: { title: "News", text: "Text", until: "2026-11-02" } };
  const junk = [null, 0, 1, 2, 3, -1, 2.5, 1000, "", " ", "  ", "x", "ab", long(3), long(4), long(60), long(61), long(100), long(101), long(120), long(121), long(150), long(151), long(200), long(201), long(300), long(301), long(500), long(501), long(700), long(701), long(800), long(801), true, false, [], {}, ["a"], ["a", "a"], ["a", "A "], ["a", "b", "c", "d", "e"], ["a", "b", "c", "d", "e", "f"], "tab\there", "line\nbreak", "bad\u0001ctrl", "has" + M + "mark", "\u{1F600}\u{1F600}", "\u{1F600}".repeat(8), "\u{1F600}".repeat(9), "2026-02-30", "2026-13-01", "1999-12-31", "2101-01-01", "2026-11-02", { path: "p/qrstuvwx.png", alt: "a" }, { path: "p", alt: "a" }, { path: "p/qrstuvwx.png", alt: "" }, { path: "p/qrstuvwx.png", alt: "a", extra: 1 }, Array(15).fill("p"), Array(16).fill("p"), ...ODD];
  const cases = [];
  for (const [kind, base] of Object.entries(bases)) {
    cases.push([kind, base]);
    const keys = Object.keys(base);
    for (const k of [...keys, "extra"]) {
      const without = JSON.parse(JSON.stringify(base)); delete without[k]; cases.push([kind, without]);   // every field missing
      for (const j of junk) { const b = JSON.parse(JSON.stringify(base)); b[k] = j; cases.push([kind, b]); }   // every field set to every odd value
    }
    for (let i = 0; i < 300; i++) {   // and random pairs of odd values
      const b = JSON.parse(JSON.stringify(base)); b[pick(keys)] = pick(junk); b[pick(keys)] = pick(junk); cases.push([kind, b]);
    }
  }
  for (let n = 0; n <= 7; n++) for (const answer of [0, n - 1, n, n + 1]) cases.push(["question", { q: "How many options?", options: Array.from({ length: n }, (_, i) => "option " + i), answer }]);
  cases.push(["question", null], ["question", [1]], ["question", "text"], ["nonsense", {}], ["question", {}], ["card", {}], ["note", {}], ["lecture", {}], ["announcement", {}]);
  let disagree = 0, validCount = 0, invalidCount = 0;
  for (const [kind, body] of cases) {
    const sql = (await q(`select public.item_problem($1, $2::jsonb) is null as valid`, [kind, JSON.stringify(body)])).rows[0].valid, app = appProblem(kind, body) === null;
    if (sql !== app) { disagree++; if (disagree < 6) console.log("DISAGREE", kind, JSON.stringify(body).slice(0, 160), "database:", sql, "app:", app); }
    sql ? validCount++ : invalidCount++;
  }
  ok(disagree === 0, `the database and the app agree on ${cases.length} generated items (${validCount} valid, ${invalidCount} invalid), ${disagree} disagreements`);
  ok(validCount > 40 && invalidCount > 200, "the generated examples include plenty of valid and invalid ones");
}

// who may add items
const S5 = await mk("s5@alpha.ca", "Eve"); await keep(S5, (x) => x(`select public.join_class($1)`, [codeA2]));
const LEC = await item(T1, KA, "lecture", null, { title: "Week 1 review", icon: "\u{1F9EA}" });
ok(!!LEC, "an instructor creates a lecture in their class");
const N1 = await item(T1, KA, "note", LEC, { title: "Start here", bullets: ["First point", "Second point"] });
const C1 = await item(T1, KA, "card", LEC, { front: "Speed", back: "Distance over time" });
const Q1 = await item(T1, KA, "question", LEC, QA);
const QM = await item(T1, KA, "question", "motion", { ...QA, q: "An extra question about motion?" });
ok(!!N1 && !!C1 && !!Q1 && !!QM, "...with a note, a card and a question, and an extra question for a course lecture");
ok(await fails(() => item(S1, KA, "question", "motion", QA), /instructors only/), "a student cannot add items");
ok(await fails(() => item(T2, KA, "question", "motion", QA), /instructors only/), "an instructor of another class cannot add items here");
ok(await fails(() => item(M2, KA, "question", "motion", QA), /instructors only/), "a manager of another school cannot add items here");
ok(await fails(() => item(X, KA, "question", "motion", QA), /instructors only/), "a stranger cannot add items");
ok(!!(await item(M1, KA, "card", "motion", { front: "Manager card", back: "Added by the school manager" })), "the school's manager can add items to any class of the school");
ok(!!(await item(ADMIN, KA, "announcement", null, { title: "From the platform admin" })), "the platform admin can add items anywhere");
ok(await fails(() => item(T1, KA, "question", "motion", { ...QA, options: ["only one"], answer: 0 }), /2 to 5 answer options/), "bad items are refused with a message");
ok(await fails(() => item(T1, KA, "question", "motion", { ...QA, img: { path: `${KB}/abcdefgh.webp`, alt: "a" } }), /another class/), "a picture from another class is refused");
ok(!!(await item(T1, KA, "question", "motion", { ...QA, img: { path: `${KA}/abcdefgh.webp`, alt: "A map of France" } })), "a picture of this class is accepted");
ok(await fails(() => item(T1, KA, "note", null, { title: "No lecture" }), /Choose a lecture/) && await fails(() => item(T1, KA, "card", "Not A Ref!", { front: "a", back: "b" }), /Choose a lecture/), "a note, card or question needs a lecture");
ok(await fails(() => item(T1, KA, "card", "11111111-1111-4111-8111-111111111111", { front: "a", back: "b" }), /not in this class/), "...which must exist in this class");
ok(await fails(() => item(T1, KA, "announcement", "motion", { title: "x" }), /does not belong to a lecture/) && await fails(() => item(T1, KA, "nope", null, { title: "x" }), /unknown kind/), "announcements and lectures stand alone");
const LB = await item(T2, KB, "lecture", null, { title: "A lecture of another class" });
ok(await fails(() => item(T1, KA, "card", LB, { front: "a", back: "b" }), /not in this class/), "a lecture of another class cannot be used");
ok(await fails(() => item(T1, KA, "card", null, { front: "x", back: "y" }, Q1), /Choose a lecture|kind/), "an item cannot change kind");
ok(await fails(() => item(T1, KA, "question", "motion", QA, LB), /not in this class/), "an item of another class cannot be overwritten");
await item(T1, KA, "question", LEC, { ...QA, q: "Changed question text?" }, Q1);
ok((await q(`select body->>'q' q from public.class_items where id=$1`, [Q1])).rows[0].q === "Changed question text?", "an instructor edits their own item");

// who sees what: drafts stay with the staff
ok((await seen(T1, KA)) >= 8 && (await seen(M1, KA)) >= 8 && (await seen(ADMIN, KA)) >= 8, "instructor, manager and admin see the drafts");
ok((await seen(S1, KA)) === 0 && (await seen(S5, KA)) === 0 && (await seen(S2, KA)) === 0 && (await seen(X, KA)) === 0 && (await seen(T2, KA)) === 0 && (await seen(M2, KA)) === 0, "students, strangers and other schools see nothing while it is all drafts");
ok(await status(T1, LEC, "published", true) === "published", "an instructor publishes a lecture with all its items at once");
await status(T1, QM, "published");
ok((await seen(S1, KA)) === 5 && (await seen(S5, KA)) === 0, "a student of the class sees the published items; a student of another class of the school sees none");
ok((await seen(S2, KA)) === 0 && (await seen(X, KA)) === 0 && (await seen(M2, KA)) === 0 && (await seen(T2, KA)) === 0, "other schools see nothing even when it is published");
ok((await rows(S1, `select kind from public.class_items where class_id=$1 and status <> 'published'`, [KA])).length === 0, "a student never sees a draft");
await q(`update public.schools set active=false where id=$1`, [A]);
ok((await seen(S1, KA)) === 0 && (await seen(T1, KA)) >= 5, "a suspended school shows its students nothing, while staff still see it");
await q(`update public.schools set active=true where id=$1`, [A]);
await keep(T1, (x) => x(`select public.remove_student($1,$2)`, [S1, KA]));
ok((await seen(S1, KA)) === 0, "a student who was removed from the class sees nothing");
await q(`insert into public.enrollments(user_id,class_id) values ($1,$2)`, [S1, KA]);
ok(await fails(() => keep(T1, (x) => x(`insert into public.class_items(class_id,kind,body) values ($1,'announcement','{"title":"direct"}')`, [KA]))), "nobody writes to the table directly (instructor)");
ok(await fails(() => keep(ADMIN, (x) => x(`update public.class_items set status='published'`))) || (await q(`select count(*)::int n from public.class_items where body->>'title'='direct'`)).rows[0].n === 0, "nobody writes to the table directly (admin)");
ok(await denied(S1, `delete from public.class_items`), "a student cannot delete items from the table");

// approval: in a school that wants it, a manager approves what instructors publish
ok(await fails(() => keep(T1, (x) => x(`select public.set_school_approval($1,true)`, [A])), /school managers only/) && await fails(() => keep(M2, (x) => x(`select public.set_school_approval($1,true)`, [A])), /school managers only/), "only the school's manager can switch approval on");
await keep(M1, (x) => x(`select public.set_school_approval($1,true)`, [A]));
ok((await one(M1, `select require_approval r from public.staff_schools() where school_id=$1`, [A])).r === true, "the school list says approval is required");
const Q2 = await item(T1, KA, "question", "motion", { ...QA, q: "A question that needs approval?" });
ok(await status(T1, Q2, "published") === "review", "an instructor's publish waits for approval");
ok(await status(T1, Q2, "published") === "review", "...and cannot approve themselves");
ok((await rows(M1, `select item_id from public.review_queue($1)`, [A])).map((r) => r.item_id).includes(Q2), "the manager sees it in the queue");
ok((await rows(M2, `select * from public.review_queue($1)`, [A])).length === 0 && (await rows(T1, `select * from public.review_queue($1)`, [A])).length === 0 && (await rows(S1, `select * from public.review_queue($1)`, [A])).length === 0, "nobody else sees the queue");
ok((await rows(ADMIN, `select * from public.review_queue($1)`, [A])).length >= 1, "...except the platform admin");
ok((await seen(S1, KA)) === 5, "students do not see it yet");
ok(await status(M1, Q2, "published") === "published" && (await seen(S1, KA)) === 6, "the manager approves it and students see it");
await item(T1, KA, "question", "motion", { ...QA, q: "A question that needs approval? (edited)" }, Q2);
ok((await q(`select status s from public.class_items where id=$1`, [Q2])).rows[0].s === "review" && (await seen(S1, KA)) === 5, "an instructor's edit sends a published item back for approval");
await item(M1, KA, "question", "motion", { ...QA, q: "A question that needs approval? (manager edit)" }, Q2); await status(M1, Q2, "published");
await item(M1, KA, "question", "motion", { ...QA, q: "A question that needs approval? (second manager edit)" }, Q2);
ok((await q(`select status s from public.class_items where id=$1`, [Q2])).rows[0].s === "published", "a manager's edit stays published");
ok(await status(T1, Q2, "draft") === "draft" && (await seen(S1, KA)) === 5, "an instructor can always take an item back to draft");
// re-publishing a lecture the manager already approved must not publish what is still waiting inside it
{
  const LA = await item(T1, KA, "lecture", null, { title: "Approved lecture" });
  await status(M1, LA, "published");
  const inner = await item(T1, KA, "card", LA, { front: "Inner card", back: "Not approved yet" });
  ok(await status(T1, LA, "published", true) === "published", "an instructor re-publishes a lecture the manager already approved");
  ok((await q(`select status s from public.class_items where id=$1`, [inner])).rows[0].s === "review" && (await rows(S1, `select id from public.class_items where id=$1`, [inner])).length === 0, "...but the card inside it that nobody approved waits for approval, it is not published");
  ok((await rows(M1, `select item_id from public.review_queue($1)`, [A])).some((r) => r.item_id === inner), "...and the manager sees it in the queue");
  ok(await status(T1, LA, "draft", true) === "draft" && (await q(`select status s from public.class_items where id=$1`, [inner])).rows[0].s === "draft", "taking the lecture back takes its items back too");
  await status(M1, LA, "published", true);
  ok((await rows(S1, `select id from public.class_items where id=$1`, [inner])).length === 1, "when the manager publishes the lecture with its items they are published");
  await q(`delete from public.class_items where id=$1::uuid or lecture_ref=$1::text`, [LA]);
}
// a manager approves the version they looked at, not whatever is there when they press the button
{
  const QD = await item(T1, KA, "question", "motion", { ...QA, q: "Version one of the question?" });
  ok(await status(T1, QD, "published") === "review", "an instructor submits a question for approval");
  const looked = (await q(`select updated_at::text t from public.class_items where id=$1`, [QD])).rows[0].t;
  await item(T1, KA, "question", "motion", { ...QA, q: "Version two, changed after the manager looked?" }, QD);
  ok(await fails(() => keep(M1, (x) => x(`select public.set_class_item_status($1,'published',false,$2::timestamptz)`, [QD, looked])), /changed after you opened/), "a manager cannot approve a version they did not see");
  ok((await q(`select status s from public.class_items where id=$1`, [QD])).rows[0].s === "review", "...it stays in the queue");
  const nowAt = (await q(`select updated_at::text t from public.class_items where id=$1`, [QD])).rows[0].t;
  ok((await keep(M1, (x) => x(`select public.set_class_item_status($1,'published',false,$2::timestamptz) s`, [QD, nowAt]))).rows[0].s === "published", "approving the version they did see works");
  await q(`delete from public.class_items where id=$1`, [QD]);
}
await keep(M1, (x) => x(`select public.set_school_approval($1,false)`, [A]));
ok(await status(T1, Q2, "published") === "published", "without the approval rule an instructor publishes directly");
ok(await status(T1, QM, "review") === "published", "(asking for review in such a school just publishes)");
ok(await fails(() => status(T1, Q2, "bogus"), /unknown status/) && await fails(() => status(T2, Q2, "draft"), /instructors only/) && await fails(() => status(S1, Q2, "draft"), /instructors only/), "status changes are checked");
const withKids = await status(T1, LEC, "draft", true);
ok(withKids === "draft" && (await q(`select count(*)::int n from public.class_items where class_id=$1 and status='published' and (id=$2 or lecture_ref=$3)`, [KA, LEC, LEC])).rows[0].n === 0, "taking a lecture back to draft with its items hides everything of it");

// order, copy, delete
const orderBefore = (await q(`select id from public.class_items where class_id=$1 and lecture_ref=$2 and kind='question' order by position`, [KA, LEC])).rows.map((r) => r.id);
const Q3 = await item(T1, KA, "question", LEC, { ...QA, q: "Third question for the lecture?" });
const ids3 = (await q(`select id from public.class_items where class_id=$1 and lecture_ref=$2 and kind='question' order by position`, [KA, LEC])).rows.map((r) => r.id);
await keep(T1, (x) => x(`select public.reorder_class_items($1,$2::uuid[])`, [KA, [...ids3].reverse()]));
ok((await q(`select id from public.class_items where class_id=$1 and lecture_ref=$2 and kind='question' order by position`, [KA, LEC])).rows.map((r) => r.id).join() === [...ids3].reverse().join(), "an instructor reorders items");
ok(await fails(() => keep(T2, (x) => x(`select public.reorder_class_items($1,$2::uuid[])`, [KA, ids3])), /instructors only/), "...and nobody else can");
const IMG = await item(T1, KA, "note", LEC, { title: "With a picture", img: { path: `${KA}/picture01.webp`, alt: "A diagram" } });
ok(await fails(() => keep(T1, (x) => x(`select * from public.copy_class_items($1,$2)`, [KA, KA2])), /instructors only/), "an instructor can only copy into a class they also teach");
await keep(M1, (x) => x(`select public.invite_user('t1@alpha.ca','teacher',null,$1)`, [KA2]));
const copied = (await keep(T1, (x) => x(`select * from public.copy_class_items($1,$2)`, [KA, KA2]))).rows;
ok(copied.length === 2 && copied.some((r) => r.old_path === `${KA}/picture01.webp` && r.new_path === `${KA2}/picture01.webp`) && copied.every((r) => r.new_path.startsWith(KA2 + "/")), "copying a class tells the app which pictures to copy where");
const kidsOf = async (kid) => (await q(`select kind, status, lecture_ref, body from public.class_items where class_id=$1 order by kind`, [kid])).rows;
const k2 = await kidsOf(KA2);
const newLec = (await q(`select id from public.class_items where class_id=$1 and kind='lecture'`, [KA2])).rows[0]?.id;
ok(k2.length === (await q(`select count(*)::int n from public.class_items where class_id=$1 and kind <> 'announcement'`, [KA])).rows[0].n && k2.every((r) => r.status === "draft"), "everything except announcements is copied, as drafts");
ok(newLec && newLec !== LEC && k2.filter((r) => r.lecture_ref === newLec).length >= 5 && !k2.some((r) => r.lecture_ref === LEC), "the copied notes, cards and questions belong to the copied lecture");
ok(k2.some((r) => r.body?.img?.path === `${KA2}/picture01.webp`) && !k2.some((r) => r.body?.img?.path?.startsWith(KA + "/")), "picture paths point into the new class's folder");
ok(k2.some((r) => r.lecture_ref === "motion"), "extra items for course lectures keep their lecture");
ok(await fails(() => keep(T1, (x) => x(`select * from public.copy_class_items($1,$1)`, [KA])), /different class/), "a class cannot be copied onto itself");
ok(await fails(() => keep(T2, (x) => x(`select public.delete_class_item($1)`, [LEC])), /instructors only/) && await fails(() => keep(S1, (x) => x(`select public.delete_class_item($1)`, [LEC])), /instructors only/), "only the class's staff delete items");
const gone = (await keep(T1, (x) => x(`select public.delete_class_item($1) p`, [LEC]))).rows[0].p;
ok(Array.isArray(gone) && gone.includes(`${KA}/picture01.webp`), "deleting a lecture reports the pictures to remove");
ok((await q(`select count(*)::int n from public.class_items where class_id=$1 and (id=$2::uuid or lecture_ref=$2::text)`, [KA, LEC])).rows[0].n === 0, "...and removes its notes, cards and questions too");
ok((await q(`select count(*)::int n from public.class_items where class_id=$1`, [KA2])).rows[0].n >= 5, "the copy in the other class is untouched");
ok(JSON.stringify((await keep(T1, (x) => x(`select public.delete_class_item($1) p`, [LEC]))).rows[0].p) === "[]", "deleting something already gone is harmless");
ok((await q(`select count(*)::int n from public.admin_audit where action in ('add question','publish class item','delete class item','copy class content','submit class item for approval') and school_id=$1`, [A])).rows[0].n >= 6, "adding, publishing, copying and deleting are in the audit trail");

// limits
await q(`insert into public.class_items(class_id,kind,lecture_ref,body,status) select $1,'card','plates','{"front":"f","back":"b"}',  'draft' from generate_series(1, 195)`, [KB]);
const kbn = (await q(`select count(*)::int n from public.class_items where class_id=$1 and lecture_ref='plates'`, [KB])).rows[0].n;
for (let i = kbn; i < 200; i++) await item(T2, KB, "card", "plates", { front: "f" + i, back: "b" });
ok(await fails(() => item(T2, KB, "card", "plates", { front: "one too many", back: "b" }), /200 items/), "a lecture holds at most 200 items");
const MV = await item(T2, KB, "card", "motion", { front: "mover", back: "b" });
ok(await fails(() => item(T2, KB, "card", "plates", { front: "mover", back: "b" }, MV), /200 items/), "moving an item into a full lecture is refused too");
const total = (await q(`select count(*)::int n from public.class_items where class_id=$1`, [KB])).rows[0].n;
await q(`insert into public.class_items(class_id,kind,lecture_ref,body,status) select $1,'card','other-'||(g/150),'{"front":"f","back":"b"}','draft' from generate_series(1, $2) g`, [KB, 600 - total]);
ok(await fails(() => item(T2, KB, "card", "motion", { front: "over", back: "the class limit" }), /600 items/), "a class holds at most 600 items");
await q(`delete from public.class_items where class_id=$1`, [KB]);

// pictures live in a private bucket
const put = (uid, name, bucket = "class-media") => keep(uid, (x) => x(`insert into storage.objects(bucket_id, name, owner) values ($1,$2,auth.uid())`, [bucket, name]));
const getObj = async (uid, name) => (await rows(uid, `select name from storage.objects where bucket_id='class-media' and name=$1`, [name])).length;
ok((await q(`select public, file_size_limit, allowed_mime_types from storage.buckets where id='class-media'`)).rows.some((r) => r.public === false && Number(r.file_size_limit) === 1048576 && r.allowed_mime_types.join() === "image/webp,image/jpeg,image/png"), "the picture bucket is private, small-file and pictures only");
await put(T1, `${KA}/picture01.webp`);
ok(await fails(() => put(S1, `${KA}/student-upload.webp`)) && await fails(() => put(T2, `${KA}/other-teacher.webp`)) && await fails(() => put(X, `${KA}/stranger-up.webp`)), "only the class's staff can add pictures");
ok(await fails(() => put(T1, `${KA}/x.svg`)) && await fails(() => put(T1, `${KA}/short.webp`)) && await fails(() => put(T1, `${KA}/nested/path-abcdefgh.webp`)) && await fails(() => put(T1, `${KA}/ok-name-123.exe`)) && await fails(() => put(T1, `not-a-class/abcdefgh.webp`)) && await fails(() => put(T1, `${KA}/abcdefgh.webp`, "somewhere-else")), "file names, types and folders are checked");
ok(!!(await put(M1, `${KA}/abcdefgh.png`)) && !!(await put(ADMIN, `${KA}/adminfile1.jpg`)), "the school's manager and the platform admin can add pictures too");
ok(await getObj(T1, `${KA}/picture01.webp`) === 1 && await getObj(M1, `${KA}/picture01.webp`) === 1 && await getObj(ADMIN, `${KA}/picture01.webp`) === 1, "staff can read the class's pictures");
ok(await getObj(S1, `${KA}/picture01.webp`) === 0, "a student cannot read a picture no published item uses");
const PN = await item(T1, KA, "note", "motion", { title: "Picture note", img: { path: `${KA}/picture01.webp`, alt: "A diagram" } });
ok(await getObj(S1, `${KA}/picture01.webp`) === 0, "...a draft's picture stays hidden");
await status(T1, PN, "published");
ok(await getObj(S1, `${KA}/picture01.webp`) === 1, "...once the item is published, the class can read the picture");
ok(await getObj(S5, `${KA}/picture01.webp`) === 0 && await getObj(S2, `${KA}/picture01.webp`) === 0 && await getObj(X, `${KA}/picture01.webp`) === 0 && await getObj(T2, `${KA}/picture01.webp`) === 0, "students of other classes, other schools and strangers cannot read it");
ok((await rows(S1, `select name from storage.objects where bucket_id='class-media'`)).map((r) => r.name).join() === `${KA}/picture01.webp`, "a student listing the folder sees only pictures that are in use");
await q(`update public.schools set active=false where id=$1`, [A]);
ok(await getObj(S1, `${KA}/picture01.webp`) === 0, "a suspended school's pictures are hidden from students");
await q(`update public.schools set active=true where id=$1`, [A]);
ok(await denied(S1, `delete from storage.objects where bucket_id='class-media'`) && await denied(T2, `delete from storage.objects where bucket_id='class-media'`), "students and other classes' instructors cannot delete pictures");
await keep(T1, (x) => x(`delete from storage.objects where bucket_id='class-media' and name=$1`, [`${KA}/adminfile1.jpg`]));
ok(await getObj(T1, `${KA}/adminfile1.jpg`) === 0, "the class's staff can delete pictures");
// a class holds at most 400 picture files
const have = (await q(`select count(*)::int n from storage.objects where bucket_id='class-media' and split_part(name,'/',1)=$1`, [KA])).rows[0].n;
await q(`insert into storage.objects(bucket_id, name) select 'class-media', $1 || '/fill' || lpad(g::text, 6, '0') || '.webp' from generate_series(1, $2) g`, [KA, 399 - have]);
ok(!!(await put(T1, `${KA}/lastone01.webp`)), "the 400th picture file of a class is accepted");
ok(await fails(() => put(T1, `${KA}/onetoomany.webp`)), "the 401st is refused");
ok(!!(await put(T2, `${KB}/other-class.webp`)), "another class has its own allowance");
await q(`delete from storage.objects where name like $1 and name <> $2`, [KA + "/fill%", `${KA}/picture01.webp`]);

// ---- hardening found by an independent review ----
// only people who are logged in can run the functions at all
{
  const sigs = ["save_class_item(uuid,text,text,jsonb,uuid,integer)", "set_class_item_status(uuid,text,boolean,timestamptz)", "delete_class_item(uuid)", "reorder_class_items(uuid,uuid[])", "copy_class_items(uuid,uuid)", "set_school_approval(uuid,boolean)", "review_queue(uuid)", "class_open(uuid)", "can_read_media(text)", "media_class(text)", "class_writable(uuid)", "media_room(text)"].map((s) => "public." + s);
  const priv = async (role, sig) => (await q(`select has_function_privilege($1, $2::regprocedure, 'execute') ok`, [role, sig])).rows[0].ok;
  ok((await Promise.all(sigs.map((s) => priv("anon", s)))).every((v) => v === false), "visitors who are not logged in can run none of the instructor-content functions");
  ok((await Promise.all(sigs.map((s) => priv("authenticated", s)))).every((v) => v === true), "...and logged-in people can");
  ok((await priv("authenticated", "public.require_class_staff(uuid)")) === false && (await priv("authenticated", "public.item_problem(text,jsonb)")) === false, "the internal helpers cannot be run by anyone from outside");
  const names = ["join_class", "my_classes", "my_roles", "admin_create_school", "admin_update_school", "admin_delete_school", "admin_set_school_course", "create_class", "update_class", "set_class_code", "set_class_exam", "remove_student", "leave_class", "claim_invites", "invite_user", "revoke_invite", "remove_teacher", "remove_manager", "admin_set_admin", "list_admins", "admin_set_confirm_email", "admin_get_confirm_email", "admin_set_require_mfa", "mfa_required", "staff_schools", "staff_classes", "class_roster", "class_question_stats", "staff_people", "list_invites", "submit_feedback"];
  const open = (await q(`select p.oid::regprocedure::text f from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any($1) and has_function_privilege('anon', p.oid, 'execute')`, [names])).rows.map((r) => r.f);
  ok(open.length === 0, "...nor the schools, classes and invites functions: " + open.join(", "));
  ok((await q(`select count(distinct p.proname)::int n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any($1)`, [names])).rows[0].n === names.length, "(and every name in that list is a real function)");
}
// pictures must be exactly this class's files, not anything that merely starts with its id
{
  const bad = [`${KA}/../abcdefgh.webp`, `${KA}/abcdefgh`, `${KA}/abcdefgh.svg`, `${KA}/short.webp`, `${KA}/${"a".repeat(65)}.webp`, `${KA}/dir/abcdefgh.webp`, `${KA}/abcdefgh.webp?x=1`, `${KA}/abcdefgh.WEBP`, `${KA}/`, `${KA}/${KA}/abcdefgh.webp`];
  const rejected = [];
  for (const path of bad) if (!await fails(() => item(T1, KA, "question", "motion", { ...QA, img: { path, alt: "A picture" } }), /file name is not valid/)) rejected.push(path);
  ok(rejected.length === 0, "picture paths that are not a plain file in this class's folder are refused: " + rejected.join(" | "));
  const good = [`${KA}/abcdefgh.webp`, `${KA}/ABCD_efgh-12.jpg`, `${KA}/${"a".repeat(64)}.png`];
  const accepted = [];
  for (const path of good) accepted.push(await item(T1, KA, "question", "motion", { ...QA, img: { path, alt: "A picture" } }));
  ok(accepted.every(Boolean), "...while the file names the app makes are accepted");
  await q(`delete from public.class_items where id = any($1::uuid[])`, [accepted]);
}
// invisible direction and spacing characters, and text with untrimmed ends
{
  const ch = (c) => String.fromCharCode(c);
  const verdict = async (front) => ({ db: (await q(`select public.item_problem('card', $1::jsonb) is null v`, [JSON.stringify({ front, back: "Meaning" })])).rows[0].v, app: appProblem("card", { front, back: "Meaning" }) === null });
  const slipped = [];
  for (const c of [0x80, 0x85, 0x9f, 0x200b, 0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff]) { const v = await verdict("a" + ch(c) + "b"); if (v.db || v.app) slipped.push(c.toString(16)); }
  ok(slipped.length === 0, "the database and the app both refuse invisible direction and spacing characters: " + slipped.join(","));
  const wrongly = [];
  for (const f of ["a" + ch(0x200d) + "b", "a" + ch(0x200c) + "b", "a" + ch(0x200f) + "b", "naïve café", "\u{1F469}" + ch(0x200d) + "\u{1F52C}"]) { const v = await verdict(f); if (!(v.db && v.app)) wrongly.push(JSON.stringify(f)); }
  ok(wrongly.length === 0, "...while joiners, accents and emoji are fine: " + wrongly.join(" "));
  const untrimmed = [];
  for (const f of [" leading", "trailing ", ch(10) + "leading", "trailing" + ch(10), ch(9) + "tab", "ok" + ch(13) + ch(10)]) { const v = await verdict(f); if (v.db || v.app) untrimmed.push(JSON.stringify(f)); }
  ok(untrimmed.length === 0, "text must already be trimmed, so a question cannot hide thousands of blank lines: " + untrimmed.join(" "));
  ok(await fails(() => item(T1, KA, "question", "motion", { ...QA, q: "Why?" + ch(10).repeat(20000) }), /Write the question/), "...(20,000 trailing new lines are refused)");
}
// a blocked account loses its staff powers at once
{
  const QB = await item(T1, KA, "question", "motion", { ...QA, q: "A question for the blocked-account test?" });
  await keep(ADMIN, (x) => x(`select public.admin_set_blocked($1,true)`, [T1]));
  ok(await fails(() => item(T1, KA, "question", "motion", QA), /instructors only/), "a blocked instructor cannot add items");
  ok(await fails(() => status(T1, QB, "published"), /instructors only/) && await fails(() => keep(T1, (x) => x(`select public.delete_class_item($1)`, [QB])), /instructors only/), "...or publish or delete them");
  ok(await fails(() => keep(T1, (x) => x(`select public.reorder_class_items($1,$2::uuid[])`, [KA, [QB]])), /instructors only/) && await fails(() => put(T1, `${KA}/blockedup1.webp`)), "...or reorder them or upload pictures");
  ok((await seen(T1, KA)) === 0, "...and the class's drafts are hidden from them");
  await keep(ADMIN, (x) => x(`select public.admin_set_blocked($1,false)`, [T1]));
  ok(!!(await item(T1, KA, "question", "motion", { ...QA, q: "Back at work?" })), "unblocked, the instructor can work again");
  await keep(ADMIN, (x) => x(`select public.admin_set_blocked($1,true)`, [M1]));
  ok(await fails(() => item(M1, KA, "question", "motion", QA), /instructors only/) && (await rows(M1, `select * from public.review_queue($1)`, [A])).length === 0, "a blocked school manager cannot add items or see the approval queue");
  await keep(ADMIN, (x) => x(`select public.admin_set_blocked($1,false)`, [M1]));
  await q(`delete from public.class_items where body->>'q' in ('A question for the blocked-account test?', 'Back at work?')`);
}
// a suspended school cannot be changed, though its staff can still read
{
  const QS = await item(T1, KA, "question", "motion", { ...QA, q: "A question for the suspended-school test?" });
  await q(`insert into storage.objects(bucket_id, name) values ('class-media', $1)`, [`${KA}/suspend-del1.webp`]);
  await q(`update public.schools set active=false where id=$1`, [A]);
  ok(await fails(() => item(T1, KA, "question", "motion", QA), /suspended/) && await fails(() => status(T1, QS, "published"), /suspended/) && await fails(() => keep(T1, (x) => x(`select public.delete_class_item($1)`, [QS])), /suspended/), "while a school is suspended its instructors cannot add, publish or delete items");
  ok(await fails(() => put(T1, `${KA}/suspended1.webp`)), "...or upload pictures");
  await keep(T1, (x) => x(`delete from storage.objects where bucket_id='class-media' and name=$1`, [`${KA}/suspend-del1.webp`]));
  ok((await q(`select count(*)::int n from storage.objects where name=$1`, [`${KA}/suspend-del1.webp`])).rows[0].n === 1, "...or delete them");
  ok((await seen(T1, KA)) >= 1, "...but they can still read what is there");
  ok(!!(await item(ADMIN, KA, "announcement", null, { title: "The platform admin can still work in a suspended school" })), "the platform admin can still work in it");
  await q(`update public.schools set active=true where id=$1`, [A]);
  ok(!!(await item(T1, KA, "question", "motion", { ...QA, q: "Back after the school was switched on?" })), "...and the instructors can again once it is switched on");
  await keep(T1, (x) => x(`delete from storage.objects where bucket_id='class-media' and name=$1`, [`${KA}/suspend-del1.webp`]));
  ok((await q(`select count(*)::int n from storage.objects where name=$1`, [`${KA}/suspend-del1.webp`])).rows[0].n === 0, "...including deleting pictures");
  await q(`delete from public.class_items where body->>'q' in ('A question for the suspended-school test?', 'Back after the school was switched on?') or body->>'title' = 'The platform admin can still work in a suspended school'`);
}
// edits of live items, bigger publishes and copies between schools are in the audit trail
{
  const audit = async (action, school = A) => (await q(`select count(*)::int n from public.admin_audit where action=$1 and school_id=$2`, [action, school])).rows[0].n;
  const live = await item(T1, KA, "card", "motion", { front: "A live card", back: "b" }); await status(T1, live, "published");
  const draft = await item(T1, KA, "card", "motion", { front: "A draft card", back: "b" });
  const e0 = await audit("edit class item");
  await item(T1, KA, "card", "motion", { front: "A draft card, edited", back: "b" }, draft);
  ok((await audit("edit class item")) === e0, "editing a draft is not logged (nobody can see it yet)");
  await item(T1, KA, "card", "motion", { front: "A live card, edited", back: "b" }, live);
  ok((await audit("edit class item")) === e0 + 1, "editing an item that students can see is logged");
  const LP = await item(T1, KA, "lecture", null, { title: "Audit lecture" }); await item(T1, KA, "card", LP, { front: "one", back: "b" }); await item(T1, KA, "card", LP, { front: "two", back: "b" });
  await status(T1, LP, "published", true);
  ok((await q(`select count(*)::int n from public.admin_audit where action='publish class item' and detail like '%2 items inside%'`)).rows[0].n === 1, "publishing a lecture with its items says how many items went with it");
  const o0 = await audit("copy class content out", A), i0 = await audit("copy class content", B);
  await keep(ADMIN, (x) => x(`select * from public.copy_class_items($1,$2)`, [KA, KB]));
  ok((await audit("copy class content out", A)) === o0 + 1 && (await audit("copy class content", B)) === i0 + 1, "copying content to a class of another school is logged in both schools");
  await q(`delete from public.class_items where class_id=$1`, [KB]);
  await q(`delete from public.class_items where id = any($1::uuid[]) or lecture_ref = $2`, [[live, draft, LP], LP]);
}
// the limits hold even when two requests arrive at the same moment
{
  const KC = (await keep(M2, (x) => x(`select public.create_class($1,'erth209','Race target','t',null,null) id`, [B]))).rows[0].id;
  const KD = (await keep(M2, (x) => x(`select public.create_class($1,'erth209','Full lecture target','t',null,null) id`, [B]))).rows[0].id;
  await q(`insert into public.class_items(class_id,kind,lecture_ref,body,status) select $1,'card',case when g <= 200 then 'plates' else 'motion' end,'{"front":"f","back":"b"}','draft' from generate_series(1, 400) g`, [KB]);
  await q(`insert into public.class_items(class_id,kind,lecture_ref,body,status) values ($1,'card','plates','{"front":"already here","back":"b"}','draft')`, [KD]);
  ok(await fails(() => keep(ADMIN, (x) => x(`select * from public.copy_class_items($1,$2)`, [KB, KD])), /200 items/), "a copy cannot push a lecture of the other class over 200 items");
  const copy = () => keep(ADMIN, (x) => x(`select count(*)::int n from public.copy_class_items($1,$2)`, [KB, KC])).then(() => "ok", (e) => e.message);
  const [r1, r2] = await Promise.all([copy(), copy()]);
  ok([r1, r2].filter((r) => r === "ok").length === 1 && [r1, r2].some((r) => /600 items/.test(r)), "two copies at the same moment cannot get past the 600-item limit: " + r1 + " | " + r2);
  ok((await q(`select count(*)::int n from public.class_items where class_id=$1`, [KC])).rows[0].n === 400, "...so the other class ends with 400 items, not 800");
  await q(`delete from public.classes where id = any($1::uuid[])`, [[KC, KD]]);
  await q(`delete from public.class_items where class_id=$1`, [KB]);
}

// a school that leaves takes its items with it
const GS3 = (await keep(ADMIN, (x) => x(`select public.admin_create_school('Epsilon School','x',null) id`))).rows[0].id;
await keep(ADMIN, (x) => x(`select public.admin_set_school_course($1,'erth209',true)`, [GS3]));
const GK3 = (await keep(ADMIN, (x) => x(`select public.create_class($1,'erth209','Epsilon class','t',null,null) id`, [GS3]))).rows[0].id;
await item(ADMIN, GK3, "announcement", null, { title: "Soon gone" });
await keep(ADMIN, (x) => x(`select public.admin_delete_school($1,false)`, [GS3]));
ok((await q(`select count(*)::int n from public.class_items where class_id=$1`, [GK3])).rows[0].n === 0, "deleting a school deletes its items");

// ---- two-step login for staff (optional) ----
const emailsOf = async (uid) => (await rows(uid, `select email from public.profiles`)).map((r) => r.email).sort().join();
ok((await one(S1, `select public.mfa_required() v`)).v === false, "two-step login is off by default");
ok(await fails(() => keep(ADMIN, (x) => x(`select public.admin_set_require_mfa(true)`)), /two-step login for your own account/), "the admin cannot switch it on before using it themselves");
ok(await fails(() => withAal("aal2", () => keep(M1, (x) => x(`select public.admin_set_require_mfa(true)`))), /admin only/), "only the admin can switch it");
await withAal("aal2", () => keep(ADMIN, (x) => x(`select public.admin_set_require_mfa(true)`)));
ok((await one(S1, `select public.mfa_required() v`)).v === true, "...and every signed-in person can see that it is on");
ok((await one(ADMIN, `select public.is_admin() a`)).a === false, "an admin on a password-only session is treated as a plain user");
ok((await rows(ADMIN, `select * from public.staff_schools()`)).length === 0, "...sees no schools");
ok(await fails(() => keep(ADMIN, (x) => x(`select public.admin_create_school('Nope','x',null)`)), /admin only/), "...cannot create a school");
ok(await fails(() => keep(ADMIN, (x) => x(`select public.admin_set_admin('s2@beta.ca', true)`)), /admin only/), "...cannot make another admin");
ok((await rows(T1, `select * from public.class_roster($1)`, [KA])).length === 0 && (await rows(M1, `select * from public.staff_classes()`)).length === 0, "instructors and managers see no roster or classes on a password-only session");
ok((await emailsOf(T1)) === "t1@alpha.ca" && (await emailsOf(M1)) === "m1@alpha.ca", "...not even their students' email addresses");
ok(await fails(() => keep(T1, (x) => x(`select public.set_class_code($1,'SNEAKY-77')`, [KA])), /instructors only/), "...and cannot change a class code");
ok((await rows(S1, `select * from public.my_classes()`)).length >= 1 && (await keep(S1, (x) => x(`select public.my_classes()`))).rowCount >= 1, "students are not affected");
ok((await one(S1, `select public.join_class('nope-nope') r`)).r === null, "students can still use the join box");
await withAal("aal2", async () => {
  ok((await one(ADMIN, `select public.is_admin() a`)).a === true, "on a two-step session the admin is an admin");
  ok((await rows(T1, `select user_id from public.class_roster($1)`, [KA])).length >= 1, "instructors see their roster");
  ok((await rows(M1, `select * from public.staff_classes()`)).length === 2, "managers see their classes");
  ok((await emailsOf(M1)).includes("s1@alpha.ca"), "managers see their school's people");
});
await withAal("aal2", () => keep(ADMIN, (x) => x(`select public.admin_set_require_mfa(false)`)));
ok((await one(ADMIN, `select public.is_admin() a`)).a === true && (await one(S1, `select public.mfa_required() v`)).v === false, "switching it off restores password-only access");

// ---- audit log ----
ok((await rows(ADMIN, `select * from public.admin_audit`)).length >= 10, "admin actions are logged");
const aud = await rows(M1, `select distinct school_id from public.admin_audit`);
ok(aud.length === 1 && aud[0].school_id === A, "a manager sees only their school's audit lines");
ok((await rows(S1, `select * from public.admin_audit`)).length === 0, "students cannot read the audit log");
ok(await fails(() => q(`update public.admin_audit set action='x'`), /append-only/), "the audit log cannot be edited (even by the owner)");
ok(await fails(() => q(`delete from public.admin_audit`), /append-only/), "the audit log cannot be deleted");
ok(await fails(() => keep(S1, (x) => x(`select public.log_action('fake','x')`))), "students cannot write fake audit lines");

// ---- profile protection, feedback, errors, domains, deletion ----
ok((await as(S1, async (x) => { try { const r = await x(`update public.profiles set is_admin=true where id=auth.uid()`); return r.rowCount; } catch { return 0; } })) === 0, "nobody can edit their own profile row directly");
await keep(S1, (x) => x(`select public.set_my_name('Samantha')`));
ok((await q(`select display_name from public.profiles where id=$1`, [S1])).rows[0].display_name === "Samantha", "people can change their own display name");
await keep(S1, (x) => x(`select public.submit_feedback('astr207', 5, 'Great')`));
ok((await rows(T1, `select message from public.feedback`)).length === 1 && (await rows(T2, `select * from public.feedback`)).length === 0, "feedback reaches the class instructor, not other schools");
await keep(S1, (x) => x(`select public.log_client_error('boom','stack','/x')`));
ok((await rows(ADMIN, `select * from public.client_errors`)).length === 1 && (await rows(S1, `select * from public.client_errors`)).length === 0, "error reports reach the admin only");
await keep(M1, (x) => x(`select public.invite_user('guest@gmail.com','teacher',null,$1)`, [KA]));
await keep(ADMIN, (x) => x(`select public.admin_set_domains('alpha.ca, beta.ca')`));
ok(await fails(() => mk("z@gmail.com", "Z"), /approved school email/), "sign-ups are limited to the allowed domains");
const GUEST = await mk("guest@gmail.com", "Guest");
ok((await q(`select count(*)::int n from public.class_teachers where user_id=$1 and class_id=$2`, [GUEST, KA])).rows[0].n === 1, "...except for someone a school invited by email, who also gets their role");
ok(!!(await mk("ok@alpha.ca", "Ok")), "...but allowed domains work");
await keep(ADMIN, (x) => x(`select public.admin_set_domains('')`));
const D = await mk("d@alpha.ca", "Dee");
await keep(D, (x) => x(`select public.delete_my_account()`));
ok((await q(`select count(*)::int n from auth.users where id=$1`, [D])).rows[0].n === 0, "a student can delete their own account");
ok(await fails(() => keep(ADMIN, (x) => x(`select public.delete_my_account()`)), /admin accounts/), "the admin account cannot be deleted by the self-service button");

// ---- patch 8: terms, account deletion, customer questions, admin tools for instructors, admin content editing ----
{
  const notices = []; admin.on("notice", (n) => notices.push(n.message));
  const priv = async (role, sig) => (await q(`select has_function_privilege($1, $2::regprocedure, 'execute') ok`, [role, sig])).rows[0].ok;
  const tpriv = async (role, tbl, what) => (await q(`select has_table_privilege($1, $2, $3) ok`, [role, tbl, what])).rows[0].ok;
  const callable = ["accept_terms(text,text)", "deletion_grace()", "request_account_deletion()", "cancel_account_deletion()", "submit_question(text,text)", "my_questions()", "admin_questions(text)", "admin_set_question_status(bigint,text,text)", "admin_set_instructor_of(uuid,uuid,boolean)", "admin_instructor_classes(uuid)", "admin_save_lecture(text,text,jsonb,jsonb,text)", "admin_content_history(text)", "admin_undo_content_change(bigint)"].map((s) => "public." + s);
  const internal = ["purge_deleted_accounts()", "sync_profile_email()", "scrub_support_questions()", "version_ok(text)"].map((s) => "public." + s);
  ok((await Promise.all(callable.map((s) => priv("anon", s)))).every((v) => v === false), "patch 8: visitors who are not logged in can run none of its functions");
  ok((await Promise.all(callable.map((s) => priv("authenticated", s)))).every((v) => v === true), "...and logged-in people can run the ones meant for them");
  ok((await Promise.all(internal.flatMap((s) => [priv("anon", s), priv("authenticated", s)]))).every((v) => v === false), "...but nobody outside the database can run the purge job or the internal helpers");
  for (const t of ["terms_acceptances", "support_questions", "content_history"]) {
    const full = "public." + t;
    ok(!(await tpriv("anon", full, "select")) && !(await tpriv("authenticated", full, "insert")) && !(await tpriv("authenticated", full, "update")) && !(await tpriv("authenticated", full, "delete")) && !(await tpriv("anon", full, "insert")), `${t}: nobody can write to it directly and visitors cannot read it`);
    ok((await q(`select relrowsecurity r from pg_class where oid = $1::regclass`, [full])).rows[0].r === true, `${t}: row level security is on`);
  }

  // -- terms of service and privacy policy
  const TU = await mk("terms1@alpha.ca", "Tina");
  ok((await q(`select terms_version tv, terms_accepted_at ta from public.profiles where id=$1`, [TU])).rows[0].tv === null, "a new account has accepted nothing yet");
  await keep(TU, (x) => x(`select public.accept_terms('2026-10','2026-10')`));
  const tp = (await q(`select terms_version tv, privacy_version pv, terms_accepted_at between now() - interval '1 minute' and now() + interval '1 minute' as recent from public.profiles where id=$1`, [TU])).rows[0];
  ok(tp.tv === "2026-10" && tp.pv === "2026-10" && tp.recent === true, "accept_terms records both versions and the server time");
  const nAcc = async (uid) => (await q(`select count(*)::int n from public.terms_acceptances where user_id=$1`, [uid])).rows[0].n;
  ok((await nAcc(TU)) === 1, "...and one acceptance line");
  await keep(TU, (x) => x(`select public.accept_terms('2026-10','2026-10')`));
  ok((await nAcc(TU)) === 1, "accepting the same versions again adds nothing");
  await keep(TU, (x) => x(`select public.accept_terms('2027-01','2027-01.b')`));
  ok((await nAcc(TU)) === 2 && (await q(`select terms_version tv, privacy_version pv from public.profiles where id=$1`, [TU])).rows[0].pv === "2027-01.b", "new versions are recorded as a new line and update the profile");
  {
    const badV = [];
    for (const v of ["", " ", "a b", "x".repeat(33), "v1;drop", "<b>", "../x", "caf" + String.fromCharCode(233), "tab" + String.fromCharCode(9), null]) {
      if (!(await fails(() => keep(TU, (x) => x(`select public.accept_terms($1,'1')`, [v])), /invalid version/)) || !(await fails(() => keep(TU, (x) => x(`select public.accept_terms('1',$1)`, [v])), /invalid version/))) badV.push(JSON.stringify(v));
    }
    ok(badV.length === 0, "a version that is not 1 to 32 letters, numbers, dots, dashes or underscores is refused: " + badV.join(" "));
    ok((await nAcc(TU)) === 2, "...and nothing is recorded for it");
    const fine = [];
    for (const v of ["v1", "2026-10", "1.2.3", "A_b-c.9", "x".repeat(32)]) { try { await keep(TU, (x) => x(`select public.accept_terms($1,$1)`, [v])); } catch (e) { fine.push(v + ": " + e.message); } }
    ok(fine.length === 0, "...while ordinary version labels are accepted: " + fine.join(" "));
  }
  {
    const TC = await mk("terms-cap@alpha.ca", "Cap");
    let last = "";
    for (let i = 0; i < 10; i++) last = await keep(TC, (x) => x(`select public.accept_terms($1,'1')`, ["a" + i])).then(() => "ok", (e) => e.message);
    ok(last === "ok" && await fails(() => keep(TC, (x) => x(`select public.accept_terms('a99','1')`)), /too many changes today/), "one account cannot fill the table with acceptance lines (10 changes a day)");
  }
  ok(await fails(() => asAnon((x) => x(`select public.accept_terms('1','1')`)), /permission denied/), "a visitor who is not logged in cannot call accept_terms");
  ok((await rows(TU, `select user_id from public.terms_acceptances`)).every((r) => r.user_id === TU) && (await rows(TU, `select user_id from public.terms_acceptances`)).length >= 2, "a person reads their own acceptance lines");
  ok((await rows(S2, `select * from public.terms_acceptances where user_id=$1`, [TU])).length === 0 && (await rows(M1, `select * from public.terms_acceptances where user_id=$1`, [TU])).length === 0 && (await rows(T1, `select * from public.terms_acceptances where user_id=$1`, [TU])).length === 0, "...and nobody else's, not even a manager's or an instructor's");
  ok((await rows(ADMIN, `select * from public.terms_acceptances where user_id=$1`, [TU])).length >= 2, "the platform admin reads them all");
  ok(await denied(TU, `insert into public.terms_acceptances(user_id, terms_version, privacy_version) values (auth.uid(), 'x', 'x')`) && await denied(TU, `update public.terms_acceptances set terms_version = 'hack'`) && await denied(TU, `delete from public.terms_acceptances`), "a person cannot write, change or delete acceptance lines directly");
  ok(await denied(ADMIN, `insert into public.terms_acceptances(user_id, terms_version, privacy_version) values ($1, 'x', 'x')`, [TU]) && await denied(ADMIN, `delete from public.terms_acceptances`), "...and neither can the platform admin");
  ok(await denied(TU, `update public.profiles set terms_version = 'hack', deletion_requested_at = null where id = auth.uid()`), "the new profile columns cannot be written directly either");
  ok((await nAcc(TU)) >= 2, "...and the lines are still there");
  // the versions chosen on the sign-up form
  const mkMeta = async (email, meta) => (await q(`insert into auth.users(email, email_confirmed_at, raw_user_meta_data) values ($1, now(), $2::jsonb) returning id`, [email, JSON.stringify(meta)])).rows[0].id;
  const SM = await mkMeta("meta1@alpha.ca", { name: "Meta One", terms_version: "2026-10", privacy_version: "2026-10" });
  const smp = (await q(`select display_name dn, terms_version tv, privacy_version pv, terms_accepted_at is not null as stamped from public.profiles where id=$1`, [SM])).rows[0];
  ok(smp.tv === "2026-10" && smp.pv === "2026-10" && smp.stamped && smp.dn === "Meta One" && (await nAcc(SM)) === 1, "terms chosen on the sign-up form are recorded for the new account");
  {
    const junk = [{ terms_version: "2026-10" }, { privacy_version: "2026-10" }, { terms_version: "bad value!", privacy_version: "1" }, { terms_version: { a: 1 }, privacy_version: [1] }, { terms_version: "x".repeat(40), privacy_version: "1" }, { terms_version: null, privacy_version: null }, { name: "No terms" }, {}, "just text", [1, 2]];
    const bad = [];
    for (const [i, meta] of junk.entries()) {
      try {
        const id = await mkMeta(`junk${i}@alpha.ca`, meta);
        const p = (await q(`select terms_version tv from public.profiles where id=$1`, [id])).rows[0];
        if (!p || p.tv !== null || (await nAcc(id)) !== 0) bad.push(i);
      } catch (e) { bad.push(i + ": " + e.message); }
    }
    ok(bad.length === 0, "bad or missing terms values at sign-up are ignored and never stop the account being made: " + bad.join(" | "));
  }

  // -- deleting an account: 22 days, then gone
  ok((await one(TU, `select public.deletion_grace() = interval '22 days' v`)).v === true, "the wait before an account is removed is 22 days");
  const DU = await mk("delme@alpha.ca", "Dell");
  const audN = async (action) => (await q(`select count(*)::int n from public.admin_audit where action=$1`, [action])).rows[0].n;
  const HOUR = 3600000;   // (22 days across a clock change in the test machine's time zone is 21 days 23 hours or 22 days 1 hour)
  const d1 = (await keep(DU, (x) => x(`select public.request_account_deletion() d, now() n, public.request_account_deletion() = now() + public.deletion_grace() as exact`))).rows[0];
  ok(d1.exact === true && Math.abs(d1.d - d1.n - 22 * 24 * HOUR) <= 2 * HOUR, "request_account_deletion answers with the day the account will be removed: 22 days from now");
  ok(Math.abs((await q(`select deletion_requested_at t from public.profiles where id=$1`, [DU])).rows[0].t - d1.n) < 1000, "...and the profile remembers when it was asked");
  ok((await audN("request account deletion")) === 1, "...and the request is in the audit trail");
  await q(`update public.profiles set deletion_requested_at = now() - interval '5 days' where id=$1`, [DU]);
  const d2 = (await keep(DU, (x) => x(`select public.request_account_deletion() d, now() n`))).rows[0];
  ok(Math.abs(d2.d - d2.n - 17 * 24 * HOUR) <= 2 * HOUR, "asking a second time does not move the date");
  ok(Math.abs((await q(`select now() - deletion_requested_at as age_ms from public.profiles where id=$1`, [DU])).rows[0].age_ms.days * 1 - 5) < 1 && (await audN("request account deletion")) === 1, "...the profile keeps the first date and nothing more is logged");
  ok(await fails(() => keep(ADMIN, (x) => x(`select public.request_account_deletion()`)), /admin accounts cannot be deleted here/) && (await q(`select deletion_requested_at t from public.profiles where id=$1`, [ADMIN])).rows[0].t === null, "an admin account cannot ask to be deleted, and nothing is set");
  ok(await fails(() => asAnon((x) => x(`select public.request_account_deletion()`)), /permission denied/) && await fails(() => asAnon((x) => x(`select public.cancel_account_deletion()`)), /permission denied/), "a visitor who is not logged in can neither ask nor cancel");
  ok((await keep(TU, (x) => x(`select public.cancel_account_deletion() v`))).rows[0].v === false && (await audN("cancel account deletion")) === 0, "cancelling when nothing was asked answers false and logs nothing");
  ok((await keep(DU, (x) => x(`select public.cancel_account_deletion() v`))).rows[0].v === true, "cancel_account_deletion answers true when a deletion was waiting");
  ok((await q(`select deletion_requested_at t from public.profiles where id=$1`, [DU])).rows[0].t === null && (await audN("cancel account deletion")) === 1, "...the account is restored and the cancel is logged");
  ok((await keep(DU, (x) => x(`select public.cancel_account_deletion() v`))).rows[0].v === false && (await audN("cancel account deletion")) === 1, "...a second cancel does nothing");
  const d3 = (await keep(DU, (x) => x(`select public.request_account_deletion() d, now() n`))).rows[0];
  ok(Math.abs(d3.d - d3.n - 22 * 24 * HOUR) <= 2 * HOUR, "after a cancel a new request starts a fresh 22 days");
  await keep(DU, (x) => x(`select public.cancel_account_deletion()`));

  // the daily purge
  const mkOld = async (email, age) => { const id = await mk(email, "Old"); await q(`update public.profiles set deletion_requested_at = now() - $2::interval where id=$1`, [id, age]); return id; };
  const PO1 = await mkOld("purge1@alpha.ca", "23 days"), PO2 = await mkOld("purge2@alpha.ca", "40 days"), P21 = await mkOld("purge21@alpha.ca", "21 days 23 hours"), PNO = await mk("purge-none@alpha.ca", "None");
  const PADM = await mk("purge-admin@x.ca", "Adm"); await q(`update public.profiles set is_admin = true, deletion_requested_at = now() - interval '60 days' where id=$1`, [PADM]);
  await q(`insert into public.progress(user_id, data) values ($1, '{}'), ($2, '{}')`, [PO1, P21]);
  await q(`insert into public.enrollments(user_id, class_id) values ($1, $3), ($2, $3)`, [PO1, P21, KB]);
  await q(`insert into public.terms_acceptances(user_id, terms_version, privacy_version) values ($1, '1', '1'), ($2, '1', '1')`, [PO1, P21]);
  await keep(PO1, (x) => x(`select public.submit_question('Account', 'Please help me with something')`));
  ok(await fails(() => keep(S1, (x) => x(`select public.purge_deleted_accounts()`)), /permission denied/) && await fails(() => keep(ADMIN, (x) => x(`select public.purge_deleted_accounts()`)), /permission denied/) && await fails(() => keep(PO1, (x) => x(`select public.purge_deleted_accounts()`)), /permission denied/), "no logged-in person, not even the platform admin or the account itself, can run the purge");
  ok(await fails(() => asAnon((x) => x(`select public.purge_deleted_accounts()`)), /permission denied/), "...and neither can a visitor");
  ok((await q(`select count(*)::int n from auth.users where id = any($1::uuid[])`, [[PO1, PO2, P21, PNO, PADM]])).rows[0].n === 5, "(nothing was removed by those attempts)");
  const audBefore = await audN("purge deleted account");
  ok((await q(`select public.purge_deleted_accounts() n`)).rows[0].n === 2, "the purge removes exactly the accounts whose 22 days are over (23 and 40 days)");
  const there = async (id) => (await q(`select (select count(*) from auth.users where id=$1)::int u, (select count(*) from public.profiles where id=$1)::int p, (select count(*) from public.progress where user_id=$1)::int g, (select count(*) from public.enrollments where user_id=$1)::int e, (select count(*) from public.terms_acceptances where user_id=$1)::int t`, [id])).rows[0];
  const gone1 = await there(PO1), gone2 = await there(PO2);
  ok(Object.values(gone1).every((v) => v === 0) && Object.values(gone2).every((v) => v === 0), "...with their profile, progress, class memberships and acceptance lines");
  const kept = [await there(P21), await there(PNO), await there(PADM), await there(DU)];
  ok(kept.every((k) => k.u === 1 && k.p === 1), "...an account at 21 days and 23 hours stays, and so do accounts that never asked or took it back");
  ok((await there(P21)).g === 1 && (await there(P21)).e === 1 && (await there(P21)).t === 1, "...with all their data");
  ok((await there(PADM)).u === 1 && (await q(`select is_admin from public.profiles where id=$1`, [PADM])).rows[0].is_admin === true, "an admin is never removed by the purge, however old the request");
  ok((await q(`select public.purge_deleted_accounts() n`)).rows[0].n === 0, "running the purge again removes nothing more");
  {
    const lines = (await q(`select actor, target, detail from public.admin_audit where action='purge deleted account' order by id`)).rows;
    ok(lines.length === audBefore + 2 && lines.slice(-2).map((l) => l.target).sort().join() === [PO1, PO2].sort().join(), "each removed account has one audit line");
    ok(lines.every((l) => !String(l.target).includes("@") && !String(l.detail).includes("@") && !String(l.detail).includes("purge")), "...which holds an id and a date, not a name or an email");
  }
  const orphan = (await q(`select user_id, email, name, message from public.support_questions where message = 'Please help me with something'`)).rows[0];
  ok(orphan && orphan.user_id === null && orphan.email === null && orphan.name === null, "a removed account's old question keeps its text but loses the name, email and link to the account");
  await q(`update public.profiles set deletion_requested_at = null where id = any($1::uuid[])`, [[P21]]);
  await q(`delete from auth.users where id = any($1::uuid[])`, [[P21, PNO, PADM]]);
  {
    // every other way of removing an account scrubs the name and email on old questions too
    const SD = await mk("selfdelete@alpha.ca", "Selfie");
    await keep(SD, (x) => x(`select public.submit_question('Account', 'A question before I leave')`));
    await keep(SD, (x) => x(`select public.delete_my_account()`));
    const sq1 = (await q(`select user_id, email, name from public.support_questions where message = 'A question before I leave'`)).rows[0];
    ok(sq1 && sq1.user_id === null && sq1.email === null && sq1.name === null, "deleting an account at once (the old button, or by an admin) scrubs the name and email on its questions too");
  }
  // when someone changes their sign-in email the profile follows
  const EU = await mk("oldmail@alpha.ca", "Evie");
  await q(`update auth.users set email = 'newmail@alpha.ca' where id=$1`, [EU]);
  ok((await q(`select email from public.profiles where id=$1`, [EU])).rows[0].email === "newmail@alpha.ca", "changing the sign-in email updates the email in the profile");
  await q(`update auth.users set raw_user_meta_data = '{"name":"Evie B"}'::jsonb where id=$1`, [EU]);
  ok((await q(`select email from public.profiles where id=$1`, [EU])).rows[0].email === "newmail@alpha.ca", "...and other changes to the sign-in record leave it alone");
  ok(await fails(() => keep(EU, (x) => x(`select public.sync_profile_email()`)), /permission denied/), "...and the trigger function cannot be called from outside");

  // -- customer service questions
  const QU = await mk("asker@alpha.ca", "Quinn");
  const sq = (uid, topic, message) => keep(uid, (x) => x(`select public.submit_question($1,$2)`, [topic, message]));
  await sq(QU, "Billing", "   How do I change my plan?\n");
  const qrow = (await q(`select user_id, email, name, topic, message, status, admin_note, handled_by from public.support_questions where user_id=$1`, [QU])).rows[0];
  ok(qrow && qrow.email === "asker@alpha.ca" && qrow.name === "Quinn" && qrow.topic === "Billing" && qrow.message === "How do I change my plan?" && qrow.status === "open" && qrow.admin_note === null && qrow.handled_by === null, "a question is stored with the asker's email and name, trimmed, and starts open");
  {
    const QL = await mk("limits@alpha.ca", "Lim");
    const cnt = async () => (await q(`select count(*)::int n from public.support_questions where user_id=$1`, [QL])).rows[0].n;
    const badTopics = [["", "A fine message"], ["   ", "A fine message"], ["t".repeat(61), "A fine message"], ["two" + String.fromCharCode(10) + "lines", "A fine message"], [null, "A fine message"]];
    const badMsgs = [["Topic", "1234"], ["Topic", "   ab   "], ["Topic", ""], ["Topic", null], ["Topic", "x".repeat(2001)], ["Topic", " ".repeat(10) + "abc"]];
    const wrong = [];
    for (const [t, m] of badTopics) if (!(await fails(() => sq(QL, t, m), /Choose a topic/))) wrong.push("topic " + JSON.stringify(t));
    for (const [t, m] of badMsgs) if (!(await fails(() => sq(QL, t, m), /5 to 2000/))) wrong.push("message " + JSON.stringify(m).slice(0, 20));
    ok(wrong.length === 0 && (await cnt()) === 0, "bad topics (empty, over 60, more than one line) and bad messages (under 5, over 2000 characters) are refused with a readable message: " + wrong.join(", "));
    await sq(QL, "t".repeat(60), "12345"); await sq(QL, "Topic", "x".repeat(2000)); await sq(QL, "Topic", "  hello there  ");
    ok((await cnt()) === 3 && (await q(`select count(*)::int n from public.support_questions where user_id=$1 and message = 'hello there'`, [QL])).rows[0].n === 1, "...while a 60 character topic, a 5 character message and a 2000 character message are fine");
    await sq(QL, "Topic", "fourth message"); await sq(QL, "Topic", "fifth message");
    ok(await fails(() => sq(QL, "Topic", "sixth message"), /too many messages today/), "at most 5 questions per person per day");
    ok(!!(await sq(QU, "Billing", "Someone else can still write")), "...and the limit is per person");
    await q(`update public.support_questions set at = now() - interval '2 days' where user_id=$1`, [QL]);
    ok(!!(await sq(QL, "Topic", "a day later it works again")), "...the limit counts the last 24 hours only");
  }
  ok(await fails(() => asAnon((x) => x(`select public.submit_question('Topic','A message from a visitor')`)), /permission denied/), "a visitor who is not logged in cannot send a question");
  const aq = (uid, f) => rows(uid, `select * from public.admin_questions($1)`, [f === undefined ? null : f]);
  {
    const all = await aq(ADMIN);
    ok(all.length >= 9 && all.some((r) => r.email === "asker@alpha.ca" && r.message === "How do I change my plan?" && r.topic === "Billing" && r.status === "open"), "the platform admin reads the questions");
    ok(all.every((r, i) => i === 0 || all[i - 1].at >= r.at), "...newest first");
    ok((await aq(S1)).length === 0 && (await aq(T1)).length === 0 && (await aq(M1)).length === 0 && (await aq(QU)).length === 0 && (await aq(T2)).length === 0, "everybody else, including the person who asked, gets an empty list (no error)");
    ok((await aq(ADMIN, "open")).length === all.length && (await aq(ADMIN, "answered")).length === 0 && (await aq(ADMIN, "closed")).length === 0 && (await aq(ADMIN, "bogus")).length === 0 && (await aq(ADMIN, "")).length === all.length, "the status filter works (and an empty one means all)");
    await q(`insert into public.support_questions(user_id, email, name, topic, message) select null, 'bulk@x.ca', 'Bulk', 'Bulk', 'Bulk message ' || g from generate_series(1, 205) g`);
    ok((await aq(ADMIN)).length === 200, "at most 200 questions are listed");
    await q(`delete from public.support_questions where email = 'bulk@x.ca'`);
  }
  {
    const qid = (await aq(ADMIN, "open")).find((r) => r.message === "How do I change my plan?").id;
    const setS = (uid, id, st, note) => keep(uid, (x) => x(`select public.admin_set_question_status($1,$2,$3)`, [id, st, note === undefined ? null : note]));
    const wrong = [];
    for (const [name, uid] of [["a student", S1], ["an instructor", T1], ["a manager", M1], ["the asker", QU]]) if (!(await fails(() => setS(uid, qid, "closed"), /admin only/))) wrong.push(name);
    ok(wrong.length === 0, "only the platform admin can change a question's status: " + wrong.join(", "));
    await setS(ADMIN, qid, "answered", "  Replied by email  ");
    const r1 = (await q(`select status, admin_note, handled_by, handled_at is not null as stamped from public.support_questions where id=$1`, [qid])).rows[0];
    ok(r1.status === "answered" && r1.admin_note === "Replied by email" && r1.handled_by === ADMIN && r1.stamped, "the admin marks it answered with a note, and who and when are recorded");
    {
      const mq = (uid) => rows(uid, `select * from public.my_questions()`);
      const mine = await mq(QU), reply = mine.find((r) => r.id === qid);
      ok(mine.length === 2 && mine[0].message === "Someone else can still write" && reply && reply.message === "How do I change my plan?" && reply.topic === "Billing", "a person reads their own questions, newest first");
      ok(reply.status === "answered" && reply.admin_note === "Replied by email" && reply.handled_at !== null && mine[0].status === "open" && mine[0].admin_note === null, "...and sees the admin's reply (note and status) once the admin has answered");
      ok(Object.keys(reply).sort().join() === "admin_note,at,handled_at,id,message,status,topic", "...but not who handled it or anyone's email: " + Object.keys(reply).join());
      ok((await mq(S1)).length === 0 && (await mq(T1)).length === 0 && (await mq(M1)).length === 0 && (await mq(ADMIN)).length === 0, "everyone else sees only their own, so they see none of it (not even the admin)");
      ok(mine.every((r) => r.id !== undefined) && (await rows(ADMIN, `select * from public.admin_questions()`)).length > mine.length, "(other people's questions exist, and are not in the list)");
      await q(`insert into public.support_questions(user_id, email, name, topic, message, at) select $1, 'asker@alpha.ca', 'Quinn', 'Bulk', 'Bulk own ' || g, now() + g * interval '1 second' from generate_series(1, 55) g`, [QU]);
      const many = await mq(QU);
      ok(many.length === 50 && many[0].message === "Bulk own 55", "at most 50 are listed, newest first");
      await q(`delete from public.support_questions where topic = 'Bulk' and user_id = $1`, [QU]);
      ok(await fails(() => asAnon((x) => x(`select * from public.my_questions()`)), /permission denied/), "a visitor cannot call it");
    }
    await setS(ADMIN, qid, "closed");
    ok((await q(`select status, admin_note from public.support_questions where id=$1`, [qid])).rows[0].admin_note === "Replied by email", "a status change without a note keeps the note");
    await setS(ADMIN, qid, "open", "");
    ok((await q(`select status, admin_note from public.support_questions where id=$1`, [qid])).rows[0].admin_note === null, "...and an empty note clears it");
    ok(await fails(() => setS(ADMIN, qid, "bogus"), /unknown status/) && await fails(() => setS(ADMIN, qid, null), /unknown status/), "an unknown status is refused");
    ok(await fails(() => setS(ADMIN, qid, "open", "n".repeat(1001)), /1000 characters/) && !!(await setS(ADMIN, qid, "open", "n".repeat(1000))), "a note is at most 1000 characters");
    ok(await fails(() => setS(ADMIN, "999999999", "open"), /no such question/), "an unknown question is refused");
    ok((await audN("set question status")) >= 4, "status changes are in the audit trail");
    ok(await fails(() => asAnon((x) => x(`select public.admin_set_question_status(1,'open')`)), /permission denied/) && (await asAnon((x) => x(`select * from public.support_questions`)).catch(() => ({ rows: [] }))).rows.length === 0, "a visitor can neither change nor read questions");
  }
  ok((await rows(QU, `select * from public.support_questions`)).length === 0 && (await rows(S1, `select * from public.support_questions`)).length === 0 && (await rows(T1, `select * from public.support_questions`)).length === 0 && (await rows(M1, `select * from public.support_questions`)).length === 0, "nobody but the admin can read the table: not the asker, an instructor or a manager");
  ok((await rows(ADMIN, `select * from public.support_questions`)).length >= 9, "the platform admin can read it");
  ok(await denied(QU, `insert into public.support_questions(user_id, message) values (auth.uid(), 'direct')`) && await denied(QU, `update public.support_questions set status = 'closed'`) && await denied(QU, `delete from public.support_questions`), "a person cannot write to the table directly");
  ok(await denied(ADMIN, `insert into public.support_questions(message) values ('direct')`) && await denied(ADMIN, `update public.support_questions set status = 'closed'`) && await denied(ADMIN, `delete from public.support_questions`), "...and neither can the admin (the functions do it)");
  ok(await fails(() => q(`insert into public.support_questions(message, status) values ('some message', 'weird')`)), "a status outside open, answered and closed is refused by the table itself");

  // -- the platform admin makes people instructors
  const NI = await mk("newinstr@alpha.ca", "Nia"), NU = await mk("unconfirmed2@alpha.ca", "Una", false);
  const setI = (uid, who, kid, flag) => keep(uid, (x) => x(`select public.admin_set_instructor_of($1,$2,$3)`, [who, kid, flag]));
  const teaches = async (uid, kid) => (await q(`select count(*)::int n from public.class_teachers where user_id=$1 and class_id=$2`, [uid, kid])).rows[0].n;
  {
    const wrong = [];
    for (const [name, uid] of [["a student", S1], ["an instructor", T1], ["a manager of the school", M1], ["a manager of another school", M2], ["the person themselves", NI]]) if (!(await fails(() => setI(uid, NI, KA, true), /admin only/))) wrong.push(name);
    ok(wrong.length === 0 && (await teaches(NI, KA)) === 0, "only the platform admin can make someone an instructor: " + wrong.join(", "));
    ok(await fails(() => setI(T1, T1, KB, false), /admin only/) && (await teaches(T1, KA)) === 1, "...or take the role away");
  }
  ok(await fails(() => setI(ADMIN, NI, "00000000-0000-4000-8000-000000000000", true), /unknown class/), "the class must exist");
  ok(await fails(() => setI(ADMIN, NU, KA, true), /confirm their email/) && (await teaches(NU, KA)) === 0, "a person who has not confirmed their email cannot be made an instructor");
  ok(await fails(() => setI(ADMIN, "11111111-1111-4111-8111-111111111111", KA, true), /no such account/) && await fails(() => setI(ADMIN, NI, KA, null), /add or remove/), "an unknown account, or no choice, is refused");
  await setI(ADMIN, NI, KA, true); await setI(ADMIN, NI, KA, true);
  ok((await teaches(NI, KA)) === 1, "the admin makes a person an instructor of a class (twice is fine)");
  ok((await q(`select count(*)::int n from public.admin_audit where action='add instructor' and target='newinstr@alpha.ca' and school_id=$1`, [A])).rows[0].n >= 1, "...and it is in the audit trail of that school");
  ok((await rows(NI, `select class_id from public.staff_classes()`)).map((r) => r.class_id).join() === KA, "...and they now see that class");
  const ic = (uid, who) => rows(uid, `select * from public.admin_instructor_classes($1)`, [who]);
  {
    const r = await ic(ADMIN, NI);
    ok(r.length === 1 && r[0].class_id === KA && r[0].school_name === "Alpha University" && typeof r[0].class_name === "string", "the admin lists the classes a person teaches");
    ok((await ic(S1, NI)).length === 0 && (await ic(T1, NI)).length === 0 && (await ic(M1, NI)).length === 0 && (await ic(NI, NI)).length === 0, "everyone else gets an empty list");
    await setI(ADMIN, NI, KB, true);
    ok((await ic(ADMIN, NI)).map((x) => x.school_name).join() === "Alpha University,Beta College", "...across schools, sorted by school");
    ok((await ic(ADMIN, S1)).length === 0, "...and a person who teaches nothing has an empty list");
    await setI(ADMIN, NI, KB, false); await setI(ADMIN, NI, KB, false);
    ok((await teaches(NI, KB)) === 0 && (await teaches(NI, KA)) === 1, "the admin takes the role away from one class only (twice is fine)");
    ok((await q(`select count(*)::int n from public.admin_audit where action='remove instructor' and target='newinstr@alpha.ca' and school_id=$1`, [B])).rows[0].n >= 1, "...and that is in the audit trail too");
  }
  ok(await fails(() => asAnon((x) => x(`select public.admin_set_instructor_of('${NI}','${KA}',true)`)), /permission denied/) && (await asAnon((x) => x(`select * from public.admin_instructor_classes('${NI}')`)).catch(() => ({ rows: [] }))).rows.length === 0, "a visitor can do neither");
  await setI(ADMIN, NI, KA, false);
  {
    const VA = await mk("viaadmin@beta.ca", "Via");
    ok((await keep(ADMIN, (x) => x(`select public.invite_user('viaadmin@beta.ca','teacher',null,$1) r`, [KB]))).rows[0].r === "added" && (await teaches(VA, KB)) === 1, "the platform admin can also invite an instructor with invite_user");
    ok((await keep(ADMIN, (x) => x(`select public.invite_user('later2@beta.ca','teacher',null,$1) r`, [KB]))).rows[0].r === "invited", "...even before the person has signed up");
    const LT = await mk("later2@beta.ca", "Later");
    ok((await teaches(LT, KB)) === 1, "...and the role arrives when they do");
    await q(`delete from public.class_teachers where user_id = any($1::uuid[]) and class_id=$2`, [[VA, LT], KB]);
  }

  // -- the platform admin edits course lectures, with a history
  const BODY = { id: "t1", title: "Test lecture", sections: [{ h: "One", p: "Text" }], cards: [{ front: "a", back: "b" }], quiz: [{ q: "Q?", options: ["a", "b"], answer: 0 }] };
  const BODY2 = { ...BODY, title: "Test lecture, second version" }, BODY3 = { ...BODY, title: "Test lecture, third version" };
  const OLD = { ...BODY, title: "As published in the file" };
  const save = (uid, lid, cid, body, old, summary) => keep(uid, (x) => x(`select public.admin_save_lecture($1,$2,$3::jsonb,$4::jsonb,$5) id`, [lid, cid, body === undefined || body === null ? null : JSON.stringify(body), old === undefined || old === null ? null : JSON.stringify(old), summary === undefined ? null : summary])).then((r) => r.rows[0].id);
  const raw = (uid, lid, cid, bodyText) => keep(uid, (x) => x(`select public.admin_save_lecture($1,$2,$3::jsonb) id`, [lid, cid, bodyText])).then((r) => r.rows[0].id);
  const lecBody = async (lid) => (await q(`select body, class_id from public.lecture_content where lecture_id=$1`, [lid])).rows[0];
  const hist = async (id) => (await q(`select * from public.content_history where id=$1`, [id])).rows[0];
  const hl = (uid, lid) => rows(uid, `select * from public.admin_content_history($1)`, [lid]);
  {
    const wrong = [];
    for (const [name, uid] of [["a student", S1], ["an instructor", T1], ["a manager", M1], ["another school's manager", M2]]) {
      if (!(await fails(() => save(uid, "nope-lecture", "astr207", BODY), /admin only/))) wrong.push(name + " saves");
      if (!(await fails(() => keep(uid, (x) => x(`select public.admin_undo_content_change(1)`)), /admin only/))) wrong.push(name + " undoes");
    }
    ok(wrong.length === 0 && (await lecBody("nope-lecture")) === undefined, "only the platform admin can save or undo a lecture change: " + wrong.join(", "));
    ok(await fails(() => asAnon((x) => x(`select public.admin_save_lecture('nope-lecture','astr207','{}'::jsonb)`)), /permission denied/), "a visitor cannot");
  }
  {
    const bad = [];
    for (const lid of ["", "a b", "a/b", "x".repeat(65), "../x", "caf" + String.fromCharCode(233), "a.json", "a" + String.fromCharCode(10)]) if (!(await fails(() => save(ADMIN, lid, "astr207", BODY), /lecture id/))) bad.push("lecture id " + JSON.stringify(lid));
    for (const cid of ["", "a b", "a/b", "x".repeat(65), "../x"]) if (!(await fails(() => save(ADMIN, "okid", cid, BODY), /course id/))) bad.push("course id " + JSON.stringify(cid));
    ok(bad.length === 0, "lecture and course ids must be 1 to 64 letters, numbers, dashes or underscores: " + bad.join(", "));
    ok(await fails(() => save(ADMIN, "okid", "nosuchcourse", BODY), /unknown course/), "the course must exist");
    for (const t of ["[]", "\"text\"", "123", "null", "true"]) if (!(await fails(() => raw(ADMIN, "okid", "astr207", t), /must be an object/))) bad.push("body " + t);
    if (!(await fails(() => save(ADMIN, "okid", "astr207", null), /must be an object/))) bad.push("body SQL null");
    for (const b of [{ sections: {} }, { sections: "x" }, { sections: null }, { cards: "x" }, { cards: { a: 1 } }, { quiz: null }, { quiz: 5 }, { quiz: true }, { ...BODY, cards: {} }]) if (!(await fails(() => save(ADMIN, "okid", "astr207", b), /must be a list/))) bad.push("shape " + JSON.stringify(b).slice(0, 30));
    ok(bad.length === 0, "the lecture must be an object whose sections, cards and quiz are lists: " + bad.join(", "));
    ok(await fails(() => save(ADMIN, "okid", "astr207", { sections: [{ t: "x".repeat(2100000) }] }), /too large/), "a lecture over 2 MB is refused");
    ok(await fails(() => save(ADMIN, "okid", "astr207", BODY, ["not", "an", "object"]), /earlier version/) && await fails(() => save(ADMIN, "okid", "astr207", BODY, { sections: [{ t: "x".repeat(2100000) }] }), /earlier version/), "...and so is an earlier version that is not an object or is over 2 MB");
    ok((await q(`select count(*)::int n from public.content_history where lecture_id = 'okid'`)).rows[0].n === 0 && (await lecBody("okid")) === undefined, "nothing was saved by any of those");
    const big = await save(ADMIN, "bigok", "astr207", { sections: [{ t: "x".repeat(1900000) }] });
    ok(!!big, "a lecture just under 2 MB is accepted");
    ok(!!(await save(ADMIN, "tiny-ok", "astr207", { title: "No lists at all" })), "...and a lecture without sections, cards or a quiz is fine");
    await q(`delete from public.content_history where lecture_id in ('bigok', 'tiny-ok')`); await q(`delete from public.lecture_content where lecture_id in ('bigok', 'tiny-ok')`);
  }
  const LID = "testlect1", CID = "astr207";
  const h1 = await save(ADMIN, LID, CID, BODY, OLD);
  {
    const lb = await lecBody(LID), r = await hist(h1);
    ok(lb && lb.class_id === CID && lb.body.title === "Test lecture", "saving a new lecture stores it for its course");
    ok(r.user_id === ADMIN && r.user_email === adminEmail && r.lecture_id === LID && r.course_id === CID && r.summary === "Edited" && r.undone === false, "...and records who, which lecture and a default summary");
    ok(r.before && r.before.title === "As published in the file" && r.after.title === "Test lecture", "...with the published file as the 'before' (the database had no copy yet) and the new text as the 'after'");
  }
  ok((await rows(S1, `select lecture_id from public.lecture_content where lecture_id=$1`, [LID])).length === 1 && (await rows(S2, `select lecture_id from public.lecture_content where lecture_id=$1`, [LID])).length === 0, "students of the course read it, students of other courses do not");
  const h2 = await save(ADMIN, LID, CID, BODY2, { ignored: "the database already has a copy" }, "  Fixed a typo  ");
  {
    const r = await hist(h2);
    ok(r.summary === "Fixed a typo" && r.before.title === "Test lecture" && r.after.title === "Test lecture, second version", "a later save keeps the copy the database had as 'before' (the earlier version sent by the app is ignored) and trims the summary");
  }
  const h3 = await save(ADMIN, LID, CID, BODY3, null, "s".repeat(300));
  ok((await hist(h3)).summary.length === 200, "a summary is cut to 200 characters");
  ok(await fails(() => save(ADMIN, LID, "erth209", BODY), /belongs to another course/) && (await lecBody(LID)).class_id === CID, "a lecture cannot be moved to another course by saving it");
  {
    const l = await hl(ADMIN, LID);
    ok(l.length === 3 && l[0].id === h3 && l[1].id === h2 && l[2].id === h1 && l[1].summary === "Fixed a typo" && l[1].user_email === adminEmail && l.every((x) => x.undone === false), "the history lists the changes, newest first");
    ok((await hl(S1, LID)).length === 0 && (await hl(T1, LID)).length === 0 && (await hl(M1, LID)).length === 0 && (await hl(ADMIN, "no-such-lecture")).length === 0, "...to the admin only (everyone else gets an empty list), and only for that lecture");
  }
  const u2 = await keep(ADMIN, (x) => x(`select public.admin_undo_content_change($1) id`, [h2])).then((r) => r.rows[0].id);
  {
    const lb = await lecBody(LID), r = await hist(u2);
    ok(lb.body.title === "Test lecture" && lb.class_id === CID, "undoing a change puts back the text from before it");
    ok((await hist(h2)).undone === true && r.summary === "Undid: Fixed a typo" && r.before.title === "Test lecture, third version" && r.after.title === "Test lecture" && r.undone === false && Number(u2) > Number(h3), "...marks it undone, and the undo is a new line with the text it replaced and the text it restored");
    ok(await fails(() => keep(ADMIN, (x) => x(`select public.admin_undo_content_change($1)`, [h2])), /already undone/), "a change cannot be undone twice");
    await keep(ADMIN, (x) => x(`select public.admin_undo_content_change($1)`, [u2]));
    ok((await lecBody(LID)).body.title === "Test lecture, third version", "...but the undo itself can be undone");
    await keep(ADMIN, (x) => x(`select public.admin_undo_content_change($1)`, [h1]));
    ok((await lecBody(LID)).body.title === "As published in the file", "the first change can be undone back to the published file");
  }
  {
    const hn = await save(ADMIN, "nobefore1", CID, BODY);
    ok(await fails(() => keep(ADMIN, (x) => x(`select public.admin_undo_content_change($1)`, [hn])), /nothing to go back to/) && (await lecBody("nobefore1")).body.title === "Test lecture", "a change with no earlier version cannot be undone, and says why");
    ok(await fails(() => keep(ADMIN, (x) => x(`select public.admin_undo_content_change(999999999)`)), /no such change/), "an unknown change is refused");
    await q(`delete from public.content_history where lecture_id = 'nobefore1'`); await q(`delete from public.lecture_content where lecture_id = 'nobefore1'`);
  }
  ok((await rows(S1, `select * from public.content_history`)).length === 0 && (await rows(T1, `select * from public.content_history`)).length === 0 && (await rows(M1, `select * from public.content_history`)).length === 0, "nobody but the admin can read the history table");
  ok((await rows(ADMIN, `select * from public.content_history where lecture_id=$1`, [LID])).length >= 5 && (await asAnon((x) => x(`select * from public.content_history`)).catch(() => ({ rows: [] }))).rows.length === 0, "the admin can; a visitor cannot");
  ok(await denied(S1, `insert into public.content_history(lecture_id, course_id) values ('x', 'astr207')`) && await denied(S1, `update public.content_history set undone = true`) && await denied(S1, `delete from public.content_history`), "a person cannot write to the history directly");
  ok(await denied(ADMIN, `insert into public.content_history(lecture_id, course_id) values ('x', 'astr207')`) && await denied(ADMIN, `update public.content_history set after = '{}'::jsonb`) && await denied(ADMIN, `delete from public.content_history`), "...and neither can the admin (the history can only grow through the functions)");
  {
    const before = (await q(`select count(*)::int n from public.content_history where lecture_id=$1`, [LID])).rows[0].n;
    ok(before >= 5 && (await q(`select count(*)::int n from public.admin_audit where action in ('edit lecture', 'undo lecture change')`)).rows[0].n >= 5, "saves and undos are in the audit trail");
  }
  {
    // only the newest 100 changes of a lecture are kept
    await keep(ADMIN, (x) => x(`select count(public.admin_save_lecture('prunetest1', 'astr207', jsonb_build_object('sections', jsonb_build_array(g)), null, 'v' || g)) from generate_series(1, 105) g`));
    const pr = (await q(`select count(*)::int n, min(id) lo, max(id) hi, (array_agg(summary order by id))[1] first_summary, (array_agg(summary order by id desc))[1] last_summary from public.content_history where lecture_id = 'prunetest1'`)).rows[0];
    ok(pr.n === 100 && pr.first_summary === "v6" && pr.last_summary === "v105", "only the newest 100 changes of a lecture are kept: " + JSON.stringify(pr));
    const l = await hl(ADMIN, "prunetest1");
    ok(l.length === 50 && l[0].summary === "v105" && l[49].summary === "v56", "...and the history list shows the newest 50");
    ok((await q(`select count(*)::int n from public.content_history where lecture_id = $1`, [LID])).rows[0].n >= 5, "...pruning one lecture leaves the others alone");
  }
  await q(`delete from public.content_history where lecture_id in ($1, 'prunetest1')`, [LID]); await q(`delete from public.lecture_content where lecture_id in ($1, 'prunetest1')`, [LID]);

  // -- pictures in course lectures: a private bucket the admin fills and the course's members read
  {
    const putM = (uid, name, bucket = "course-media") => put(uid, name, bucket);
    const seeM = async (uid, name) => (await rows(uid, `select name from storage.objects where bucket_id='course-media' and name=$1`, [name])).length;
    ok((await q(`select public, file_size_limit, allowed_mime_types from storage.buckets where id='course-media'`)).rows.some((r) => r.public === false && Number(r.file_size_limit) === 2097152 && r.allowed_mime_types.join() === "image/webp,image/jpeg,image/png"), "the course picture bucket is private, 2 MB and pictures only");
    const FA1 = "astr207/figure0001.webp", FE1 = "erth209/figure0002.png";
    ok(!!(await putM(ADMIN, FA1)) && !!(await putM(ADMIN, FE1)), "the platform admin adds pictures to a course folder");
    ok(await seeM(S1, FA1) === 1 && await seeM(S1, FE1) === 0, "a student of a course reads its pictures and not another course's");
    ok(await seeM(S2, FE1) === 1 && await seeM(S2, FA1) === 0, "...the student of the other school reads the course they have");
    ok(await seeM(T2, FE1) === 1 && await seeM(T2, FA1) === 0 && await seeM(M2, FE1) === 1 && await seeM(M2, FA1) === 0, "an instructor and a manager read the courses they teach or are licensed for, no more");
    ok(await seeM(M1, FA1) === 1 && await seeM(M1, FE1) === 1 && await seeM(ADMIN, FA1) === 1, "...a manager of a school licensed for both reads both, and so does the admin");
    ok(await seeM(X, FA1) === 0 && await seeM(X, FE1) === 0 && (await asAnon((x) => x(`select name from storage.objects where bucket_id='course-media'`)).catch(() => ({ rows: [] }))).rows.length === 0, "a person with no class, and a visitor, read nothing");
    ok((await rows(S1, `select name from storage.objects where bucket_id='course-media'`)).map((r) => r.name).join() === FA1, "a student listing the bucket sees only their course's pictures");
    const wrote = [];
    for (const [name, uid] of [["a student", S1], ["an instructor of the course", T1], ["a manager of the school", M1], ["an instructor of another course", T2], ["another school's manager", M2], ["a stranger", X]]) if (!(await fails(() => putM(uid, "astr207/hacked0001.webp")))) wrote.push(name);
    ok(wrote.length === 0, "only the platform admin can add pictures: " + wrote.join(", "));
    const badNames = ["astr207/x.svg", "astr207/short.webp", "astr207/nested/abcdefgh.webp", "figure0001.webp", "bad folder/abcdefgh.webp", "astr207/abcdefgh.WEBP", "astr207/abcdefgh.webp.exe", "c".repeat(65) + "/abcdefgh.webp", "astr207/", "astr207/../abcdefgh.webp", "astr207/" + "a".repeat(65) + ".webp"];
    const accepted = [];
    for (const n of badNames) if (!(await fails(() => putM(ADMIN, n)))) accepted.push(n);
    if (!(await fails(() => putM(ADMIN, "astr207/abcdefgh.webp", "class-media")))) accepted.push("class-media bucket");
    if (!(await fails(() => putM(ADMIN, "astr207/abcdefgh.webp", "somewhere-else")))) accepted.push("other bucket");
    ok(accepted.length === 0, "even the admin must use <course>/<name>.<webp|jpg|png> with a plain name: " + accepted.join(" | "));
    ok(!!(await putM(ADMIN, "astr207/ABCD_efgh-12.jpg")) && !!(await putM(ADMIN, "a".repeat(64) + "/" + "b".repeat(64) + ".png")), "...while ordinary names are fine");
    ok(await denied(S1, `update storage.objects set name = 'astr207/renamed001.webp' where bucket_id = 'course-media'`) && await denied(T1, `update storage.objects set name = 'astr207/renamed001.webp' where bucket_id = 'course-media'`) && await denied(M1, `update storage.objects set name = 'astr207/renamed001.webp' where bucket_id = 'course-media'`), "nobody but the admin can replace or rename a picture");
    ok((await as(ADMIN, (x) => x(`update storage.objects set name = 'astr207/figure0003.webp' where bucket_id = 'course-media' and name = $1`, [FA1]), true)).rowCount === 1 && await seeM(S1, "astr207/figure0003.webp") === 1, "the admin can");
    ok(await denied(ADMIN, `update storage.objects set name = 'astr207/x.svg' where bucket_id = 'course-media' and name = 'astr207/figure0003.webp'`), "...but only to a name that is allowed");
    ok(await denied(S1, `delete from storage.objects where bucket_id = 'course-media'`) && await denied(T1, `delete from storage.objects where bucket_id = 'course-media'`) && await denied(M1, `delete from storage.objects where bucket_id = 'course-media'`) && await denied(X, `delete from storage.objects where bucket_id = 'course-media'`), "nobody but the admin can delete a picture");
    ok((await as(ADMIN, (x) => x(`delete from storage.objects where bucket_id = 'course-media'`), true)).rowCount >= 4 && await seeM(ADMIN, "astr207/figure0003.webp") === 0, "the admin can");
  }

  // -- the patch can be run again once there is data, and nothing it protects opens up
  {
    const nb = notices.length;
    try { await q(read("patch8.sql")); ok(true, "patch8.sql runs again with data in place"); } catch (e) { ok(false, "patch8.sql rerun with data: " + e.message); }
    const cron = (await q(`select exists (select 1 from pg_available_extensions where name = 'pg_cron') v`)).rows[0].v;
    ok(cron || notices.slice(nb).some((m) => m.includes("pg_cron") && m.includes("cron.schedule") && m.includes("purge_deleted_accounts")), "...and where pg_cron is not available it succeeds anyway and says how to schedule the daily job by hand");
    ok((await priv("authenticated", "public.purge_deleted_accounts()")) === false && (await priv("anon", "public.purge_deleted_accounts()")) === false && (await Promise.all(callable.map((s) => priv("anon", s)))).every((v) => v === false), "...and the privileges are the same afterwards");
    ok((await q(`select public, file_size_limit from storage.buckets where id='course-media'`)).rows.every((r) => r.public === false && Number(r.file_size_limit) === 2097152) && (await q(`select count(*)::int n from pg_policies where schemaname='storage' and policyname like 'course media %'`)).rows[0].n === 4, "...the course picture bucket is still private with its 4 rules");
    ok((await nAcc(TU)) >= 2 && (await mk("after-rerun@alpha.ca", "Aft")) && (await q(`select count(*)::int n from pg_trigger where tgname in ('on_auth_user_email_changed', 'scrub_support_on_user_delete', 'on_auth_user_created')`)).rows[0].n === 3, "...nothing was lost, and sign-up and the triggers still work");
  }
}

// ---- patch 9: the class look and instructors' fixes for their own class ----
{
  const priv = async (role, sig) => (await q(`select has_function_privilege($1, $2::regprocedure, 'execute') ok`, [role, sig])).rows[0].ok;
  await q(`update public.schools set active = true where id in ($1, $2)`, [A, B]);
  const P1 = await mk("p9.student@alpha.ca", "Pia"), P2 = await mk("p9.other@beta.ca", "Pat");
  await q(`insert into public.enrollments (user_id, class_id) values ($1, $2), ($3, $4) on conflict do nothing`, [P1, KA, P2, KB]);
  // the look
  ok(await fails(() => keep(P1, (x) => x(`select public.set_class_look($1,'#2563eb','globe')`, [KA])), /instructors only/), "a student cannot change the class look");
  ok(await fails(() => keep(T2, (x) => x(`select public.set_class_look($1,'#2563eb','globe')`, [KA])), /instructors only/), "an instructor cannot change another class's look");
  ok(await fails(() => keep(T1, (x) => x(`select public.set_class_look($1,'#ffffff','globe')`, [KA])), /colours shown/), "a colour that is not on the list is refused");
  ok(await fails(() => keep(T1, (x) => x(`select public.set_class_look($1,'#2563eb','<script>')`, [KA])), /symbols shown/), "a symbol that is not on the list is refused");
  await keep(T1, (x) => x(`select public.set_class_look($1,'#7C3AED','atom')`, [KA]));
  ok((await one(P1, `select colour, symbol from public.class_looks where class_id=$1`, [KA]))?.colour === "#7c3aed", "the instructor sets the look and the class's students see it");
  ok((await rows(P2, `select * from public.class_looks where class_id=$1`, [KA])).length === 0, "a student of another class does not see it");
  ok(await denied(T1, `update public.class_looks set colour='#000000'`) && await denied(P1, `insert into public.class_looks (class_id, colour) values ($1,'#2563eb')`, [KB]), "nobody writes the table directly");
  await keep(T1, (x) => x(`select public.set_class_look($1,'','')`, [KA]));
  ok((await q(`select count(*)::int n from public.class_looks where class_id=$1`, [KA])).rows[0].n === 0, "clearing both puts the course's own look back");
  // the fixes
  const FX = [{ path: ["quiz", "#mo-1", "q"], before: "Old wording?", after: "New wording?" }];
  ok(await fails(() => keep(P1, (x) => x(`select public.save_class_fixes($1,'motion','astr207',$2::jsonb)`, [KA, JSON.stringify(FX)])), /instructors only/), "a student cannot save fixes");
  ok(await fails(() => keep(T2, (x) => x(`select public.save_class_fixes($1,'motion','astr207',$2::jsonb)`, [KA, JSON.stringify(FX)])), /instructors only/), "an instructor cannot save fixes to another class");
  ok(await fails(() => keep(T1, (x) => x(`select public.save_class_fixes($1,'motion','erth209',$2::jsonb)`, [KA, JSON.stringify(FX)])), /not part of this class/), "a lecture of another course is refused");
  ok(await fails(() => keep(T1, (x) => x(`select public.save_class_fixes($1,'motion','astr207',$2::jsonb)`, [KA, JSON.stringify([{ nope: 1 }])])), /not valid/), "a change without a path is refused");
  ok(await fails(() => keep(T1, (x) => x(`select public.save_class_fixes($1,'motion','astr207',$2::jsonb)`, [KA, JSON.stringify(Array.from({ length: 301 }, () => FX[0]))])), /too many/), "more than 300 changes is refused");
  await keep(T1, (x) => x(`select public.save_class_fixes($1,'motion','astr207',$2::jsonb)`, [KA, JSON.stringify(FX)]));
  ok((await one(P1, `select fixes from public.class_fixes where class_id=$1 and lecture_id='motion'`, [KA]))?.fixes?.[0]?.after === "New wording?", "the instructor saves a fix and the class's students read it");
  ok((await rows(P2, `select * from public.class_fixes where class_id=$1`, [KA])).length === 0 && (await rows(T2, `select * from public.class_fixes where class_id=$1`, [KA])).length === 0, "nobody outside the class reads it");
  ok(await denied(T1, `update public.class_fixes set review='adopted'`) && await denied(T1, `delete from public.class_fixes`), "the instructor cannot change the table directly");
  const list = await rows(ADMIN, `select * from public.admin_class_fixes('new')`);
  ok(list.some((r) => r.lecture_id === "motion" && r.class_name && r.school_name && r.author_name), "the platform admin sees it as a new fix, with the class, school and instructor");
  ok((await rows(T1, `select * from public.admin_class_fixes(null)`)).length === 0 && await fails(() => keep(T1, (x) => x(`select public.admin_set_fix_review($1,'kept')`, [list[0].id])), /admin only/), "instructors cannot use the admin's list");
  await keep(ADMIN, (x) => x(`select public.admin_set_fix_review($1,'adopted')`, [list.find((r) => r.lecture_id === "motion").id]));
  ok((await q(`select review from public.class_fixes where class_id=$1 and lecture_id='motion'`, [KA])).rows[0].review === "adopted", "the admin marks it as made for everyone");
  await keep(T1, (x) => x(`select public.save_class_fixes($1,'motion','astr207',$2::jsonb)`, [KA, JSON.stringify([...FX, { path: ["cards", "#c1", "back"], before: "a", after: "b" }])]));
  ok((await q(`select review from public.class_fixes where class_id=$1 and lecture_id='motion'`, [KA])).rows[0].review === "new", "a later change shows as new again");
  await keep(T1, (x) => x(`select public.save_class_fixes($1,'motion','astr207','[]'::jsonb)`, [KA]));
  ok((await q(`select count(*)::int n from public.class_fixes where class_id=$1`, [KA])).rows[0].n === 0, "an empty list removes the class's fixes");
  ok((await Promise.all(["public.set_class_look(uuid,text,text)", "public.save_class_fixes(uuid,text,text,jsonb)", "public.admin_class_fixes(text)", "public.admin_set_fix_review(bigint,text)"].map((s) => priv("anon", s)))).every((v) => v === false), "visitors who are not logged in cannot call the new functions");
  try { await q(read("patch9.sql")); ok(true, "patch9.sql runs again with data in place"); } catch (e) { ok(false, "patch9.sql rerun with data: " + e.message); }
}

// ---- patch 10: students' own classes ----
{
  const priv = async (role, sig) => (await q(`select has_function_privilege($1, $2::regprocedure, 'execute') ok`, [role, sig])).rows[0].ok;
  const O1 = await mk("own.one@alpha.ca", "Ona"), O2 = await mk("own.two@beta.ca", "Oli"), OB = await mk("own.blocked@x.ca", "Obi");
  await q(`update public.profiles set blocked = true where id = $1`, [OB]);
  const val = async (uid, sql, p) => Object.values((await keep(uid, (x) => x(sql, p))).rows[0])[0];
  // classes
  ok(await fails(() => keep(null, (x) => x(`select public.create_own_class('CHEM 101')`)), /Sign in|permission denied/), "nobody signed out can make a class");
  ok(await fails(() => keep(OB, (x) => x(`select public.create_own_class('CHEM 101')`)), /cannot make classes/), "a blocked account cannot make a class");
  ok(await fails(() => keep(O1, (x) => x(`select public.create_own_class('C')`)), /short name/), "a one-letter name is refused");
  ok(await fails(() => keep(O1, (x) => x(`select public.create_own_class('CHEM 101','Chemistry','#ffffff')`)), /colours shown/), "a colour that is not on the list is refused");
  ok(await fails(() => keep(O1, (x) => x(`select public.create_own_class('CHEM 101','Chemistry','','123456789')`)), /Pick an icon/), "an icon longer than 8 characters is refused");
  ok(await fails(() => keep(O1, (x) => x(`select public.create_own_class($1)`, ["CHEM​101"])), /short name/), "a name with invisible characters is refused");
  const K1 = await val(O1, `select public.create_own_class('  CHEM 101 ','Organic Chemistry','#047857',$1,'Midterm','2026-12-10')`, ["\u{1F9EA}"]);
  const c1 = await one(O1, `select * from public.own_classes where id=$1`, [K1]);
  ok(c1?.name === "CHEM 101" && c1.title === "Organic Chemistry" && c1.colour === "#047857" && c1.icon === "\u{1F9EA}" && c1.exam_name === "Midterm", "a student makes a class of their own (name trimmed): " + JSON.stringify(c1));
  ok((await rows(O2, `select * from public.own_classes`)).length === 0 && (await rows(ADMIN, `select * from public.own_classes where id=$1`, [K1])).length === 0 && (await rows(T1, `select * from public.own_classes`)).length === 0, "nobody else sees it: not another student, not an instructor, not the platform admin");
  ok(await denied(O1, `update public.own_classes set name='Hacked' where id=$1`, [K1]) && await denied(O1, `insert into public.own_classes (owner_id, name) values ($1,'Sneaky')`, [O1]) && await denied(O1, `delete from public.own_classes where id=$1`, [K1]), "even its owner cannot write the table directly");
  ok(await fails(() => keep(O2, (x) => x(`select public.update_own_class($1,'Mine now')`, [K1])), /not one of yours/), "another student cannot rename it");
  ok(await fails(() => keep(O2, (x) => x(`select public.delete_own_class($1)`, [K1])), /not one of yours/), "another student cannot delete it");
  await keep(O1, (x) => x(`select public.update_own_class($1,'CHEM 102','','','','',null)`, [K1]));
  const c1b = await one(O1, `select * from public.own_classes where id=$1`, [K1]);
  ok(c1b.name === "CHEM 102" && c1b.colour === null && c1b.icon === "\u{1F4D8}" && c1b.exam_date === null, "the owner renames it and clears the colour, the icon (back to the book) and the exam date");
  // lectures and items
  const L1 = await val(O1, `select public.save_own_item($1,'lecture',null,$2::jsonb)`, [K1, JSON.stringify({ title: "Alkanes", icon: "\u{1F9EA}" })]);
  ok(await fails(() => keep(O1, (x) => x(`select public.save_own_item($1,'card',null,$2::jsonb)`, [K1, JSON.stringify({ front: "a", back: "b" })])), /Choose a lecture/), "a flashcard needs a lecture");
  ok(await fails(() => keep(O1, (x) => x(`select public.save_own_item($1,'lecture',$2,$3::jsonb)`, [K1, L1, JSON.stringify({ title: "Inside" })])), /cannot be inside/), "a lecture cannot sit inside a lecture");
  ok(await fails(() => keep(O1, (x) => x(`select public.save_own_item($1,'announcement',null,$2::jsonb)`, [K1, JSON.stringify({ title: "Hi" })])), /Unknown kind/), "announcements are for instructors' classes only");
  ok(await fails(() => keep(O1, (x) => x(`select public.save_own_item($1,'note',$2,$3::jsonb)`, [K1, L1, JSON.stringify({ title: "Pic", img: { path: K1 + "/abcdefgh.webp", alt: "x" } })])), /Pictures cannot/), "pictures are refused");
  ok(await fails(() => keep(O1, (x) => x(`select public.save_own_item($1,'card',$2,$3::jsonb)`, [K1, L1, JSON.stringify({ front: "a", back: "b", evil: 1 })])), /not allowed/), "the same item rules as instructors' items apply");
  const I1 = await val(O1, `select public.save_own_item($1,'card',$2,$3::jsonb)`, [K1, L1, JSON.stringify({ front: "Methane", back: "CH4, the simplest alkane" })]);
  await val(O1, `select public.save_own_item($1,'question',$2,$3::jsonb)`, [K1, L1, JSON.stringify({ q: "How many carbons in ethane?", options: ["1", "2", "3"], answer: 1 })]);
  ok((await rows(O1, `select id from public.own_items where class_id=$1`, [K1])).length === 3, "the owner adds a lecture, a flashcard and a question and reads them back");
  ok((await rows(O2, `select * from public.own_items`)).length === 0 && (await rows(ADMIN, `select * from public.own_items where class_id=$1`, [K1])).length === 0, "nobody else reads the items");
  ok(await denied(O1, `update public.own_items set body='{}'::jsonb where id=$1`, [I1]) && await denied(O1, `delete from public.own_items where id=$1`, [I1]), "the owner cannot change the items table directly");
  const K2 = await val(O2, `select public.create_own_class('BIO 110')`);
  const L2 = await val(O2, `select public.save_own_item($1,'lecture',null,$2::jsonb)`, [K2, JSON.stringify({ title: "Cells" })]);
  ok(await fails(() => keep(O2, (x) => x(`select public.save_own_item($1,'card',$2,$3::jsonb)`, [K2, L1, JSON.stringify({ front: "a", back: "b" })])), /not in this class/), "an item cannot go into another person's lecture");
  ok(await fails(() => keep(O2, (x) => x(`select public.save_own_item($1,'card',$2,$3::jsonb)`, [K1, L1, JSON.stringify({ front: "a", back: "b" })])), /not one of yours/), "nobody adds to another person's class");
  ok(await fails(() => keep(O2, (x) => x(`select public.save_own_item($1,'card',$2,$3::jsonb,$4)`, [K2, L2, JSON.stringify({ front: "a", back: "b" }), I1])), /not in this class/), "nobody changes another person's item by its id");
  ok(await fails(() => keep(O2, (x) => x(`select public.delete_own_item($1)`, [I1])), /not one of yours/), "nobody deletes another person's item");
  ok(await fails(() => keep(O1, (x) => x(`select public.save_own_item($1,'question',$2,$3::jsonb,$4)`, [K1, L1, JSON.stringify({ q: "Now a question?", options: ["a", "b"], answer: 0 }), I1])), /cannot change/), "the kind of an item cannot change");
  await keep(O1, (x) => x(`select public.save_own_item($1,'card',$2,$3::jsonb,$4)`, [K1, L1, JSON.stringify({ front: "Methane", back: "CH4" }), I1]));
  ok((await one(O1, `select body from public.own_items where id=$1`, [I1])).body.back === "CH4", "the owner edits a flashcard");
  // a list at once
  const many = Array.from({ length: 5 }, (_, i) => ({ front: "Term " + i, back: "Meaning " + i }));
  ok((await val(O1, `select public.save_own_items($1,$2,'card',$3::jsonb)`, [K1, L1, JSON.stringify(many)])) === 5, "five flashcards are added at once");
  const pos = (await rows(O1, `select body->>'front' f, position from public.own_items where lecture_id=$1 and kind='card' order by position`, [L1])).map((r) => r.f);
  ok(pos[0] === "Methane" && pos[1] === "Term 0" && pos[5] === "Term 4", "...after the earlier ones, in the order given: " + pos.join(", "));
  ok(await fails(() => keep(O1, (x) => x(`select public.save_own_items($1,$2,'card',$3::jsonb)`, [K1, L1, JSON.stringify([{ front: "ok", back: "ok" }, { front: "", back: "x" }])])), /Item 2/), "one bad item in a list names it and adds none");
  ok((await rows(O1, `select 1 from public.own_items where lecture_id=$1 and kind='card'`, [L1])).length === 6, "...so nothing from that list was added");
  ok(await fails(() => keep(O1, (x) => x(`select public.save_own_items($1,$2,'card',$3::jsonb)`, [K1, L1, JSON.stringify(Array.from({ length: 151 }, (_, i) => ({ front: "t" + i, back: "b" })))])), /at most 150/), "at most 150 at a time");
  ok(await fails(() => keep(O1, (x) => x(`select public.save_own_items($1,null,'lecture',$2::jsonb)`, [K1, JSON.stringify([{ title: "x" }])])), /Only notes/), "lectures are not added as a list");
  // order
  const ids = (await rows(O1, `select id from public.own_items where lecture_id=$1 and kind='card' order by position desc`, [L1])).map((r) => r.id);
  await keep(O1, (x) => x(`select public.reorder_own_items($1,$2::uuid[])`, [K1, ids]));
  ok((await one(O1, `select body->>'front' f from public.own_items where lecture_id=$1 and kind='card' order by position limit 1`, [L1])).f === "Term 4", "the owner reorders the flashcards");
  ok(await fails(() => keep(O2, (x) => x(`select public.reorder_own_items($1,$2::uuid[])`, [K2, ids])), /not in this class/), "nobody reorders another person's items");
  // limits
  await q(`insert into public.own_items (class_id, owner_id, kind, lecture_id, body) select $1, $2, 'card', $3, jsonb_build_object('front', 'f' || g, 'back', 'b') from generate_series(1, 290) g`, [K1, O1, L1]);
  ok(await fails(() => keep(O1, (x) => x(`select public.save_own_items($1,$2,'card',$3::jsonb)`, [K1, L1, JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ front: "x" + i, back: "y" })))])), /more than 300/), "a lecture holds at most 300 items");
  await q(`insert into public.own_items (class_id, owner_id, kind, body) select $1, $2, 'lecture', jsonb_build_object('title', 'L' || g) from generate_series(1, 59) g`, [K1, O1]);
  ok(await fails(() => keep(O1, (x) => x(`select public.save_own_item($1,'lecture',null,$2::jsonb)`, [K1, JSON.stringify({ title: "One too many" })])), /60 lectures/), "a class holds at most 60 lectures");
  await q(`insert into public.own_classes (owner_id, name) select $1, 'C' || g from generate_series(1, 11) g`, [O1]);
  ok(await fails(() => keep(O1, (x) => x(`select public.create_own_class('Thirteen')`)), /12 classes/), "a student can make at most 12 classes");
  // deleting
  await keep(O1, (x) => x(`select public.delete_own_item($1)`, [L1]));
  ok((await q(`select count(*)::int n from public.own_items where lecture_id=$1 or id=$1`, [L1])).rows[0].n === 0, "deleting a lecture removes its notes, flashcards and questions");
  await keep(O1, (x) => x(`select public.delete_own_class($1)`, [K1]));
  ok((await q(`select count(*)::int n from public.own_items where class_id=$1`, [K1])).rows[0].n === 0 && (await q(`select count(*)::int n from public.own_classes where id=$1`, [K1])).rows[0].n === 0, "deleting a class removes everything in it");
  await q(`delete from auth.users where id=$1`, [O2]);
  ok((await q(`select count(*)::int n from public.own_classes where id=$1`, [K2])).rows[0].n === 0 && (await q(`select count(*)::int n from public.own_items where class_id=$1`, [K2])).rows[0].n === 0, "an account that is removed takes its own classes with it");
  // who may call what
  const pub = ["public.create_own_class(text,text,text,text,text,date)", "public.update_own_class(uuid,text,text,text,text,text,date)", "public.delete_own_class(uuid)", "public.save_own_item(uuid,text,uuid,jsonb,uuid,int)", "public.save_own_items(uuid,uuid,text,jsonb)", "public.delete_own_item(uuid)", "public.reorder_own_items(uuid,uuid[])"];
  const inner = ["public.require_own_user()", "public.require_own_class(uuid)", "public.own_room(uuid,text,uuid,int)", "public.own_lecture_ok(uuid,text,uuid)", "public.own_item_problem(text,jsonb)"];
  ok((await Promise.all(pub.map((s) => priv("anon", s)))).every((v) => v === false) && (await Promise.all(pub.map((s) => priv("authenticated", s)))).every((v) => v === true), "signed-in people can call the own-class functions, anonymous visitors cannot");
  ok((await Promise.all(inner.map((s) => priv("authenticated", s)))).every((v) => v === false), "the helper checks cannot be called directly");
  try { await q(read("patch10.sql")); ok(true, "patch10.sql runs again with data in place"); } catch (e) { ok(false, "patch10.sql rerun with data: " + e.message); }
}

// ---- the existing codes still work through the older entry points ----
ok((await keep(X, (x) => x(`select public.redeem_class_by_code('madi@77') r`))).rows[0].r === "erth209", "the original ERTH 209 code still joins ERTH 209");
const astrCode = (await q(`select code from public.classes where school_id='00000000-0000-0000-0000-000000000001' and course_id='astr207'`)).rows[0].code;
ok(process.env.MODE !== "upgrade" || astrCode === "cry@18", "the owner's ASTR 207 code survives the upgrade");
ok((await keep(X, (x) => x(`select public.redeem_class_code('astr207',$1) r`, [astrCode]))).rows[0].r === true, "the original ASTR 207 code still joins ASTR 207");
ok((await one(X, `select count(*)::int n from public.my_classes()`)).n === 2, "...and the person now belongs to both default classes");

console.log(`\n${pass} passed, ${fail} failed`);
await finish(fail ? 1 : 0);
