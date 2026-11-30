set role anon;
do $$
begin
  if (select payload->>'n' from public.saba_sync where kind = 'items' and ref = 'a') is distinct from '2' then
    raise exception 'running the setup again lost a record';
  end if;
  if public.saba_next_no(1, 0) <> 103 then
    raise exception 'running the setup again changed the numbering';
  end if;
end;
$$;
