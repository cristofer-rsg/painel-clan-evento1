alter table public.war_callup_player_credentials
  add column if not exists encrypted_pin text;

