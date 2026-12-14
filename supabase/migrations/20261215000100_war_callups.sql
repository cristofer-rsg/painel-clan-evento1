-- Ghost Hunt: módulo isolado de inscrição para guerras.
-- Não altera tabelas, políticas ou permissões de recursos existentes.
-- Acesso somente pelo servidor usando SUPABASE_SECRET_KEY (service role).

create table if not exists public.war_callups (
  id uuid primary key default gen_random_uuid(),
  title text not null default 'Inscrição para próxima guerra',
  war_type text not null default 'normal'
    check (war_type in ('normal')),
  status text not null default 'open'
    check (status in ('open', 'closed')),
  deadline_at timestamptz,
  created_by text not null,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  constraint war_callups_title_length check (char_length(title) between 3 and 100)
);

create table if not exists public.war_callup_responses (
  id uuid primary key default gen_random_uuid(),
  callup_id uuid not null references public.war_callups(id) on delete cascade,
  player_name text not null,
  response text not null
    check (response in ('yes', 'no', 'reserve')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint war_callup_responses_player_name_length
    check (char_length(player_name) between 1 and 50),
  constraint war_callup_responses_one_per_player
    unique (callup_id, player_name)
);

create index if not exists war_callups_status_deadline_idx
  on public.war_callups (status, deadline_at desc);

create index if not exists war_callup_responses_callup_response_idx
  on public.war_callup_responses (callup_id, response);

alter table public.war_callups enable row level security;
alter table public.war_callup_responses enable row level security;

revoke all on table public.war_callups from anon, authenticated;
revoke all on table public.war_callup_responses from anon, authenticated;

grant select, insert, update, delete on table public.war_callups to service_role;
grant select, insert, update, delete on table public.war_callup_responses to service_role;
