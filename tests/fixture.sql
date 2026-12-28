-- Minimal Supabase stand-ins for the in-memory PostgreSQL test process.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE SCHEMA storage;
CREATE SCHEMA extensions;
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid bigint, jobname text);
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, email_change text, email_confirmed_at timestamptz DEFAULT now());
CREATE TABLE storage.objects(bucket_id text, name text, owner_id text);
CREATE TABLE storage.buckets(id text, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid) $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT current_user::text $$;
GRANT USAGE ON SCHEMA auth TO authenticated, service_role;
CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql AS $$ SELECT string_to_array($1,'/') $$;
CREATE FUNCTION cron.schedule(text,text,text) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
CREATE FUNCTION extensions.gen_random_bytes(n integer) RETURNS bytea LANGUAGE sql AS $$
  SELECT decode(substring(repeat(replace(gen_random_uuid()::text, '-', ''), greatest(1, (n + 15) / 16)) from 1 for n * 2), 'hex')
$$;
CREATE FUNCTION extensions.digest(data bytea, type text) RETURNS bytea LANGUAGE sql AS $$
  SELECT decode(md5(data) || md5(data), 'hex')
$$;
CREATE FUNCTION extensions.digest(data text, type text) RETURNS bytea LANGUAGE sql AS $$
  SELECT decode(md5(data) || md5(data), 'hex')
$$;
CREATE PUBLICATION supabase_realtime;
INSERT INTO auth.users(id) VALUES(auth.uid());
