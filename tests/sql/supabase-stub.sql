-- The parts of Supabase the setup SQL relies on, for a plain PostgreSQL.
-- Supabase already has all of these; never run this file there.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end;
$$;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create schema if not exists auth;
create table if not exists auth.users (
  id                 uuid primary key,
  email              text unique,
  encrypted_password text,
  updated_at         timestamptz
);

-- As in Supabase: the signed-in person, from the request's token.
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
