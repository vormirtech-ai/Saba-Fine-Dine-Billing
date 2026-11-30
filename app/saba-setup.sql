-- Saba: shared database setup. Paste into the Supabase SQL editor and run it.
-- It is safe to run again at any time: it changes nothing and loses nothing.

create table if not exists public.saba_sync (
  kind       text        not null,
  ref        text        not null,
  payload    jsonb       not null default '{}'::jsonb,
  deleted    boolean     not null default false,
  updated_at timestamptz not null default now(),
  primary key (kind, ref)
);
create index if not exists saba_sync_changed_idx on public.saba_sync (updated_at, kind, ref);

-- The database sets the time, so a till with the wrong date cannot hide work.
create or replace function public.saba_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = clock_timestamp();
  return new;
end;
$$;

drop trigger if exists saba_sync_touch on public.saba_sync;
create trigger saba_sync_touch before insert or update on public.saba_sync
  for each row execute function public.saba_touch();

create table if not exists public.saba_counters (
  key   text   primary key,
  value bigint not null default 0
);

-- Reserves p_count invoice numbers above p_floor and returns the first one.
-- With p_count = 0 it reserves nothing and returns the last number used.
create or replace function public.saba_next_no(p_count integer, p_floor bigint)
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  last bigint;
begin
  if p_count < 0 or p_count > 100 or p_floor < 0 or p_floor > 1000000000 then
    raise exception 'invalid request';
  end if;
  insert into public.saba_counters as c (key, value)
  values ('invoice', p_floor + p_count)
  on conflict (key) do update set value = greatest(c.value, p_floor) + p_count
  returning value into last;
  if p_count = 0 then
    return last;
  end if;
  return last - p_count + 1;
end;
$$;

-- Anyone holding the anon key can read and change the shared records, so treat
-- it like a key to the restaurant. They cannot delete rows or edit the counter.
alter table public.saba_sync enable row level security;
alter table public.saba_counters enable row level security;

drop policy if exists "saba app access" on public.saba_sync;
create policy "saba app access" on public.saba_sync
  for all to anon using (true) with check (true);

revoke all on public.saba_sync, public.saba_counters from anon, authenticated, public;
revoke all on function public.saba_next_no(integer, bigint) from public;
grant usage on schema public to anon;
grant select, insert, update on public.saba_sync to anon;
grant execute on function public.saba_next_no(integer, bigint) to anon;

-- Supabase remembers the old layout for a while unless it is told to look again.
notify pgrst, 'reload schema';
