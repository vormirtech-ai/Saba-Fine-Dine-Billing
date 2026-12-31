-- Checks the setup on a new database, as each kind of caller the app has.
\set ON_ERROR_STOP on

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'admin@test'),
  ('00000000-0000-0000-0000-00000000000b', 'captain@test'),
  ('00000000-0000-0000-0000-00000000000c', 'stranger@test');

-- The web page's anon key opens nothing but the "is it set up yet" question.
set role anon;
do $$
declare
  refused boolean;
begin
  if public.saba_is_started() then raise exception 'a new database must not count as set up'; end if;
  refused := false;
  begin perform 1 from public.saba_sync; exception when insufficient_privilege then refused := true; end;
  if not refused then raise exception 'anon must not read records'; end if;
  refused := false;
  begin perform public.saba_start('admin', 'Asha', 'x'); exception when insufficient_privilege then refused := true; end;
  if not refused then raise exception 'anon must not set up the restaurant'; end if;
  refused := false;
  begin perform public.saba_next_no(1, 0); exception when insufficient_privilege then refused := true; end;
  if not refused then raise exception 'anon must not take bill numbers'; end if;
end;
$$;
reset role;

-- Somebody signed in to Supabase who is not staff gets nothing either.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
do $$
declare
  refused boolean;
begin
  if public.saba_my_role() is not null then raise exception 'a stranger must have no role'; end if;
  refused := false;
  begin
    insert into public.saba_sync (kind, ref, payload) values ('items', 'x', '{"id":"x"}');
  exception when insufficient_privilege then refused := true; end;
  if not refused then raise exception 'a stranger must not save records'; end if;
  refused := false;
  begin perform public.saba_next_no_for_staff(1, 0); exception when others then refused := true; end;
  if not refused then raise exception 'a stranger must not take bill numbers'; end if;
end;
$$;

-- The first sign-up becomes the Admin, once, and only with the setup code.
reset role;
select set_config('saba.code', (select code from public.saba_setup), false);
set role authenticated;
do $$
declare
  refused boolean := false;
begin
  if length(current_setting('saba.code')) <> 8 then raise exception 'the setup code must be 8 characters'; end if;
  begin perform 1 from public.saba_setup; exception when insufficient_privilege then refused := true; end;
  if not refused then raise exception 'staff must not read the setup code'; end if;
  refused := false;
  begin perform public.saba_start('admin', 'Asha', 'WRONG123'); exception when others then refused := true; end;
  if not refused then raise exception 'a wrong setup code must be refused'; end if;
end;
$$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select public.saba_start('Admin', 'Asha', lower(current_setting('saba.code')));
do $$
declare
  refused boolean;
begin
  if public.saba_my_role() <> 'owner' then raise exception 'the first person must be the Admin'; end if;
  if not public.saba_is_started() then raise exception 'it must now count as set up'; end if;
  if (select login from public.saba_staff) <> 'admin' then raise exception 'login IDs are kept in lower case'; end if;

  insert into public.saba_sync (kind, ref, payload, updated_at)
  values ('items', 'a', '{"id":"a"}', '2001-01-01') on conflict (kind, ref) do update set payload = excluded.payload;
  insert into public.saba_sync (kind, ref, payload, updated_at)
  values ('items', 'a', '{"id":"a","n":2}', '2099-01-01')
  on conflict (kind, ref) do update set payload = excluded.payload, updated_at = excluded.updated_at;
  if (select count(*) from public.saba_sync) <> 1 or (select payload->>'n' from public.saba_sync) <> '2' then
    raise exception 'saving a record again must replace it';
  end if;
  if (select abs(extract(epoch from clock_timestamp() - updated_at)) from public.saba_sync) > 60 then
    raise exception 'the database must set the time, not the till';
  end if;

  if public.saba_next_no_for_staff(1, 0) <> 1 then raise exception 'the first number must be 1'; end if;
  if public.saba_next_no_for_staff(3, 0) <> 2 then raise exception 'three numbers must start at 2'; end if;
  if public.saba_next_no_for_staff(0, 0) <> 4 then raise exception 'asking for none must use none'; end if;
  if public.saba_next_no_for_staff(1, 100) <> 101 then raise exception 'numbers a till has used must be skipped'; end if;
  if public.saba_next_no_for_staff(1, 5) <> 102 then raise exception 'numbers must never go backwards'; end if;
  refused := false;
  begin perform public.saba_next_no_for_staff(-1, 0); exception when others then refused := true; end;
  if not refused then raise exception 'a negative count must be refused'; end if;

  refused := false;
  begin perform public.saba_start('again', 'Again', current_setting('saba.code')); exception when others then refused := true; end;
  if not refused then raise exception 'the restaurant must be set up only once'; end if;

  refused := false;
  begin delete from public.saba_sync; exception when insufficient_privilege then refused := true; end;
  if not refused then raise exception 'nobody may delete records'; end if;
  refused := false;
  begin update public.saba_counters set value = 0; exception when insufficient_privilege then refused := true; end;
  if not refused then raise exception 'nobody may change the counter'; end if;

  -- An order only moves forward. An older copy is turned away but marks the
  -- row changed, so the phone that sent it reads the newer one.
  insert into public.saba_sync (kind, ref, payload) values ('orders', 'o9', '{"id":"o9","rev":3,"who":"b"}');
  insert into public.saba_sync (kind, ref, payload) values ('orders', 'o9', '{"id":"o9","rev":3,"who":"a"}')
  on conflict (kind, ref) do update set payload = excluded.payload;
  if (select payload->>'who' from public.saba_sync where ref = 'o9') <> 'b' then
    raise exception 'an order copy that is not newer must be turned away';
  end if;
  insert into public.saba_sync (kind, ref, payload) values ('orders', 'o9', '{"id":"o9","rev":4,"who":"a"}')
  on conflict (kind, ref) do update set payload = excluded.payload;
  if (select payload->>'who' from public.saba_sync where ref = 'o9') <> 'a' then
    raise exception 'a newer order must be saved';
  end if;

  -- The Admin adds a captain, and cannot be left without an Admin.
  insert into public.saba_staff (user_id, login, saba_id, name, role)
  values ('00000000-0000-0000-0000-00000000000b', 'ravi', 'usr-ravi', 'Ravi', 'captain');
  refused := false;
  begin
    insert into public.saba_staff (user_id, login, saba_id, name, role)
    values ('00000000-0000-0000-0000-00000000000c', 'x', 'usr-owner', 'X', 'owner');
  exception when insufficient_privilege then refused := true; end;
  if not refused then raise exception 'nobody may take the first Admin''s place'; end if;
  refused := false;
  begin update public.saba_staff set role = 'manager' where saba_id = 'usr-owner'; exception when others then refused := true; end;
  if not refused then raise exception 'the last Admin must not be demoted'; end if;
  refused := false;
  begin update public.saba_staff set active = false where saba_id = 'usr-owner'; exception when others then refused := true; end;
  if not refused then raise exception 'the last Admin must not be switched off'; end if;
  refused := false;
  begin delete from public.saba_staff where saba_id = 'usr-owner'; exception when others then refused := true; end;
  if not refused then raise exception 'the last Admin must not be removed'; end if;

  perform public.saba_set_password('00000000-0000-0000-0000-00000000000b', 'new-secret');
end;
$$;
reset role;
do $$
begin
  if (select encrypted_password from auth.users where email = 'captain@test')
     is distinct from extensions.crypt('new-secret', (select encrypted_password from auth.users where email = 'captain@test')) then
    raise exception 'the Admin must be able to set a new password';
  end if;
end;
$$;
set role authenticated;

-- The captain works with the records but cannot touch the staff.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
do $$
declare
  refused boolean;
begin
  if public.saba_my_role() <> 'captain' then raise exception 'the captain must be a captain'; end if;
  if (select count(*) from public.saba_sync) <> 2 then raise exception 'staff must see the shared records'; end if;
  insert into public.saba_sync (kind, ref, payload) values ('orders', 'o1', '{"id":"o1"}');
  if (select count(*) from public.saba_staff) <> 1 then raise exception 'staff see only themselves'; end if;
  update public.saba_staff set role = 'owner' where saba_id = 'usr-ravi';
  if (select role from public.saba_staff where saba_id = 'usr-ravi') <> 'captain' then
    raise exception 'staff must not change their own role';
  end if;
  refused := false;
  begin
    insert into public.saba_staff (user_id, login, saba_id, name, role)
    values ('00000000-0000-0000-0000-00000000000c', 'x', 'usr-x', 'X', 'owner');
  exception when insufficient_privilege then refused := true; end;
  if not refused then raise exception 'staff must not add staff'; end if;
  refused := false;
  begin perform public.saba_set_password('00000000-0000-0000-0000-00000000000a', 'taken-over'); exception when others then refused := true; end;
  if not refused then raise exception 'staff must not set passwords'; end if;
end;
$$;

-- Switched off, the captain gets nothing at all.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
update public.saba_staff set active = false where saba_id = 'usr-ravi';
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
do $$
begin
  if public.saba_my_role() is not null then raise exception 'a switched-off login must have no role'; end if;
  if (select count(*) from public.saba_sync) <> 0 then raise exception 'a switched-off login must see nothing'; end if;
end;
$$;
reset role;
