-- StockPulse cloud sync. Paste into Supabase: SQL Editor -> New query -> Run.
-- One row per signed-in user holding their watchlists, portfolio lots, triggers and settings.
-- Row Level Security means a user can only ever read or write their own row.

create table if not exists public.user_data (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  watchlists jsonb   not null default '[]'::jsonb,
  lots       jsonb   not null default '[]'::jsonb,
  alerts     jsonb   not null default '[]'::jsonb,
  settings   jsonb   not null default '{}'::jsonb,
  -- Bumped by the app on every write; a write only lands if it names the current version,
  -- so two phones editing at once can't silently overwrite each other.
  version    bigint  not null default 1,
  updated_at timestamptz not null default now()
);

alter table public.user_data enable row level security;

drop policy if exists "read own data" on public.user_data;
create policy "read own data" on public.user_data
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "insert own data" on public.user_data;
create policy "insert own data" on public.user_data
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "update own data" on public.user_data;
create policy "update own data" on public.user_data
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "delete own data" on public.user_data;
create policy "delete own data" on public.user_data
  for delete to authenticated using ((select auth.uid()) = user_id);

create or replace function public.touch_user_data() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists user_data_touch on public.user_data;
create trigger user_data_touch before update on public.user_data
  for each row execute function public.touch_user_data();

-- "Delete account" in the app (Google Play requires apps with accounts to offer this).
-- Deleting the auth user cascades to their user_data row.
create or replace function public.delete_my_account() returns void
language sql security definer set search_path = '' as $$
  delete from auth.users where id = (select auth.uid());
$$;
revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- Live updates between devices (optional; the app also re-syncs when it comes to the foreground).
do $$
begin
  alter publication supabase_realtime add table public.user_data;
exception when duplicate_object then null;
end;
$$;
