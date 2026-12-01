# ACEIT

Plain-language notes, flashcards, quizzes and games for several classes (ERTH 209, ASTR 207, BIOL 305), with dashboards for instructors, school managers and platform admins. A static site (no build step) hosted on GitHub Pages. Logins, class membership, progress syncing and every permission rule run on Supabase.

**Who can do what:** platform admin -> schools -> school managers + instructors -> classes -> students. Each school sees only its own people. See `docs/SECURITY.md`.

Instructors can add their own questions, flashcards, notes, whole lectures and announcements (with pictures) to their class, and a school can require a manager to approve what is published: class page > Class content. See `docs/QUICKSTART.md`.

Students can make private classes of their own for any course (Home > Make your own class) and fill them from templates, pasted lists, pasted notes or a slide PDF. Rules in `js/own-core.js` (no AI) find flashcards in the notes and make quiz questions from the flashcards. Only the student can see them.

## Add a lecture
1. Add `content/<id>.json` (copy `content/biography.json` as the template).
2. Add `"<id>"` to that course's `lectures` list in `content/subjects.json`.
3. `python tools/build_manifest.py` (CI fails if `content/manifest.json` is stale).

To add a new course, add an entry to `content/subjects.json` and a row in the `courses` table (`insert into public.courses (id, title) values ('id', 'Title');`), then license it to a school in Platform > Schools. `supabase/add-biol305.sql` does this for BIOL 305 and is a template for the next course.

## Run locally
`python -m http.server 8765` then open http://localhost:8765

Preview the staff screens with sample data (no login, no database), on localhost only:
- `http://localhost:8765/?demo&role=admin`
- `http://localhost:8765/?demo&role=manager`
- `http://localhost:8765/?demo&role=instructor`

## Backend
- New project: run `supabase/schema.sql` once in Supabase > SQL Editor, then put the project's URL and public anon key in `config.js`.
- Existing project (before schools existed): run `supabase/RUN-ME-2.sql` once. It is safe to run again. Until it is run the app keeps using the older per-course model.
- `supabase/patch6.sql` (schools) and `supabase/patch7.sql` (what instructors add, with picture storage) are the sources of `RUN-ME-2.sql`, `RUN-ME-3.sql` and of the end of `schema.sql`; `python tools/build_sql.py` keeps the copies in step. Run `RUN-ME-2.sql` and then `RUN-ME-3.sql` on an existing project.
- `supabase/patch8.sql` (acceptance of the Terms, account deletion with a 22 day wait and a daily job, the customer service inbox, admin instructor tools, admin lecture editing with history) is the source of `RUN-ME-4.sql` and of the end of `schema.sql` too. Run `RUN-ME-4.sql` after `RUN-ME-2.sql` and `RUN-ME-3.sql`; see `docs/SCHOOL-SETUP.md` step 0c.
- `supabase/patch9.sql` (class look, instructors' quick fixes for their own class) is the source of `RUN-ME-5.sql` and of the end of `schema.sql`. Run `RUN-ME-5.sql` after `RUN-ME-4.sql`; see `docs/SCHOOL-SETUP.md` step 0d.
- `supabase/patch10.sql` (students' own classes) is the source of `RUN-ME-6.sql` and of the end of `schema.sql`. Run `RUN-ME-6.sql` after `RUN-ME-5.sql`; see `docs/SCHOOL-SETUP.md` step 0e.

## Checks
- `python tools/build_stills.py`: after adding an animated picture, makes its still copy (shown to phones set to reduce motion). `npm run check` fails if one is missing.
- `npm run check`: content checks (JSON, ids, answers, images, manifest, student-safe text), SQL copies in step, database calls match the database, logic tests, content tests (the rules for what instructors add), the glossary rule, the Terms and Privacy Policy (required clauses, versions, no contact details), the badges (config, pictures, every threshold) and the numbers behind them, and the admin edit-mode rules.
- `node tools/test_sql.mjs` (and `MODE=upgrade node tools/test_sql.mjs`): 490+ database security tests on a throwaway Postgres. Install it first: `npm i --no-save embedded-postgres pg`.
- `node tools/test_sql_scale.mjs`: how fast the dashboards answer with 6,000 students in 200 classes (all under half a second).
- `node tools/vendor.mjs`: rebuilds the self-hosted Supabase client, fonts and Mozilla pdf.js (developer only). pdf.js (`js/vendor/pdfjs/`, Apache 2.0) reads slide PDFs for "Make a lecture from slides"; it is loaded only on that instructor page, never by students, and is not kept for offline use. See `js/vendor/README.md`.
- `node tools/test_own.mjs`: students' own classes: pasted term lists and notes, flashcards found in notes, the quiz questions made from flashcards (always the same, never a repeated option), and the limits matching the database.
- `node tools/test_slides.mjs`: how a slide PDF's text becomes notes (titles, points, footers, page numbers, limits), including a run of the shipped pdf.js on a small generated PDF.
- `node tools/browser/run.mjs`: every browser test (needs Chrome; uses the site on port 8765 if `python -m http.server 8765` is running, otherwise serves the folder there itself while the tests run): staff screens, real code paths, two-step login, accessibility scans of about 100 screens in light and dark, the phone checks at 375 px (`phone-shots.mjs` also saves a picture of every student screen to your temp folder), account flows, admin edit mode, and students' own classes (`own-demo.mjs`).
- CI runs all of these on every push (`.github/workflows/check.yml`).

## Documents
| File | For |
|---|---|
| `docs/SCHOOL-SETUP.md` | The site owner: installing the upgrade, email, two-step login, adding a school |
| `docs/QUICKSTART.md` | One page each for students, instructors and school managers |
| `docs/SECURITY.md` | School IT and privacy teams |
| `docs/PITCH.md`, `docs/PILOT-PLAN.md` | Talking to a school |
| `docs/legal/` | Drafts for a lawyer: privacy policy, terms, data processing agreement, sub-processors, retention, incident response |
| `docs/ROADMAP.md` | What is built and what comes next |
| `badges/README.md` | The site owner: add or change a badge (drop in a PNG, add a few lines of `badges.json`) |
