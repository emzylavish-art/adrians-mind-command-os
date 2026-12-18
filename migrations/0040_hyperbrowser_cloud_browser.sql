create table if not exists mind_hyperbrowser_credentials (
  user_id text primary key references mind_snapshot(user_id) on delete cascade,
  api_key_enc text not null,
  updated_at timestamptz not null default now()
);
alter table mind_hyperbrowser_credentials enable row level security;

create table if not exists mind_hyperbrowser_cloud_sessions (
  user_id text not null references mind_snapshot(user_id) on delete cascade,
  worker_session_id uuid not null,
  provider_session_id text not null,
  ws_endpoint_enc text not null,
  live_url_enc text not null,
  status text not null check (status in ('active','stopping','uncertain')),
  created_at timestamptz not null default now(),
  primary key (user_id, worker_session_id),
  unique (user_id, provider_session_id)
);
create index if not exists mind_hyperbrowser_cloud_sessions_owner
  on mind_hyperbrowser_cloud_sessions(user_id, created_at desc);
alter table mind_hyperbrowser_cloud_sessions enable row level security;
