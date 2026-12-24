CREATE OR REPLACE FUNCTION public.record_raid_activity_delta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_attack integer;
BEGIN
  IF NEW.raid_attacks > OLD.raid_attacks
     AND EXISTS (
       SELECT 1 FROM public.players p
       WHERE upper(btrim(p.player_tag)) = upper(btrim(NEW.player_tag))
         AND p.active = TRUE
     ) THEN
    FOR v_attack IN (OLD.raid_attacks + 1)..NEW.raid_attacks LOOP
      INSERT INTO public.events (
        player, player_tag, category, activity, points, created_at
      )
      VALUES (
        NEW.player,
        NEW.player_tag,
        'Raide de Fim de Semana',
        'Ataque no Raide detectado pela API',
        0,
        now()
      );
    END LOOP;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_record_raid_activity_delta
ON public.player_monthly_stat_sources;

CREATE TRIGGER trg_record_raid_activity_delta
AFTER UPDATE OF raid_attacks ON public.player_monthly_stat_sources
FOR EACH ROW
WHEN (NEW.raid_attacks > OLD.raid_attacks AND NEW.source_key LIKE 'raid:%')
EXECUTE FUNCTION public.record_raid_activity_delta();

REVOKE ALL ON FUNCTION public.record_raid_activity_delta() FROM PUBLIC, anon, authenticated;