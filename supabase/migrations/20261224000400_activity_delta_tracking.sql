-- Registra cada alteração detectada pela API como uma atividade individual.
-- Os dias ativos continuam sendo calculados por datas distintas no painel.

CREATE OR REPLACE FUNCTION public.record_donation_activity_delta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF NEW.total_donated > OLD.total_donated
     AND EXISTS (
       SELECT 1 FROM public.players p
       WHERE upper(btrim(p.player_tag)) = upper(btrim(NEW.player_tag))
         AND p.active = TRUE
     ) THEN
    INSERT INTO public.events (
      player, player_tag, category, activity, points, created_at
    )
    VALUES (
      NEW.player,
      NEW.player_tag,
      'Doações',
      'Doação de tropas (alteração detectada pela API)',
      0,
      now()
    );
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_record_donation_activity_delta
ON public.clash_donation_totals;

CREATE TRIGGER trg_record_donation_activity_delta
AFTER UPDATE OF total_donated ON public.clash_donation_totals
FOR EACH ROW
WHEN (NEW.total_donated > OLD.total_donated)
EXECUTE FUNCTION public.record_donation_activity_delta();

REVOKE ALL ON FUNCTION public.record_donation_activity_delta() FROM PUBLIC, anon, authenticated;


CREATE OR REPLACE FUNCTION public.record_clan_games_activity_delta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  previous_value bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    previous_value := NEW.baseline_value;
  ELSE
    previous_value := OLD.latest_value;
  END IF;

  IF NEW.latest_value > previous_value
     AND EXISTS (
       SELECT 1 FROM public.players p
       WHERE upper(btrim(p.player_tag)) = upper(btrim(NEW.player_tag))
         AND p.active = TRUE
     ) THEN
    INSERT INTO public.events (
      player, player_tag, category, activity, points, created_at
    )
    VALUES (
      NEW.player,
      NEW.player_tag,
      'Jogos do Clã',
      'Atividade detectada pela API',
      0,
      now()
    );
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_record_clan_games_activity_delta
ON public.clash_games_tracking;

CREATE TRIGGER trg_record_clan_games_activity_delta
AFTER INSERT OR UPDATE OF latest_value ON public.clash_games_tracking
FOR EACH ROW
WHEN (
  (TG_OP = 'INSERT' AND NEW.latest_value > NEW.baseline_value)
  OR (TG_OP = 'UPDATE' AND NEW.latest_value > OLD.latest_value)
)
EXECUTE FUNCTION public.record_clan_games_activity_delta();

REVOKE ALL ON FUNCTION public.record_clan_games_activity_delta() FROM PUBLIC, anon, authenticated;
