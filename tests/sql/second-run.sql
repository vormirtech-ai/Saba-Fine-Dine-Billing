-- After running the setup again: nothing lost, nobody's access changed.
\set ON_ERROR_STOP on
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
do $$
begin
  if (select payload->>'n' from public.saba_sync where kind = 'items' and ref = 'a') is distinct from '2' then
    raise exception 'running the setup again lost a record';
  end if;
  if public.saba_next_no_for_staff(1, 0) <> 103 then
    raise exception 'running the setup again changed the numbering';
  end if;
  if public.saba_my_role() <> 'owner' or (select count(*) from public.saba_staff) <> 2 then
    raise exception 'running the setup again changed the staff';
  end if;
  if (select active from public.saba_staff where saba_id = 'usr-ravi') then
    raise exception 'running the setup again switched a login back on';
  end if;
end;
$$;
reset role;
