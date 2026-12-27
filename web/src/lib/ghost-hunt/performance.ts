import "server-only";
import { createSupabaseAdmin } from "@/lib/supabase/admin";
import { calculatePlayerScore } from "@/lib/ghost-hunt/scoring";

type Player = { name: string; player_tag: string | null; active: boolean | null; role: "leader" | "coLeader" | "elder" | "member" | null };
type Stats = { month_key: string; player_tag: string | null; player: string | null; war_attacks: number | null; raid_attacks: number | null; donations: number | null; clan_games_points: number | null };
type ActivitySource = { source_key: string; player_tag: string | null; war_attacks: number | null; league_attacks: number | null; raid_attacks: number | null; updated_at: string | null };
type EventRow = { id: number; player: string | null; player_tag: string | null; category: string | null; activity: string | null; points: number | null; created_at: string | null; sync_batch_id: string | null };
type MembershipEntry = { player_tag: string | null; player_name: string | null; entered_at: string | null };
type FirstSeenEntry = { player_tag: string | null; player_name: string | null; first_seen_at: string | null };
export type PerformanceRow = {
  position: number; player: string; tag: string; role: "leader" | "coLeader" | "elder" | "member" | null;
  wars: number; league: number; raid: number; donations: number; games: number; capital: number;
  warsPoints: number; leaguePoints: number; raidPoints: number; donationsPoints: number; gamesPoints: number; capitalPoints: number;
  warsPercent: number; leaguePercent: number; raidPercent: number; donationsPercent: number; gamesPercent: number; capitalPercent: number;
  totalPoints: number; index: number; penalties: number; warsPenalties: number; leaguePenalties: number; otherPenalties: number; active: boolean;
  lastWarAttacks: number | null; lastLeagueAttacks: number | null; lastRaidAttacks: number | null;
  activities: number; activeDays: number; inactiveDays: number; inactiveStreakDays: number;
  starsTotal: number; warStars: number; leagueStars: number; starAttacks: number;
  oneStarAttacks: number; twoStarAttacks: number; threeStarAttacks: number;
  activityHighlights: Record<"wars" | "league" | "raid" | "donations" | "games" | "capital", "latest" | "previous" | "none">;
};
export type PerformanceData = {
  monthKey: string; monthLabel: string; months: string[]; rows: PerformanceRow[];
  totals: { wars: number; league: number; raid: number; donations: number; games: number; capital: number };
  connected: boolean; error?: string;
};
function currentMonth() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  return (parts.find(p => p.type === "year")?.value || "2026") + "-" + (parts.find(p => p.type === "month")?.value || "01");
}
type PaginatedQuery<T> = {
  range(from: number, to: number): PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
};
async function allRows<T>(query: PaginatedQuery<T>): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await query.range(offset, offset + 999);
    if (error) throw error;
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}
function label(key: string) {
  const value = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "America/Sao_Paulo" })
    .format(new Date(key + "-15T12:00:00-03:00"));
  return value.charAt(0).toUpperCase() + value.slice(1);
}
export async function getPerformanceData(requestedMonth?: string, useManualDonationFallback = false): Promise<PerformanceData> {
  const fallbackMonth = currentMonth();
  try {
    const db = createSupabaseAdmin();
    const [playersResult, allStats, activitySources, membershipHistory, firstSeenEntries] = await Promise.all([
      db.from("players").select("name,player_tag,active,role").order("name", { ascending: true }),
      allRows<{ month_key: string }>(db.from("player_monthly_stats").select("month_key").order("month_key", { ascending: false })),
      allRows<ActivitySource>(db.from("player_monthly_stat_sources").select("source_key,player_tag,war_attacks,league_attacks,raid_attacks,updated_at").order("updated_at", { ascending: false })),
      allRows<MembershipEntry>(db.from("clan_member_entry_history").select("player_tag,player_name,entered_at").order("entered_at", { ascending: false })),
      allRows<FirstSeenEntry>(db.from("clan_member_entries").select("player_tag,player_name,first_seen_at")),
    ]);
    if (playersResult.error) throw playersResult.error;
    const months = Array.from(new Set([fallbackMonth, ...allStats.map(row => row.month_key).filter(Boolean)])).sort().reverse();
    const monthKey = requestedMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth) && months.includes(requestedMonth)
      ? requestedMonth : fallbackMonth;
    const { data: statsData, error: statsError } = await db.from("player_monthly_stats")
      .select("month_key,player_tag,player,war_attacks,raid_attacks,donations,clan_games_points")
      .eq("month_key", monthKey);
    if (statsError) throw statsError;
    const stats = (statsData ?? []) as Stats[];
    // Fontes individuais mais recentes; bônus mensal da Liga não é batalha.
    const { data: completedWars, error: completedWarsError } = await db
      .from("clan_war_completions")
      .select("war_key, ended_at")
      .order("ended_at", { ascending: false })
      .limit(1);
    if (completedWarsError) throw completedWarsError;
    const latestWarKey = completedWars?.[0]?.war_key || "";
    const latestLeagueDay = activitySources.map(row => row.source_key.match(/^league:(\d{8})T\d{6}\.\d+Z:/)?.[1] || "").sort().at(-1) || "";
    const latestLeagueStartDay = latestLeagueDay
      ? new Date(Date.UTC(Number(latestLeagueDay.slice(0, 4)), Number(latestLeagueDay.slice(4, 6)) - 1, Number(latestLeagueDay.slice(6, 8)) - 6)).toISOString().slice(0, 10).replace(/-/g, "")
      : "";
    const raidRows = activitySources.filter(row => /^raid:\d{4}-\d{2}-\d{2}:/.test(row.source_key));
    const latestRaidSync = raidRows.reduce((latest, row) => row.updated_at && row.updated_at > latest ? row.updated_at : latest, "");
    const latestRaidAnchor = raidRows.find(row => row.updated_at === latestRaidSync)?.source_key.match(/^raid:(\d{4}-\d{2}-\d{2}):/)?.[1] || "";
    const lastActivityByTag = new Map<string, { war: number | null; league: number | null; raid: number | null }>();
    for (const source of activitySources) {
      const tag = (source.player_tag || "").trim().toUpperCase();
      if (!tag) continue;
      const current = lastActivityByTag.get(tag) || { war: null, league: null, raid: null };
      if (latestWarKey && source.source_key.startsWith("war:" + latestWarKey + ":")) current.war = source.war_attacks == null ? null : Number(source.war_attacks);
      const leagueDay = source.source_key.match(/^league:(\d{8})T\d{6}\.\d+Z:/)?.[1] || "";
      if (latestLeagueDay && leagueDay >= latestLeagueStartDay && leagueDay <= latestLeagueDay) {
        current.league = (current.league ?? 0) + Number(source.league_attacks || 0);
      }
      if (latestRaidAnchor && source.source_key.startsWith("raid:" + latestRaidAnchor + ":")) current.raid = source.raid_attacks == null ? null : Number(source.raid_attacks);
      lastActivityByTag.set(tag, current);
    }
    const start = new Date(monthKey + "-01T00:00:00-03:00");
    const [year, month] = monthKey.split("-").map(Number);
    const end = new Date((month === 12 ? year + 1 : year) + "-" + String(month === 12 ? 1 : month + 1).padStart(2, "0") + "-01T00:00:00-03:00");
    const events = await allRows<EventRow>(db.from("events").select("id,player,player_tag,category,activity,points,created_at,sync_batch_id")
      .or("category.is.null,category.neq.Multiplayer")
      .gte("created_at", start.toISOString()).lt("created_at", end.toISOString()));
    // A sincronização pode gravar o mesmo evento mais de uma vez. Remove apenas
    // cópias com todos os campos de identidade iguais, preservando eventos distintos.
    const seenEventSignatures = new Set<string>();
    const uniqueEvents = events.filter(event => {
      const signature = JSON.stringify([
        (event.player_tag || "").trim().toUpperCase(),
        (event.player || "").trim().toLocaleLowerCase("pt-BR"),
        (event.category || "").trim().toLocaleLowerCase("pt-BR"),
        (event.activity || "").trim(),
        Number(event.points || 0),
        event.created_at || "",
      ]);
      if (seenEventSignatures.has(signature)) return false;
      seenEventSignatures.add(signature);
      return true;
    });
    const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const monthEndDay = new Date(end.getTime() - 1);
    const monthEndKey = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(monthEndDay);
    const membershipStartByTag = new Map<string, string>();
    const membershipStartByName = new Map<string, string>();
    for (const entry of membershipHistory) {
      const tag = (entry.player_tag || "").trim().toUpperCase();
      const name = (entry.player_name || "").trim().toLocaleLowerCase("pt-BR");
      if ((!tag || membershipStartByTag.has(tag)) && (!name || membershipStartByName.has(name))) continue;
      if (!entry.entered_at) continue;
      const entryDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(entry.entered_at));
      if (entryDay > monthEndKey) continue;
      if (tag && !membershipStartByTag.has(tag)) membershipStartByTag.set(tag, entryDay);
      if (name && !membershipStartByName.has(name)) membershipStartByName.set(name, entryDay);
    }
    for (const entry of firstSeenEntries) {
      const tag = (entry.player_tag || "").trim().toUpperCase();
      const name = (entry.player_name || "").trim().toLocaleLowerCase("pt-BR");
      if ((!tag || membershipStartByTag.has(tag)) && (!name || membershipStartByName.has(name))) continue;
      if (!entry.first_seen_at) continue;
      const entryDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(entry.first_seen_at));
      if (entryDay > monthEndKey) continue;
      if (tag && !membershipStartByTag.has(tag)) membershipStartByTag.set(tag, entryDay);
      if (name && !membershipStartByName.has(name)) membershipStartByName.set(name, entryDay);
    }
    const byTag = new Map(stats.filter(row => row.player_tag).map(row => [String(row.player_tag).trim().toUpperCase(), row]));
    const byName = new Map(stats.filter(row => row.player).map(row => [String(row.player).trim().toLocaleLowerCase("pt-BR"), row]));
    const players = playersResult.data || [];
    const tagsByName = new Map<string, string>();
    const ambiguousNames = new Set<string>();
    for (const player of players as Player[]) {
      const nameKey = player.name.trim().toLocaleLowerCase("pt-BR");
      const tag = (player.player_tag || "").trim().toUpperCase();
      if (!nameKey || !tag) continue;
      if (tagsByName.has(nameKey)) ambiguousNames.add(nameKey);
      else tagsByName.set(nameKey, tag);
    }
    for (const nameKey of ambiguousNames) tagsByName.delete(nameKey);
    const rawByPlayer = new Map<string, { wars: number; warAttacks: number; league: number; leagueAttacks: number; raid: number; raidAttacks: number; donationsEvents: number; gamesEvents: number; capital: number; penalties: number; warsPenalties: number; leaguePenalties: number; otherPenalties: number; activityKeys: Set<string>; todayActivityAt: Map<string, { batchKey: string; batchAt: string }>; warActivityByDay: Map<string, { stars: number; detected: number; bothAttacks: boolean }>; activeDays: Set<string>; starsTotal: number; warStars: number; leagueStars: number; starAttacks: number; oneStarAttacks: number; twoStarAttacks: number; threeStarAttacks: number }>();
    for (const event of uniqueEvents) {
      const eventTag = (event.player_tag || "").trim().toUpperCase();
      const eventNameKey = (event.player || "").trim().toLocaleLowerCase("pt-BR");
      const resolvedTag = eventTag || tagsByName.get(eventNameKey) || "";
      const key = resolvedTag ? `tag:${resolvedTag}` : eventNameKey ? `name:${eventNameKey}` : "";
      if (!key) continue;
      const bucket = rawByPlayer.get(key) ?? { wars: 0, warAttacks: 0, league: 0, leagueAttacks: 0, raid: 0, raidAttacks: 0, donationsEvents: 0, gamesEvents: 0, capital: 0, penalties: 0, warsPenalties: 0, leaguePenalties: 0, otherPenalties: 0, activityKeys: new Set<string>(), todayActivityAt: new Map<string, { batchKey: string; batchAt: string }>(), warActivityByDay: new Map(), activeDays: new Set<string>(), starsTotal: 0, warStars: 0, leagueStars: 0, starAttacks: 0, oneStarAttacks: 0, twoStarAttacks: 0, threeStarAttacks: 0 };
      const points = Number(event.points || 0);
      const category = (event.category || "").trim().toLocaleLowerCase("pt-BR");
      const activity = (event.activity || "").trim();
      const warStarMatch = category === "guerras" ? activity.match(/^Fez ([1-3]) estrela/i) : null;
      const leagueStarMatch = category === "liga dos clãs" ? activity.match(/^Conquistou ([1-3]) estrela\(s\) no ataque/i) : null;
      const recordedStars = Number(warStarMatch?.[1] || leagueStarMatch?.[1] || 0);
      if (recordedStars > 0) {
        bucket.starsTotal += recordedStars;
        bucket.starAttacks += 1;
        if (warStarMatch) bucket.warStars += recordedStars;
        if (leagueStarMatch) bucket.leagueStars += recordedStars;
        if (recordedStars === 1) bucket.oneStarAttacks += 1;
        else if (recordedStars === 2) bucket.twoStarAttacks += 1;
        else bucket.threeStarAttacks += 1;
      }
      const isAutomaticSnapshot =
        (category === "doações" && activity.startsWith("TROPAS_DOADAS:"));
      const isWarEnrollmentOnly = category === "guerras" && activity === "Participou da guerra (+5)";
      if (!isWarEnrollmentOnly && points >= 0 && (category || activity) && event.created_at) {
        const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(event.created_at));
        const day = [parts.find(part => part.type === "year")?.value, parts.find(part => part.type === "month")?.value, parts.find(part => part.type === "day")?.value].join("-");
        if (day === todayKey) {
          const highlightCategory = category === "guerras" && (/^Fez [1-3] estrela/i.test(activity) || activity.startsWith("Ataque detectado pela sincronização") || activity.startsWith("Ataque realizado — horário oficial:") || activity === "Fez os dois ataques (+10)") ? "wars"
            : category === "liga dos clãs" && activity.startsWith("Realizou ataque ") ? "league"
            : category === "raide de fim de semana" && activity === "Ataque no Raide detectado pela API" ? "raid"
            : category === "doações" && (activity === "Doação de tropas (alteração detectada pela API)" || activity === "Doação de tropas (atividade diária)" || activity.startsWith("TROPAS_DOADAS:")) ? "donations"
            : category === "jogos do clã" && activity === "Atividade detectada pela API" ? "games"
            : category === "capital do clã" && activity === "Doação automática de Ouro da Capital" ? "capital"
            : null;
          if (highlightCategory) {
            const batchKey = event.sync_batch_id || `legacy:${event.created_at}`;
            const previous = bucket.todayActivityAt.get(highlightCategory);
            if (!previous || event.created_at > previous.batchAt) bucket.todayActivityAt.set(highlightCategory, { batchKey, batchAt: event.created_at });
          }
        }
        const tag = (event.player_tag || "").trim().toUpperCase();
        const name = (event.player || "").trim().toLocaleLowerCase("pt-BR");
        const membershipStartDay = (tag ? membershipStartByTag.get(tag) : undefined) || membershipStartByName.get(name);
        if (/^\d{4}-\d{2}-\d{2}$/.test(day) && (!membershipStartDay || day >= membershipStartDay)) {
          if (category === "guerras") {
            const warDay = bucket.warActivityByDay.get(day) ?? { stars: 0, detected: 0, bothAttacks: false };
            if (/^Fez [1-3] estrela/i.test(activity)) warDay.stars += 1;
            else if (activity.startsWith("Ataque detectado pela sincronização") || activity.startsWith("Ataque realizado — horário oficial:")) warDay.detected += 1;
            else if (activity === "Fez os dois ataques (+10)") warDay.bothAttacks = true;
            bucket.warActivityByDay.set(day, warDay);
          } else if (category === "liga dos clãs" && activity.startsWith("Realizou ataque ")) {
            bucket.activityKeys.add("league:" + day + ":" + activity);
            bucket.activeDays.add(day);
          } else if (category === "raide de fim de semana" && activity === "Ataque no Raide detectado pela API") {
            bucket.activityKeys.add("raid:" + event.id);
            bucket.activeDays.add(day);
          } else if (category === "capital do clã" && activity === "Doação automática de Ouro da Capital") {
            bucket.activityKeys.add("capital:" + event.id);
            bucket.activeDays.add(day);
          } else if (category === "doações" && activity === "Doação de tropas (alteração detectada pela API)") {
            bucket.activityKeys.add("donations:" + event.id);
            bucket.activeDays.add(day);
          } else if (category === "jogos do clã" && activity === "Atividade detectada pela API") {
            bucket.activityKeys.add("games:" + event.id);
            bucket.activeDays.add(day);
          } else if (!isAutomaticSnapshot && category !== "doações" && category !== "jogos do clã") {
            bucket.activityKeys.add(category + ":" + day + ":" + activity);
            bucket.activeDays.add(day);
          }
        }
      }
      if (points < 0) {
        const penalty = Math.abs(points);
        bucket.penalties += penalty;
        if (category === "guerras") bucket.warsPenalties += penalty;
        else if (category === "liga dos clãs") bucket.leaguePenalties += penalty;
        else bucket.otherPenalties += penalty;
      } else if (category === "guerras") {
        bucket.wars += points;
        if (/^Fez [1-3] estrela/i.test(activity)) bucket.warAttacks += 1;
        else if (activity === "Fez os dois ataques (+10)") bucket.warAttacks = Math.max(bucket.warAttacks, 2);
      }
      else if (category === "liga dos clãs") {
        bucket.league += points;
        if (activity.startsWith("Realizou ataque ")) bucket.leagueAttacks += 1;
      }
      else if (category === "raide de fim de semana") {
        bucket.raid += points;
        const attackMatch = activity.match(/\((\d+)\s+ataques?\)/i) || activity.match(/(\d+)\s+ataques?/i);
        if (attackMatch) bucket.raidAttacks += Number(attackMatch[1]);
      }
      else if (category === "doações" && activity.startsWith("TROPAS_DOADAS:")) bucket.donationsEvents += Math.max(0, points);
      else if (category === "jogos do clã") bucket.gamesEvents = Math.max(bucket.gamesEvents, points);
      else if (category === "capital do clã" && activity === "Doação automática de Ouro da Capital") bucket.capital += Math.max(0, points);
      for (const [warDay, warActivity] of bucket.warActivityByDay) {
        const attacks = Math.min(2, Math.max(warActivity.stars, warActivity.detected, warActivity.bothAttacks ? 2 : 0));
        for (let attack = 0; attack < attacks; attack += 1) bucket.activityKeys.add("war:" + warDay + ":" + attack);
        if (attacks > 0) bucket.activeDays.add(warDay);
      }
      rawByPlayer.set(key, bucket);
    }
    const rows = players.map((player: Player) => {
      const key = player.player_tag?.trim() ? `tag:${player.player_tag.trim().toUpperCase()}` : `name:${player.name.trim().toLocaleLowerCase("pt-BR")}`;
      const statByTag = player.player_tag ? byTag.get(player.player_tag.trim().toUpperCase()) : undefined;
      const statByName = byName.get(player.name.trim().toLocaleLowerCase("pt-BR"));
      const stat = statByTag || statByName;
      const raw = rawByPlayer.get(key) ?? { wars: 0, warAttacks: 0, league: 0, leagueAttacks: 0, raid: 0, raidAttacks: 0, donationsEvents: 0, gamesEvents: 0, capital: 0, penalties: 0, warsPenalties: 0, leaguePenalties: 0, otherPenalties: 0, activityKeys: new Set<string>(), todayActivityAt: new Map<string, { batchKey: string; batchAt: string }>(), warActivityByDay: new Map(), activeDays: new Set<string>(), starsTotal: 0, warStars: 0, leagueStars: 0, starAttacks: 0, oneStarAttacks: 0, twoStarAttacks: 0, threeStarAttacks: 0 };
      const recordedDonations = Number(stat?.donations || 0);
      const donations = useManualDonationFallback && recordedDonations <= 0 ? raw.donationsEvents : recordedDonations;
      const games = Math.max(Number(statByTag?.clan_games_points || 0), Number(statByName?.clan_games_points || 0), raw.gamesEvents);
      const scoring = calculatePlayerScore({
        playerName: player.name,
        playerTag: player.player_tag,
        events: uniqueEvents,
        clanGamesPoints: games,
      });
      const warsPoints = scoring.wars;
      const leaguePoints = scoring.league;
      const raidPoints = scoring.raid;
      const donationsPoints = scoring.donations;
      const gamesPoints = scoring.games;
      const capitalPoints = scoring.capitalPoints;
      const totalPoints = scoring.total;
      const index = Math.round(totalPoints / 10);
      const latestActivity = player.player_tag ? lastActivityByTag.get(player.player_tag.trim().toUpperCase()) : undefined;
      // As automações do mesmo ciclo podem terminar com alguns segundos de diferença.
      // Considera verde toda atividade ainda dentro da janela da próxima execução
      // automática de sua categoria; sem nova detecção, ela passa a amarelo.
      // O destaque não expira pelo relógio. A última categoria com mudança
      // real permanece verde até outra categoria registrar uma nova mudança.
      const latestActivityHighlight = Array.from(raw.todayActivityAt.entries()).reduce<
        { category: keyof PerformanceRow["activityHighlights"]; batchAt: string } | null
      >((latest, [category, value]) => {
        const typedCategory = category as keyof PerformanceRow["activityHighlights"];
        if (!latest || value.batchAt > latest.batchAt) {
          return { category: typedCategory, batchAt: value.batchAt };
        }
        return latest;
      }, null);
      const activityHighlights = Object.fromEntries((["wars", "league", "raid", "donations", "games", "capital"] as const).map(category => {
        const value = raw.todayActivityAt.get(category);
        return [category, !value ? "none" : latestActivityHighlight?.category === category ? "latest" : "previous"];
      })) as PerformanceRow["activityHighlights"];
      const [monthYear, monthNumber] = monthKey.split("-").map(Number);
      const daysInMonth = new Date(Date.UTC(monthYear, monthNumber, 0)).getUTCDate();
      const periodEndKey = monthKey === fallbackMonth ? todayKey : monthKey + "-" + String(daysInMonth).padStart(2, "0");
      const playerTag = (player.player_tag || "").trim().toUpperCase();
      const membershipStartDay = playerTag ? membershipStartByTag.get(playerTag) : undefined;
      const monthStartDay = monthKey + "-01";
      const effectiveStartDay = membershipStartDay && membershipStartDay > monthStartDay ? membershipStartDay : monthStartDay;
      const elapsedDays = periodEndKey < effectiveStartDay ? 0 : Math.floor((Date.parse(`${periodEndKey}T00:00:00Z`) - Date.parse(`${effectiveStartDay}T00:00:00Z`)) / 86400000) + 1;
      const activeDays = raw.activeDays.size;
      let inactiveStreakDays = 0;
      for (let dayOffset = 0; dayOffset < elapsedDays; dayOffset += 1) {
        const cursor = new Date(Date.parse(`${periodEndKey}T00:00:00Z`) - dayOffset * 86400000).toISOString().slice(0, 10);
        if (raw.activeDays.has(cursor)) break;
        inactiveStreakDays += 1;
      }
      return {
        player: player.name, tag: player.player_tag || "", role: player.role ?? null, lastWarAttacks: latestActivity?.war ?? null, lastLeagueAttacks: latestActivity?.league ?? null, lastRaidAttacks: latestActivity?.raid ?? null, activities: raw.activityKeys.size - Array.from(raw.activityKeys).filter(activityKey => activityKey.startsWith("raid:")).length + Math.max(Array.from(raw.activityKeys).filter(activityKey => activityKey.startsWith("raid:")).length, stat?.raid_attacks == null ? raw.raidAttacks : Number(stat.raid_attacks)), activeDays, inactiveDays: Math.max(0, elapsedDays - activeDays), inactiveStreakDays,
        activityHighlights, starsTotal: raw.starsTotal, warStars: raw.warStars, leagueStars: raw.leagueStars, starAttacks: raw.starAttacks,
        oneStarAttacks: raw.oneStarAttacks, twoStarAttacks: raw.twoStarAttacks, threeStarAttacks: raw.threeStarAttacks, wars: stat?.war_attacks == null ? raw.warAttacks : Number(stat.war_attacks), league: raw.leagueAttacks, raid: stat?.raid_attacks == null ? raw.raidAttacks : Number(stat.raid_attacks),
        donations, games, capital: raw.capital,
        warsPoints, leaguePoints, raidPoints, donationsPoints, gamesPoints, capitalPoints,
        warsPercent: Math.round(warsPoints / 200 * 100), leaguePercent: Math.round(leaguePoints / 200 * 100),
        raidPercent: Math.round(raidPoints / 150 * 100), donationsPercent: Math.round(donationsPoints / 150 * 100),
        gamesPercent: Math.round(gamesPoints / 100 * 100), capitalPercent: Math.round(capitalPoints / 200 * 100),
        totalPoints, index, penalties: scoring.penalties, warsPenalties: raw.warsPenalties, leaguePenalties: raw.leaguePenalties, otherPenalties: raw.otherPenalties, active: player.active !== false, position: 0,
      };
    });
    const totals = {
      wars: rows.reduce((sum, row) => sum + row.wars, 0),
      league: rows.reduce((sum, row) => sum + row.league, 0),
      raid: rows.reduce((sum, row) => sum + row.raid, 0),
      donations: rows.reduce((sum, row) => sum + row.donations, 0),
      games: rows.reduce((sum, row) => sum + row.games, 0),
      capital: rows.reduce((sum, row) => sum + row.capital, 0),
    };
    return { monthKey, monthLabel: label(monthKey), months, rows, totals, connected: true };
  } catch (error) {
    return {
      monthKey: fallbackMonth, monthLabel: label(fallbackMonth), months: [fallbackMonth], rows: [],
      totals: { wars: 0, league: 0, raid: 0, donations: 0, games: 0, capital: 0 },
      connected: false, error: error instanceof Error ? error.message : "Falha ao carregar desempenho.",
    };
  }
}
