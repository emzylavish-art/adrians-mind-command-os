create role anon nologin;
create role authenticated nologin;

create table public.research_runs (
  id uuid primary key default gen_random_uuid(),
  lane text not null,
  source_run_id uuid,
  report_title text not null,
  full_report text not null,
  source_system text not null,
  run_started_at timestamptz,
  run_completed_at timestamptz,
  created_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);

create table public.research_findings (
  id uuid primary key default gen_random_uuid(),
  stable_key text not null unique,
  lane text not null,
  title text not null,
  description text not null default '',
  evidence text not null default '',
  severity text,
  category text,
  first_seen_at timestamptz,
  last_seen_at timestamptz,
  status text not null default 'outstanding',
  source_run_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.research_artifacts (
  id uuid primary key default gen_random_uuid(),
  artifact_type text not null,
  title text not null,
  content text not null,
  source_uri text,
  created_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb
);

create table public.implementation_tasks (
  id uuid primary key default gen_random_uuid(),
  finding_id uuid references public.research_findings(id) on delete set null,
  title text not null,
  task_description text not null default '',
  status text not null default 'outstanding',
  verification_notes text not null default '',
  github_repository text,
  branch_name text,
  commit_sha text,
  pull_request_url text,
  last_attempt_at timestamptz,
  completed_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.research_runs enable row level security;
alter table public.research_findings enable row level security;
alter table public.research_artifacts enable row level security;
alter table public.implementation_tasks enable row level security;

insert into public.research_runs (lane, report_title, full_report, source_system, run_started_at, run_completed_at)
values ('fixture', 'Append-only test fixture', 'fixture report', 'github-actions', now(), now());
insert into public.research_findings (stable_key, lane, title, description)
values ('FIXTURE-001', 'fixture', 'Append-only test fixture', 'fixture finding');
insert into public.research_artifacts (artifact_type, title, content, source_uri)
values ('fixture', 'Append-only test artifact', 'fixture content', 'https://example.test/source');
insert into public.implementation_tasks (finding_id, title, task_description)
select id, 'Append-only task fixture', 'fixture task' from public.research_findings where stable_key='FIXTURE-001';
