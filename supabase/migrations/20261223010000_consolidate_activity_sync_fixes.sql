-- Registra atividade diária somente quando o contador real de doações aumenta.
-- A primeira leitura de um jogador/mês estabelece a linha de base e não gera atividade.
-- Não altera políticas ou configurações de RLS.

CREATE TABLE IF NOT EXISTS public.clash_donation_activity_days (
    month_key text NOT NULL,
    player_tag text NOT NULL,
    activity_day date NOT NULL,
    event_id bigint NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (month_key, player_tag, activity_day),
    UNIQUE (event_id)
);

CREATE OR REPLACE FUNCTION public.sync_clash_donations(
    p_month_key text,
    p_snapshot jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    item record;
    ranking record;
    new_event_id bigint;
    tracked_count integer;
    events_count integer := 0;
    activity_events_count integer := 0;
    previous_api_donations bigint;
    donation_delta bigint;
    activity_day_value date;
BEGIN
    IF p_month_key IS NULL
       OR p_month_key !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN
        RAISE EXCEPTION 'Mês inválido.';
    END IF;

    IF jsonb_typeof(p_snapshot) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Snapshot de doações inválido.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_snapshot) AS x(
            player_tag text,
            player text,
            donations bigint
        )
        GROUP BY player_tag
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'Existem jogadores duplicados no snapshot.';
    END IF;

    -- Calcula o delta antes de atualizar o último contador conhecido.
    -- A primeira leitura apenas estabelece a linha de base.
    FOR item IN
        SELECT *
        FROM jsonb_to_recordset(p_snapshot)
             AS x(player_tag text, player text, donations bigint)
    LOOP
        IF item.player_tag IS NULL
           OR item.player IS NULL
           OR item.donations IS NULL
           OR item.donations < 0 THEN
            RAISE EXCEPTION 'Registro de doação inválido.';
        END IF;

        previous_api_donations := NULL;

        SELECT d.last_api_donations
        INTO previous_api_donations
        FROM public.clash_donation_totals d
        WHERE d.month_key = p_month_key
          AND d.player_tag = item.player_tag
        FOR UPDATE;

        donation_delta := CASE
            WHEN previous_api_donations IS NULL THEN 0
            WHEN item.donations >= previous_api_donations
                THEN item.donations - previous_api_donations
            ELSE item.donations
        END;

        INSERT INTO public.clash_donation_totals (
            month_key,
            player_tag,
            player,
            total_donated,
            last_api_donations,
            updated_at
        )
        VALUES (
            p_month_key,
            item.player_tag,
            item.player,
            item.donations,
            item.donations,
            now()
        )
        ON CONFLICT (month_key, player_tag) DO UPDATE
        SET total_donated =
                public.clash_donation_totals.total_donated + donation_delta,
            last_api_donations = EXCLUDED.last_api_donations,
            player = EXCLUDED.player,
            updated_at = now();

        -- Uma atividade por jogador/dia, apenas quando houve aumento real.
        -- O contador da API não informa o horário individual de cada doação;
        -- portanto, o dia registrado é o primeiro sync que detecta o aumento.
        IF donation_delta > 0
           AND EXISTS (
               SELECT 1
               FROM public.players p
               WHERE p.player_tag = item.player_tag
                 AND p.active = TRUE
           ) THEN
            activity_day_value := (now() AT TIME ZONE 'America/Sao_Paulo')::date;

            INSERT INTO public.events (
                player,
                player_tag,
                category,
                activity,
                points,
                created_at
            )
            VALUES (
                item.player,
                item.player_tag,
                'Doações',
                'Doação de tropas (atividade diária)',
                0,
                now()
            )
            RETURNING id INTO new_event_id;

            INSERT INTO public.clash_donation_activity_days (
                month_key,
                player_tag,
                activity_day,
                event_id
            )
            VALUES (
                p_month_key,
                item.player_tag,
                activity_day_value,
                new_event_id
            )
            ON CONFLICT (month_key, player_tag, activity_day) DO NOTHING;

            IF NOT FOUND THEN
                DELETE FROM public.events WHERE id = new_event_id;
            ELSE
                activity_events_count := activity_events_count + 1;
            END IF;
        END IF;
    END LOOP;

    -- Mantém o evento-resumo mensal existente para pontuação e compatibilidade.
    DELETE FROM public.events e
    USING public.clash_donation_events d
    WHERE d.month_key = p_month_key
      AND e.id = d.event_id;

    DELETE FROM public.clash_donation_events
    WHERE month_key = p_month_key;

    FOR ranking IN
        SELECT d.player_tag, d.player, d.total_donated
        FROM public.clash_donation_totals d
        INNER JOIN public.players p ON p.player_tag = d.player_tag
        WHERE d.month_key = p_month_key
          AND d.total_donated > 0
          AND p.active = TRUE
        ORDER BY d.player_tag
    LOOP
        INSERT INTO public.events (
            player,
            player_tag,
            category,
            activity,
            points,
            created_at
        )
        VALUES (
            ranking.player,
            ranking.player_tag,
            'Doações',
            'TROPAS_DOADAS: sincronização automática mensal',
            LEAST(ranking.total_donated, 2147483647)::integer,
            now()
        )
        RETURNING id INTO new_event_id;

        INSERT INTO public.clash_donation_events (
            month_key,
            player_tag,
            event_id,
            points
        )
        VALUES (
            p_month_key,
            ranking.player_tag,
            new_event_id,
            LEAST(ranking.total_donated, 2147483647)::integer
        );

        events_count := events_count + 1;
    END LOOP;

    SELECT COUNT(*)
    INTO tracked_count
    FROM public.clash_donation_totals
    WHERE month_key = p_month_key;

    RETURN jsonb_build_object(
        'month_key', p_month_key,
        'players_tracked', tracked_count,
        'events_created', events_count,
        'activity_events_created', activity_events_count
    );
END;
$function$;


-- Preserva os eventos de atividade dos Jogos do Clã entre sincronizações.
-- Atualiza o mesmo evento quando a faixa de pontuação muda, sem renovar created_at.
CREATE OR REPLACE FUNCTION public.auto_sync_clash_games(p_month_key text, p_snapshot jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
    item record;
    row_data record;
    current_active_month text;
    detected_start boolean := false;
    started_now boolean := false;
    tracked_count integer := 0;
    event_count integer := 0;
    event_row_id bigint;
    award integer;
    earned bigint;
    previous_value bigint;
begin
    if p_month_key is null or p_month_key !~ '^\d{4}-\d{2}$' then
        raise exception 'Mes invalido.';
    end if;

    if jsonb_typeof(p_snapshot) <> 'array'
       or jsonb_array_length(p_snapshot) = 0 then
        raise exception 'Snapshot vazio ou invalido.';
    end if;

    -- Evita duas execucoes simultaneas iniciarem o mesmo evento.
    select active_month
      into current_active_month
      from public.clash_games_auto_state
     where singleton = true
     for update;

    if not found then
        insert into public.clash_games_auto_state (singleton)
        values (true)
        on conflict (singleton) do nothing;

        select active_month
          into current_active_month
          from public.clash_games_auto_state
         where singleton = true
         for update;
    end if;

    -- Detecta o comeco quando qualquer jogador ja observado aumenta
    -- sua conquista Games Champion. O valor observado anteriormente
    -- sera usado como baseline, evitando contar o historico acumulado.
    if current_active_month is distinct from p_month_key then
        select exists (
            select 1
              from jsonb_to_recordset(p_snapshot)
                   as x(player_tag text, player text, achievement_value bigint)
              join public.clash_games_observer o
                on o.player_tag = x.player_tag
             where x.achievement_value > o.last_value
        )
        into detected_start;

        if not detected_start then
            -- Ainda nao comecaram: atualiza continuamente os valores
            -- de referencia de todos os jogadores ativos.
            for item in
                select *
                  from jsonb_to_recordset(p_snapshot)
                       as x(player_tag text, player text, achievement_value bigint)
            loop
                if item.player_tag is null or item.player is null
                   or item.achievement_value is null or item.achievement_value < 0 then
                    raise exception 'Registro de jogador/conquista invalido.';
                end if;

                insert into public.clash_games_observer (
                    player_tag, player, last_value, updated_at
                ) values (
                    item.player_tag, item.player, item.achievement_value, now()
                )
                on conflict (player_tag) do update
                    set player = excluded.player,
                        last_value = excluded.last_value,
                        updated_at = now();
            end loop;

            return jsonb_build_object(
                'status', 'waiting_for_games',
                'month_key', p_month_key,
                'players_observed', jsonb_array_length(p_snapshot)
            );
        end if;

        started_now := true;

        update public.clash_games_auto_state
           set active_month = p_month_key,
               event_started_at = now(),
               updated_at = now()
         where singleton = true;

        -- Baseline individual = ultimo valor observado antes do aumento.
        for item in
            select *
              from jsonb_to_recordset(p_snapshot)
                   as x(player_tag text, player text, achievement_value bigint)
        loop
            if item.player_tag is null or item.player is null
               or item.achievement_value is null or item.achievement_value < 0 then
                raise exception 'Registro de jogador/conquista invalido.';
            end if;

            select last_value into previous_value
              from public.clash_games_observer
             where player_tag = item.player_tag;

            insert into public.clash_games_tracking (
                month_key, player_tag, player, baseline_value,
                latest_value, points_earned, updated_at
            ) values (
                p_month_key,
                item.player_tag,
                item.player,
                coalesce(previous_value, item.achievement_value),
                item.achievement_value,
                least(10000, greatest(0, item.achievement_value - coalesce(previous_value, item.achievement_value))),
                now()
            )
            on conflict (month_key, player_tag) do update
                set player = excluded.player,
                    latest_value = excluded.latest_value,
                    points_earned = excluded.points_earned,
                    updated_at = now();
        end loop;
    else
        -- Evento ja iniciado: atualiza jogadores existentes e inclui recrutas.
        for item in
            select *
              from jsonb_to_recordset(p_snapshot)
                   as x(player_tag text, player text, achievement_value bigint)
        loop
            if item.player_tag is null or item.player is null
               or item.achievement_value is null or item.achievement_value < 0 then
                raise exception 'Registro de jogador/conquista invalido.';
            end if;

            select last_value into previous_value
              from public.clash_games_observer
             where player_tag = item.player_tag;

            insert into public.clash_games_tracking (
                month_key, player_tag, player, baseline_value,
                latest_value, points_earned, updated_at
            ) values (
                p_month_key,
                item.player_tag,
                item.player,
                coalesce(previous_value, item.achievement_value),
                item.achievement_value,
                least(10000, greatest(0, item.achievement_value - coalesce(previous_value, item.achievement_value))),
                now()
            )
            on conflict (month_key, player_tag) do update
                set player = excluded.player,
                    latest_value = excluded.latest_value,
                    points_earned = greatest(0, excluded.latest_value -
                        public.clash_games_tracking.baseline_value),
                    updated_at = now();
        end loop;
    end if;

    -- Atualiza o observador somente depois de calcular as diferencas.
    for item in
        select *
          from jsonb_to_recordset(p_snapshot)
               as x(player_tag text, player text, achievement_value bigint)
    loop
        insert into public.clash_games_observer (
            player_tag, player, last_value, updated_at
        ) values (
            item.player_tag, item.player, item.achievement_value, now()
        )
        on conflict (player_tag) do update
            set player = excluded.player,
                last_value = excluded.last_value,
                updated_at = now();
    end loop;

    for row_data in
        select player_tag, player, points_earned
          from public.clash_games_tracking
         where month_key = p_month_key
         order by player_tag
    loop
        earned := row_data.points_earned;
        award := case
            when earned >= 10000 then 25
            when earned >= 8000 then 20
            when earned >= 6000 then 15
            when earned >= 4000 then 10
            else 0
        end;

        if award > 0 then
            event_row_id := null;
            select event_id
              into event_row_id
              from public.clash_games_events
             where month_key = p_month_key
               and player_tag = row_data.player_tag
             for update;

            if event_row_id is null then
                insert into public.events (
                    player, player_tag, category, activity, points, created_at
                ) values (
                    row_data.player,
                    row_data.player_tag,
                    'Jogos do Clã',
                    case
                        when award = 25 then 'Atingiu 10.000 pontos (+25)'
                        when award = 20 then 'Atingiu 8.000 pontos (+20)'
                        when award = 15 then 'Atingiu 6.000 pontos (+15)'
                        else 'Atingiu 4.000 pontos (+10)'
                    end,
                    award,
                    now()
                )
                returning id into event_row_id;

                insert into public.clash_games_events (
                    month_key, player_tag, event_id, points
                ) values (
                    p_month_key, row_data.player_tag, event_row_id, award
                );
            else
                update public.events
                   set player = row_data.player,
                       category = 'Jogos do Clã',
                       activity = case
                           when award = 25 then 'Atingiu 10.000 pontos (+25)'
                           when award = 20 then 'Atingiu 8.000 pontos (+20)'
                           when award = 15 then 'Atingiu 6.000 pontos (+15)'
                           else 'Atingiu 4.000 pontos (+10)'
                       end,
                       points = award
                 where id = event_row_id;

                update public.clash_games_events
                   set points = award
                 where month_key = p_month_key
                   and player_tag = row_data.player_tag;
            end if;

            event_count := event_count + 1;
        end if;

        tracked_count := tracked_count + 1;
    end loop;

    return jsonb_build_object(
        'status', case when started_now then 'games_started_automatically' else 'tracking' end,
        'month_key', p_month_key,
        'players_tracked', tracked_count,
        'events_created', event_count,
        'started_now', started_now
    );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.sync_clash_games(p_month_key text, p_snapshot jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
    item record;
    row_data record;
    earned bigint;
    award integer;
    event_row_id bigint;
    tracked_count integer := 0;
    event_count integer := 0;
begin
    if p_month_key is null or p_month_key !~ '^\d{4}-\d{2}$' then
        raise exception 'Mês inválido.';
    end if;
    if jsonb_typeof(p_snapshot) <> 'array' then
        raise exception 'Snapshot inválido.';
    end if;
    if not exists (
        select 1 from public.clash_games_tracking
        where month_key = p_month_key
    ) then
        raise exception 'Captura inicial não encontrada. Inicie os Jogos do Clã primeiro.';
    end if;

    for item in
        select * from jsonb_to_recordset(p_snapshot)
        as x(player_tag text, player text, achievement_value bigint)
    loop
        if item.player_tag is null or item.achievement_value is null
           or item.achievement_value < 0 then
            raise exception 'Registro de conquista inválido.';
        end if;

        update public.clash_games_tracking
        set latest_value = item.achievement_value,
            points_earned = greatest(0, item.achievement_value - baseline_value),
            player = coalesce(item.player, player),
            updated_at = now()
        where month_key = p_month_key
          and player_tag = item.player_tag;
    end loop;

    for row_data in
        select player_tag, player, points_earned
          from public.clash_games_tracking
         where month_key = p_month_key
         order by player_tag
    loop
        earned := row_data.points_earned;
        award := case
            when earned >= 10000 then 25
            when earned >= 8000 then 20
            when earned >= 6000 then 15
            when earned >= 4000 then 10
            else 0
        end;

        if award > 0 then
            event_row_id := null;
            select event_id
              into event_row_id
              from public.clash_games_events
             where month_key = p_month_key
               and player_tag = row_data.player_tag
             for update;

            if event_row_id is null then
                insert into public.events (
                    player, player_tag, category, activity, points, created_at
                ) values (
                    row_data.player,
                    row_data.player_tag,
                    'Jogos do Clã',
                    case
                        when award = 25 then 'Atingiu 10.000 pontos (+25)'
                        when award = 20 then 'Atingiu 8.000 pontos (+20)'
                        when award = 15 then 'Atingiu 6.000 pontos (+15)'
                        else 'Atingiu 4.000 pontos (+10)'
                    end,
                    award,
                    now()
                )
                returning id into event_row_id;

                insert into public.clash_games_events (
                    month_key, player_tag, event_id, points
                ) values (
                    p_month_key, row_data.player_tag, event_row_id, award
                );
            else
                update public.events
                   set player = row_data.player,
                       category = 'Jogos do Clã',
                       activity = case
                           when award = 25 then 'Atingiu 10.000 pontos (+25)'
                           when award = 20 then 'Atingiu 8.000 pontos (+20)'
                           when award = 15 then 'Atingiu 6.000 pontos (+15)'
                           else 'Atingiu 4.000 pontos (+10)'
                       end,
                       points = award
                 where id = event_row_id;

                update public.clash_games_events
                   set points = award
                 where month_key = p_month_key
                   and player_tag = row_data.player_tag;
            end if;

            event_count := event_count + 1;
        end if;

        tracked_count := tracked_count + 1;
    end loop;

    return jsonb_build_object(
        'month_key', p_month_key,
        'players_tracked', tracked_count,
        'events_created', event_count
    );
end;
$function$
;
