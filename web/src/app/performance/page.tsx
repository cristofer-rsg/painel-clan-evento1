import { getPerformanceData } from "@/lib/ghost-hunt/performance";
import PublicNavigation from "@/components/public-navigation";
import PerformanceFilters from "@/components/performance-filters";

export const dynamic = "force-dynamic";
type SearchValue = string | string[] | undefined;
type Props = { searchParams: Promise<{ month?: SearchValue; q?: SearchValue; order?: SearchValue; sortBy?: SearchValue; event?: SearchValue; situation?: SearchValue; troops?: SearchValue; coins?: SearchValue }> };
function firstParam(value: SearchValue): string { return Array.isArray(value) ? value[0] ?? "" : value ?? ""; }
function fmt(value: number) { return new Intl.NumberFormat("pt-BR").format(value); }
function inactiveStreakLabel(days: number) {
  if (days >= 30) {
    const months = Math.floor(days / 30);
    return `Há ${months} ${months === 1 ? "mês" : "meses"} sem atividades`;
  }
  if (days >= 7) {
    const weeks = Math.floor(days / 7);
    const hasExtraDays = days % 7 !== 0;
    return `Há ${hasExtraDays ? "mais de " : ""}${weeks} ${weeks === 1 ? "semana" : "semanas"} sem atividades`;
  }
  return `Há ${days} ${days === 1 ? "dia" : "dias"} sem atividades`;
}
const metrics = [
  { key: "wars", label: "Guerras", max: 200, unit: "Ataques", pointsKey: "warsPoints", percentKey: "warsPercent" },
  { key: "league", label: "Liga", max: 200, unit: "Ataques", pointsKey: "leaguePoints", percentKey: "leaguePercent" },
  { key: "raid", label: "Raide", max: 150, unit: "Ataques", pointsKey: "raidPoints", percentKey: "raidPercent" },
  { key: "donations", label: "Doações", max: 150, unit: "Tropas Doadas", pointsKey: "donationsPoints", percentKey: "donationsPercent" },
  { key: "games", label: "Jogos do Clã", max: 100, unit: "Pontos Obtidos", pointsKey: "gamesPoints", percentKey: "gamesPercent" },
  { key: "capital", label: "Capital", max: 200, unit: "Moedas Doadas", pointsKey: "capitalPoints", percentKey: "capitalPercent" },
] as const;

export default async function PerformancePage({ searchParams }: Props) {
  const params = await searchParams;
  const monthParam = firstParam(params.month);
  const queryParam = firstParam(params.q).trim().slice(0, 80);
  const eventParam = firstParam(params.event);
  const situationParam = firstParam(params.situation);
  const troopsParam = firstParam(params.troops);
  const coinsParam = firstParam(params.coins);
  const orderParam = firstParam(params.order);
  const sortByParam = firstParam(params.sortBy);
  const sortBy = ["percentage", "activities", "active-days", "inactive-days", "inactive-streak"].includes(sortByParam) ? sortByParam : "percentage";
  const data = await getPerformanceData(monthParam || undefined, true);
  const activeRows = data.rows.filter(row => row.active);
  const searchTerm = queryParam.toLocaleLowerCase("pt-BR");
  const sortOrder = orderParam === "asc" ? "asc" : "desc";
  const baseRankedRows = [...activeRows].sort((a, b) =>
    (sortOrder === "asc" ? a.totalPoints - b.totalPoints : b.totalPoints - a.totalPoints)
    || b.warsPoints - a.warsPoints
    || b.leaguePoints - a.leaguePoints
    || b.raidPoints - a.raidPoints
    || b.capitalPoints - a.capitalPoints
    || b.donationsPoints - a.donationsPoints
    || b.gamesPoints - a.gamesPoints
    || a.player.localeCompare(b.player, "pt-BR")
  );
  const eventCategoryActive = ["all", "war", "league", "raid"].includes(eventParam);
  const eventFilter = eventCategoryActive && eventParam !== "all" ? eventParam : "";
  const hasEventFilter = eventFilter !== "";
  const allowedSituations = eventFilter === "raid" ? ["all", "attacked", "no-attack"] : ["all", "attacked", "no-attack", "no-data"];
  const situationFilter = hasEventFilter && allowedSituations.includes(situationParam) ? situationParam : "";
  const troopsCategoryActive = !eventCategoryActive && ["all", "with", "without"].includes(troopsParam);
  const troopsFilter = troopsCategoryActive ? troopsParam : "all";
  const coinsCategoryActive = !eventCategoryActive && !troopsCategoryActive && ["all", "with", "without"].includes(coinsParam);
  const coinsFilter = coinsCategoryActive ? coinsParam : "all";
  const hasAppliedFilters = Boolean(queryParam || eventCategoryActive || situationFilter || troopsCategoryActive || coinsCategoryActive || orderParam === "asc" || (monthParam && monthParam !== data.months[0]));
  const showGeneralPerformance = !hasEventFilter && !troopsCategoryActive && !coinsCategoryActive;
  const rankedRows = (showGeneralPerformance && sortBy !== "percentage"
    ? [...baseRankedRows].sort((a, b) => {
        const aValue = sortBy === "activities" ? a.activities : sortBy === "active-days" ? a.activeDays : sortBy === "inactive-streak" ? a.inactiveStreakDays : a.inactiveDays;
        const bValue = sortBy === "activities" ? b.activities : sortBy === "active-days" ? b.activeDays : sortBy === "inactive-streak" ? b.inactiveStreakDays : b.inactiveDays;
        return (sortOrder === "asc" ? aValue - bValue : bValue - aValue) || b.totalPoints - a.totalPoints || a.player.localeCompare(b.player, "pt-BR");
      })
    : baseRankedRows
  ).map((row, index) => ({ ...row, position: index + 1 }));
  // Liga: a fonte registra apenas os membros relacionados à batalha; ausência significa não participação.
  // Raide: não há inscrição; ausência de ataque registrado equivale a zero ataques.
  const attackValue = (row: (typeof rankedRows)[number]) =>
    eventFilter === "league" ? row.lastLeagueAttacks : eventFilter === "raid" ? (row.lastRaidAttacks ?? 0) : row.lastWarAttacks;
  // Nos filtros de evento, prioriza a quantidade de ataques e mantém ausências de dados no fim.
  // Empates são ordenados pelo nome, sem alterar a classificação geral do ranking.
  const eventRows = hasEventFilter ? [...rankedRows].sort((a, b) => {
    const aAttacks = attackValue(a);
    const bAttacks = attackValue(b);
    if (aAttacks === null) return bAttacks === null ? a.player.localeCompare(b.player, "pt-BR") : 1;
    if (bAttacks === null) return -1;
    return (sortOrder === "asc" ? aAttacks - bAttacks : bAttacks - aAttacks)
      || a.player.localeCompare(b.player, "pt-BR");
  }) : rankedRows;
  // Em categorias de contribuição, ordenar pelo valor filtrado; empates preservam a classificação geral.
  const contributionRows = troopsCategoryActive && troopsFilter !== "without"
    ? [...eventRows].sort((a, b) =>
        (sortOrder === "asc" ? a.donations - b.donations : b.donations - a.donations)
        || a.position - b.position
      )
    : coinsCategoryActive && coinsFilter !== "without"
      ? [...eventRows].sort((a, b) =>
          (sortOrder === "asc" ? a.capital - b.capital : b.capital - a.capital)
          || a.position - b.position
        )
      : eventRows;
  const orderedRows = contributionRows.map((row, index) => ({ ...row, position: index + 1 }));
  const activityRows = hasEventFilter ? orderedRows.filter(row => {
    const attacks = attackValue(row);
    if (situationFilter === "attacked") return attacks !== null && attacks > 0;
    if (situationFilter === "no-attack") return attacks === 0;
    if (situationFilter === "no-data") return attacks === null;
    return true;
  }) : orderedRows;
  const eventCounts = {
    attacked: eventRows.filter(row => { const n = attackValue(row); return n !== null && n > 0; }).length,
    noAttack: eventRows.filter(row => attackValue(row) === 0).length,
    noData: eventRows.filter(row => attackValue(row) === null).length,
  };
  const visibleRows = activityRows.filter(row => {
    const matchesSearch = !searchTerm || row.player.toLocaleLowerCase("pt-BR").includes(searchTerm) || row.tag.toLocaleLowerCase("pt-BR").includes(searchTerm);
    const matchesTroops = troopsFilter === "all" || (troopsFilter === "with" ? row.donations > 0 : row.donations === 0);
    const matchesCoins = coinsFilter === "all" || (coinsFilter === "with" ? row.capital > 0 : row.capital === 0);
    return matchesSearch && matchesTroops && matchesCoins;
  });
  const totals = metrics.map(metric => ({
    ...metric,
    value: activeRows.reduce((sum, row) => sum + row[metric.key], 0),
  }));
  return <main className="admin-shell">
    <header className="admin-header"><a className="brand" href="/"><span className="brand-mark">GH</span><span className="brand-copy"><strong>GHOST <i>HUNT</i></strong><small>CLAN MANAGEMENT</small></span></a><a className="back-link" href="/">← Ranking</a></header>
    <PublicNavigation />
    <section className="admin-content performance-content">
      <span className="auth-kicker">CONSULTA PÚBLICA • INDICADORES DO CLÃ</span><h1>Desempenho <em>mensal</em></h1>
      <p>Consulte os indicadores de participação e o aproveitamento calculado pela mesma pontuação e pelos mesmos critérios de desempate do ranking. Jogadores inelegíveis também aparecem nesta avaliação.</p>
      <PerformanceFilters
        months={data.months}
        monthKey={data.monthKey}
        monthLabel={data.monthLabel}
        query={queryParam}
        event={eventCategoryActive ? eventParam : ""}
        situation={situationFilter}
        order={sortOrder}
        sortBy={sortBy}
        selectedTroops={troopsCategoryActive ? troopsFilter : ""}
        selectedCoins={coinsCategoryActive ? coinsFilter : ""}
      />
      {!data.connected && <div className="connection-alert"><b>Não foi possível carregar o desempenho.</b><span>Confira a conexão do servidor com o Supabase.</span>{data.error && <small>{data.error}</small>}</div>}
      <div className="performance-period">{data.monthLabel}</div>
      <div className="performance-section-heading"><h2>Desempenho do clã</h2><span>{activeRows.length} JOGADORES</span></div>
      {showGeneralPerformance && <div className="performance-totals">{totals.map(metric => <article key={metric.key}><small>{metric.label}</small><b>{fmt(metric.value)}</b><span>{metric.unit}</span></article>)}</div>}
      {hasEventFilter && <div className={`performance-activity-summary${eventFilter === "raid" ? " performance-activity-summary-raid" : ""}`} aria-label={`Resumo de ${eventFilter === "war" ? "última Guerra" : eventFilter === "league" ? "última batalha da Liga" : "última Raide"}`}>
        <article className="activity-summary-attacked"><small>Com ataques</small><b>{eventCounts.attacked}</b><span>Jogadores</span></article>
        <article className="activity-summary-no-attack"><small>Sem ataques</small><b>{eventCounts.noAttack}</b><span>Registro confirmado</span></article>
        {eventFilter !== "raid" && <article className="activity-summary-no-data"><small>Não Participou</small><b>{eventCounts.noData}</b><span>{eventFilter === "war" ? "Ficou fora da guerra" : "Ficou fora da Liga"}</span></article>}
      </div>}
      <div className="performance-list">
        <div className="performance-section-heading"><h2>Desempenho dos jogadores</h2><span>{visibleRows.length} JOGADORES</span></div>
        <p className="performance-result-count">{visibleRows.length} de {activityRows.length} jogador(es){hasEventFilter ? ` • ${eventFilter === "war" ? "Última Guerra" : eventFilter === "league" ? "Última batalha da Liga" : "Última Raide"}` : " • Classificação geral"}</p>
        {visibleRows.map(row => {
          // Na Raide não há inscrição: ausência de fonte individual significa zero ataques.
          const attacks = eventFilter === "league" ? row.lastLeagueAttacks : eventFilter === "raid" ? (row.lastRaidAttacks ?? 0) : row.lastWarAttacks;
          const resultBadges = [
            ...(hasEventFilter ? [{ label: attacks === null ? "Não Participou" : `${fmt(attacks)} ${attacks === 1 ? "ataque" : "ataques"}`, className: attacks === null ? "no-data" : attacks === 0 ? "no-attack" : "attacked" }] : []),
            ...(troopsCategoryActive ? [{ label: `${fmt(row.donations)} tropas`, className: row.donations > 0 ? "attacked" : "no-attack" }] : []),
            ...(coinsCategoryActive ? [{ label: `${fmt(row.capital)} moedas`, className: row.capital > 0 ? "attacked" : "no-attack" }] : []),
            ...(!hasEventFilter && troopsFilter === "all" && coinsFilter === "all" && (queryParam || orderParam === "asc") ? [{ label: `${fmt(row.index)}%`, className: "attacked" }] : []),
            ...(!hasEventFilter && troopsFilter === "all" && coinsFilter === "all" && !queryParam && orderParam !== "asc" && monthParam && monthParam !== data.months[0] ? [{ label: `${fmt(row.index)}%`, className: "attacked" }] : []),
          ];
          return <article className={showGeneralPerformance ? "performance-card" : "performance-card performance-card-event"} key={row.player}>
            <div className="performance-card-head">
              <b><span className="performance-position-badge">{row.position}</span><span className="performance-player-name">{row.player}</span>{row.role && <span className={`performance-leader-role ${row.role === "leader" || row.role === "coLeader" ? "role-leadership" : row.role === "elder" ? "role-elder" : "role-member"}`}>{row.role === "leader" ? "LÍDER" : row.role === "coLeader" ? "CO-LÍDER" : row.role === "elder" ? "ANCIÃO" : "MEMBRO"}</span>}</b>
              {!showGeneralPerformance
                ? <span className="performance-event-badges">{resultBadges.map((badge, index) => <span className={`performance-event-inline ${badge.className}`} key={`${badge.label}-${index}`}>{badge.label}</span>)}</span>
                : <strong>{fmt(row.index)}%</strong>}
            </div>
            {showGeneralPerformance && <>
              <div className="performance-progress" role="img" aria-label={`Desempenho geral: ${row.index}%`}><span style={{ width: `${Math.min(row.index, 100)}%` }} /></div>
              <div className="performance-activity-counters" aria-label="Resumo mensal de atividades">
                <article className="activity-counter-total"><span aria-hidden="true">⚡</span><b>{fmt(row.activities)}</b><small>Total de atividades no mês</small></article>
                <article className="activity-counter-active"><span aria-hidden="true">✓</span><b>{fmt(row.activeDays)}</b><small>Dias com atividades</small></article>
                <article className="activity-counter-inactive"><span aria-hidden="true">×</span><b>{fmt(row.inactiveDays)}</b><small>Dias sem atividades</small></article>
              </div>
              <small className={row.inactiveStreakDays > 0 ? "performance-status penalty" : "performance-status active"}>{inactiveStreakLabel(row.inactiveStreakDays)}</small>
              <div className="performance-player-stats">
                {metrics.map(metric => <div className="performance-player-stat-row" key={metric.key}>
                  <span className="performance-player-stat-label"><i aria-hidden="true">{metric.key === "wars" ? "⚔" : metric.key === "league" ? "🏆" : metric.key === "raid" ? "🛡" : metric.key === "donations" ? "👥" : metric.key === "games" ? "🎮" : "🏰"}</i>{metric.label}</span>
                  <strong className={`performance-player-stat-tile activity-highlight-${row.activityHighlights[metric.key]}`}><b>{fmt(row[metric.key])}</b><small>{metric.key === "wars" || metric.key === "league" || metric.key === "raid" ? "Ataques" : metric.key === "donations" ? "Tropas" : metric.key === "capital" ? "Moedas" : "Pontos"}</small></strong>
                </div>)}
              </div>
              <div className="performance-activity-legend" aria-label="Legenda das atividades do dia">
                <span className="legend-item-latest"><i className="legend-latest" /><strong>Verde:</strong> últimas atividades hoje.</span>
                <span className="legend-item-previous"><i className="legend-previous" /><strong>Amarelo:</strong> atividades anteriores hoje.</span>
                <span className="legend-item-none"><i className="legend-none" /><strong>Normal:</strong> sem atividade hoje.</span>
                <small>As cores reiniciam diariamente; os totais mensais são preservados.</small>
              </div>
              {row.starAttacks > 0 && <section className="performance-stars-compact" aria-label="Análise de estrelas">
                <div className="performance-stars-compact-head"><strong>⭐ Análise de Estrelas</strong><span>{fmt(row.starsTotal)} estrelas</span></div>
                <div className="performance-stars-compact-sources">
                  <span>⭐ <b>{fmt(row.warStars)}</b> Guerras</span>
                  <span>⭐ <b>{fmt(row.leagueStars)}</b> Liga</span>
                  <span>⚔️ <b>{fmt(row.starAttacks)}</b> Ataques</span>
                  <span><b>{(row.starsTotal / row.starAttacks).toFixed(2).replace(".", ",")}★</b> Média</span>
                </div>
                <div className="performance-stars-compact-distribution" aria-label="Ataques com estrelas registradas por quantidade de estrelas">
                  <span>1★: <b>{fmt(row.oneStarAttacks)}</b></span>
                  <span>2★: <b>{fmt(row.twoStarAttacks)}</b></span>
                  <span>3★: <b>{fmt(row.threeStarAttacks)}</b></span>
                </div>
              </section>}
              {row.warsPenalties > 0 && <small className="performance-status penalty">Penalidades — Guerras: −{fmt(row.warsPenalties)} pontos</small>}
              {row.leaguePenalties > 0 && <small className="performance-status penalty">Penalidades — Liga: −{fmt(row.leaguePenalties)} pontos</small>}
              {row.otherPenalties > 0 && <small className="performance-status penalty">Outras penalidades: −{fmt(row.otherPenalties)} pontos</small>}
              <small className="performance-status active">ATIVO</small>
            </>}
          </article>;
        })}
        {!visibleRows.length && data.connected && <p>Nenhum jogador corresponde aos filtros selecionados.</p>}
      </div>
      <a className="back-link" href="/">← Voltar ao ranking</a>
    </section>
  </main>;
}