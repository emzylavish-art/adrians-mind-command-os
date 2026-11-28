create table if not exists mind_account_pin (
  user_id text primary key references "user"(id) on delete cascade,
  pin_hash text,
  revision uuid not null default gen_random_uuid(),
  pin_failures integer not null default 0 check (pin_failures between 0 and 5),
  pin_locked_until timestamptz,
  management_attempts integer not null default 0 check (management_attempts between 0 and 5),
  management_window_until timestamptz
);
alter table mind_account_pin enable row level security;
