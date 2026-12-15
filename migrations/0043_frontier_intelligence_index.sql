-- Persistent Frontier Intelligence Index (idempotent, additive, owner-scoped RLS).
-- Stores graph edge projections, owner signal feedback, and golden evaluation runs.
create table if not exists frontier_graph_edges (
  id bigserial primary key,
  owner_id text not null,
  source_node text not null,
  target_node text not null,
  edge_kind text not null,
  weight double precision not null default 1 check (weight >= 0),
  evidence_id text,
  updated_at timestamptz not null default now(),
  unique (owner_id, source_node, target_node, edge_kind)
);

create index if not exists frontier_graph_edges_owner_source_idx
  on frontier_graph_edges (owner_id, source_node);

create table if not exists frontier_signal_feedback (
  id bigserial primary key,
  owner_id text not null,
  signal_id text not null,
  category text not null,
  action text not null check (action in ('accepted', 'snoozed', 'dismissed')),
  snooze_until timestamptz,
  updated_at timestamptz not null default now(),
  unique (owner_id, signal_id)
);

create index if not exists frontier_signal_feedback_owner_updated_idx
  on frontier_signal_feedback (owner_id, updated_at desc);

create table if not exists frontier_eval_runs (
  id bigserial primary key,
  owner_id text not null,
  suite_name text not null,
  total_cases integer not null check (total_cases >= 0),
  passed_cases integer not null check (passed_cases >= 0 and passed_cases <= total_cases),
  avg_score double precision not null check (avg_score >= 0 and avg_score <= 100),
  summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists frontier_eval_runs_owner_created_idx
  on frontier_eval_runs (owner_id, created_at desc);

alter table frontier_graph_edges enable row level security;
alter table frontier_signal_feedback enable row level security;
alter table frontier_eval_runs enable row level security;
