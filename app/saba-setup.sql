-- Saba: shared database setup. Paste into the Supabase SQL editor and run it.
-- It is safe to run again at any time: it changes nothing and loses nothing.
-- In Supabase, also turn off Authentication > Sign In / Providers > Email >
-- "Confirm email": staff log in with a login ID, not a real mailbox.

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
-- Every phone can change an order, so an order only moves forward: a copy no
-- newer than the saved one is turned away, and the saved one is marked changed
-- so that the phone that sent the old copy reads it again.
create or replace function public.saba_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = clock_timestamp();
  if tg_op = 'UPDATE' and new.kind = 'orders' and not old.deleted and not new.deleted
     and coalesce((new.payload->>'rev')::bigint, 0) <= coalesce((old.payload->>'rev')::bigint, 0)
     and new.payload is distinct from old.payload then
    new.payload = old.payload;
  end if;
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

-- Staff logins. Supabase keeps each person's password (auth.users); this says
-- who they are in Saba and what they may do. Only the Admin may change it.
create table if not exists public.saba_staff (
  user_id    uuid        primary key references auth.users (id) on delete cascade,
  login      text        not null unique,
  saba_id    text        not null unique,
  name       text        not null,
  role       text        not null check (role in ('owner', 'manager', 'biller', 'captain', 'waiter', 'kitchen', 'delivery')),
  active     boolean     not null default true,
  updated_at timestamptz not null default now()
);

-- The signed-in person's role, or null if they are not active staff.
create or replace function public.saba_my_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.saba_staff where user_id = auth.uid() and active;
$$;

-- The setup code. Only somebody who ran this SQL has seen it, so nobody else
-- can claim the restaurant in the moments before the Admin does.
create table if not exists public.saba_setup (
  id   boolean primary key default true check (id),
  code text    not null default upper(encode(extensions.gen_random_bytes(4), 'hex'))
);
insert into public.saba_setup (id) values (true) on conflict (id) do nothing;

-- Lets the sign-in page offer "Set up the restaurant" only once.
create or replace function public.saba_is_started() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.saba_staff);
$$;

-- The first person to sign up becomes the Admin, and only while there is no staff.
drop function if exists public.saba_start(text, text);
create or replace function public.saba_start(p_login text, p_name text, p_code text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'sign in first'; end if;
  if upper(trim(coalesce(p_code, ''))) is distinct from (select code from public.saba_setup) then
    raise exception 'the setup code is not right';
  end if;
  lock table public.saba_staff in exclusive mode;
  if exists (select 1 from public.saba_staff) then
    raise exception 'this restaurant is already set up';
  end if;
  insert into public.saba_staff (user_id, login, saba_id, name, role)
  values (auth.uid(), lower(p_login), 'usr-owner', left(coalesce(nullif(trim(p_name), ''), 'Admin'), 40), 'owner');
end;
$$;

-- The Admin sets a new password for somebody who has forgotten theirs.
create or replace function public.saba_set_password(p_user uuid, p_password text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.saba_my_role() is distinct from 'owner' then raise exception 'only the Admin can do that'; end if;
  if length(coalesce(p_password, '')) < 6 then raise exception 'the password is too short'; end if;
  if not exists (select 1 from public.saba_staff where user_id = p_user) then raise exception 'no such staff'; end if;
  update auth.users
     set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now()
   where id = p_user;
end;
$$;

-- There must always be an active Admin, or nobody could manage the staff.
create or replace function public.saba_keep_admin() returns trigger
language plpgsql set search_path = '' as $$
declare
  leaving boolean;
begin
  if tg_op = 'DELETE' then
    leaving := old.role = 'owner' and old.active;
  else
    new.updated_at := clock_timestamp();
    leaving := old.role = 'owner' and old.active and (new.role <> 'owner' or not new.active);
  end if;
  if leaving and not exists (
    select 1 from public.saba_staff where role = 'owner' and active and user_id <> old.user_id
  ) then
    raise exception 'at least one active Admin is needed';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

drop trigger if exists saba_staff_keep_admin on public.saba_staff;
create trigger saba_staff_keep_admin before update or delete on public.saba_staff
  for each row execute function public.saba_keep_admin();

-- Numbers, too, are for staff only.
create or replace function public.saba_next_no_for_staff(p_count integer, p_floor bigint)
returns bigint
language plpgsql security definer set search_path = '' as $$
begin
  if public.saba_my_role() is null then raise exception 'sign in first'; end if;
  return public.saba_next_no(p_count, p_floor);
end;
$$;

-- Only signed-in, active staff can read or change anything. The anon key that
-- the web page carries opens nothing by itself. Nobody can delete records or
-- edit the counter directly.
alter table public.saba_sync enable row level security;
alter table public.saba_counters enable row level security;
alter table public.saba_staff enable row level security;
alter table public.saba_setup enable row level security;

drop policy if exists "saba app access" on public.saba_sync;
drop policy if exists "saba staff only" on public.saba_sync;
create policy "saba staff only" on public.saba_sync
  for all to authenticated using (public.saba_my_role() is not null) with check (public.saba_my_role() is not null);

drop policy if exists "saba see staff" on public.saba_staff;
create policy "saba see staff" on public.saba_staff
  for select to authenticated using (user_id = auth.uid() or public.saba_my_role() = 'owner');
drop policy if exists "saba admin adds staff" on public.saba_staff;
create policy "saba admin adds staff" on public.saba_staff
  for insert to authenticated with check (public.saba_my_role() = 'owner' and saba_id <> 'usr-owner');
drop policy if exists "saba admin changes staff" on public.saba_staff;
create policy "saba admin changes staff" on public.saba_staff
  for update to authenticated using (public.saba_my_role() = 'owner') with check (public.saba_my_role() = 'owner');
drop policy if exists "saba admin removes staff" on public.saba_staff;
create policy "saba admin removes staff" on public.saba_staff
  for delete to authenticated using (public.saba_my_role() = 'owner');

revoke all on public.saba_sync, public.saba_counters, public.saba_staff, public.saba_setup from anon, authenticated, public;
revoke all on function public.saba_next_no(integer, bigint) from public, anon, authenticated;
revoke all on function public.saba_next_no_for_staff(integer, bigint) from public;
revoke all on function public.saba_my_role() from public;
revoke all on function public.saba_is_started() from public;
revoke all on function public.saba_start(text, text, text) from public;
revoke all on function public.saba_set_password(uuid, text) from public;
grant usage on schema public to anon, authenticated;
grant select, insert, update on public.saba_sync to authenticated;
grant select, insert, update, delete on public.saba_staff to authenticated;
grant execute on function public.saba_next_no_for_staff(integer, bigint) to authenticated;
grant execute on function public.saba_my_role() to authenticated;
grant execute on function public.saba_start(text, text, text) to authenticated;
grant execute on function public.saba_set_password(uuid, text) to authenticated;
grant execute on function public.saba_is_started() to anon, authenticated;

-- Supabase remembers the old layout for a while unless it is told to look again.
notify pgrst, 'reload schema';

-- Shown below the SQL editor once this has run. You need it once, on the
-- first phone, to set up the restaurant.
select code as "Your setup code" from public.saba_setup;
