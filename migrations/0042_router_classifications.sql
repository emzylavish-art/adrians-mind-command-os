-- Privacy-preserving classification log for the Initiative-and-Execution persona router.
-- Stores only a 16-character lowercase hex SHA-256 prefix of the inbound message,
-- never the raw message body.
create table if not exists router_classifications (
  id bigserial primary key,
  owner_id text not null,
  message_hash char(16) not null check (message_hash ~ '^[0-9a-f]{16}$'),
  label text not null check (label in ('execution', 'initiative', 'hybrid', 'silent')),
  confidence double precision not null check (confidence >= 0 and confidence <= 1),
  modules jsonb not null default '[]'::jsonb,
  flags jsonb not null default '[]'::jsonb,
  manual_override boolean not null default false,
  uncertain boolean not null default false,
  needs_review boolean not null default false,
  degraded boolean not null default false,
  prior_labels jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists router_classifications_owner_created_idx
  on router_classifications (owner_id, created_at desc);
create index if not exists router_classifications_label_created_idx
  on router_classifications (label, created_at desc);

alter table router_classifications enable row level security;
