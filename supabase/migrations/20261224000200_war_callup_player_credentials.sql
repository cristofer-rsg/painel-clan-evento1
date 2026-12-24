create table if not exists public.war_callup_player_credentials (
  player_tag text primary key references public.players(player_tag) on delete cascade,
  pin_salt text not null,
  pin_hash text not null,
  updated_at timestamptz not null default now()
);

alter table public.war_callup_player_credentials enable row level security;

revoke all on table public.war_callup_player_credentials from public, anon, authenticated;
grant all on table public.war_callup_player_credentials to service_role;
