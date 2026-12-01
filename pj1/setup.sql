-- รันใน Supabase > SQL Editor
create table if not exists public.potholes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id),
  name text not null,
  severity text not null check (severity in ('high','medium','low')),
  status text not null default 'pending' check (status in ('pending','repairing','repaired')),
  lat double precision not null,
  lng double precision not null,
  photo_url text not null,
  created_at timestamptz not null default now()
);

create index if not exists potholes_created_idx on public.potholes (created_at desc);

alter table public.potholes enable row level security;

drop policy if exists "read when logged in" on public.potholes;
create policy "read when logged in" on public.potholes
  for select to authenticated using (true);

drop policy if exists "insert own" on public.potholes;
create policy "insert own" on public.potholes
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists "update own" on public.potholes;
create policy "update own" on public.potholes
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "delete own" on public.potholes;
create policy "delete own" on public.potholes
  for delete to authenticated using (user_id = auth.uid());

insert into storage.buckets (id, name, public)
values ('pothole-photos', 'pothole-photos', true)
on conflict (id) do nothing;

drop policy if exists "upload when logged in" on storage.objects;
create policy "upload when logged in" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'pothole-photos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "delete own photos" on storage.objects;
create policy "delete own photos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'pothole-photos' and (storage.foldername(name))[1] = auth.uid()::text);