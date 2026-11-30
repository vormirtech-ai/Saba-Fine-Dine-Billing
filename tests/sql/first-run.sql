-- Run as the anon role, which is how the app connects.
set role anon;

insert into public.saba_sync (kind, ref, payload, updated_at)
values ('items', 'a', '{"id":"a"}', '2001-01-01') on conflict (kind, ref) do update set payload = excluded.payload;
insert into public.saba_sync (kind, ref, payload, updated_at)
values ('items', 'a', '{"id":"a","n":2}', '2099-01-01')
on conflict (kind, ref) do update set payload = excluded.payload, updated_at = excluded.updated_at;

do $$
declare
  refused boolean;
begin
  if (select count(*) from public.saba_sync) <> 1 or (select payload->>'n' from public.saba_sync) <> '2' then
    raise exception 'saving a record again must replace it';
  end if;
  if (select abs(extract(epoch from clock_timestamp() - updated_at)) from public.saba_sync) > 60 then
    raise exception 'the database must set the time, not the till';
  end if;

  if public.saba_next_no(1, 0) <> 1 then raise exception 'the first number must be 1'; end if;
  if public.saba_next_no(3, 0) <> 2 then raise exception 'three numbers must start at 2'; end if;
  if public.saba_next_no(0, 0) <> 4 then raise exception 'asking for none must use none'; end if;
  if public.saba_next_no(1, 100) <> 101 then raise exception 'numbers a till has used must be skipped'; end if;
  if public.saba_next_no(1, 5) <> 102 then raise exception 'numbers must never go backwards'; end if;

  refused := false;
  begin perform public.saba_next_no(-1, 0); exception when others then refused := true; end;
  if not refused then raise exception 'a negative count must be refused'; end if;

  refused := false;
  begin delete from public.saba_sync; exception when insufficient_privilege then refused := true; end;
  if not refused then raise exception 'anon must not delete records'; end if;

  refused := false;
  begin update public.saba_counters set value = 0; exception when insufficient_privilege then refused := true; end;
  if not refused then raise exception 'anon must not change the counter'; end if;
end;
$$;
