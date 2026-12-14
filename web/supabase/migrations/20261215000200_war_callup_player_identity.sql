-- Add player identity and privacy-preserving IP audit to war callups.
-- Existing application data and RLS policies are not modified.
alter table public.war_callup_responses
  add column if not exists player_tag text,
  add column if not exists ip_hash text;

create unique index if not exists war_callup_responses_callup_player_tag_uidx
  on public.war_callup_responses (callup_id, player_tag)
  where player_tag is not null;

create index if not exists war_callup_responses_ip_hash_idx
  on public.war_callup_responses (callup_id, ip_hash)
  where ip_hash is not null;
