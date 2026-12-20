-- Greeneras Photos: database + storage setup for Supabase.
-- Paste this whole file into Supabase > SQL Editor > New query, then Run.
-- Before running, put your family's login emails in the INSERT near the bottom.

-- 1. Who is allowed in -------------------------------------------------------
create table if not exists public.members (
  email text primary key,
  name  text
);

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members m
                 where lower(m.email) = lower(auth.jwt() ->> 'email'));
$$;

-- 2. Projects (one per job) --------------------------------------------------
create table if not exists public.projects (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  address    text default '',
  lat        double precision,
  lng        double precision,
  created_by uuid references auth.users(id) default auth.uid(),
  created_at timestamptz not null default now()
);

-- 3. Photos ------------------------------------------------------------------
create table if not exists public.photos (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references public.projects(id) on delete cascade,
  path          text not null,          -- file in the "photos" storage bucket
  original_path text,                   -- untouched copy if markup was drawn
  note          text default '',
  tags          text[] default '{}',
  lat           double precision,
  lng           double precision,
  taken_by      uuid references auth.users(id) default auth.uid(),
  taken_at      timestamptz not null default now(),
  created_at    timestamptz not null default now()
);
create index if not exists photos_project_idx on public.photos(project_id, taken_at desc);

-- 4. Display names -----------------------------------------------------------
create table if not exists public.profiles (
  id   uuid primary key references auth.users(id) on delete cascade,
  name text not null default ''
);

-- 5. Row level security: only members can read or write -----------------------
alter table public.members  enable row level security;
alter table public.projects enable row level security;
alter table public.photos   enable row level security;
alter table public.profiles enable row level security;

drop policy if exists "members read" on public.members;
create policy "members read" on public.members for select using (public.is_member());

drop policy if exists "projects all" on public.projects;
create policy "projects all" on public.projects for all
  using (public.is_member()) with check (public.is_member());

drop policy if exists "photos all" on public.photos;
create policy "photos all" on public.photos for all
  using (public.is_member()) with check (public.is_member());

drop policy if exists "profiles read" on public.profiles;
create policy "profiles read" on public.profiles for select using (public.is_member());
drop policy if exists "profiles write own" on public.profiles;
create policy "profiles write own" on public.profiles for insert with check (id = auth.uid() and public.is_member());
drop policy if exists "profiles update own" on public.profiles;
create policy "profiles update own" on public.profiles for update using (id = auth.uid());

-- 6. Photo storage (private bucket) ------------------------------------------
insert into storage.buckets (id, name, public)
values ('photos', 'photos', false)
on conflict (id) do nothing;

drop policy if exists "photos bucket read" on storage.objects;
create policy "photos bucket read" on storage.objects for select
  using (bucket_id = 'photos' and public.is_member());
drop policy if exists "photos bucket insert" on storage.objects;
create policy "photos bucket insert" on storage.objects for insert
  with check (bucket_id = 'photos' and public.is_member());
drop policy if exists "photos bucket delete" on storage.objects;
create policy "photos bucket delete" on storage.objects for delete
  using (bucket_id = 'photos' and public.is_member());

drop policy if exists "photos bucket update" on storage.objects;
create policy "photos bucket update" on storage.objects for update
  using (bucket_id = 'photos' and public.is_member());

-- 7. Live updates ------------------------------------------------------------
do $$ begin
  alter publication supabase_realtime add table public.projects;
exception when others then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.photos;
exception when others then null; end $$;

-- 7b. Table access for signed-in users (rules above still decide which rows)
grant usage on schema public to anon, authenticated;
grant select on public.members to authenticated;
grant select, insert, update, delete on public.projects, public.photos to authenticated;
grant select, insert, update on public.profiles to authenticated;
grant execute on function public.is_member() to authenticated;

-- 8. YOUR FAMILY: replace these with the real login emails -------------------
insert into public.members (email, name) values
  ('you@example.com',     'Julian'),
  ('dad@example.com',     'Dad'),
  ('mom@example.com',     'Mom'),
  ('brother@example.com', 'Brother')
on conflict (email) do update set name = excluded.name;
