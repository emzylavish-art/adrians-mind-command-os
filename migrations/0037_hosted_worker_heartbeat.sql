-- Payload-free status for the supervised shared-Postgres schedule worker.
-- No prompts, schedule content, credentials, or owner records are stored here.
create table if not exists mind_worker_heartbeat (
  worker_id text primary key,
  started_at timestamptz not null,
  heartbeat_at timestamptz not null,
  running boolean not null default true,
  last_pass_at timestamptz,
  owners integer not null default 0 check (owners >= 0),
  ran integer not null default 0 check (ran >= 0),
  skipped integer not null default 0 check (skipped >= 0),
  failed integer not null default 0 check (failed >= 0),
  recovered integer not null default 0 check (recovered >= 0),
  pass_count integer not null default 0 check (pass_count >= 0),
  last_error text not null default '',
  updated_at timestamptz not null default now()
);
create index if not exists mind_worker_heartbeat_at_idx on mind_worker_heartbeat(heartbeat_at desc);
alter table mind_worker_heartbeat enable row level security;
