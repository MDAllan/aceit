-- ERTH 209 Study Site: run this ONCE in Supabase > SQL Editor > New query > Run.
-- Before running: change the two values marked CHANGE ME.

create table if not exists public.app_secrets (
  key text primary key,
  value text not null
);
alter table public.app_secrets enable row level security;  -- no policies = nobody can read it from the browser

insert into public.app_secrets (key, value) values
  ('access_code', 'madi@77'),                       -- the class access code
  ('admin_email', 'madihaa13h@gmail.com')           -- the admin account: sign up with THIS email
on conflict (key) do update set value = excluded.value;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text,
  is_admin boolean not null default false,
  access_ok boolean not null default false,
  blocked boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.progress (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.progress enable row level security;

-- helper: is the caller an admin?
create or replace function public.is_admin() returns boolean
language sql security definer set search_path = public stable as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;

-- helper: may the caller use the site?
create or replace function public.can_use() returns boolean
language sql security definer set search_path = public stable as $$
  select coalesce((select access_ok and not blocked from public.profiles where id = auth.uid()), false);
$$;

-- new signups get a profile; the admin email is made admin automatically
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare adm text;
begin
  select value into adm from public.app_secrets where key = 'admin_email';
  insert into public.profiles (id, email, display_name, is_admin, access_ok)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'name', split_part(new.email,'@',1)),
          lower(new.email) = lower(adm), lower(new.email) = lower(adm));
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- students type the access code after login; it is checked here, never in the browser
create or replace function public.redeem_code(code text) returns boolean
language plpgsql security definer set search_path = public as $$
declare real_code text; bl boolean;
begin
  if auth.uid() is null then return false; end if;
  select blocked into bl from public.profiles where id = auth.uid();
  if coalesce(bl, false) then return false; end if;
  select value into real_code from public.app_secrets where key = 'access_code';
  if code = real_code then
    update public.profiles set access_ok = true where id = auth.uid();
    return true;
  end if;
  return false;
end $$;

-- admin tools
create or replace function public.admin_set_blocked(uid uuid, flag boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  update public.profiles set blocked = flag where id = uid and not is_admin;
end $$;

create or replace function public.admin_delete_user(uid uuid) returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if exists (select 1 from public.profiles where id = uid and is_admin) then raise exception 'cannot delete admin'; end if;
  delete from auth.users where id = uid;  -- cascades to profile + progress
end $$;

create or replace function public.admin_change_code(new_code text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  update public.app_secrets set value = new_code where key = 'access_code';
end $$;

-- row level security
drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles for select using (id = auth.uid() or public.is_admin());

drop policy if exists "own progress read" on public.progress;
create policy "own progress read" on public.progress for select using (user_id = auth.uid() or public.is_admin());

drop policy if exists "own progress insert" on public.progress;
create policy "own progress insert" on public.progress for insert with check (user_id = auth.uid() and public.can_use());

drop policy if exists "own progress update" on public.progress;
create policy "own progress update" on public.progress for update using (user_id = auth.uid() and public.can_use());

grant execute on function public.redeem_code(text), public.is_admin(), public.can_use() to authenticated;
grant execute on function public.admin_set_blocked(uuid, boolean), public.admin_delete_user(uuid), public.admin_change_code(text) to authenticated;
-- Patch 1: fixes accounts that were created before the schema was installed (they had no profile row).
create or replace function public.ensure_profile() returns void
language plpgsql security definer set search_path = public as $$
declare adm text; u record;
begin
  if auth.uid() is null then return; end if;
  select value into adm from public.app_secrets where key = 'admin_email';
  select id, email, raw_user_meta_data into u from auth.users where id = auth.uid();
  insert into public.profiles (id, email, display_name, is_admin, access_ok)
  values (u.id, u.email, coalesce(u.raw_user_meta_data->>'name', split_part(u.email,'@',1)),
          lower(u.email) = lower(adm), lower(u.email) = lower(adm))
  on conflict (id) do nothing;
end $$;
grant execute on function public.ensure_profile() to authenticated;

-- one-time backfill for everyone who already signed up
insert into public.profiles (id, email, display_name, is_admin, access_ok)
select u.id, u.email, coalesce(u.raw_user_meta_data->>'name', split_part(u.email,'@',1)),
       lower(u.email) = lower((select value from public.app_secrets where key = 'admin_email')),
       lower(u.email) = lower((select value from public.app_secrets where key = 'admin_email'))
from auth.users u on conflict (id) do nothing;
-- Patch 2: separate access code for each class. Run once in Supabase > SQL Editor.
create table if not exists public.class_codes (
  class_id text primary key,
  code text not null
);
alter table public.class_codes enable row level security;      -- no policies: nobody can read it from the browser

create table if not exists public.class_access (
  user_id uuid not null references auth.users(id) on delete cascade,
  class_id text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, class_id)
);
alter table public.class_access enable row level security;
drop policy if exists "own access" on public.class_access;
create policy "own access" on public.class_access for select using (user_id = auth.uid() or public.is_admin());

-- ERTH 209 keeps the existing code. ASTR 207 gets a random code you can read and change in the Admin tab.
insert into public.class_codes (class_id, code)
select 'erth209', value from public.app_secrets where key = 'access_code'
on conflict (class_id) do nothing;
insert into public.class_codes (class_id, code)
values ('astr207', 'astr-' || substr(md5(random()::text), 1, 6))
on conflict (class_id) do nothing;

-- everyone who already unlocked the site keeps ERTH 209
insert into public.class_access (user_id, class_id)
select id, 'erth209' from public.profiles where access_ok or is_admin
on conflict do nothing;

-- being logged in is enough to use the site; classes are unlocked one by one
create or replace function public.can_use() returns boolean
language sql security definer set search_path = public stable as $$
  select coalesce((select not blocked from public.profiles where id = auth.uid()), false);
$$;

create or replace function public.redeem_class_code(cid text, code text) returns boolean
language plpgsql security definer set search_path = public as $$
declare real_code text; bl boolean;
begin
  if auth.uid() is null then return false; end if;
  select blocked into bl from public.profiles where id = auth.uid();
  if coalesce(bl, false) then return false; end if;
  select c.code into real_code from public.class_codes c where c.class_id = cid;
  if real_code is not null and code = real_code then
    insert into public.class_access (user_id, class_id) values (auth.uid(), cid) on conflict do nothing;
    return true;
  end if;
  return false;
end $$;

create or replace function public.admin_set_class_code(cid text, new_code text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  insert into public.class_codes (class_id, code) values (cid, new_code)
  on conflict (class_id) do update set code = excluded.code;
end $$;

create or replace function public.admin_get_codes() returns table (class_id text, code text)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  return query select c.class_id, c.code from public.class_codes c order by c.class_id;
end $$;

grant execute on function public.redeem_class_code(text, text), public.admin_set_class_code(text, text), public.admin_get_codes() to authenticated;

-- (patch 3) join a class by typing only its code
create or replace function public.redeem_class_by_code(code text) returns text
language plpgsql security definer set search_path = public as $$
declare cid text; bl boolean;
begin
  if auth.uid() is null then return null; end if;
  select blocked into bl from public.profiles where id = auth.uid();
  if coalesce(bl, false) then return null; end if;
  select c.class_id into cid from public.class_codes c where c.code = redeem_class_by_code.code limit 1;
  if cid is null then return null; end if;
  insert into public.class_access (user_id, class_id) values (auth.uid(), cid) on conflict do nothing;
  return cid;
end $$;
grant execute on function public.redeem_class_by_code(text) to authenticated;

-- profile: let a student change their own display name
create or replace function public.set_my_name(new_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  update public.profiles set display_name = left(trim(new_name), 40) where id = auth.uid();
end $$;
grant execute on function public.set_my_name(text) to authenticated;
-- Patch 4: lets a student delete their own account (privacy). Safe to run more than once.
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  if auth.uid() is null then return; end if;
  if exists (select 1 from public.profiles where id = auth.uid() and is_admin) then
    raise exception 'admin accounts cannot be deleted here';
  end if;
  delete from auth.users where id = auth.uid();   -- also removes the profile, progress and class access
end $$;
grant execute on function public.delete_my_account() to authenticated;
-- Patch 5: instructors, content protection, audit log, code lockout, exam dates, feedback, error reports, allowed email domains.
-- Run once in Supabase > SQL Editor (after patches 2 to 4). Safe to run more than once.

-- helpers -------------------------------------------------------------------------------------
create table if not exists public.class_instructors (
  user_id uuid not null references auth.users(id) on delete cascade,
  class_id text not null,
  primary key (user_id, class_id)
);
alter table public.class_instructors enable row level security;

create or replace function public.is_instructor_of(cid text) returns boolean
language sql security definer set search_path = public stable as $$
  select public.is_admin() or exists (select 1 from public.class_instructors where user_id = auth.uid() and class_id = cid);
$$;
create or replace function public.has_class(cid text) returns boolean
language sql security definer set search_path = public stable as $$
  select public.is_instructor_of(cid) or exists (select 1 from public.class_access where user_id = auth.uid() and class_id = cid);
$$;
-- may the caller look at this student's profile and progress? (themselves, an admin, or an instructor of one of their classes)
create or replace function public.can_view_student(sid uuid) returns boolean
language sql security definer set search_path = public stable as $$
  select sid = auth.uid() or public.is_admin() or exists (
    select 1 from public.class_access a join public.class_instructors i on i.class_id = a.class_id
    where a.user_id = sid and i.user_id = auth.uid());
$$;

drop policy if exists "instructor rows" on public.class_instructors;
create policy "instructor rows" on public.class_instructors for select using (user_id = auth.uid() or public.is_admin());
drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles for select using (public.can_view_student(id));
drop policy if exists "own progress read" on public.progress;
create policy "own progress read" on public.progress for select using (public.can_view_student(user_id));
drop policy if exists "own access" on public.class_access;
create policy "own access" on public.class_access for select using (
  user_id = auth.uid() or public.is_admin()
  or exists (select 1 from public.class_instructors i where i.user_id = auth.uid() and i.class_id = class_access.class_id));

-- audit log -----------------------------------------------------------------------------------
create table if not exists public.admin_audit (
  id bigserial primary key, at timestamptz not null default now(), actor uuid, action text not null, target text, detail text);
alter table public.admin_audit enable row level security;
drop policy if exists "audit read" on public.admin_audit;
create policy "audit read" on public.admin_audit for select using (public.is_admin());
create or replace function public.log_action(a text, t text, d text default null) returns void
language sql security definer set search_path = public as $$
  insert into public.admin_audit (actor, action, target, detail) values (auth.uid(), a, t, d);
$$;

-- admin and instructor tools (now logged) -------------------------------------------------------
create or replace function public.admin_set_blocked(uid uuid, flag boolean) returns void
language plpgsql security definer set search_path = public as $$
declare em text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select email into em from public.profiles where id = uid;
  update public.profiles set blocked = flag where id = uid and not is_admin;
  perform public.log_action(case when flag then 'block' else 'unblock' end, em);
end $$;

create or replace function public.admin_delete_user(uid uuid) returns void
language plpgsql security definer set search_path = public, auth as $$
declare em text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if exists (select 1 from public.profiles where id = uid and is_admin) then raise exception 'cannot delete admin'; end if;
  select email into em from public.profiles where id = uid;
  delete from auth.users where id = uid;
  perform public.log_action('kick (delete user)', em);
end $$;

create or replace function public.admin_set_class_code(cid text, new_code text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  insert into public.class_codes (class_id, code) values (cid, new_code) on conflict (class_id) do update set code = excluded.code;
  perform public.log_action('change class code', cid, 'code changed');
end $$;

create or replace function public.instructor_get_codes() returns table (class_id text, code text)
language sql security definer set search_path = public stable as $$
  select c.class_id, c.code from public.class_codes c where public.is_instructor_of(c.class_id) order by c.class_id;
$$;
create or replace function public.instructor_set_code(cid text, new_code text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_instructor_of(cid) then raise exception 'instructors only'; end if;
  if length(trim(new_code)) < 4 then raise exception 'code too short'; end if;
  insert into public.class_codes (class_id, code) values (cid, trim(new_code)) on conflict (class_id) do update set code = excluded.code;
  perform public.log_action('change class code', cid, 'code changed');
end $$;
create or replace function public.instructor_remove_student(uid uuid, cid text) returns void
language plpgsql security definer set search_path = public as $$
declare em text;
begin
  if not public.is_instructor_of(cid) then raise exception 'instructors only'; end if;
  select email into em from public.profiles where id = uid;
  delete from public.class_access where user_id = uid and class_id = cid;
  perform public.log_action('remove from class', em, cid);
end $$;
create or replace function public.admin_set_instructor(target_email text, cid text, flag boolean) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select id into uid from public.profiles where lower(email) = lower(trim(target_email));
  if uid is null then raise exception 'no account with that email (they must sign up first)'; end if;
  if flag then insert into public.class_instructors (user_id, class_id) values (uid, cid) on conflict do nothing;
  else delete from public.class_instructors where user_id = uid and class_id = cid; end if;
  perform public.log_action(case when flag then 'add instructor' else 'remove instructor' end, target_email, cid);
end $$;

-- code-guessing lockout: 8 wrong codes in 10 minutes locks that student out for the rest of the window ---------------------
create table if not exists public.code_attempts (user_id uuid not null, at timestamptz not null default now());
create index if not exists code_attempts_idx on public.code_attempts (user_id, at);
alter table public.code_attempts enable row level security;

create or replace function public.redeem_class_code(cid text, code text) returns boolean
language plpgsql security definer set search_path = public as $$
declare real_code text; bl boolean; n int;
begin
  if auth.uid() is null then return false; end if;
  select blocked into bl from public.profiles where id = auth.uid();
  if coalesce(bl, false) then return false; end if;
  select count(*) into n from public.code_attempts where user_id = auth.uid() and at > now() - interval '10 minutes';
  if n >= 8 then raise exception 'too_many_attempts'; end if;
  select c.code into real_code from public.class_codes c where c.class_id = cid;
  if real_code is not null and code = real_code then
    insert into public.class_access (user_id, class_id) values (auth.uid(), cid) on conflict do nothing;
    delete from public.code_attempts where user_id = auth.uid();
    return true;
  end if;
  insert into public.code_attempts (user_id) values (auth.uid());
  return false;
end $$;

create or replace function public.redeem_class_by_code(code text) returns text
language plpgsql security definer set search_path = public as $$
declare cid text; bl boolean; n int;
begin
  if auth.uid() is null then return null; end if;
  select blocked into bl from public.profiles where id = auth.uid();
  if coalesce(bl, false) then return null; end if;
  select count(*) into n from public.code_attempts where user_id = auth.uid() and at > now() - interval '10 minutes';
  if n >= 8 then raise exception 'too_many_attempts'; end if;
  select c.class_id into cid from public.class_codes c where c.code = redeem_class_by_code.code limit 1;
  if cid is null then insert into public.code_attempts (user_id) values (auth.uid()); return null; end if;
  insert into public.class_access (user_id, class_id) values (auth.uid(), cid) on conflict do nothing;
  delete from public.code_attempts where user_id = auth.uid();
  return cid;
end $$;

-- exam dates ------------------------------------------------------------------------------------
create table if not exists public.class_settings (class_id text primary key, exam_name text, exam_date date);
alter table public.class_settings enable row level security;
drop policy if exists "settings read" on public.class_settings;
create policy "settings read" on public.class_settings for select using (public.has_class(class_id));
create or replace function public.set_class_exam(cid text, nm text, d date) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_instructor_of(cid) then raise exception 'instructors only'; end if;
  insert into public.class_settings (class_id, exam_name, exam_date) values (cid, nullif(trim(nm), ''), d)
  on conflict (class_id) do update set exam_name = excluded.exam_name, exam_date = excluded.exam_date;
  perform public.log_action('set exam date', cid, coalesce(nm, '') || ' ' || coalesce(d::text, 'cleared'));
end $$;

-- feedback and error reports ---------------------------------------------------------------------
create table if not exists public.feedback (
  id bigserial primary key, at timestamptz not null default now(), user_id uuid, class_id text,
  rating int check (rating between 1 and 5), message text);
alter table public.feedback enable row level security;
drop policy if exists "feedback read" on public.feedback;
create policy "feedback read" on public.feedback for select using (public.is_admin() or (class_id is not null and public.is_instructor_of(class_id)));
create or replace function public.submit_feedback(cid text, r int, m text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  if (select count(*) from public.feedback where user_id = auth.uid() and at > now() - interval '1 day') >= 5 then raise exception 'too many messages today'; end if;
  insert into public.feedback (user_id, class_id, rating, message) values (auth.uid(), cid, r, left(coalesce(m, ''), 1000));
end $$;

create table if not exists public.client_errors (
  id bigserial primary key, at timestamptz not null default now(), user_id uuid, url text, msg text, stack text);
alter table public.client_errors enable row level security;
drop policy if exists "errors read" on public.client_errors;
create policy "errors read" on public.client_errors for select using (public.is_admin());
create or replace function public.log_client_error(m text, s text, u text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return; end if;
  if (select count(*) from public.client_errors where user_id = auth.uid() and at > now() - interval '1 hour') >= 20 then return; end if;
  insert into public.client_errors (user_id, url, msg, stack) values (auth.uid(), left(u, 200), left(m, 300), left(s, 1500));
end $$;

-- allowed school email domains (empty list = anyone can sign up) ------------------------------------
create or replace function public.admin_set_domains(list text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  insert into public.app_secrets (key, value) values ('allowed_domains', lower(coalesce(list, ''))) on conflict (key) do update set value = excluded.value;
  perform public.log_action('set allowed email domains', null, list);
end $$;
create or replace function public.admin_get_domains() returns text
language sql security definer set search_path = public stable as $$
  select case when public.is_admin() then coalesce((select value from public.app_secrets where key = 'allowed_domains'), '') end;
$$;
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare adm text; doms text; ok boolean;
begin
  select value into adm from public.app_secrets where key = 'admin_email';
  select value into doms from public.app_secrets where key = 'allowed_domains';
  if doms is not null and btrim(doms) <> '' and lower(new.email) <> lower(coalesce(adm, '')) then
    select exists (select 1 from unnest(string_to_array(replace(doms, ' ', ''), ',')) d where d <> '' and lower(new.email) like '%@' || d) into ok;
    if not ok then raise exception 'Sign-ups are limited to approved school email addresses.'; end if;
  end if;
  insert into public.profiles (id, email, display_name, is_admin, access_ok)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)),
          lower(new.email) = lower(coalesce(adm, '')), lower(new.email) = lower(coalesce(adm, '')));
  return new;
end $$;

-- protected lecture content: only members of a class (and its instructors / admin) can read its lectures ----------------------
create table if not exists public.lecture_content (
  lecture_id text primary key, class_id text not null, body jsonb not null, updated_at timestamptz not null default now());
create table if not exists public.exam_content (
  class_id text primary key, body jsonb not null, updated_at timestamptz not null default now());
alter table public.lecture_content enable row level security;
alter table public.exam_content enable row level security;
drop policy if exists "lecture read" on public.lecture_content;
create policy "lecture read" on public.lecture_content for select using (public.has_class(class_id));
drop policy if exists "lecture write" on public.lecture_content;
create policy "lecture write" on public.lecture_content for all using (public.is_admin()) with check (public.is_admin());
drop policy if exists "exam read" on public.exam_content;
create policy "exam read" on public.exam_content for select using (public.has_class(class_id));
drop policy if exists "exam write" on public.exam_content;
create policy "exam write" on public.exam_content for all using (public.is_admin()) with check (public.is_admin());

grant execute on function
  public.is_instructor_of(text), public.has_class(text), public.can_view_student(uuid),
  public.admin_set_blocked(uuid, boolean), public.admin_delete_user(uuid), public.admin_set_class_code(text, text),
  public.instructor_get_codes(), public.instructor_set_code(text, text), public.instructor_remove_student(uuid, text),
  public.admin_set_instructor(text, text, boolean), public.redeem_class_code(text, text), public.redeem_class_by_code(text),
  public.set_class_exam(text, text, date), public.submit_feedback(text, int, text), public.log_client_error(text, text, text),
  public.admin_set_domains(text), public.admin_get_domains()
to authenticated;

-- the audit writer is internal only: students must not be able to add fake audit lines
revoke all on function public.log_action(text, text, text) from public, anon, authenticated;

-- Patch 6: schools, school managers, instructors, classes, enrollments, email invites, platform admins, progress summaries.
-- Platform admin -> schools -> school managers + instructors -> classes -> students.
-- Run once in Supabase > SQL Editor (after RUN-ME.sql). Safe to run more than once.
-- Your current ERTH 209 and ASTR 207 classes, their codes, students and instructors are carried over automatically.

-- 0. catalogue of courses (the content a class can use) ------------------------------------------------------------------
create table if not exists public.courses (id text primary key, title text not null, active boolean not null default true);
insert into public.courses (id, title) values ('erth209', 'Geology (ERTH 209)'), ('astr207', 'Astronomy (ASTR 207)'), ('biol305', 'Human Biology (BIOL 305)') on conflict (id) do nothing;
alter table public.courses enable row level security;
drop policy if exists "courses read" on public.courses;
create policy "courses read" on public.courses for select using (auth.uid() is not null);

-- 1. schools and their people ---------------------------------------------------------------------------------------------
create table if not exists public.schools (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 120),
  region text,
  active boolean not null default true,
  seat_limit int check (seat_limit is null or seat_limit > 0),
  created_at timestamptz not null default now());
-- a school can ask that a manager approves what its instructors publish (see patch 7)
alter table public.schools add column if not exists require_approval boolean not null default false;
create table if not exists public.school_managers (
  user_id uuid not null references auth.users(id) on delete cascade,
  school_id uuid not null references public.schools(id) on delete cascade,
  primary key (user_id, school_id));
create table if not exists public.school_courses (
  school_id uuid not null references public.schools(id) on delete cascade,
  course_id text not null references public.courses(id),
  primary key (school_id, course_id));

-- 2. classes (one per instructor or section), teachers and enrolled students ------------------------------------------------
create table if not exists public.classes (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references public.schools(id) on delete cascade,
  course_id text not null references public.courses(id),
  name text not null check (length(trim(name)) between 2 and 120),
  term text,
  code text not null check (length(trim(code)) >= 4),
  code_expires date,
  max_students int check (max_students is null or max_students > 0),
  exam_name text, exam_date date,
  archived boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now());
create unique index if not exists classes_code_uq on public.classes (lower(code));
create table if not exists public.class_teachers (
  user_id uuid not null references auth.users(id) on delete cascade,
  class_id uuid not null references public.classes(id) on delete cascade,
  primary key (user_id, class_id));
create table if not exists public.enrollments (
  user_id uuid not null references auth.users(id) on delete cascade,
  class_id uuid not null references public.classes(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (user_id, class_id));
create index if not exists enrollments_class_idx on public.enrollments (class_id);

-- 3. invites: add people by email, they get the role when they confirm that email ----------------------------------------------
create table if not exists public.invites (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  role text not null check (role in ('admin', 'manager', 'teacher')),
  school_id uuid references public.schools(id) on delete cascade,
  class_id uuid references public.classes(id) on delete cascade,
  invited_by uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  accepted_at timestamptz,
  revoked boolean not null default false);
create index if not exists invites_email_idx on public.invites (lower(email));

-- 4. small progress summaries, so dashboards never have to download everyone's full progress ---------------------------------------
create table if not exists public.progress_summary (
  user_id uuid not null references auth.users(id) on delete cascade,
  course_id text not null,
  pct int not null default 0 check (pct between 0 and 100), mastery int not null default 0 check (mastery between 0 and 100),
  read_topics int not null default 0 check (read_topics between 0 and 10000), cards_known int not null default 0 check (cards_known between 0 and 10000), cards_total int not null default 0 check (cards_total between 0 and 10000),
  quiz_attempts int not null default 0 check (quiz_attempts between 0 and 1000000), quiz_correct int not null default 0 check (quiz_correct between 0 and 1000000),
  last_active timestamptz not null default now(),
  primary key (user_id, course_id));
-- the permission checks look people up by school and by class, so keep those lookups fast when there are thousands of students
create index if not exists classes_school_idx on public.classes (school_id);
create index if not exists class_teachers_class_idx on public.class_teachers (class_id);
create index if not exists school_managers_school_idx on public.school_managers (school_id);
create index if not exists progress_summary_course_idx on public.progress_summary (course_id);

-- 4b. optional two-step login (authenticator app) for people who can see other people's data ----------------------------------------------------
-- When the platform admin switches "require_staff_mfa" on, admins, school managers and instructors only get their powers on a session that has
-- passed the second step (aal2). Students are not affected. Until it is switched on nothing changes.
create or replace function public.session_aal() returns text
language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal', 'aal1'); $$;
-- May this session use staff powers? Not if the account is blocked, and, when the platform asks for two-step login, only after the second step.
create or replace function public.staff_step_ok() returns boolean
language sql security definer set search_path = public stable as $$
  select (coalesce((select value <> '1' from public.app_secrets where key = 'require_staff_mfa'), true) or public.session_aal() = 'aal2')
     and not coalesce((select blocked from public.profiles where id = auth.uid()), false);
$$;
create or replace function public.is_admin() returns boolean
language sql security definer set search_path = public stable as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false) and public.staff_step_ok();
$$;

-- 5. permission helpers (every screen and every table rule uses these) -------------------------------------------------------------
create or replace function public.email_ok(uid uuid) returns boolean
language sql security definer set search_path = public, auth stable as $$
  select coalesce((select email_confirmed_at is not null from auth.users where id = uid), false);
$$;
create or replace function public.is_manager_of(sid uuid) returns boolean
language sql security definer set search_path = public stable as $$
  select public.is_admin() or (public.staff_step_ok() and exists (select 1 from public.school_managers where user_id = auth.uid() and school_id = sid));
$$;
create or replace function public.is_teacher_of(cid uuid) returns boolean
language sql security definer set search_path = public stable as $$
  select public.staff_step_ok() and exists (select 1 from public.class_teachers where user_id = auth.uid() and class_id = cid);
$$;
create or replace function public.can_manage_class(cid uuid) returns boolean
language sql security definer set search_path = public stable as $$
  select exists (select 1 from public.classes c where c.id = cid and public.is_manager_of(c.school_id));
$$;
create or replace function public.can_teach_class(cid uuid) returns boolean
language sql security definer set search_path = public stable as $$
  select public.can_manage_class(cid) or public.is_teacher_of(cid);
$$;
-- may the caller see this person's profile and progress?
create or replace function public.can_view_student(sid uuid) returns boolean
language sql security definer set search_path = public stable as $$
  select sid = auth.uid() or public.is_admin()
    or exists (select 1 from public.enrollments e join public.classes c on c.id = e.class_id
               where e.user_id = sid and (public.is_manager_of(c.school_id) or public.is_teacher_of(c.id)))
    or exists (select 1 from public.class_teachers t join public.classes c on c.id = t.class_id
               where t.user_id = sid and public.is_manager_of(c.school_id));
$$;
-- may the caller read this course's lectures?
create or replace function public.has_course(cid text) returns boolean
language sql security definer set search_path = public stable as $$
  select public.is_admin()
    or exists (select 1 from public.enrollments e join public.classes c on c.id = e.class_id join public.schools s on s.id = c.school_id
               where e.user_id = auth.uid() and c.course_id = cid and s.active)
    or exists (select 1 from public.class_teachers t join public.classes c on c.id = t.class_id where t.user_id = auth.uid() and c.course_id = cid)
    or exists (select 1 from public.school_managers m join public.school_courses sc on sc.school_id = m.school_id where m.user_id = auth.uid() and sc.course_id = cid);
$$;
create or replace function public.has_class(cid text) returns boolean language sql security definer set search_path = public stable as $$ select public.has_course(cid); $$;

-- 6. audit log: scoped by school and impossible to edit or delete --------------------------------------------------------------
alter table public.admin_audit add column if not exists school_id uuid;
drop function if exists public.log_action(text, text, text);
create or replace function public.log_action(a text, t text, d text default null, sid uuid default null) returns void
language sql security definer set search_path = public as $$
  insert into public.admin_audit (actor, action, target, detail, school_id) values (auth.uid(), a, t, d, sid);
$$;
revoke all on function public.log_action(text, text, text, uuid) from public, anon, authenticated;
create or replace function public.audit_immutable() returns trigger language plpgsql as $$ begin raise exception 'the audit log is append-only'; end $$;
drop trigger if exists audit_no_change on public.admin_audit;
create trigger audit_no_change before update or delete on public.admin_audit for each row execute function public.audit_immutable();
drop policy if exists "audit read" on public.admin_audit;
create policy "audit read" on public.admin_audit for select using (public.is_admin() or (school_id is not null and public.is_manager_of(school_id)));

-- 7. who can read which rows (writes only happen through the functions below) -------------------------------------------------------
alter table public.schools enable row level security;
alter table public.school_managers enable row level security;
alter table public.school_courses enable row level security;
alter table public.classes enable row level security;
alter table public.class_teachers enable row level security;
alter table public.enrollments enable row level security;
alter table public.invites enable row level security;
alter table public.progress_summary enable row level security;

drop policy if exists "schools read" on public.schools;
create policy "schools read" on public.schools for select using (
  public.is_admin() or public.is_manager_of(id)
  or exists (select 1 from public.class_teachers t join public.classes c on c.id = t.class_id where t.user_id = auth.uid() and c.school_id = schools.id));
drop policy if exists "managers read" on public.school_managers;
create policy "managers read" on public.school_managers for select using (user_id = auth.uid() or public.is_manager_of(school_id));
drop policy if exists "school courses read" on public.school_courses;
create policy "school courses read" on public.school_courses for select using (
  public.is_manager_of(school_id) or exists (select 1 from public.class_teachers t join public.classes c on c.id = t.class_id where t.user_id = auth.uid() and c.school_id = school_courses.school_id));
drop policy if exists "classes read" on public.classes;
create policy "classes read" on public.classes for select using (public.can_teach_class(id));
drop policy if exists "teachers read" on public.class_teachers;
create policy "teachers read" on public.class_teachers for select using (user_id = auth.uid() or public.can_manage_class(class_id));
drop policy if exists "enrollments read" on public.enrollments;
create policy "enrollments read" on public.enrollments for select using (user_id = auth.uid() or public.can_teach_class(class_id));
drop policy if exists "invites read" on public.invites;
create policy "invites read" on public.invites for select using (
  public.is_admin() or (school_id is not null and public.is_manager_of(school_id)) or (class_id is not null and public.can_manage_class(class_id)));
drop policy if exists "summary read" on public.progress_summary;
create policy "summary read" on public.progress_summary for select using ((select public.is_admin()) or public.can_view_student(user_id));
drop policy if exists "summary write" on public.progress_summary;
create policy "summary write" on public.progress_summary for insert with check (user_id = auth.uid() and public.can_use());
drop policy if exists "summary update" on public.progress_summary;
create policy "summary update" on public.progress_summary for update using (user_id = auth.uid() and public.can_use()) with check (user_id = auth.uid());

-- people who can see each other: managers and teachers see the students and teachers of their school; the admin sees everyone
drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles for select using ((select public.is_admin()) or public.can_view_student(id));
drop policy if exists "own progress read" on public.progress;
create policy "own progress read" on public.progress for select using ((select public.is_admin()) or public.can_view_student(user_id));
drop policy if exists "own access" on public.class_access;
create policy "own access" on public.class_access for select using (user_id = auth.uid() or public.is_admin());

-- no account can change its own profile row directly (name changes use set_my_name, roles use the functions below) --------------
revoke update, insert, delete on public.profiles from anon, authenticated;
-- one account cannot fill the database with junk
do $$ begin
  alter table public.progress add constraint progress_size check (pg_column_size(data) < 300000);
exception when duplicate_object then null; end $$;

-- 8. carry the existing classes over (idempotent) ---------------------------------------------------------------------------------
insert into public.schools (id, name, region) values ('00000000-0000-0000-0000-000000000001', 'ACEIT Direct', 'Alberta, Canada') on conflict (id) do nothing;
insert into public.school_courses (school_id, course_id) select '00000000-0000-0000-0000-000000000001', id from public.courses on conflict do nothing;
insert into public.classes (id, school_id, course_id, name, term, code, exam_name, exam_date)
select md5('class:' || cc.class_id)::uuid, '00000000-0000-0000-0000-000000000001', cc.class_id,
       coalesce((select title from public.courses where id = cc.class_id), cc.class_id), 'Fall 2026', cc.code, cs.exam_name, cs.exam_date
from public.class_codes cc left join public.class_settings cs on cs.class_id = cc.class_id
where exists (select 1 from public.courses where id = cc.class_id)
on conflict (id) do nothing;
insert into public.enrollments (user_id, class_id)
select ca.user_id, md5('class:' || ca.class_id)::uuid from public.class_access ca
where exists (select 1 from public.classes where id = md5('class:' || ca.class_id)::uuid) on conflict do nothing;
insert into public.class_teachers (user_id, class_id)
select ci.user_id, md5('class:' || ci.class_id)::uuid from public.class_instructors ci
where exists (select 1 from public.classes where id = md5('class:' || ci.class_id)::uuid) on conflict do nothing;

-- 9. joining a class by code (keeps the 8-tries lockout) -----------------------------------------------------------------------------
create or replace function public.join_class(code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.classes; s public.schools; bl boolean; n int; seats int;
begin
  if auth.uid() is null then return null; end if;
  select blocked into bl from public.profiles where id = auth.uid();
  if coalesce(bl, false) then return null; end if;
  select count(*) into n from public.code_attempts where user_id = auth.uid() and at > now() - interval '10 minutes';
  if n >= 8 then raise exception 'too_many_attempts'; end if;
  select * into c from public.classes x where lower(x.code) = lower(trim(join_class.code)) limit 1;
  if c.id is null then insert into public.code_attempts (user_id) values (auth.uid()); return null; end if;
  select * into s from public.schools where id = c.school_id;
  if not s.active then raise exception 'school_inactive'; end if;
  if c.archived then raise exception 'class_closed'; end if;
  if c.code_expires is not null and c.code_expires < current_date then raise exception 'code_expired'; end if;
  if not exists (select 1 from public.enrollments where user_id = auth.uid() and class_id = c.id) then
    if c.max_students is not null and (select count(*) from public.enrollments where class_id = c.id) >= c.max_students then raise exception 'class_full'; end if;
    if s.seat_limit is not null then
      select count(distinct e.user_id) into seats from public.enrollments e join public.classes k on k.id = e.class_id where k.school_id = s.id;
      if seats >= s.seat_limit then raise exception 'school_full'; end if;
    end if;
    insert into public.enrollments (user_id, class_id) values (auth.uid(), c.id);
  end if;
  delete from public.code_attempts where user_id = auth.uid();
  return jsonb_build_object('class_id', c.id, 'course_id', c.course_id, 'name', c.name);
end $$;
-- the older entry points keep working for apps that have not refreshed yet (they answer with the course id)
create or replace function public.redeem_class_by_code(code text) returns text
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  r := public.join_class(redeem_class_by_code.code);
  return r ->> 'course_id';
end $$;
create or replace function public.redeem_class_code(cid text, code text) returns boolean
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  if auth.uid() is null then return false; end if;
  if not exists (select 1 from public.classes k where lower(k.code) = lower(trim(redeem_class_code.code)) and k.course_id = cid) then
    if (select count(*) from public.code_attempts where user_id = auth.uid() and at > now() - interval '10 minutes') >= 8 then raise exception 'too_many_attempts'; end if;
    insert into public.code_attempts (user_id) values (auth.uid());
    return false;
  end if;
  r := public.join_class(redeem_class_code.code);
  return r is not null;
end $$;

-- what the signed-in person belongs to (students: their classes; teachers and managers: the classes they run) -------------------------------
create or replace function public.my_classes() returns table (class_id uuid, course_id text, name text, term text, school_id uuid, school_name text, role text, exam_name text, exam_date date, archived boolean)
language sql security definer set search_path = public stable as $$
  select c.id, c.course_id, c.name, c.term, s.id, s.name, 'student'::text, c.exam_name, c.exam_date, c.archived
    from public.enrollments e join public.classes c on c.id = e.class_id join public.schools s on s.id = c.school_id where e.user_id = auth.uid() and s.active
  union
  select c.id, c.course_id, c.name, c.term, s.id, s.name, 'teacher', c.exam_name, c.exam_date, c.archived
    from public.class_teachers t join public.classes c on c.id = t.class_id join public.schools s on s.id = c.school_id where t.user_id = auth.uid()
  union
  select c.id, c.course_id, c.name, c.term, s.id, s.name, 'manager', c.exam_name, c.exam_date, c.archived
    from public.school_managers m join public.classes c on c.school_id = m.school_id join public.schools s on s.id = c.school_id where m.user_id = auth.uid();
$$;

-- the roles that are not tied to a class: platform admin and school manager (a manager may not have created any class yet)
create or replace function public.my_roles() returns table (role text, school_id uuid, school_name text)
language sql security definer set search_path = public stable as $$
  select 'manager'::text, s.id, s.name from public.school_managers m join public.schools s on s.id = m.school_id where m.user_id = auth.uid()
  union all
  select 'admin', null::uuid, null::text where public.is_admin();
$$;

-- 10. creating schools and classes ----------------------------------------------------------------------------------------------------------
create or replace function public.admin_create_school(nm text, rg text, seats int default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare sid uuid;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  insert into public.schools (name, region, seat_limit) values (trim(nm), nullif(trim(rg), ''), seats) returning id into sid;
  perform public.log_action('create school', trim(nm), null, sid);
  return sid;
end $$;
create or replace function public.admin_update_school(sid uuid, nm text, rg text, is_active boolean, seats int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  update public.schools set name = trim(nm), region = nullif(trim(rg), ''), active = is_active, seat_limit = seats where id = sid;
  perform public.log_action(case when is_active then 'update school' else 'suspend school' end, trim(nm), null, sid);
end $$;
-- a school that leaves: remove its classes, instructors, managers and invites, and (optionally) the accounts of students who belong to no other school
create or replace function public.admin_delete_school(sid uuid, delete_accounts boolean default false) returns int
language plpgsql security definer set search_path = public, auth as $$
declare nm text; n int := 0; ids uuid[];
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if sid = '00000000-0000-0000-0000-000000000001' then raise exception 'the default school cannot be deleted'; end if;
  select name into nm from public.schools where id = sid;
  if nm is null then raise exception 'no such school'; end if;
  if delete_accounts then
    select coalesce(array_agg(distinct e.user_id), '{}') into ids
    from public.enrollments e join public.classes c on c.id = e.class_id
    where c.school_id = sid
      and not exists (select 1 from public.enrollments e2 join public.classes c2 on c2.id = e2.class_id where e2.user_id = e.user_id and c2.school_id <> sid)
      and not exists (select 1 from public.class_teachers t where t.user_id = e.user_id)
      and not exists (select 1 from public.school_managers m where m.user_id = e.user_id)
      and not exists (select 1 from public.profiles p where p.id = e.user_id and p.is_admin);
    delete from auth.users where id = any(ids);   -- also removes their profile, progress, summaries and memberships
    n := coalesce(array_length(ids, 1), 0);
  end if;
  delete from public.schools where id = sid;       -- classes, enrolments, instructors, managers, licences and invites go with it
  perform public.log_action('delete school', nm, n || ' student accounts deleted');
  return n;
end $$;
create or replace function public.admin_set_school_course(sid uuid, cid text, flag boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if flag then insert into public.school_courses (school_id, course_id) values (sid, cid) on conflict do nothing;
  else delete from public.school_courses where school_id = sid and course_id = cid; end if;
  perform public.log_action(case when flag then 'license course' else 'remove course license' end, cid, null, sid);
end $$;

create or replace function public.make_code() returns text
language sql volatile as $$
  select upper(substr(translate(replace(gen_random_uuid()::text, '-', ''), '01', 'wx'), 1, 4)) || '-' || upper(substr(translate(replace(gen_random_uuid()::text, '-', ''), '01', 'wx'), 1, 4));
$$;
create or replace function public.create_class(sid uuid, cid text, nm text, tm text default null, seats int default null, new_code text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare k uuid; cd text;
begin
  if not public.is_manager_of(sid) then raise exception 'school managers only'; end if;
  if not public.is_admin() and not exists (select 1 from public.school_courses where school_id = sid and course_id = cid) then raise exception 'this school is not licensed for that course'; end if;
  cd := coalesce(nullif(trim(new_code), ''), public.make_code());
  insert into public.classes (school_id, course_id, name, term, code, max_students, created_by) values (sid, cid, trim(nm), nullif(trim(tm), ''), cd, seats, auth.uid()) returning id into k;
  perform public.log_action('create class', trim(nm), cid, sid);
  return k;
end $$;
create or replace function public.update_class(kid uuid, nm text, tm text, seats int, expires date, closed boolean) returns void
language plpgsql security definer set search_path = public as $$
declare sid uuid;
begin
  if not public.can_manage_class(kid) then raise exception 'school managers only'; end if;
  update public.classes set name = trim(nm), term = nullif(trim(tm), ''), max_students = seats, code_expires = expires, archived = closed where id = kid returning school_id into sid;
  perform public.log_action(case when closed then 'archive class' else 'update class' end, trim(nm), null, sid);
end $$;
create or replace function public.set_class_code(kid uuid, new_code text default null) returns text
language plpgsql security definer set search_path = public as $$
declare cd text; sid uuid;
begin
  if not public.can_teach_class(kid) then raise exception 'instructors only'; end if;
  cd := coalesce(nullif(trim(new_code), ''), public.make_code());
  if length(cd) < 6 then raise exception 'code too short (use at least 6 characters)'; end if;
  update public.classes set code = cd where id = kid returning school_id into sid;
  perform public.log_action('change class code', kid::text, 'code changed', sid);
  return cd;
end $$;
-- (replaces the older one that was keyed by course id)
drop function if exists public.set_class_exam(text, text, date);
create or replace function public.set_class_exam(kid uuid, nm text, d date) returns void
language plpgsql security definer set search_path = public as $$
declare sid uuid;
begin
  if not public.can_teach_class(kid) then raise exception 'instructors only'; end if;
  update public.classes set exam_name = nullif(trim(nm), ''), exam_date = d where id = kid returning school_id into sid;
  perform public.log_action('set exam date', kid::text, coalesce(nm, '') || ' ' || coalesce(d::text, 'cleared'), sid);
end $$;
create or replace function public.remove_student(uid uuid, kid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare em text; sid uuid;
begin
  if not public.can_teach_class(kid) then raise exception 'instructors only'; end if;
  select email into em from public.profiles where id = uid;
  delete from public.enrollments where user_id = uid and class_id = kid;
  select school_id into sid from public.classes where id = kid;
  perform public.log_action('remove student from class', em, kid::text, sid);
end $$;

-- students can leave a class on their own
create or replace function public.leave_class(kid uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.enrollments where user_id = auth.uid() and class_id = kid;
end $$;

-- 11. adding people by email --------------------------------------------------------------------------------------------------------------
create or replace function public.apply_invites_for(uid uuid) returns int
language plpgsql security definer set search_path = public, auth as $$
declare r public.invites; em text; n int := 0;
begin
  if not public.email_ok(uid) then return 0; end if;   -- roles only go to emails the person has confirmed
  select email into em from auth.users where id = uid;
  for r in select * from public.invites i where lower(i.email) = lower(em) and i.accepted_at is null and not i.revoked and i.expires_at > now() loop
    if r.role = 'admin' then update public.profiles set is_admin = true, access_ok = true where id = uid;
    elsif r.role = 'manager' then insert into public.school_managers (user_id, school_id) values (uid, r.school_id) on conflict do nothing;
    elsif r.role = 'teacher' then insert into public.class_teachers (user_id, class_id) values (uid, r.class_id) on conflict do nothing; end if;
    update public.invites set accepted_at = now() where id = r.id;
    insert into public.admin_audit (actor, action, target, detail, school_id) values (uid, 'invite accepted', em, r.role, r.school_id);
    n := n + 1;
  end loop;
  return n;
end $$;
create or replace function public.claim_invites() returns int
language sql security definer set search_path = public as $$ select public.apply_invites_for(auth.uid()); $$;

-- The owner confirms that Supabase "Confirm email" is on. Until then nobody can be invited by an address that has not signed up yet,
-- because anyone could register that address first and receive the role.
create or replace function public.admin_set_confirm_email(flag boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  insert into public.app_secrets (key, value) values ('confirm_email_on', case when flag then '1' else '0' end) on conflict (key) do update set value = excluded.value;
  perform public.log_action('confirm email setting', case when flag then 'on' else 'off' end);
end $$;
create or replace function public.admin_get_confirm_email() returns boolean
language sql security definer set search_path = public stable as $$
  select case when public.is_admin() then coalesce((select value = '1' from public.app_secrets where key = 'confirm_email_on'), false) else false end;
$$;

-- the platform admin can require two-step login for all staff, but only after using it themselves (so they cannot lock themselves out)
create or replace function public.admin_set_require_mfa(flag boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if flag and public.session_aal() <> 'aal2' then raise exception 'Set up two-step login for your own account and sign in with it first.'; end if;
  insert into public.app_secrets (key, value) values ('require_staff_mfa', case when flag then '1' else '0' end) on conflict (key) do update set value = excluded.value;
  perform public.log_action('require two-step login', case when flag then 'on' else 'off' end);
end $$;
-- anyone signed in may ask (the app needs to know whether to prompt staff)
create or replace function public.mfa_required() returns boolean
language sql security definer set search_path = public stable as $$
  select coalesce((select value = '1' from public.app_secrets where key = 'require_staff_mfa'), false);
$$;

create or replace function public.invite_user(target_email text, rl text, sid uuid default null, kid uuid default null) returns text
language plpgsql security definer set search_path = public, auth as $$
declare em text := lower(trim(target_email)); uid uuid; scope uuid; iid uuid;
begin
  if em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'that does not look like an email address'; end if;
  if rl = 'admin' then
    if not public.is_admin() then raise exception 'admin only'; end if;
  elsif rl = 'manager' then
    if not public.is_admin() then raise exception 'only the platform admin can add school managers'; end if;
    if sid is null then raise exception 'choose a school'; end if;
  elsif rl = 'teacher' then
    if kid is null then raise exception 'choose a class'; end if;
    select school_id into scope from public.classes where id = kid;
    if scope is null then raise exception 'unknown class'; end if;
    if not public.is_manager_of(scope) then raise exception 'only school managers can add instructors'; end if;
    sid := scope;
  else raise exception 'unknown role'; end if;
  select id into uid from auth.users where lower(email) = em;
  if uid is null and coalesce((select value from public.app_secrets where key = 'confirm_email_on'), '0') <> '1' then
    raise exception 'Turn on Confirm email (Workspace, Settings) before inviting someone who has not signed up yet.';
  end if;
  update public.invites set revoked = true where lower(email) = em and role = rl and accepted_at is null and not revoked
     and coalesce(school_id, '00000000-0000-0000-0000-000000000000') = coalesce(sid, '00000000-0000-0000-0000-000000000000')
     and coalesce(class_id, '00000000-0000-0000-0000-000000000000') = coalesce(kid, '00000000-0000-0000-0000-000000000000');
  insert into public.invites (email, role, school_id, class_id, invited_by) values (em, rl, sid, kid, auth.uid()) returning id into iid;
  perform public.log_action('invite ' || rl, em, null, sid);
  if uid is not null and public.apply_invites_for(uid) > 0 then return 'added'; end if;
  return 'invited';
end $$;
create or replace function public.revoke_invite(iid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r public.invites;
begin
  select * into r from public.invites where id = iid;
  if r.id is null then return; end if;
  if not (public.is_admin() or (r.school_id is not null and public.is_manager_of(r.school_id))) then raise exception 'not allowed'; end if;
  update public.invites set revoked = true where id = iid;
  perform public.log_action('revoke invite', r.email, r.role, r.school_id);
end $$;
create or replace function public.remove_teacher(uid uuid, kid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare em text; sid uuid;
begin
  if not public.can_manage_class(kid) then raise exception 'school managers only'; end if;
  select email into em from public.profiles where id = uid;
  delete from public.class_teachers where user_id = uid and class_id = kid;
  select school_id into sid from public.classes where id = kid;
  perform public.log_action('remove instructor', em, kid::text, sid);
end $$;
create or replace function public.remove_manager(uid uuid, sid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare em text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select email into em from public.profiles where id = uid;
  delete from public.school_managers where user_id = uid and school_id = sid;
  perform public.log_action('remove school manager', em, null, sid);
end $$;
-- platform admins: add by email, remove (the last admin can never be removed)
create or replace function public.admin_set_admin(target_email text, flag boolean) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select id into uid from public.profiles where lower(email) = lower(trim(target_email));
  if uid is null then raise exception 'no account with that email'; end if;
  if flag and not public.email_ok(uid) then raise exception 'that person must confirm their email first'; end if;
  if not flag and (select count(*) from public.profiles where is_admin) <= 1 then raise exception 'you cannot remove the last admin'; end if;
  update public.profiles set is_admin = flag, access_ok = access_ok or flag where id = uid;
  perform public.log_action(case when flag then 'add admin' else 'remove admin' end, lower(trim(target_email)));
end $$;
create or replace function public.list_admins() returns table (user_id uuid, email text, display_name text)
language sql security definer set search_path = public stable as $$
  select p.id, p.email, p.display_name from public.profiles p where p.is_admin and public.is_admin() order by p.email;
$$;
-- the old instructor tools were keyed by course id; the new ones above replace them
drop function if exists public.admin_set_instructor(text, text, boolean);
drop function if exists public.instructor_get_codes();
drop function if exists public.instructor_set_code(text, text);
drop function if exists public.instructor_remove_student(uuid, text);

-- new accounts: roles from invites are applied once the email is confirmed -------------------------------------------------------------------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare adm text; doms text; ok boolean;
begin
  select value into adm from public.app_secrets where key = 'admin_email';
  select value into doms from public.app_secrets where key = 'allowed_domains';
  if doms is not null and btrim(doms) <> '' and lower(new.email) <> lower(coalesce(adm, '')) then
    select exists (select 1 from unnest(string_to_array(replace(doms, ' ', ''), ',')) d where d <> '' and lower(new.email) like '%@' || d) into ok;
    if not ok then   -- someone a school or the admin invited by email may always sign up with that address
      select exists (select 1 from public.invites i where lower(i.email) = lower(new.email) and i.accepted_at is null and not i.revoked and i.expires_at > now()) into ok;
    end if;
    if not ok then raise exception 'Sign-ups are limited to approved school email addresses.'; end if;
  end if;
  insert into public.profiles (id, email, display_name, is_admin, access_ok)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)),
          lower(new.email) = lower(coalesce(adm, '')), lower(new.email) = lower(coalesce(adm, '')));
  perform public.apply_invites_for(new.id);
  return new;
end $$;
create or replace function public.on_user_confirmed() returns trigger
language plpgsql security definer set search_path = public as $$
begin perform public.apply_invites_for(new.id); return new; end $$;
drop trigger if exists on_auth_user_confirmed on auth.users;
create trigger on_auth_user_confirmed after update of email_confirmed_at on auth.users
  for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null) execute function public.on_user_confirmed();

-- 12. dashboards for staff (small answers, filtered to what the caller may see) ---------------------------------------------------------------
drop function if exists public.staff_schools();
create or replace function public.staff_schools() returns table (school_id uuid, name text, region text, active boolean, seat_limit int, seats_used int, courses text[], classes int, teachers int, managers int, students int, active7 int, require_approval boolean)
language sql security definer set search_path = public stable as $$
  select s.id, s.name, s.region, s.active, s.seat_limit,
    (select count(distinct e.user_id)::int from public.enrollments e join public.classes c on c.id = e.class_id where c.school_id = s.id),
    coalesce((select array_agg(sc.course_id order by sc.course_id) from public.school_courses sc where sc.school_id = s.id), '{}'),
    (select count(*)::int from public.classes c where c.school_id = s.id),
    (select count(distinct t.user_id)::int from public.class_teachers t join public.classes c on c.id = t.class_id where c.school_id = s.id),
    (select count(*)::int from public.school_managers m where m.school_id = s.id),
    (select count(distinct e.user_id)::int from public.enrollments e join public.classes c on c.id = e.class_id where c.school_id = s.id),
    (select count(distinct e.user_id)::int from public.enrollments e join public.classes c on c.id = e.class_id join public.progress_summary ps on ps.user_id = e.user_id and ps.course_id = c.course_id
       where c.school_id = s.id and ps.last_active > now() - interval '7 days'),
    s.require_approval
  from public.schools s
  where public.is_manager_of(s.id) or exists (select 1 from public.class_teachers t join public.classes c on c.id = t.class_id where t.user_id = auth.uid() and c.school_id = s.id)
  order by s.name;
$$;
-- (one pass over the enrolments instead of a lookup per class, so a school with hundreds of classes still answers quickly)
drop function if exists public.staff_classes(uuid);
create or replace function public.staff_classes(sid uuid default null, kid uuid default null) returns table (class_id uuid, school_id uuid, school_name text, course_id text, name text, term text, code text, code_expires date, max_students int, exam_name text, exam_date date, archived boolean, students int, active7 int, avg_pct int, avg_mastery int, teachers jsonb)
language sql security definer set search_path = public stable as $$
  with vis as (
    select c.* from public.classes c where (sid is null or c.school_id = sid) and (kid is null or c.id = kid) and public.can_teach_class(c.id)
  ), agg as (
    select e.class_id, count(*)::int students,
           count(ps.user_id) filter (where ps.last_active > now() - interval '7 days')::int active7,
           coalesce(round(avg(ps.pct))::int, 0) avg_pct, coalesce(round(avg(ps.mastery))::int, 0) avg_mastery
    from vis c join public.enrollments e on e.class_id = c.id
    left join public.progress_summary ps on ps.user_id = e.user_id and ps.course_id = c.course_id
    group by e.class_id
  ), tch as (
    select t.class_id, jsonb_agg(jsonb_build_object('id', p.id, 'email', p.email, 'name', p.display_name) order by p.email) teachers
    from public.class_teachers t join public.profiles p on p.id = t.user_id where t.class_id in (select id from vis) group by t.class_id
  )
  select c.id, c.school_id, s.name, c.course_id, c.name, c.term, c.code, c.code_expires, c.max_students, c.exam_name, c.exam_date, c.archived,
         coalesce(a.students, 0), coalesce(a.active7, 0), coalesce(a.avg_pct, 0), coalesce(a.avg_mastery, 0), coalesce(t.teachers, '[]'::jsonb)
  from vis c join public.schools s on s.id = c.school_id left join agg a on a.class_id = c.id left join tch t on t.class_id = c.id
  order by s.name, c.archived, c.name;
$$;
create or replace function public.class_roster(kid uuid) returns table (user_id uuid, email text, display_name text, blocked boolean, joined_at timestamptz, pct int, mastery int, read_topics int, cards_known int, cards_total int, quiz_attempts int, quiz_correct int, last_active timestamptz)
language sql security definer set search_path = public stable as $$
  select p.id, p.email, p.display_name, p.blocked, e.joined_at, coalesce(ps.pct, 0), coalesce(ps.mastery, 0), coalesce(ps.read_topics, 0), coalesce(ps.cards_known, 0), coalesce(ps.cards_total, 0),
         coalesce(ps.quiz_attempts, 0), coalesce(ps.quiz_correct, 0), ps.last_active
  from public.enrollments e join public.classes c on c.id = e.class_id join public.profiles p on p.id = e.user_id
  left join public.progress_summary ps on ps.user_id = e.user_id and ps.course_id = c.course_id
  where e.class_id = kid and public.can_teach_class(kid) order by p.display_name, p.email;
$$;
-- how every question did across a class (for "hardest questions")
create or replace function public.class_question_stats(kid uuid) returns table (qid text, attempts int, correct int)
language sql security definer set search_path = public stable as $$
  select q.key, sum((q.value ->> 'attempts')::bigint)::int, sum(coalesce((q.value ->> 'correct')::bigint, 0))::int
  from public.enrollments e join public.progress p on p.user_id = e.user_id, jsonb_each(case when jsonb_typeof(p.data -> 'quiz') = 'object' then p.data -> 'quiz' else '{}'::jsonb end) q
  where e.class_id = kid and public.can_teach_class(kid) and jsonb_typeof(q.value) = 'object'
    and (q.value ->> 'attempts') ~ '^[0-9]{1,6}$' and coalesce(q.value ->> 'correct', '0') ~ '^[0-9]{1,6}$'
  group by q.key;
$$;
create or replace function public.staff_people(sid uuid) returns table (role text, user_id uuid, email text, display_name text, classes text[])
language sql security definer set search_path = public stable as $$
  select 'manager'::text, p.id, p.email, p.display_name, '{}'::text[] from public.school_managers m join public.profiles p on p.id = m.user_id where m.school_id = sid and public.is_manager_of(sid)
  union all
  select 'teacher', p.id, p.email, p.display_name, array_agg(c.name order by c.name)
  from public.class_teachers t join public.classes c on c.id = t.class_id join public.profiles p on p.id = t.user_id
  where c.school_id = sid and public.is_manager_of(sid) group by p.id, p.email, p.display_name
  order by 1, 3;
$$;
create or replace function public.list_invites(sid uuid default null) returns table (id uuid, email text, role text, school_id uuid, class_id uuid, created_at timestamptz, expires_at timestamptz)
language sql security definer set search_path = public stable as $$
  select i.id, i.email, i.role, i.school_id, i.class_id, i.created_at, i.expires_at from public.invites i
  where i.accepted_at is null and not i.revoked and i.expires_at > now()
    and ((sid is null and public.is_admin()) or (sid is not null and (i.school_id = sid) and public.is_manager_of(sid)))
  order by i.created_at desc;
$$;

-- 13. feedback now points at the class ----------------------------------------------------------------------------------------------------------
alter table public.feedback add column if not exists class_uuid uuid;
drop policy if exists "feedback read" on public.feedback;
create policy "feedback read" on public.feedback for select using (public.is_admin() or (class_uuid is not null and public.can_teach_class(class_uuid)));
create or replace function public.submit_feedback(cid text, r int, m text) returns void
language plpgsql security definer set search_path = public as $$
declare k uuid;
begin
  if auth.uid() is null then return; end if;
  if (select count(*) from public.feedback where user_id = auth.uid() and at > now() - interval '1 day') >= 5 then raise exception 'too many messages today'; end if;
  begin k := cid::uuid; exception when others then k := null; end;
  if k is null then select e.class_id into k from public.enrollments e join public.classes c on c.id = e.class_id where e.user_id = auth.uid() and c.course_id = cid limit 1; end if;
  insert into public.feedback (user_id, class_id, class_uuid, rating, message) values (auth.uid(), cid, k, r, left(coalesce(m, ''), 1000));
end $$;

-- 14. grants --------------------------------------------------------------------------------------------------------------------------------------
grant execute on function
  public.is_manager_of(uuid), public.is_teacher_of(uuid), public.can_manage_class(uuid), public.can_teach_class(uuid), public.can_view_student(uuid),
  public.has_course(text), public.has_class(text), public.join_class(text), public.redeem_class_by_code(text), public.redeem_class_code(text, text), public.my_classes(), public.my_roles(),
  public.admin_create_school(text, text, int), public.admin_update_school(uuid, text, text, boolean, int), public.admin_delete_school(uuid, boolean), public.admin_set_school_course(uuid, text, boolean),
  public.create_class(uuid, text, text, text, int, text), public.update_class(uuid, text, text, int, date, boolean), public.set_class_code(uuid, text),
  public.set_class_exam(uuid, text, date), public.remove_student(uuid, uuid), public.leave_class(uuid), public.claim_invites(), public.invite_user(text, text, uuid, uuid), public.revoke_invite(uuid),
  public.remove_teacher(uuid, uuid), public.remove_manager(uuid, uuid), public.admin_set_admin(text, boolean), public.list_admins(), public.admin_set_confirm_email(boolean), public.admin_get_confirm_email(), public.admin_set_require_mfa(boolean), public.mfa_required(),
  public.staff_schools(), public.staff_classes(uuid, uuid), public.class_roster(uuid), public.class_question_stats(uuid), public.staff_people(uuid), public.list_invites(uuid),
  public.submit_feedback(text, int, text)
to authenticated;
-- Postgres lets everybody run a new function unless it is told otherwise. These are for people who are logged in (each one refuses a visitor anyway).
-- The permission helpers above (is_manager_of ... has_class) stay open: table rules call them.
revoke execute on function
  public.join_class(text), public.redeem_class_by_code(text), public.redeem_class_code(text, text), public.my_classes(), public.my_roles(),
  public.admin_create_school(text, text, int), public.admin_update_school(uuid, text, text, boolean, int), public.admin_delete_school(uuid, boolean), public.admin_set_school_course(uuid, text, boolean),
  public.create_class(uuid, text, text, text, int, text), public.update_class(uuid, text, text, int, date, boolean), public.set_class_code(uuid, text),
  public.set_class_exam(uuid, text, date), public.remove_student(uuid, uuid), public.leave_class(uuid), public.claim_invites(), public.invite_user(text, text, uuid, uuid), public.revoke_invite(uuid),
  public.remove_teacher(uuid, uuid), public.remove_manager(uuid, uuid), public.admin_set_admin(text, boolean), public.list_admins(), public.admin_set_confirm_email(boolean), public.admin_get_confirm_email(), public.admin_set_require_mfa(boolean), public.mfa_required(),
  public.staff_schools(), public.staff_classes(uuid, uuid), public.class_roster(uuid), public.class_question_stats(uuid), public.staff_people(uuid), public.list_invites(uuid),
  public.submit_feedback(text, int, text)
from public, anon;
revoke all on function public.email_ok(uuid), public.apply_invites_for(uuid), public.on_user_confirmed(), public.audit_immutable(), public.make_code(), public.session_aal(), public.staff_step_ok() from public, anon, authenticated;

-- let the API pick up the new functions straight away
notify pgrst, 'reload schema';

-- Patch 7: instructors add their own questions, flashcards, notes, announcements and whole lectures to their class, with pictures in a private bucket.
-- Run once in Supabase > SQL Editor, after RUN-ME-2.sql. Safe to run more than once.
-- Nothing changes for students until an instructor publishes something. The shared course material itself can never be changed from here.

-- 1. a school can ask that a manager approves what instructors publish ------------------------------------------------------------------
alter table public.schools add column if not exists require_approval boolean not null default false;

-- 2. the rules every item must follow (the app checks the same rules; tools/test_sql.mjs makes sure they agree) ---------------------------
-- a text value of lo to hi characters that is already trimmed, with no control, invisible direction or spacing characters and without the app's reserved marker
create or replace function public.txt_ok(v jsonb, lo int, hi int) returns boolean
language sql immutable as $$
  select coalesce(
    jsonb_typeof(v) = 'string'
    and (v #>> '{}') !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200b\u2028-\u202e\u2066-\u2069\ufeff]'
    and position(chr(8291) in (v #>> '{}')) = 0
    and (v #>> '{}') = regexp_replace(v #>> '{}', '^[ \t\r\n]+|[ \t\r\n]+$', '', 'g')
    and char_length(v #>> '{}') between lo and hi,
    false);
$$;
create or replace function public.img_ok(v jsonb) returns boolean
language sql immutable as $$
  select coalesce(jsonb_typeof(v) = 'object' and (v - array['path', 'alt']) = '{}'::jsonb and public.txt_ok(v -> 'path', 5, 200) and public.txt_ok(v -> 'alt', 1, 200), false);
$$;
-- the first thing wrong with an item, or null when it is fine
create or replace function public.item_problem(k text, b jsonb) returns text
language plpgsql immutable as $$
declare n int; o jsonb; seen text[] := '{}'; t text; s text;
begin
  if b is null or jsonb_typeof(b) <> 'object' then return 'That is not a valid item.'; end if;
  if k = 'question' then
    if (b - array['q', 'options', 'answer', 'why', 'img']) <> '{}'::jsonb then return 'This question has fields that are not allowed.'; end if;
    if not public.txt_ok(b -> 'q', 3, 700) then return 'Write the question (3 to 700 characters).'; end if;
    if coalesce(jsonb_typeof(b -> 'options'), '') <> 'array' then return 'Add the answer options.'; end if;
    n := jsonb_array_length(b -> 'options');
    if n < 2 or n > 5 then return 'Use 2 to 5 answer options.'; end if;
    for o in select * from jsonb_array_elements(b -> 'options') loop
      if not public.txt_ok(o, 1, 300) then return 'Each answer option needs 1 to 300 characters.'; end if;
      t := lower(regexp_replace(o #>> '{}', '^[ \t\r\n]+|[ \t\r\n]+$', '', 'g'));
      if t = any (seen) then return 'Two answer options are the same.'; end if;
      seen := seen || t;
    end loop;
    if coalesce(jsonb_typeof(b -> 'answer'), '') <> 'number' or (b ->> 'answer') !~ '^[0-9]{1,3}$' then return 'Mark which option is correct.'; end if;
    if (b ->> 'answer')::int >= n then return 'Mark which option is correct.'; end if;
    if jsonb_exists(b, 'why') and not public.txt_ok(b -> 'why', 0, 800) then return 'The explanation can be up to 800 characters.'; end if;
    if jsonb_exists(b, 'img') and not public.img_ok(b -> 'img') then return 'The picture needs a description for people who cannot see it.'; end if;
    return null;
  elsif k = 'card' then
    if (b - array['front', 'back', 'short']) <> '{}'::jsonb then return 'This flashcard has fields that are not allowed.'; end if;
    if not public.txt_ok(b -> 'front', 1, 200) then return 'Write the front of the card (up to 200 characters).'; end if;
    if not public.txt_ok(b -> 'back', 1, 800) then return 'Write the back of the card (up to 800 characters).'; end if;
    if jsonb_exists(b, 'short') and not public.txt_ok(b -> 'short', 0, 100) then return 'The short version can be up to 100 characters.'; end if;
    return null;
  elsif k = 'note' then
    if (b - array['title', 'bullets', 'img']) <> '{}'::jsonb then return 'This note has fields that are not allowed.'; end if;
    if not public.txt_ok(b -> 'title', 1, 150) then return 'Give the note a title (up to 150 characters).'; end if;
    if jsonb_exists(b, 'bullets') then
      if coalesce(jsonb_typeof(b -> 'bullets'), '') <> 'array' or jsonb_array_length(b -> 'bullets') > 15 then return 'A note can have up to 15 points.'; end if;
      for o in select * from jsonb_array_elements(b -> 'bullets') loop
        if not public.txt_ok(o, 1, 500) then return 'Each point needs 1 to 500 characters.'; end if;
      end loop;
    end if;
    if jsonb_exists(b, 'img') and not public.img_ok(b -> 'img') then return 'The picture needs a description for people who cannot see it.'; end if;
    return null;
  elsif k = 'lecture' then
    if (b - array['title', 'chapter', 'icon', 'intro']) <> '{}'::jsonb then return 'This lecture has fields that are not allowed.'; end if;
    if not public.txt_ok(b -> 'title', 1, 100) then return 'Give the lecture a title (up to 100 characters).'; end if;
    if jsonb_exists(b, 'chapter') and not public.txt_ok(b -> 'chapter', 0, 60) then return 'The label can be up to 60 characters.'; end if;
    if jsonb_exists(b, 'icon') and not public.txt_ok(b -> 'icon', 1, 8) then return 'Pick an icon.'; end if;
    if jsonb_exists(b, 'intro') and not public.txt_ok(b -> 'intro', 0, 600) then return 'The introduction can be up to 600 characters.'; end if;
    return null;
  elsif k = 'announcement' then
    if (b - array['title', 'text', 'until']) <> '{}'::jsonb then return 'This announcement has fields that are not allowed.'; end if;
    if not public.txt_ok(b -> 'title', 1, 120) then return 'Give the announcement a title (up to 120 characters).'; end if;
    if jsonb_exists(b, 'text') and not public.txt_ok(b -> 'text', 0, 1500) then return 'The message can be up to 1500 characters.'; end if;
    if jsonb_exists(b, 'until') then
      s := b ->> 'until';
      if coalesce(jsonb_typeof(b -> 'until'), '') <> 'string' or s !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or s < '2000-01-01' or s > '2100-12-31' then return 'Choose a valid last day to show it.'; end if;
      begin
        if to_char(s::date, 'YYYY-MM-DD') <> s then return 'Choose a valid last day to show it.'; end if;
      exception when others then return 'Choose a valid last day to show it.';
      end;
    end if;
    return null;
  end if;
  return 'Unknown kind of item.';
end $$;

-- 3. the items -----------------------------------------------------------------------------------------------------------------------------
-- kind: lecture (a whole lecture of this class), note, card, question (each belongs to a lecture: lecture_ref is a course lecture id such as 'motion',
-- or the id of one of this class's own lectures), announcement. Students read published items of their classes; the class's staff read everything.
create table if not exists public.class_items (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes(id) on delete cascade,
  kind text not null check (kind in ('lecture', 'note', 'card', 'question', 'announcement')),
  lecture_ref text,
  position int not null default 0,
  status text not null default 'draft' check (status in ('draft', 'review', 'published')),
  body jsonb not null,
  author_id uuid,
  author_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint class_items_ref check ((kind in ('note', 'card', 'question')) = (lecture_ref is not null)),
  constraint class_items_size check (pg_column_size(body) < 24000));
create index if not exists class_items_class_idx on public.class_items (class_id, kind, lecture_ref, position);
create index if not exists class_items_img_idx on public.class_items ((body #>> '{img,path}')) where (body #>> '{img,path}') is not null;
alter table public.class_items enable row level security;
revoke all on public.class_items from anon, authenticated;     -- every change goes through the functions below
grant select on public.class_items to authenticated;

-- a school that is suspended shows nothing to its students
create or replace function public.class_open(cid uuid) returns boolean
language sql security definer set search_path = public stable as $$
  select exists (select 1 from public.classes c join public.schools s on s.id = c.school_id where c.id = cid and s.active);
$$;
-- the staff of a class may change what it holds, unless its school is suspended (the platform admin always may)
create or replace function public.class_writable(cid uuid) returns boolean
language sql security definer set search_path = public stable as $$
  select public.can_teach_class(cid) and (public.class_open(cid) or public.is_admin());
$$;
create or replace function public.require_class_staff(cid uuid) returns void
language plpgsql security definer set search_path = public stable as $$
begin
  if auth.uid() is null or not public.can_teach_class(cid) then raise exception 'instructors only'; end if;
  if not public.class_open(cid) and not public.is_admin() then raise exception 'This school is suspended, so nothing in it can be changed.'; end if;
end $$;
drop policy if exists "class items read" on public.class_items;
create policy "class items read" on public.class_items for select using (
  public.can_teach_class(class_id)
  or (status = 'published' and public.class_open(class_id) and exists (select 1 from public.enrollments e where e.user_id = auth.uid() and e.class_id = class_items.class_id)));

-- 4. adding, changing, publishing, removing ------------------------------------------------------------------------------------------------
create or replace function public.save_class_item(kid uuid, k text, ref text, b jsonb, item_id uuid default null, pos int default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare sid uuid; p text; cnt int; per int; cur public.class_items; st text; newid uuid; nm text; cname text; mgr boolean; req boolean;
begin
  perform public.require_class_staff(kid);
  select c.school_id, c.name, s.require_approval into sid, cname, req from public.classes c join public.schools s on s.id = c.school_id where c.id = kid;
  if sid is null then raise exception 'unknown class'; end if;
  if k not in ('lecture', 'note', 'card', 'question', 'announcement') then raise exception 'unknown kind'; end if;
  p := public.item_problem(k, b);
  if p is not null then raise exception '%', p; end if;
  if jsonb_exists(b, 'img') then
    if (b -> 'img' ->> 'path') not like (kid::text || '/%') then raise exception 'That picture belongs to another class.'; end if;
    -- exactly a file of this class, named the way the app names them (the same rule as the upload policy below)
    if (b -> 'img' ->> 'path') !~ ('^' || kid::text || '/[A-Za-z0-9_-]{8,64}[.](webp|jpg|png)$') then raise exception 'That picture file name is not valid.'; end if;
  end if;
  if k in ('note', 'card', 'question') then
    if coalesce(ref, '') = '' then raise exception 'Choose a lecture.'; end if;
    if ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      if not exists (select 1 from public.class_items x where x.id = ref::uuid and x.class_id = kid and x.kind = 'lecture') then raise exception 'That lecture is not in this class.'; end if;
    elsif ref !~ '^[a-z0-9][a-z0-9_-]{1,39}$' then raise exception 'Choose a lecture.'; end if;
  elsif ref is not null then raise exception 'This kind of item does not belong to a lecture.';
  end if;
  mgr := public.is_manager_of(sid);
  perform pg_advisory_xact_lock(hashtextextended('class_items:' || kid::text, 0));   -- one save at a time per class, so the limits below are counted correctly
  if item_id is not null then
    select * into cur from public.class_items where id = item_id;
    if cur.id is null or cur.class_id <> kid then raise exception 'That item is not in this class.'; end if;
    if cur.kind <> k then raise exception 'The kind of an item cannot change.'; end if;
    if ref is not null and ref is distinct from cur.lecture_ref then
      select count(*) into per from public.class_items where class_id = kid and lecture_ref = ref;
      if per >= 200 then raise exception 'That lecture already has 200 items, the most it can hold.'; end if;
    end if;
    st := cur.status;
    if st = 'published' and req and not mgr then st := 'review'; end if;   -- in a school that wants approval, a changed item goes back for review
    update public.class_items set body = b, lecture_ref = ref, position = coalesce(pos, position), status = st, updated_at = now() where id = item_id;
    if cur.status <> 'draft' then   -- a change that students (or the approving manager) can see is in the audit trail
      perform public.log_action('edit class item', left(coalesce(b ->> 'title', b ->> 'q', b ->> 'front', ''), 60), cname || case when st <> cur.status then ' (sent back for approval)' else '' end, sid);
    end if;
    return item_id;
  end if;
  select count(*) into cnt from public.class_items where class_id = kid;
  if cnt >= 600 then raise exception 'This class already has 600 items, the most it can hold.'; end if;
  if ref is not null then
    select count(*) into per from public.class_items where class_id = kid and lecture_ref = ref;
    if per >= 200 then raise exception 'That lecture already has 200 items, the most it can hold.'; end if;
  end if;
  select display_name into nm from public.profiles where id = auth.uid();
  insert into public.class_items (class_id, kind, lecture_ref, position, status, body, author_id, author_name)
  values (kid, k, ref, coalesce(pos, (select coalesce(max(x.position), 0) + 1 from public.class_items x where x.class_id = kid and x.kind = k and x.lecture_ref is not distinct from ref)), 'draft', b, auth.uid(), nm)
  returning id into newid;
  perform public.log_action('add ' || k, left(coalesce(b ->> 'title', b ->> 'q', b ->> 'front', ''), 60), cname, sid);
  return newid;
end $$;

-- draft -> published (or, in a school that wants approval, -> review until a manager approves); published/review -> draft takes it back.
-- expected_at: the updated_at of the version the person looked at; a manager deciding on a queued item passes it, so they cannot approve a version they did not see.
drop function if exists public.set_class_item_status(uuid, text, boolean);
create or replace function public.set_class_item_status(item_id uuid, new_status text, with_children boolean default false, expected_at timestamptz default null) returns text
language plpgsql security definer set search_path = public as $$
declare cur public.class_items; sid uuid; mgr boolean; req boolean; res text; kids text; cname text; n int := 0;
begin
  if new_status not in ('draft', 'review', 'published') then raise exception 'unknown status'; end if;
  select * into cur from public.class_items where id = item_id;
  if cur.id is null then raise exception 'no such item'; end if;
  perform public.require_class_staff(cur.class_id);
  select c.school_id, c.name, s.require_approval into sid, cname, req from public.classes c join public.schools s on s.id = c.school_id where c.id = cur.class_id;
  mgr := public.is_manager_of(sid);
  if expected_at is not null and cur.updated_at <> expected_at then raise exception 'This item was changed after you opened it. Reload the page and look at it again before you decide.'; end if;
  -- an item that is already published stays published, but what is inside a lecture never inherits that: each item gets what its own publish would give
  res := case when new_status = 'draft' then 'draft' when cur.status = 'published' then 'published' when req and not mgr then 'review' else 'published' end;
  kids := case when new_status = 'draft' then 'draft' when req and not mgr then 'review' else 'published' end;
  update public.class_items set status = res, updated_at = now() where id = item_id;
  if with_children and cur.kind = 'lecture' then
    update public.class_items set status = kids, updated_at = now()
     where class_id = cur.class_id and lecture_ref = item_id::text
       and case kids when 'draft' then status <> 'draft' when 'review' then status = 'draft' else status <> 'published' end;
    get diagnostics n = row_count;
  end if;
  perform public.log_action(case res when 'published' then 'publish class item' when 'review' then 'submit class item for approval' else 'unpublish class item' end,
                            left(coalesce(cur.body ->> 'title', cur.body ->> 'q', cur.body ->> 'front', ''), 60),
                            cname || case when n = 0 then '' else ', with ' || n || case when n = 1 then ' item' else ' items' end || ' inside' end, sid);
  return res;
end $$;

-- removes an item (a lecture takes its notes, cards and questions with it) and tells the app which pictures to delete
create or replace function public.delete_class_item(item_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cur public.class_items; paths jsonb; sid uuid; cname text;
begin
  select * into cur from public.class_items where id = item_id;
  if cur.id is null then return '[]'::jsonb; end if;
  perform public.require_class_staff(cur.class_id);
  select c.school_id, c.name into sid, cname from public.classes c where c.id = cur.class_id;
  select coalesce(jsonb_agg(x.body #>> '{img,path}') filter (where x.body #>> '{img,path}' is not null), '[]'::jsonb) into paths
    from public.class_items x where x.class_id = cur.class_id and (x.id = item_id or (cur.kind = 'lecture' and x.lecture_ref = item_id::text));
  delete from public.class_items where class_id = cur.class_id and (id = item_id or (cur.kind = 'lecture' and lecture_ref = item_id::text));
  perform public.log_action('delete class item', left(coalesce(cur.body ->> 'title', cur.body ->> 'q', cur.body ->> 'front', ''), 60), cname, sid);
  return paths;
end $$;

create or replace function public.reorder_class_items(kid uuid, ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.require_class_staff(kid);
  update public.class_items c set position = o.ord from unnest(ids) with ordinality as o(id, ord) where c.id = o.id and c.class_id = kid;
end $$;

-- a copy of one class's items in another class (for next term). Everything arrives as a draft. Pictures must be copied by the app: the rows returned
-- say which file goes where.
create or replace function public.copy_class_items(from_kid uuid, to_kid uuid) returns table (new_id uuid, old_path text, new_path text)
language plpgsql security definer set search_path = public as $$
declare r public.class_items; m jsonb := '{}'::jsonb; nid uuid; nb jsonb; nref text; op text; np text; have int; adding int; nm text; from_sid uuid; to_sid uuid; from_name text; to_name text;
begin
  if auth.uid() is null or not public.can_teach_class(from_kid) or not public.can_teach_class(to_kid) then raise exception 'instructors only'; end if;
  perform public.require_class_staff(to_kid);   -- the class being copied from may be read-only (suspended), the one being filled may not
  if from_kid = to_kid then raise exception 'Choose a different class.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('class_items:' || to_kid::text, 0));   -- one fill at a time per class, so the limits are counted correctly
  select count(*) into have from public.class_items where class_id = to_kid;
  select count(*) into adding from public.class_items where class_id = from_kid and kind <> 'announcement';
  if have + adding > 600 then raise exception 'The other class would have more than 600 items.'; end if;
  select display_name into nm from public.profiles where id = auth.uid();
  for r in select * from public.class_items where class_id = from_kid and kind = 'lecture' order by position, created_at loop
    insert into public.class_items (class_id, kind, position, status, body, author_id, author_name) values (to_kid, 'lecture', r.position, 'draft', r.body, auth.uid(), nm) returning id into nid;
    m := m || jsonb_build_object(r.id::text, nid::text);
  end loop;
  for r in select * from public.class_items where class_id = from_kid and kind in ('note', 'card', 'question') order by position, created_at loop
    nref := coalesce(m ->> r.lecture_ref, r.lecture_ref);
    nb := r.body; op := nb #>> '{img,path}'; np := null;
    if op is not null then np := to_kid::text || '/' || split_part(op, '/', 2); nb := jsonb_set(nb, '{img,path}', to_jsonb(np)); end if;
    insert into public.class_items (class_id, kind, lecture_ref, position, status, body, author_id, author_name) values (to_kid, r.kind, nref, r.position, 'draft', nb, auth.uid(), nm) returning id into nid;
    if op is not null then new_id := nid; old_path := op; new_path := np; return next; end if;
  end loop;
  if exists (select 1 from public.class_items where class_id = to_kid and lecture_ref is not null group by lecture_ref having count(*) > 200) then raise exception 'A lecture in the other class would have more than 200 items.'; end if;
  select school_id, name into from_sid, from_name from public.classes where id = from_kid;
  select school_id, name into to_sid, to_name from public.classes where id = to_kid;
  perform public.log_action('copy class content', from_name, to_name, to_sid);
  if from_sid is distinct from to_sid then perform public.log_action('copy class content out', from_name, to_name, from_sid); end if;   -- the school the content came from keeps a record too
end $$;

create or replace function public.set_school_approval(sid uuid, flag boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_manager_of(sid) then raise exception 'school managers only'; end if;
  update public.schools set require_approval = flag where id = sid;
  perform public.log_action(case when flag then 'require approval of class content' else 'stop requiring approval of class content' end, (select name from public.schools where id = sid), null, sid);
end $$;

-- what is waiting for a manager's approval in a school
create or replace function public.review_queue(sid uuid) returns table (item_id uuid, class_id uuid, class_name text, kind text, lecture_ref text, body jsonb, author_name text, updated_at timestamptz)
language sql security definer set search_path = public stable as $$
  select i.id, i.class_id, c.name, i.kind, i.lecture_ref, i.body, i.author_name, i.updated_at
  from public.class_items i join public.classes c on c.id = i.class_id
  where c.school_id = sid and i.status = 'review' and public.is_manager_of(sid) order by i.updated_at;
$$;

-- 5. pictures: a private bucket. Only the class's staff add files; students read only pictures of published items of their own class ------------
create or replace function public.media_class(name text) returns uuid
language plpgsql immutable as $$ begin return split_part(name, '/', 1)::uuid; exception when others then return null; end $$;
create or replace function public.can_read_media(name text) returns boolean
language sql security definer set search_path = public stable as $$
  select public.can_teach_class(public.media_class(name))
      or (public.class_open(public.media_class(name))
          and exists (select 1 from public.enrollments e join public.class_items i on i.class_id = e.class_id
                      where e.user_id = auth.uid() and e.class_id = public.media_class(name) and i.status = 'published' and (i.body #>> '{img,path}') = name));
$$;
do $$
begin
  if to_regclass('storage.objects') is not null and to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('class-media', 'class-media', false, 1048576, array['image/webp', 'image/jpeg', 'image/png'])
    on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
    execute 'drop policy if exists "class media read" on storage.objects';
    execute $p$create policy "class media read" on storage.objects for select to authenticated using (bucket_id = 'class-media' and public.can_read_media(name))$p$;
    -- a class may hold at most 400 picture files (the app deletes a picture when its item goes; this stops a runaway upload loop; many uploads at the very same moment can overshoot a little)
    execute $f$create or replace function public.media_room(fname text) returns boolean
      language sql security definer set search_path = public, storage stable as $g$
        select (select count(*) from storage.objects o where o.bucket_id = 'class-media' and split_part(o.name, '/', 1) = split_part(fname, '/', 1)) < 400;
      $g$
    $f$;
    execute 'drop policy if exists "class media add" on storage.objects';
    execute $p$create policy "class media add" on storage.objects for insert to authenticated with check (bucket_id = 'class-media'
      and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]{8,64}[.](webp|jpg|png)$' and public.class_writable(public.media_class(name)) and public.media_room(name))$p$;
    execute 'drop policy if exists "class media remove" on storage.objects';
    execute $p$create policy "class media remove" on storage.objects for delete to authenticated using (bucket_id = 'class-media' and public.class_writable(public.media_class(name)))$p$;
  end if;
end $$;

-- 6. who may call what -----------------------------------------------------------------------------------------------------------------------
-- Postgres lets everybody run a new function unless it is told otherwise, so visitors who are not logged in are shut out explicitly.
grant execute on function
  public.save_class_item(uuid, text, text, jsonb, uuid, int), public.set_class_item_status(uuid, text, boolean, timestamptz), public.delete_class_item(uuid), public.reorder_class_items(uuid, uuid[]),
  public.copy_class_items(uuid, uuid), public.set_school_approval(uuid, boolean), public.review_queue(uuid), public.can_read_media(text), public.class_open(uuid), public.class_writable(uuid), public.media_class(text)
to authenticated;
revoke execute on function
  public.save_class_item(uuid, text, text, jsonb, uuid, int), public.set_class_item_status(uuid, text, boolean, timestamptz), public.delete_class_item(uuid), public.reorder_class_items(uuid, uuid[]),
  public.copy_class_items(uuid, uuid), public.set_school_approval(uuid, boolean), public.review_queue(uuid), public.can_read_media(text), public.class_open(uuid), public.class_writable(uuid), public.media_class(text)
from public, anon;
do $$ begin
  if to_regprocedure('public.media_room(text)') is not null then
    revoke all on function public.media_room(text) from public, anon;
    grant execute on function public.media_room(text) to authenticated;
  end if;
end $$;
revoke all on function public.txt_ok(jsonb, int, int), public.img_ok(jsonb), public.item_problem(text, jsonb), public.require_class_staff(uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';

-- Patch 8: acceptance of the Terms and Privacy Policy, account deletion with a 22 day wait, a customer service inbox,
-- admin tools for instructors, and admin editing of the course lectures with a change history.
-- Run once in Supabase > SQL Editor, after RUN-ME-2.sql and RUN-ME-3.sql. Safe to run more than once.
-- Nothing changes for anyone until the new version of the app is live.

-- 1. Terms of Service and Privacy Policy acceptance -----------------------------------------------------------------------------------------------
alter table public.profiles
  add column if not exists terms_version text,
  add column if not exists terms_accepted_at timestamptz,
  add column if not exists privacy_version text,
  add column if not exists deletion_requested_at timestamptz;
create index if not exists profiles_deletion_idx on public.profiles (deletion_requested_at) where deletion_requested_at is not null;

-- a version label such as '2026-10' or 'v1.2': 1 to 32 letters, numbers, dots, dashes or underscores
create or replace function public.version_ok(v text) returns boolean
language sql immutable as $$ select coalesce(v ~ '^[A-Za-z0-9._-]{1,32}$', false); $$;

-- one line for every time a person accepted a version (the history that proves which wording they agreed to)
create table if not exists public.terms_acceptances (
  id bigserial primary key,
  user_id uuid references auth.users(id) on delete cascade,
  terms_version text not null,
  privacy_version text not null,
  accepted_at timestamptz not null default now());
create index if not exists terms_acceptances_user_idx on public.terms_acceptances (user_id, accepted_at desc);
alter table public.terms_acceptances enable row level security;
revoke all on public.terms_acceptances from anon, authenticated;     -- nobody writes directly; the functions below do
grant select on public.terms_acceptances to authenticated;
drop policy if exists "terms read" on public.terms_acceptances;
create policy "terms read" on public.terms_acceptances for select using (user_id = auth.uid() or public.is_admin());

create or replace function public.accept_terms(tv text, pv text) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); cur_t text; cur_p text;
begin
  if uid is null then return; end if;
  if not public.version_ok(tv) or not public.version_ok(pv) then raise exception 'invalid version (use 1 to 32 letters, numbers, dots, dashes or underscores)'; end if;
  select terms_version, privacy_version into cur_t, cur_p from public.profiles where id = uid;
  if cur_t is not distinct from tv and cur_p is not distinct from pv then return; end if;   -- already on record: keep the first date
  if (select count(*) from public.terms_acceptances where user_id = uid and accepted_at > now() - interval '1 day') >= 10 then raise exception 'too many changes today'; end if;
  update public.profiles set terms_version = tv, privacy_version = pv, terms_accepted_at = now() where id = uid;
  insert into public.terms_acceptances (user_id, terms_version, privacy_version) values (uid, tv, pv);
end $$;

-- new accounts: as before (allowed domains, admin email, invites), and the versions the person accepted on the sign-up form are put on record.
-- Bad or missing terms values are ignored: they never stop a sign-up.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare adm text; doms text; ok boolean; tv text; pv text;
begin
  select value into adm from public.app_secrets where key = 'admin_email';
  select value into doms from public.app_secrets where key = 'allowed_domains';
  if doms is not null and btrim(doms) <> '' and lower(new.email) <> lower(coalesce(adm, '')) then
    select exists (select 1 from unnest(string_to_array(replace(doms, ' ', ''), ',')) d where d <> '' and lower(new.email) like '%@' || d) into ok;
    if not ok then   -- someone a school or the admin invited by email may always sign up with that address
      select exists (select 1 from public.invites i where lower(i.email) = lower(new.email) and i.accepted_at is null and not i.revoked and i.expires_at > now()) into ok;
    end if;
    if not ok then raise exception 'Sign-ups are limited to approved school email addresses.'; end if;
  end if;
  insert into public.profiles (id, email, display_name, is_admin, access_ok)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)),
          lower(new.email) = lower(coalesce(adm, '')), lower(new.email) = lower(coalesce(adm, '')));
  perform public.apply_invites_for(new.id);
  begin
    tv := new.raw_user_meta_data ->> 'terms_version';
    pv := new.raw_user_meta_data ->> 'privacy_version';
    if public.version_ok(tv) and public.version_ok(pv) then
      update public.profiles set terms_version = tv, privacy_version = pv, terms_accepted_at = now() where id = new.id;
      insert into public.terms_acceptances (user_id, terms_version, privacy_version) values (new.id, tv, pv);
    end if;
  exception when others then null;
  end;
  return new;
end $$;

-- 2. deleting an account: a 22 day wait, then the account is removed for good ---------------------------------------------------------------------
-- The person asks to delete; nothing is removed yet. Logging in again within 22 days cancels it (the app calls cancel_account_deletion on every login).
-- A daily job (purge_deleted_accounts) removes the accounts whose wait is over: profile, progress, class memberships and acceptances go with them.
create or replace function public.deletion_grace() returns interval
language sql immutable as $$ select interval '22 days'; $$;

create or replace function public.request_account_deletion() returns timestamptz
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); asked timestamptz;
begin
  if uid is null then return null; end if;
  if exists (select 1 from public.profiles where id = uid and is_admin) then
    raise exception 'admin accounts cannot be deleted here';
  end if;
  update public.profiles set deletion_requested_at = now() where id = uid and deletion_requested_at is null returning deletion_requested_at into asked;
  if found then
    perform public.log_action('request account deletion', null, 'permanent deletion on ' || (asked + public.deletion_grace())::date::text);
  else   -- already asked: the date does not move
    select deletion_requested_at into asked from public.profiles where id = uid;
  end if;
  if asked is null then return null; end if;
  return asked + public.deletion_grace();
end $$;

create or replace function public.cancel_account_deletion() returns boolean
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if auth.uid() is null then return false; end if;
  update public.profiles set deletion_requested_at = null where id = auth.uid() and deletion_requested_at is not null;
  get diagnostics n = row_count;
  if n = 0 then return false; end if;
  perform public.log_action('cancel account deletion', null, null);
  return true;
end $$;

-- removes every account whose 22 days are over (never an admin). Only the database owner and the daily job may run it.
create or replace function public.purge_deleted_accounts() returns int
language plpgsql security definer set search_path = public, auth as $$
declare r record; n int := 0;
begin
  for r in select p.id, p.deletion_requested_at as asked from public.profiles p
           where p.deletion_requested_at is not null and p.deletion_requested_at <= now() - public.deletion_grace() and not p.is_admin loop
    begin
      delete from auth.users where id = r.id;   -- also removes the profile, progress, summaries, memberships and acceptances
      perform public.log_action('purge deleted account', r.id::text, 'requested on ' || r.asked::date::text);   -- the audit line holds an id, not a name or an email
      n := n + 1;
    exception when others then
      raise warning 'could not remove account %: %', r.id, sqlerrm;   -- one stuck account must not stop the others
    end;
  end loop;
  return n;
end $$;

-- the daily job. It needs the pg_cron extension; where that cannot be switched on from here the patch still succeeds and says what to do by hand.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron;
      execute $c$select cron.unschedule(jobid) from cron.job where jobname = 'aceit-purge-deleted-accounts'$c$;
      execute $c$select cron.schedule('aceit-purge-deleted-accounts', '17 3 * * *', 'select public.purge_deleted_accounts()')$c$;
    exception when others then
      raise notice 'The daily job that removes accounts after their 22 day wait could not be set up automatically (%). Do this once by hand: Supabase Dashboard > Database > Extensions > enable pg_cron, then run this one line in the SQL Editor: select cron.schedule(''aceit-purge-deleted-accounts'', ''17 3 * * *'', ''select public.purge_deleted_accounts()'');', sqlerrm;
    end;
  else
    raise notice 'The daily job that removes accounts after their 22 day wait was not set up, because pg_cron is not available here. Do this once by hand: Supabase Dashboard > Database > Extensions > enable pg_cron, then run this one line in the SQL Editor: select cron.schedule(''aceit-purge-deleted-accounts'', ''17 3 * * *'', ''select public.purge_deleted_accounts()'');';
  end if;
end $$;

-- when a person changes their sign-in email (Change my email), the copy in their profile follows
create or replace function public.sync_profile_email() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set email = new.email where id = new.id and email is distinct from new.email;
  return new;
end $$;
drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email) execute function public.sync_profile_email();

-- 3. customer service questions (an inbox for the platform admin) ----------------------------------------------------------------------------------
create table if not exists public.support_questions (
  id bigserial primary key,
  at timestamptz not null default now(),
  user_id uuid references auth.users(id) on delete set null,
  email text,
  name text,
  topic text,
  message text not null,
  status text not null default 'open' check (status in ('open', 'answered', 'closed')),
  admin_note text,
  handled_by uuid,
  handled_at timestamptz);
create index if not exists support_questions_user_idx on public.support_questions (user_id, at);
create index if not exists support_questions_status_idx on public.support_questions (status, at desc);
alter table public.support_questions enable row level security;
revoke all on public.support_questions from anon, authenticated;
grant select on public.support_questions to authenticated;
drop policy if exists "questions read" on public.support_questions;
create policy "questions read" on public.support_questions for select using (public.is_admin());

-- when an account is removed (by anyone), the name and email on its old questions go with it; the question text stays for the admin
create or replace function public.scrub_support_questions() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.support_questions set email = null, name = null where user_id = old.id;
  return old;
end $$;
drop trigger if exists scrub_support_on_user_delete on auth.users;
create trigger scrub_support_on_user_delete before delete on auth.users
  for each row execute function public.scrub_support_questions();

create or replace function public.submit_question(topic text, message text) returns void
language plpgsql security definer set search_path = public as $$
declare t text := regexp_replace(coalesce(submit_question.topic, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
        m text := regexp_replace(coalesce(submit_question.message, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
        em text; nm text;
begin
  if auth.uid() is null then return; end if;
  if char_length(t) < 1 or char_length(t) > 60 or t ~ '[[:cntrl:]]' then raise exception 'Choose a topic (1 to 60 characters, on one line).'; end if;
  if char_length(m) < 5 or char_length(m) > 2000 then raise exception 'Write your question in 5 to 2000 characters.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('support_questions:' || auth.uid()::text, 0));   -- two sends at the same moment cannot get past the daily limit
  if (select count(*) from public.support_questions q where q.user_id = auth.uid() and q.at > now() - interval '1 day') >= 5 then raise exception 'too many messages today'; end if;
  select p.email, p.display_name into em, nm from public.profiles p where p.id = auth.uid();
  insert into public.support_questions (user_id, email, name, topic, message) values (auth.uid(), em, nm, t, m);
end $$;

create or replace function public.admin_questions(status_filter text default null) returns table (id bigint, at timestamptz, user_id uuid, email text, name text, topic text, message text, status text, admin_note text)
language sql security definer set search_path = public stable as $$
  select q.id, q.at, q.user_id, q.email, q.name, q.topic, q.message, q.status, q.admin_note
  from public.support_questions q
  where public.is_admin() and (nullif(status_filter, '') is null or q.status = status_filter)
  order by q.at desc, q.id desc limit 200;
$$;

create or replace function public.admin_set_question_status(qid bigint, new_status text, note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare n text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if new_status is null or new_status not in ('open', 'answered', 'closed') then raise exception 'unknown status'; end if;
  n := regexp_replace(admin_set_question_status.note, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  if char_length(n) > 1000 then raise exception 'The note can be up to 1000 characters.'; end if;
  update public.support_questions q set status = new_status, admin_note = case when admin_set_question_status.note is null then q.admin_note else nullif(n, '') end,
         handled_by = auth.uid(), handled_at = now() where q.id = qid;
  if not found then raise exception 'no such question'; end if;
  perform public.log_action('set question status', qid::text, new_status);
end $$;

-- a person reads their own questions and the admin's reply (note and status), so no email is needed
create or replace function public.my_questions() returns table (id bigint, at timestamptz, topic text, message text, status text, admin_note text, handled_at timestamptz)
language sql security definer set search_path = public stable as $$
  select q.id, q.at, q.topic, q.message, q.status, q.admin_note, q.handled_at
  from public.support_questions q
  where q.user_id = auth.uid()
  order by q.at desc, q.id desc limit 50;
$$;

-- 4. the platform admin makes a person an instructor of a class (or takes the role away) -------------------------------------------------------------
-- (the platform admin can also use invite_user(..., 'teacher', ...) for a person who has not signed up yet)
create or replace function public.admin_set_instructor_of(uid uuid, kid uuid, flag boolean) returns void
language plpgsql security definer set search_path = public as $$
declare sid uuid; em text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if flag is null then raise exception 'choose add or remove'; end if;
  select c.school_id into sid from public.classes c where c.id = kid;
  if sid is null then raise exception 'unknown class'; end if;
  select p.email into em from public.profiles p where p.id = uid;
  if em is null then raise exception 'no such account'; end if;
  if flag then
    if not public.email_ok(uid) then raise exception 'that person must confirm their email first'; end if;
    insert into public.class_teachers (user_id, class_id) values (uid, kid) on conflict do nothing;
  else
    delete from public.class_teachers where user_id = uid and class_id = kid;
  end if;
  perform public.log_action(case when flag then 'add instructor' else 'remove instructor' end, em, kid::text, sid);
end $$;

create or replace function public.admin_instructor_classes(uid uuid) returns table (class_id uuid, class_name text, school_name text)
language sql security definer set search_path = public stable as $$
  select c.id, c.name, s.name from public.class_teachers t join public.classes c on c.id = t.class_id join public.schools s on s.id = c.school_id
  where t.user_id = uid and public.is_admin() order by s.name, c.name;
$$;

-- 5. the platform admin edits the course lectures, with a history that can be undone -----------------------------------------------------------------
create table if not exists public.content_history (
  id bigserial primary key,
  at timestamptz not null default now(),
  user_id uuid,
  user_email text,
  lecture_id text not null,
  course_id text not null,
  summary text,
  before jsonb,
  after jsonb,
  undone boolean not null default false);
create index if not exists content_history_lecture_idx on public.content_history (lecture_id, id desc);
alter table public.content_history enable row level security;
revoke all on public.content_history from anon, authenticated;
grant select on public.content_history to authenticated;
drop policy if exists "content history read" on public.content_history;
create policy "content history read" on public.content_history for select using (public.is_admin());

-- saves a lecture and keeps the version it replaced. old_body is what the lecture looked like before its first edit (the published file); it is used only
-- when the database has no copy of the lecture yet. Only the newest 100 changes of a lecture are kept.
create or replace function public.admin_save_lecture(lid text, cid text, new_body jsonb, old_body jsonb default null, summary text default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare cur public.lecture_content; bef jsonb; s text; em text; hid bigint; k text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if lid is null or lid !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'The lecture id must be 1 to 64 letters, numbers, dashes or underscores.'; end if;
  if cid is null or cid !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'The course id must be 1 to 64 letters, numbers, dashes or underscores.'; end if;
  if not exists (select 1 from public.courses c where c.id = cid) then raise exception 'unknown course'; end if;
  if new_body is null or jsonb_typeof(new_body) <> 'object' then raise exception 'The lecture must be an object.'; end if;
  foreach k in array array['sections', 'cards', 'quiz'] loop
    if jsonb_exists(new_body, k) and jsonb_typeof(new_body -> k) <> 'array' then raise exception 'The "%" part of the lecture must be a list.', k; end if;
  end loop;
  if octet_length(new_body::text) > 2000000 then raise exception 'This lecture is too large (the limit is 2 MB).'; end if;
  if old_body is not null and (jsonb_typeof(old_body) <> 'object' or octet_length(old_body::text) > 2000000) then raise exception 'The earlier version of the lecture is not valid.'; end if;
  s := left(regexp_replace(coalesce(admin_save_lecture.summary, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'), 200);
  if s = '' then s := 'Edited'; end if;
  perform pg_advisory_xact_lock(hashtextextended('lecture:' || lid, 0));   -- one save at a time per lecture
  select * into cur from public.lecture_content where lecture_id = lid;
  if cur.lecture_id is not null then
    if cur.class_id <> cid then raise exception 'That lecture belongs to another course.'; end if;
    bef := cur.body;
  else
    bef := old_body;
  end if;
  insert into public.lecture_content (lecture_id, class_id, body, updated_at) values (lid, cid, new_body, now())
    on conflict (lecture_id) do update set class_id = excluded.class_id, body = excluded.body, updated_at = excluded.updated_at;
  select p.email into em from public.profiles p where p.id = auth.uid();
  insert into public.content_history (user_id, user_email, lecture_id, course_id, summary, before, after) values (auth.uid(), em, lid, cid, s, bef, new_body) returning id into hid;
  delete from public.content_history h where h.lecture_id = lid
    and h.id < coalesce((select x.id from public.content_history x where x.lecture_id = lid order by x.id desc offset 99 limit 1), 0);
  perform public.log_action('edit lecture', lid, s);
  return hid;
end $$;

create or replace function public.admin_content_history(lid text) returns table (id bigint, at timestamptz, user_email text, summary text, undone boolean)
language sql security definer set search_path = public stable as $$
  select h.id, h.at, h.user_email, h.summary, h.undone from public.content_history h
  where public.is_admin() and h.lecture_id = lid order by h.at desc, h.id desc limit 50;
$$;

-- puts the lecture back the way it was before one change; the undo is itself a change in the history, so it can be undone too
create or replace function public.admin_undo_content_change(hid bigint) returns bigint
language plpgsql security definer set search_path = public as $$
declare h public.content_history; cur jsonb; em text; nid bigint; s text;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into h from public.content_history where id = hid;
  if h.id is null then raise exception 'no such change'; end if;
  perform pg_advisory_xact_lock(hashtextextended('lecture:' || h.lecture_id, 0));
  select * into h from public.content_history where id = hid;   -- (look again now that no other save can run)
  if h.id is null then raise exception 'no such change'; end if;
  if h.before is null then raise exception 'There is nothing to go back to: no earlier version of this lecture was kept.'; end if;
  if h.undone then raise exception 'That change was already undone.'; end if;
  select l.body into cur from public.lecture_content l where l.lecture_id = h.lecture_id;
  insert into public.lecture_content (lecture_id, class_id, body, updated_at) values (h.lecture_id, h.course_id, h.before, now())
    on conflict (lecture_id) do update set class_id = excluded.class_id, body = excluded.body, updated_at = excluded.updated_at;
  update public.content_history set undone = true where id = hid;
  s := left('Undid: ' || coalesce(h.summary, 'Edited'), 200);
  select p.email into em from public.profiles p where p.id = auth.uid();
  insert into public.content_history (user_id, user_email, lecture_id, course_id, summary, before, after) values (auth.uid(), em, h.lecture_id, h.course_id, s, cur, h.before) returning id into nid;
  delete from public.content_history x where x.lecture_id = h.lecture_id
    and x.id < coalesce((select y.id from public.content_history y where y.lecture_id = h.lecture_id order by y.id desc offset 99 limit 1), 0);
  perform public.log_action('undo lecture change', h.lecture_id, s);
  return nid;
end $$;

-- pictures an admin puts into course lectures: a private bucket. Path: <course id>/<name>.<webp|jpg|png>. Anyone who may read the course reads its pictures; only the platform admin adds, replaces or removes them.
do $$
begin
  if to_regclass('storage.objects') is not null and to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('course-media', 'course-media', false, 2097152, array['image/webp', 'image/jpeg', 'image/png'])
    on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
    execute 'drop policy if exists "course media read" on storage.objects';
    execute $p$create policy "course media read" on storage.objects for select to authenticated using (bucket_id = 'course-media' and public.has_course(split_part(name, '/', 1)))$p$;
    execute 'drop policy if exists "course media add" on storage.objects';
    execute $p$create policy "course media add" on storage.objects for insert to authenticated with check (bucket_id = 'course-media'
      and name ~ '^[A-Za-z0-9_-]{1,64}/[A-Za-z0-9_-]{8,64}[.](webp|jpg|png)$' and public.is_admin())$p$;
    execute 'drop policy if exists "course media change" on storage.objects';
    execute $p$create policy "course media change" on storage.objects for update to authenticated using (bucket_id = 'course-media' and public.is_admin())
      with check (bucket_id = 'course-media' and name ~ '^[A-Za-z0-9_-]{1,64}/[A-Za-z0-9_-]{8,64}[.](webp|jpg|png)$' and public.is_admin())$p$;
    execute 'drop policy if exists "course media remove" on storage.objects';
    execute $p$create policy "course media remove" on storage.objects for delete to authenticated using (bucket_id = 'course-media' and public.is_admin())$p$;
  end if;
end $$;

-- 6. who may call what ------------------------------------------------------------------------------------------------------------------------------
-- Postgres lets everybody run a new function unless it is told otherwise, so visitors who are not logged in are shut out explicitly.
grant execute on function
  public.accept_terms(text, text), public.deletion_grace(), public.request_account_deletion(), public.cancel_account_deletion(),
  public.submit_question(text, text), public.my_questions(), public.admin_questions(text), public.admin_set_question_status(bigint, text, text),
  public.admin_set_instructor_of(uuid, uuid, boolean), public.admin_instructor_classes(uuid),
  public.admin_save_lecture(text, text, jsonb, jsonb, text), public.admin_content_history(text), public.admin_undo_content_change(bigint)
to authenticated;
revoke execute on function
  public.accept_terms(text, text), public.deletion_grace(), public.request_account_deletion(), public.cancel_account_deletion(),
  public.submit_question(text, text), public.my_questions(), public.admin_questions(text), public.admin_set_question_status(bigint, text, text),
  public.admin_set_instructor_of(uuid, uuid, boolean), public.admin_instructor_classes(uuid),
  public.admin_save_lecture(text, text, jsonb, jsonb, text), public.admin_content_history(text), public.admin_undo_content_change(bigint)
from public, anon;
-- internal: only the database owner (and the daily job, which runs as the owner) may run these
revoke all on function public.purge_deleted_accounts(), public.sync_profile_email(), public.scrub_support_questions(), public.version_ok(text) from public, anon, authenticated;

notify pgrst, 'reload schema';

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
