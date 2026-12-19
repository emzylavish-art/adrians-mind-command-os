-- Additive row representation for Skill Forge catalog reads/backfill.
-- Legacy JSONB catalogs and history remain authoritative until a separately
-- verified dual-read/write cutover; this migration deliberately moves no data.
create table if not exists mind_skill_forge_shared_record (
  skill_id text primary key,
  canonical_name text not null check (length(btrim(canonical_name)) > 0),
  category text not null,
  review_status text not null,
  enabled boolean not null default false,
  record_revision integer not null default 1 check (record_revision > 0),
  record jsonb not null check (jsonb_typeof(record) = 'object'),
  updated_at timestamptz not null default now()
);

create index if not exists mind_skill_forge_shared_record_name_idx
  on mind_skill_forge_shared_record(canonical_name, skill_id);
create index if not exists mind_skill_forge_shared_record_facets_idx
  on mind_skill_forge_shared_record(category, review_status, enabled, canonical_name, skill_id);

-- Owner rows preserve the complete legacy record. They are not assumed to be
-- pure overlays: older owner catalogs may contain snapshots of shared source
-- rows along with owner edits, and owner-first canonical-name precedence must
-- remain reconstructable until a reviewed normalization/backfill phase.
create table if not exists mind_skill_forge_owner_record (
  owner_id text not null check (length(btrim(owner_id)) > 0),
  skill_id text not null,
  canonical_name text not null check (length(btrim(canonical_name)) > 0),
  category text not null,
  review_status text not null,
  enabled boolean not null default false,
  record_revision integer not null default 1 check (record_revision > 0),
  record jsonb not null check (jsonb_typeof(record) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (owner_id, skill_id)
);

create index if not exists mind_skill_forge_owner_record_name_idx
  on mind_skill_forge_owner_record(owner_id, canonical_name, skill_id);
create index if not exists mind_skill_forge_owner_record_facets_idx
  on mind_skill_forge_owner_record(owner_id, category, review_status, enabled, canonical_name, skill_id);

alter table mind_skill_forge_shared_record enable row level security;
alter table mind_skill_forge_owner_record enable row level security;
