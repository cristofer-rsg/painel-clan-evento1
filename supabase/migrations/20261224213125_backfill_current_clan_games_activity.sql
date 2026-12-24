-- Primeira leitura da implementação: registra uma atividade para jogadores
-- cuja conquista atual já está acima do baseline desta edição.
INSERT INTO public.events (
  player, player_tag, category, activity, points, created_at
)
SELECT
  t.player,
  t.player_tag,
  'Jogos do Clã',
  'Atividade detectada pela API',
  0,
  now()
FROM public.clash_games_tracking t
JOIN public.players p
  ON upper(btrim(p.player_tag)) = upper(btrim(t.player_tag))
 AND p.active = TRUE
WHERE t.month_key = to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM')
  AND t.latest_value > t.baseline_value
  AND NOT EXISTS (
    SELECT 1
    FROM public.events e
    WHERE upper(btrim(e.player_tag)) = upper(btrim(t.player_tag))
      AND e.category = 'Jogos do Clã'
      AND e.activity = 'Atividade detectada pela API'
      AND e.created_at >= date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'
      AND e.created_at < (date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') + interval '1 month') AT TIME ZONE 'America/Sao_Paulo'
  );