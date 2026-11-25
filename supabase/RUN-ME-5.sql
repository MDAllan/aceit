-- Patch 9: the class look (a colour and a symbol an instructor picks for their class) and instructors' fixes to the course lectures for their
-- own class only (with a notice to the platform admin, who can make the fix for everyone). Safe to run again. Needs patches 6, 7 and 8.

-- 1. the class look -------------------------------------------------------------------------------------------------------------------------------
-- The colours are the only ones allowed: each one keeps white text readable (at least 4.5 to 1). tools/test_class_look.mjs checks the same list
-- as js/classlook.js, so the page and the database cannot drift apart.
create or replace function public.look_colours() returns text[] language sql immutable as $$
  select array['#2563eb', '#7c3aed', '#c0392b', '#b45309', '#047857', '#0e7490', '#be185d', '#a21caf'];
$$;
create or replace function public.look_symbols() returns text[] language sql immutable as $$
  select array['globe', 'telescope', 'heart', 'atom', 'cell', 'brain', 'gem', 'volcano', 'orbit', 'rocket', 'wave', 'bolt', 'layers', 'galaxy', 'mountain', 'spiral', 'clock', 'person', 'wind', 'fire'];
$$;
create table if not exists public.class_looks (
  class_id uuid primary key references public.classes(id) on delete cascade,
  colour text check (colour is null or colour = any (public.look_colours())),
  symbol text check (symbol is null or symbol = any (public.look_symbols())),
  updated_at timestamptz not null default now());
alter table public.class_looks enable row level security;
revoke all on public.class_looks from anon, authenticated;     -- changes go through set_class_look
grant select on public.class_looks to authenticated;
-- the people of a class see its look: its students (while the school is active) and its staff
create or replace function public.in_class(cid uuid) returns boolean
language sql security definer set search_path = public stable as $$
  select public.can_teach_class(cid)
    or (public.class_open(cid) and exists (select 1 from public.enrollments e where e.user_id = auth.uid() and e.class_id = cid));
$$;
drop policy if exists "class looks read" on public.class_looks;
create policy "class looks read" on public.class_looks for select using (public.in_class(class_id));

-- an empty colour or symbol goes back to the course's own; both empty removes the look
create or replace function public.set_class_look(kid uuid, col text, sym text) returns void
language plpgsql security definer set search_path = public as $$
declare sid uuid;
begin
  perform public.require_class_staff(kid);
  col := nullif(lower(trim(coalesce(col, ''))), ''); sym := nullif(trim(coalesce(sym, '')), '');
  if col is not null and not (col = any (public.look_colours())) then raise exception 'Choose one of the colours shown.'; end if;
  if sym is not null and not (sym = any (public.look_symbols())) then raise exception 'Choose one of the symbols shown.'; end if;
  if col is null and sym is null then delete from public.class_looks where class_id = kid;
  else
    insert into public.class_looks (class_id, colour, symbol, updated_at) values (kid, col, sym, now())
      on conflict (class_id) do update set colour = excluded.colour, symbol = excluded.symbol, updated_at = excluded.updated_at;
  end if;
  select c.school_id into sid from public.classes c where c.id = kid;
  perform public.log_action('class look', kid::text, coalesce(col, '-') || ' ' || coalesce(sym, '-'), sid);
end $$;

-- 2. instructors' fixes to the course lectures, for their own class -------------------------------------------------------------------------------
-- One row per class and lecture: the list of changes (each { path, before, after }) the instructor made while editing in place. The app applies a change
-- only while the course text still says what it said when the change was made (js/fixes-core.js), so a later change by the platform admin always wins.
-- review: new (the admin has not looked yet), kept (left for that class only), adopted (the admin made the fix for everyone).
create table if not exists public.class_fixes (
  id bigserial primary key,
  class_id uuid not null references public.classes(id) on delete cascade,
  lecture_id text not null check (lecture_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  course_id text not null,
  fixes jsonb not null check (jsonb_typeof(fixes) = 'array'),
  author_id uuid,
  author_name text,
  updated_at timestamptz not null default now(),
  review text not null default 'new' check (review in ('new', 'kept', 'adopted')),
  unique (class_id, lecture_id),
  constraint class_fixes_size check (pg_column_size(fixes) < 200000));
create index if not exists class_fixes_review_idx on public.class_fixes (review, updated_at desc);
alter table public.class_fixes enable row level security;
revoke all on public.class_fixes from anon, authenticated;     -- changes go through save_class_fixes and admin_set_fix_review
grant select on public.class_fixes to authenticated;
drop policy if exists "class fixes read" on public.class_fixes;
create policy "class fixes read" on public.class_fixes for select using (public.in_class(class_id) or public.is_admin());

-- replaces the class's fixes to one lecture (an empty list removes them). The platform admin sees it as new again.
create or replace function public.save_class_fixes(kid uuid, lid text, cid text, fx jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare k text; sid uuid; nm text; e jsonb; n int;
begin
  perform public.require_class_staff(kid);
  select c.course_id, c.school_id into k, sid from public.classes c where c.id = kid;
  if k is distinct from cid then raise exception 'That lecture is not part of this class''s course.'; end if;
  if lid is null or lid !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'unknown lecture'; end if;
  if fx is null or jsonb_typeof(fx) <> 'array' then raise exception 'The fixes must be a list.'; end if;
  n := jsonb_array_length(fx);
  if n > 300 then raise exception 'That is too many changes to one lecture (the limit is 300).'; end if;
  if octet_length(fx::text) > 150000 then raise exception 'These changes are too large to save.'; end if;
  for e in select * from jsonb_array_elements(fx) loop
    if jsonb_typeof(e) is distinct from 'object' or jsonb_typeof(e -> 'path') is distinct from 'array' then raise exception 'A change is not valid.'; end if;
    if jsonb_array_length(e -> 'path') not between 1 and 12 then raise exception 'A change is not valid.'; end if;
  end loop;
  if n = 0 then delete from public.class_fixes where class_id = kid and lecture_id = lid; return; end if;
  select coalesce(nullif(p.display_name, ''), p.email) into nm from public.profiles p where p.id = auth.uid();
  insert into public.class_fixes (class_id, lecture_id, course_id, fixes, author_id, author_name, updated_at, review)
    values (kid, lid, cid, fx, auth.uid(), nm, now(), 'new')
    on conflict (class_id, lecture_id) do update set fixes = excluded.fixes, author_id = excluded.author_id, author_name = excluded.author_name, updated_at = excluded.updated_at, review = 'new';
  perform public.log_action('class fix', lid, kid::text, sid);
end $$;

-- the platform admin's list: the newest first, with the class and school names
create or replace function public.admin_class_fixes(st text default null) returns table (id bigint, class_id uuid, class_name text, school_name text, lecture_id text, course_id text,
  fixes jsonb, author_name text, updated_at timestamptz, review text)
language sql security definer set search_path = public stable as $$
  select f.id, f.class_id, c.name, s.name, f.lecture_id, f.course_id, f.fixes, f.author_name, f.updated_at, f.review
    from public.class_fixes f join public.classes c on c.id = f.class_id join public.schools s on s.id = c.school_id
   where public.is_admin() and (st is null or f.review = st)
   order by (f.review = 'new') desc, f.updated_at desc limit 300;
$$;
create or replace function public.admin_set_fix_review(fid bigint, st text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if st not in ('new', 'kept', 'adopted') then raise exception 'unknown choice'; end if;
  update public.class_fixes set review = st where id = fid;
  if not found then raise exception 'no such fix'; end if;
end $$;

-- 3. who may call what ----------------------------------------------------------------------------------------------------------------------------
grant execute on function
  public.set_class_look(uuid, text, text), public.in_class(uuid), public.look_colours(), public.look_symbols(),
  public.save_class_fixes(uuid, text, text, jsonb), public.admin_class_fixes(text), public.admin_set_fix_review(bigint, text)
to authenticated;
revoke execute on function
  public.set_class_look(uuid, text, text), public.in_class(uuid), public.look_colours(), public.look_symbols(),
  public.save_class_fixes(uuid, text, text, jsonb), public.admin_class_fixes(text), public.admin_set_fix_review(bigint, text)
from public, anon;

notify pgrst, 'reload schema';
