ALTER TABLE public.events ADD COLUMN IF NOT EXISTS sync_batch_id uuid;
CREATE OR REPLACE FUNCTION public.set_event_sync_batch_id()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE v_batch text;
BEGIN
  v_batch := nullif(current_setting('app.sync_batch_id', true), '');
  IF NEW.sync_batch_id IS NULL AND v_batch IS NOT NULL THEN NEW.sync_batch_id := v_batch::uuid; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS events_sync_batch_id_before_insert ON public.events;
CREATE TRIGGER events_sync_batch_id_before_insert BEFORE INSERT ON public.events
FOR EACH ROW EXECUTE FUNCTION public.set_event_sync_batch_id();

CREATE OR REPLACE FUNCTION public.sync_player_monthly_stat_sources(p_sources jsonb, p_sync_batch_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN PERFORM set_config('app.sync_batch_id', p_sync_batch_id::text, true); RETURN public.sync_player_monthly_stat_sources(p_sources); END; $$;
CREATE OR REPLACE FUNCTION public.record_clash_war_events(p_events jsonb, p_sync_batch_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN PERFORM set_config('app.sync_batch_id', p_sync_batch_id::text, true); RETURN public.record_clash_war_events(p_events); END; $$;
CREATE OR REPLACE FUNCTION public.record_clash_league_events(p_events jsonb, p_sync_batch_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN PERFORM set_config('app.sync_batch_id', p_sync_batch_id::text, true); RETURN public.record_clash_league_events(p_events); END; $$;
CREATE OR REPLACE FUNCTION public.sync_clash_donations(p_month_key text, p_snapshot jsonb, p_sync_batch_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN PERFORM set_config('app.sync_batch_id', p_sync_batch_id::text, true); RETURN public.sync_clash_donations(p_month_key, p_snapshot); END; $$;
CREATE OR REPLACE FUNCTION public.auto_sync_clash_games(p_month_key text, p_snapshot jsonb, p_sync_batch_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN PERFORM set_config('app.sync_batch_id', p_sync_batch_id::text, true); RETURN public.auto_sync_clash_games(p_month_key, p_snapshot); END; $$;
CREATE OR REPLACE FUNCTION public.apply_automatic_raid_points(p_awards jsonb, p_sync_batch_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN PERFORM set_config('app.sync_batch_id', p_sync_batch_id::text, true); RETURN public.apply_automatic_raid_points(p_awards); END; $$;
CREATE OR REPLACE FUNCTION public.sync_capital_gold_contribution(p_player_tag text, p_player text, p_total bigint, p_sync_batch_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN PERFORM set_config('app.sync_batch_id', p_sync_batch_id::text, true); RETURN public.sync_capital_gold_contribution(p_player_tag, p_player, p_total); END; $$;
