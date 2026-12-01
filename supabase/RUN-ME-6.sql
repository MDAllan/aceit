-- Patch 10: students' own classes. Any student can make private classes of their own and fill their lectures with notes, flashcards and
-- questions (typed into the templates, pasted as a list, or read from a slide PDF in the browser). The app makes extra quiz questions from the
-- flashcards by itself (js/own-core.js); those are worked out on the device and never stored. Only the student who made a class can read or
-- change it: not instructors, not school managers, not the platform admin. Text only: no pictures are stored.
-- Run once in Supabase > SQL Editor, after RUN-ME-5.sql. Safe to run more than once.

-- 1. the tables ------------------------------------------------------------------------------------------------------------------------------------
create table if not exists public.own_classes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 40),
  title text not null default '' check (char_length(title) <= 80),
  colour text check (colour is null or colour = any (public.look_colours())),
  icon text not null default '📘' check (char_length(icon) between 1 and 8),
  exam_name text not null default '' check (char_length(exam_name) <= 60),
  exam_date date check (exam_date is null or exam_date between date '2000-01-01' and date '2100-12-31'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now());
create index if not exists own_classes_owner_idx on public.own_classes (owner_id, created_at);
-- kind: lecture (a lecture of the class), note, card, question (each belongs to one of the class's lectures; removing the lecture removes them)
create table if not exists public.own_items (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.own_classes(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('lecture', 'note', 'card', 'question')),
  lecture_id uuid references public.own_items(id) on delete cascade,
  position int not null default 0,
  body jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint own_items_ref check ((kind = 'lecture') = (lecture_id is null)),
  constraint own_items_size check (pg_column_size(body) < 24000));
create index if not exists own_items_class_idx on public.own_items (class_id, kind, lecture_id, position);
create index if not exists own_items_owner_idx on public.own_items (owner_id);
create index if not exists own_items_lecture_idx on public.own_items (lecture_id);

alter table public.own_classes enable row level security;
alter table public.own_items enable row level security;
revoke all on public.own_classes, public.own_items from anon, authenticated;   -- every change goes through the functions below
grant select on public.own_classes, public.own_items to authenticated;
drop policy if exists "own classes read" on public.own_classes;
create policy "own classes read" on public.own_classes for select using (owner_id = auth.uid());
drop policy if exists "own items read" on public.own_items;
create policy "own items read" on public.own_items for select using (owner_id = auth.uid());

-- 2. checks ----------------------------------------------------------------------------------------------------------------------------------------
-- the most one student may keep (the app shows the same numbers: OWN_LIMITS in js/own-core.js)
create or replace function public.own_limits() returns jsonb language sql immutable as $$
  select '{"classes": 12, "lecturesPerClass": 60, "itemsPerLecture": 300, "itemsPerClass": 2000, "itemsPerPerson": 6000, "perPaste": 150}'::jsonb;
$$;
create or replace function public.require_own_user() returns void
language plpgsql security definer set search_path = public stable as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if not exists (select 1 from public.profiles p where p.id = auth.uid() and not p.blocked) then raise exception 'This account cannot make classes.'; end if;
end $$;
create or replace function public.require_own_class(kid uuid) returns void
language plpgsql security definer set search_path = public stable as $$
begin
  perform public.require_own_user();
  if kid is null or not exists (select 1 from public.own_classes c where c.id = kid and c.owner_id = auth.uid()) then raise exception 'That class is not one of yours.'; end if;
end $$;
-- the name, label, look and exam of a class, checked the same way for a new class and a changed one (raises the first problem)
create or replace function public.own_class_problem(nm text, ttl text, col text, icn text, ename text, edate date) returns text
language plpgsql immutable as $$
begin
  if not public.txt_ok(to_jsonb(coalesce(nm, '')), 2, 40) then return 'Give the class a short name (2 to 40 characters), for example CHEM 101.'; end if;
  if not public.txt_ok(to_jsonb(coalesce(ttl, '')), 0, 80) then return 'The subject can be up to 80 characters.'; end if;
  if col is not null and not (col = any (public.look_colours())) then return 'Choose one of the colours shown.'; end if;
  if not public.txt_ok(to_jsonb(coalesce(icn, '')), 1, 8) then return 'Pick an icon.'; end if;
  if not public.txt_ok(to_jsonb(coalesce(ename, '')), 0, 60) then return 'The exam name can be up to 60 characters.'; end if;
  if edate is not null and (edate < date '2000-01-01' or edate > date '2100-12-31') then return 'Choose a valid exam date.'; end if;
  return null;
end $$;
-- the first thing wrong with one item of an own class (the same rules as instructors' items, and no pictures)
create or replace function public.own_item_problem(k text, b jsonb) returns text
language plpgsql immutable as $$
begin
  if k is null or k not in ('lecture', 'note', 'card', 'question') then return 'Unknown kind of item.'; end if;
  if b is not null and jsonb_typeof(b) = 'object' and jsonb_exists(b, 'img') then return 'Pictures cannot be added to your own classes yet.'; end if;
  return public.item_problem(k, b);
end $$;

-- 3. classes ---------------------------------------------------------------------------------------------------------------------------------------
create or replace function public.create_own_class(nm text, ttl text default '', col text default '', icn text default '', ename text default '', edate date default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare p text; n int; newid uuid;
begin
  perform public.require_own_user();
  nm := btrim(coalesce(nm, '')); ttl := btrim(coalesce(ttl, '')); ename := btrim(coalesce(ename, ''));
  col := nullif(lower(btrim(coalesce(col, ''))), ''); icn := coalesce(nullif(btrim(coalesce(icn, '')), ''), '📘');
  p := public.own_class_problem(nm, ttl, col, icn, ename, edate);
  if p is not null then raise exception '%', p; end if;
  perform pg_advisory_xact_lock(hashtextextended('own:' || auth.uid()::text, 0));   -- one change at a time per person, so the limits are counted correctly
  select count(*) into n from public.own_classes where owner_id = auth.uid();
  if n >= (public.own_limits() ->> 'classes')::int then raise exception 'You already have % classes of your own, the most you can make. Delete one you no longer use.', n; end if;
  insert into public.own_classes (owner_id, name, title, colour, icon, exam_name, exam_date) values (auth.uid(), nm, ttl, col, icn, ename, edate) returning id into newid;
  return newid;
end $$;
create or replace function public.update_own_class(kid uuid, nm text, ttl text default '', col text default '', icn text default '', ename text default '', edate date default null) returns void
language plpgsql security definer set search_path = public as $$
declare p text;
begin
  perform public.require_own_class(kid);
  nm := btrim(coalesce(nm, '')); ttl := btrim(coalesce(ttl, '')); ename := btrim(coalesce(ename, ''));
  col := nullif(lower(btrim(coalesce(col, ''))), ''); icn := coalesce(nullif(btrim(coalesce(icn, '')), ''), '📘');
  p := public.own_class_problem(nm, ttl, col, icn, ename, edate);
  if p is not null then raise exception '%', p; end if;
  update public.own_classes set name = nm, title = ttl, colour = col, icon = icn, exam_name = ename, exam_date = edate, updated_at = now() where id = kid and owner_id = auth.uid();
end $$;
create or replace function public.delete_own_class(kid uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_own_class(kid);
  delete from public.own_classes where id = kid and owner_id = auth.uid();   -- its lectures and their items go with it
end $$;

-- 4. lectures, notes, flashcards and questions ----------------------------------------------------------------------------------------------------
-- room for n more items in a lecture (lec, or none for a new lecture) of class kid; raises the limit that would be passed
create or replace function public.own_room(kid uuid, k text, lec uuid, n int) returns void
language plpgsql security definer set search_path = public stable as $$
declare lim jsonb := public.own_limits(); c int;
begin
  if k = 'lecture' then
    select count(*) into c from public.own_items where class_id = kid and kind = 'lecture';
    if c + n > (lim ->> 'lecturesPerClass')::int then raise exception 'This class already has % lectures, the most it can hold.', c; end if;
  else
    select count(*) into c from public.own_items where lecture_id = lec;
    if c + n > (lim ->> 'itemsPerLecture')::int then raise exception 'That lecture would have more than % items, the most it can hold.', lim ->> 'itemsPerLecture'; end if;
  end if;
  select count(*) into c from public.own_items where class_id = kid;
  if c + n > (lim ->> 'itemsPerClass')::int then raise exception 'This class would have more than % items, the most it can hold.', lim ->> 'itemsPerClass'; end if;
  select count(*) into c from public.own_items where owner_id = auth.uid();
  if c + n > (lim ->> 'itemsPerPerson')::int then raise exception 'Your classes would have more than % items in all, the most one person can keep. Delete some you no longer need.', lim ->> 'itemsPerPerson'; end if;
end $$;
-- the lecture an item goes into must be a lecture of the same class (raises otherwise)
create or replace function public.own_lecture_ok(kid uuid, k text, lec uuid) returns void
language plpgsql security definer set search_path = public stable as $$
begin
  if k = 'lecture' then
    if lec is not null then raise exception 'A lecture cannot be inside another lecture.'; end if;
  elsif lec is null then raise exception 'Choose a lecture.';
  elsif not exists (select 1 from public.own_items x where x.id = lec and x.class_id = kid and x.kind = 'lecture') then raise exception 'That lecture is not in this class.';
  end if;
end $$;

create or replace function public.save_own_item(kid uuid, k text, lec uuid, b jsonb, item_id uuid default null, pos int default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare p text; cur public.own_items; newid uuid;
begin
  perform public.require_own_class(kid);
  p := public.own_item_problem(k, b);
  if p is not null then raise exception '%', p; end if;
  perform public.own_lecture_ok(kid, k, lec);
  perform pg_advisory_xact_lock(hashtextextended('own:' || auth.uid()::text, 0));
  if item_id is not null then
    select * into cur from public.own_items where id = item_id and owner_id = auth.uid();
    if cur.id is null or cur.class_id <> kid then raise exception 'That item is not in this class.'; end if;
    if cur.kind <> k then raise exception 'The kind of an item cannot change.'; end if;
    if lec is distinct from cur.lecture_id then perform public.own_room(kid, k, lec, 1); end if;
    update public.own_items set body = b, lecture_id = lec, position = coalesce(pos, position), updated_at = now() where id = item_id;
    return item_id;
  end if;
  perform public.own_room(kid, k, lec, 1);
  insert into public.own_items (class_id, owner_id, kind, lecture_id, position, body)
  values (kid, auth.uid(), k, lec, coalesce(pos, (select coalesce(max(x.position), 0) + 1 from public.own_items x where x.class_id = kid and x.kind = k and x.lecture_id is not distinct from lec)), b)
  returning id into newid;
  return newid;
end $$;

-- many notes, flashcards or questions at once (a pasted list, or the notes made from a slide PDF): all of them or none
create or replace function public.save_own_items(kid uuid, lec uuid, k text, list jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare n int; i int := 0; b jsonb; p text; start int;
begin
  perform public.require_own_class(kid);
  if k is null or k not in ('note', 'card', 'question') then raise exception 'Only notes, flashcards and questions can be added as a list.'; end if;
  if list is null or jsonb_typeof(list) <> 'array' then raise exception 'Nothing to add.'; end if;
  n := jsonb_array_length(list);
  if n = 0 then raise exception 'Nothing to add.'; end if;
  if n > (public.own_limits() ->> 'perPaste')::int then raise exception 'Add at most % at a time.', public.own_limits() ->> 'perPaste'; end if;
  perform public.own_lecture_ok(kid, k, lec);
  for b in select * from jsonb_array_elements(list) loop
    i := i + 1;
    p := public.own_item_problem(k, b);
    if p is not null then raise exception 'Item %: %', i, p; end if;
  end loop;
  perform pg_advisory_xact_lock(hashtextextended('own:' || auth.uid()::text, 0));
  perform public.own_room(kid, k, lec, n);
  select coalesce(max(x.position), 0) into start from public.own_items x where x.class_id = kid and x.kind = k and x.lecture_id = lec;
  insert into public.own_items (class_id, owner_id, kind, lecture_id, position, body)
    select kid, auth.uid(), k, lec, start + e.ord::int, e.val from jsonb_array_elements(list) with ordinality as e(val, ord);
  return n;
end $$;

create or replace function public.delete_own_item(item_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_own_user();
  delete from public.own_items where id = item_id and owner_id = auth.uid();   -- a lecture takes its notes, flashcards and questions with it
  if not found then raise exception 'That item is not one of yours.'; end if;
end $$;

-- the new order of some items of one class (the first id gets position 1)
create or replace function public.reorder_own_items(kid uuid, ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform public.require_own_class(kid);
  if ids is null or cardinality(ids) = 0 then return; end if;
  if cardinality(ids) > 400 then raise exception 'Too many items to reorder at once.'; end if;
  select count(*) into n from public.own_items where id = any (ids) and class_id = kid and owner_id = auth.uid();
  if n <> cardinality(ids) then raise exception 'Some of those items are not in this class.'; end if;
  update public.own_items x set position = o.ord::int, updated_at = now() from unnest(ids) with ordinality as o(id, ord) where x.id = o.id;
end $$;

-- 5. who may call what -----------------------------------------------------------------------------------------------------------------------------
grant execute on function
  public.create_own_class(text, text, text, text, text, date), public.update_own_class(uuid, text, text, text, text, text, date), public.delete_own_class(uuid),
  public.save_own_item(uuid, text, uuid, jsonb, uuid, int), public.save_own_items(uuid, uuid, text, jsonb), public.delete_own_item(uuid), public.reorder_own_items(uuid, uuid[]),
  public.own_limits()
to authenticated;
revoke execute on function
  public.create_own_class(text, text, text, text, text, date), public.update_own_class(uuid, text, text, text, text, text, date), public.delete_own_class(uuid),
  public.save_own_item(uuid, text, uuid, jsonb, uuid, int), public.save_own_items(uuid, uuid, text, jsonb), public.delete_own_item(uuid), public.reorder_own_items(uuid, uuid[]),
  public.own_limits()
from public, anon;
revoke all on function
  public.require_own_user(), public.require_own_class(uuid), public.own_class_problem(text, text, text, text, text, date), public.own_item_problem(text, jsonb),
  public.own_room(uuid, text, uuid, int), public.own_lecture_ok(uuid, text, uuid)
from public, anon, authenticated;

notify pgrst, 'reload schema';
