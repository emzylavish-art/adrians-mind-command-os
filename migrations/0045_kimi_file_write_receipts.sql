-- Durable, owner-scoped receipts for hosted Kimi file writes.
-- A receipt is historical evidence for one operation ID, not proof that its
-- result is still the current file revision.
alter table mind_kimi_file
  add column if not exists generation bigint not null default 0 check (generation >= 0);

create table if not exists mind_kimi_file_write_state (
  user_id text not null,
  path text not null,
  generation bigint not null default 0 check (generation >= 0),
  revision text,
  updated_at timestamptz not null default now(),
  primary key (user_id, path)
);

create table if not exists mind_kimi_file_write_receipt (
  user_id text not null,
  operation_id text not null,
  path text not null,
  content_sha256 text not null,
  expected_revision text,
  expected_generation bigint not null check (expected_generation >= 0),
  result_revision text,
  generation bigint check (generation > 0),
  status text not null default 'pending' check (status in ('pending','committed','conflict')),
  created_at timestamptz not null default now(),
  primary key (user_id, operation_id)
);

create index if not exists mind_kimi_file_write_receipt_path_idx
  on mind_kimi_file_write_receipt (user_id, path, generation);

alter table mind_kimi_file_write_state enable row level security;
alter table mind_kimi_file_write_receipt enable row level security;
