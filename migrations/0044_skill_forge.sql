-- Skill Forge catalog and event evidence. Public capability metadata is separate
-- from owner permission grants; catalog descriptions never grant authority.
create table if not exists mind_skill_forge_catalog (
  owner_id text primary key,
  revision integer not null default 0 check (revision >= 0),
  catalog jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists mind_skill_forge_catalog_history (
  owner_id text not null,
  version integer not null check (version > 0),
  catalog jsonb not null,
  change_summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (owner_id, version)
);

create table if not exists mind_skill_forge_harvest_state (
  id text primary key check (id = 'global'),
  revision integer not null default 0 check (revision >= 0),
  catalog jsonb not null default '{"version":1,"updatedAt":"1970-01-01T00:00:00.000Z","skills":[]}'::jsonb,
  last_run_at timestamptz,
  next_run_at timestamptz,
  lease_token text,
  lease_until timestamptz,
  source_results jsonb not null default '[]'::jsonb
);
alter table mind_skill_forge_harvest_state add column if not exists lease_token text;
alter table mind_skill_forge_harvest_state add column if not exists lease_until timestamptz;

create table if not exists mind_skill_forge_harvest_history (
  version integer primary key check (version > 0),
  catalog jsonb not null,
  change_summary jsonb not null default '{}'::jsonb,
  source_results jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists mind_skill_forge_grants (
  owner_id text not null,
  skill_id text not null,
  permission_scope text not null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (owner_id, skill_id, permission_scope)
);

create table if not exists mind_skill_forge_approvals (
  approval_id text primary key,
  owner_id text not null,
  skill_id text not null,
  action_hash text not null,
  action_summary jsonb not null default '{}'::jsonb,
  status text not null check (status in ('pending','approved','denied','used','expired')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  expires_at timestamptz not null
);
create index if not exists mind_skill_forge_approvals_owner_status_idx on mind_skill_forge_approvals(owner_id,status,expires_at);

create table if not exists mind_skill_forge_events (
  owner_id text not null,
  event_id text not null,
  task_id text not null,
  skill_id text not null,
  source text not null,
  status text not null check (status in ('queued','running','awaiting_approval','completed','failed','unavailable','cancelled')),
  event_at timestamptz not null default now(),
  detail jsonb not null default '{}'::jsonb,
  primary key (owner_id, event_id)
);
create index if not exists mind_skill_forge_events_owner_task_idx on mind_skill_forge_events(owner_id, task_id, event_at);

alter table mind_skill_forge_catalog enable row level security;
alter table mind_skill_forge_catalog_history enable row level security;
alter table mind_skill_forge_harvest_state enable row level security;
alter table mind_skill_forge_harvest_history enable row level security;
alter table mind_skill_forge_grants enable row level security;
alter table mind_skill_forge_approvals enable row level security;
alter table mind_skill_forge_events enable row level security;
