-- Registra incrementos de vitórias no Multiplayer tradicional sem reconstruir partidas.
-- A primeira consulta estabelece a linha de base; somente vitórias posteriores viram atividades.

create table if not exists public.multiplayer_sync_state (
  player_tag text primary key,
  player_name text not null,
  last_attack_wins integer not null check (last_attack_wins >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.multiplayer_activity_ledger (
  source_key text primary key,
  player_tag text not null,
  player_name text not null,
  attack_win_total integer not null check (attack_win_total > 0),
  event_id bigint references public.events(id) on delete restrict,
  created_at timestamptz not null default now()
);

create index if not exists multiplayer_activity_ledger_player_created_idx
  on public.multiplayer_activity_ledger (player_tag, created_at desc);

revoke all on table public.multiplayer_sync_state from public, anon, authenticated;
revoke all on table public.multiplayer_activity_ledger from public, anon, authenticated;
grant select, insert, update, delete on table public.multiplayer_sync_state to service_role;
grant select, insert, update, delete on table public.multiplayer_activity_ledger to service_role;

create or replace function public.sync_multiplayer_attack_wins(p_snapshot jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  item jsonb;
  v_tag text;
  v_reported_name text;
  v_player text;
  v_wins integer;
  v_previous integer;
  v_total integer;
  v_event_id bigint;
  v_created integer := 0;
  v_baselines integer := 0;
  v_resets integer := 0;
begin
  if jsonb_typeof(p_snapshot) <> 'array' then
    raise exception 'p_snapshot precisa ser um array JSON';
  end if;

  for item in select value from jsonb_array_elements(p_snapshot)
  loop
    v_tag := upper(btrim(coalesce(item->>'player_tag', '')));
    v_reported_name := btrim(coalesce(item->>'player_name', ''));
    v_wins := (item->>'attack_wins')::integer;

    if v_tag = '' or v_reported_name = '' or v_wins is null or v_wins < 0 then
      raise exception 'Registro de Multiplayer inválido: %', item;
    end if;

    select p.name into v_player
      from public.players p
     where upper(btrim(coalesce(p.player_tag, ''))) = v_tag
       and p.active = true
     limit 1;

    if v_player is null then
      continue;
    end if;

    perform pg_advisory_xact_lock(hashtextextended('multiplayer:' || v_tag, 0));

    select s.last_attack_wins into v_previous
      from public.multiplayer_sync_state s
     where s.player_tag = v_tag
     for update;

    if not found then
      insert into public.multiplayer_sync_state(player_tag, player_name, last_attack_wins)
      values (v_tag, v_player, v_wins)
      on conflict (player_tag) do nothing;
      if found then
        v_baselines := v_baselines + 1;
        continue;
      end if;

      select s.last_attack_wins into v_previous
        from public.multiplayer_sync_state s
       where s.player_tag = v_tag
       for update;
    end if;

    if v_wins < v_previous then
      update public.multiplayer_sync_state
         set player_name = v_player, last_attack_wins = v_wins, updated_at = now()
       where player_tag = v_tag;
      v_resets := v_resets + 1;
      continue;
    end if;

    if v_wins > v_previous then
      for v_total in (v_previous + 1)..v_wins
      loop
        insert into public.events(player, category, activity, points)
        values (v_player, 'Multiplayer', 'Vitória no Multiplayer tradicional', 0)
        returning id into v_event_id;

        insert into public.multiplayer_activity_ledger
          (source_key, player_tag, player_name, attack_win_total, event_id)
        values
          (v_tag || ':attackWins:' || v_total::text, v_tag, v_player, v_total, v_event_id)
        on conflict (source_key) do nothing;

        v_created := v_created + 1;
      end loop;
    end if;

    update public.multiplayer_sync_state
       set player_name = v_player, last_attack_wins = v_wins, updated_at = now()
     where player_tag = v_tag;
  end loop;

  return jsonb_build_object(
    'activities_created', v_created,
    'baselines_created', v_baselines,
    'counter_resets', v_resets
  );
end;
$function$;

revoke all on function public.sync_multiplayer_attack_wins(jsonb) from public, anon, authenticated;
grant execute on function public.sync_multiplayer_attack_wins(jsonb) to service_role;
