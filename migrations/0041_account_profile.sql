create table if not exists mind_account_profile (
  user_id text primary key,
  profile_json jsonb not null default '{}'::jsonb check (jsonb_typeof(profile_json) = 'object'),
  revision uuid not null default gen_random_uuid()
);
alter table mind_account_profile enable row level security;
