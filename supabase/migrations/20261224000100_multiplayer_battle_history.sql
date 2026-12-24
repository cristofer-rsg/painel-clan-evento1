-- Registra batalhas multiplayer tradicionais observadas pela API ClashKing.
-- Uma batalha é armazenada individualmente; a atividade diária é consolidada por jogador/dia.
-- Não altera políticas ou configurações de RLS.

CREATE TABLE IF NOT EXISTS public.multiplayer_battle_ledger (
    source_key text PRIMARY KEY,
    player_tag text NOT NULL,
    player_name text NOT NULL,
    battle_time timestamptz NOT NULL,
    activity_day date NOT NULL,
    battle_mode text NOT NULL CHECK (battle_mode = 'farming'),
    stars integer NOT NULL CHECK (stars BETWEEN 0 AND 3),
    destruction_percentage numeric NOT NULL CHECK (
        destruction_percentage BETWEEN 0 AND 100
    ),
    event_id bigint REFERENCES public.events(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS multiplayer_battle_ledger_player_time_idx
    ON public.multiplayer_battle_ledger (player_tag, battle_time DESC);

CREATE TABLE IF NOT EXISTS public.multiplayer_activity_days (
    player_tag text NOT NULL,
    activity_day date NOT NULL,
    event_id bigint NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (player_tag, activity_day),
    UNIQUE (event_id)
);

REVOKE ALL ON TABLE public.multiplayer_battle_ledger FROM public, anon, authenticated;
REVOKE ALL ON TABLE public.multiplayer_activity_days FROM public, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.multiplayer_battle_ledger TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.multiplayer_activity_days TO service_role;

CREATE OR REPLACE FUNCTION public.sync_multiplayer_battle_history(p_snapshot jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
    item jsonb;
    v_tag text;
    v_name text;
    v_player text;
    v_battle_time timestamptz;
    v_activity_day date;
    v_mode text;
    v_stars integer;
    v_destruction numeric;
    v_source_key text;
    v_event_id bigint;
    v_battles_created integer := 0;
    v_days_created integer := 0;
    v_ignored integer := 0;
BEGIN
    IF jsonb_typeof(p_snapshot) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'p_snapshot precisa ser um array JSON';
    END IF;

    FOR item IN
        SELECT value
        FROM jsonb_array_elements(p_snapshot)
    LOOP
        v_tag := upper(btrim(coalesce(item->>'player_tag', '')));
        v_name := btrim(coalesce(item->>'player_name', ''));
        v_mode := lower(btrim(coalesce(item->>'battle_mode', '')));
        v_stars := (item->>'stars')::integer;
        v_destruction := (item->>'destruction_percentage')::numeric;
        v_battle_time := (item->>'battle_time')::timestamptz;

        IF v_tag = '' OR v_name = '' OR v_battle_time IS NULL
           OR v_stars IS NULL OR v_stars < 0 OR v_stars > 3
           OR v_destruction IS NULL OR v_destruction < 0 OR v_destruction > 100 THEN
            RAISE EXCEPTION 'Registro de batalha multiplayer inválido: %', item;
        END IF;

        IF v_mode <> 'farming' THEN
            v_ignored := v_ignored + 1;
            CONTINUE;
        END IF;

        SELECT p.name
          INTO v_player
          FROM public.players p
         WHERE upper(btrim(coalesce(p.player_tag, ''))) = v_tag
           AND p.active = true
         LIMIT 1;

        IF v_player IS NULL THEN
            v_ignored := v_ignored + 1;
            CONTINUE;
        END IF;

        v_activity_day := (v_battle_time AT TIME ZONE 'America/Sao_Paulo')::date;
        v_source_key := v_tag || ':' || to_char(v_battle_time AT TIME ZONE 'UTC',
            'YYYYMMDD"T"HH24MISS.US"Z"');

        PERFORM pg_advisory_xact_lock(
            hashtextextended('multiplayer-day:' || v_tag || ':' || v_activity_day::text, 0)
        );

        SELECT d.event_id
          INTO v_event_id
          FROM public.multiplayer_activity_days d
         WHERE d.player_tag = v_tag
           AND d.activity_day = v_activity_day
         FOR UPDATE;

        IF v_event_id IS NULL THEN
            INSERT INTO public.events (
                player, player_tag, category, activity, points, created_at
            )
            VALUES (
                v_player,
                v_tag,
                'Multiplayer',
                'Batalha multiplayer da Vila Principal',
                0,
                v_battle_time
            )
            RETURNING id INTO v_event_id;

            INSERT INTO public.multiplayer_activity_days (
                player_tag, activity_day, event_id
            )
            VALUES (v_tag, v_activity_day, v_event_id);

            v_days_created := v_days_created + 1;
        END IF;

        INSERT INTO public.multiplayer_battle_ledger (
            source_key, player_tag, player_name, battle_time, activity_day,
            battle_mode, stars, destruction_percentage, event_id
        )
        VALUES (
            v_source_key, v_tag, v_player, v_battle_time, v_activity_day,
            'farming', v_stars, v_destruction, v_event_id
        )
        ON CONFLICT (source_key) DO NOTHING;

        IF FOUND THEN
            v_battles_created := v_battles_created + 1;
        END IF;
    END LOOP;

    RETURN jsonb_build_object(
        'battles_created', v_battles_created,
        'activity_days_created', v_days_created,
        'records_ignored', v_ignored
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.sync_multiplayer_battle_history(jsonb)
    FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_multiplayer_battle_history(jsonb)
    TO service_role;
