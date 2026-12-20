-- Lista isolada de jogadores bloqueados para inscrição em convocações de guerra.
-- Ausência de registro significa inscrição permitida, preservando o comportamento atual.
create table if not exists public.war_callup_player_access (
  player_tag text primary key,
  player_name text not null,
  blocked_at timestamptz not null default now(),
  constraint war_callup_player_access_tag_format
    check (player_tag ~ '^#[A-Z0-9]{3,15}$')
);

revoke all on table public.war_callup_player_access from anon, authenticated;
grant select, insert, update, delete on table public.war_callup_player_access to service_role;


-- Punições temporárias: jogadores suspensos deixam de aparecer na lista pública de inscrição.
create table if not exists public.war_callup_player_suspensions (
  player_tag text primary key,
  player_name text not null,
  suspended_until timestamptz not null,
  created_at timestamptz not null default now(),
  constraint war_callup_player_suspensions_tag_format
    check (player_tag ~ '^#[A-Z0-9]{3,15}$')
);

revoke all on table public.war_callup_player_suspensions from anon, authenticated;
grant select, insert, update, delete on table public.war_callup_player_suspensions to service_role;
