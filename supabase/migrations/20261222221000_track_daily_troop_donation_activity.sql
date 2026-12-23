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
