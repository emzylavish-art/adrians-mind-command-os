-- Project-specific Work file storage. Keep existing account-wide files intact.
create table if not exists mind_kimi_project_file (
  user_id text not null references mind_snapshot(user_id) on delete cascade,
  project_id text not null,
  path text not null,
  text_copy text not null,
  bytes integer not null check (bytes >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, project_id, path)
);
alter table mind_kimi_project_file enable row level security;
