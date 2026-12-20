-- Job-scoped progress for the synthetic/authorized catalog backfill path.
-- Checkpoints advance in the same transaction as row upserts; JSONB sources are
-- never rewritten or deleted by this schema.
create table if not exists mind_skill_forge_catalog_backfill_checkpoint (
  source_scope text not null check (source_scope in ('shared', 'owner')),
  source_id text not null check (length(btrim(source_id)) > 0),
  source_revision integer not null check (source_revision >= 0),
  source_hash text not null check (source_hash ~ '^[0-9a-f]{64}$'),
  last_skill_id text,
  processed_records integer not null default 0 check (processed_records >= 0),
  status text not null default 'running' check (status in ('running', 'complete')),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  primary key (source_scope, source_id)
);

alter table mind_skill_forge_shared_record
  add column if not exists source_revision integer not null default 1 check (source_revision >= 0);
alter table mind_skill_forge_owner_record
  add column if not exists source_revision integer not null default 1 check (source_revision >= 0);

alter table mind_skill_forge_catalog_backfill_checkpoint enable row level security;
