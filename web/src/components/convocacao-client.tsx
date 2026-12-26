"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import Link from "next/link";

type Player = { name: string; player_tag: string };
type ResponseType = "yes" | "no" | "reserve";
type ResponseEntry = { player_name: string; player_tag: string | null; response: ResponseType; updated_at: string };
type Callup = {
  id: string;
  title: string;
  status: "open" | "closed";
  deadline_at: string;
  created_at: string;
  closed_at: string | null;
  counts: { yes: number; no: number; reserve: number; total: number; notResponded: number | null };
  myResponse: ResponseType | null;
  responses?: ResponseEntry[];
};
type Suspension = { player_tag: string; suspended_until: string };
type ApiData = { isAdmin: boolean; authenticatedPlayerTag: string | null; players: Player[]; managedPlayers: Player[]; blockedPlayerTags: string[]; suspensions: Suspension[]; callups: Callup[] };

const responseLabels: Record<ResponseType, string> = {
  yes: "Sim, quero participar",
  no: "Não vou participar",
  reserve: "Talvez / Reserva",
};

function localDateTime(value: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

export default function ConvocacaoClient() {
  const [data, setData] = useState<ApiData>({ isAdmin: false, authenticatedPlayerTag: null, players: [], managedPlayers: [], blockedPlayerTags: [], suspensions: [], callups: [] });
  const [selectedTag, setSelectedTag] = useState("");
  const [playerPin, setPlayerPin] = useState("");
  const [rememberDevice, setRememberDevice] = useState(false);
  const [pinAuthenticated, setPinAuthenticated] = useState(false);
  const [playerPins, setPlayerPins] = useState<Record<string, string>>({});
  const [title, setTitle] = useState("Próxima guerra");
  const [deadline, setDeadline] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [punishmentDays, setPunishmentDays] = useState<Record<string, string>>({});

  const refresh = useCallback(async (tag = selectedTag) => {
    const query = tag ? `?tag=${encodeURIComponent(tag)}` : "";
    const response = await fetch(`/api/war-callups${query}`, { cache: "no-store" });
    if (!response.ok) throw new Error("Não foi possível atualizar as convocações.");
    const result = await response.json() as ApiData;
    setData(result);
    if (!tag && result.authenticatedPlayerTag) setSelectedTag(result.authenticatedPlayerTag);
    if (result.isAdmin) {
      const pinResponse = await fetch("/api/admin/war-callup-pins", { cache: "no-store" });
      if (!pinResponse.ok) throw new Error("Não foi possível carregar os PINs dos jogadores.");
      const pinResult = await pinResponse.json() as { pins: { player_tag: string; pin: string }[] };
      setPlayerPins(Object.fromEntries(pinResult.pins.map((item) => [item.player_tag, item.pin])));
    }
    const authenticatedTag = result.authenticatedPlayerTag?.trim().toUpperCase();
    const requestedTag = tag?.trim().toUpperCase();
    setPinAuthenticated(Boolean(authenticatedTag && (!requestedTag || authenticatedTag === requestedTag)));
  }, [selectedTag]);

  useEffect(() => {
    refresh().catch(() => setMessage("Não foi possível carregar os dados. Tente novamente."))
      .finally(() => setLoading(false));
  }, [refresh]);

  const selectedPlayer = useMemo(
    () => data.players.find((player) => player.player_tag === selectedTag),
    [data.players, selectedTag],
  );
  const selectedPlayerBlocked = data.blockedPlayerTags.includes(selectedTag.trim().toUpperCase());

  async function createCallup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("create");
    setMessage("");
    try {
      const response = await fetch("/api/war-callups", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, deadline_at: new Date(deadline).toISOString() }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Não foi possível abrir a convocação.");
      setMessage("Convocação aberta.");
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Erro ao abrir convocação.");
    } finally {
      setBusy("");
    }
  }

  async function updatePlayerAccess(player: Player, allowed: boolean) {
    setBusy(`access:${player.player_tag}`);
    setMessage("");
    try {
      const response = await fetch("/api/war-callup-access", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ player_tag: player.player_tag, allowed }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Não foi possível atualizar a permissão.");
      setMessage(allowed
        ? `Inscrição liberada para ${player.name}.`
        : `Inscrição bloqueada para ${player.name}.`);
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Erro ao atualizar a permissão.");
    } finally {
      setBusy("");
    }
  }

  async function updatePlayerPunishment(player: Player, days: number | null) {
    const busyKey = `punishment:${player.player_tag}`;
    setBusy(busyKey);
    setMessage("");
    try {
      const response = await fetch("/api/war-callup-access", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ player_tag: player.player_tag, punishment_days: days }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Não foi possível atualizar a punição.");
      setMessage(days === null
        ? `Punição removida de ${player.name}.`
        : `${player.name} ficará fora das inscrições por ${days} dia(s).`);
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Erro ao atualizar a punição.");
    } finally {
      setBusy("");
    }
  }

  async function respond(callupId: string, responseValue: ResponseType) {
    if (!selectedTag) {
      setMessage("Selecione seu jogador antes de responder.");
      return;
    }
    setBusy(callupId);
    setMessage("");
    try {
      const response = await fetch(`/api/war-callups/${callupId}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "respond", player_tag: selectedTag, response: responseValue }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Não foi possível registrar a resposta.");
      setMessage("Resposta registrada. Você pode alterá-la enquanto a convocação estiver aberta.");
      await refresh(selectedTag);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Erro ao registrar resposta.");
    } finally {
      setBusy("");
    }
  }

  async function authenticatePlayer() {
    if (!selectedTag || !/^\d{6}$/.test(playerPin)) {
      setMessage("Selecione seu jogador e informe o PIN de 6 dígitos.");
      return;
    }
    setBusy("pin-login");
    setMessage("");
    try {
      const response = await fetch("/api/war-callup-auth", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ player_tag: selectedTag, pin: playerPin, remember_device: rememberDevice }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Não foi possível validar o PIN.");
      setPinAuthenticated(true);
      setPlayerPin("");
      setMessage(rememberDevice
        ? "Identidade confirmada e lembrada neste dispositivo."
        : "Identidade confirmada nesta sessão do navegador.");
      await refresh(selectedTag);
    } catch (error) {
      setPinAuthenticated(false);
      setMessage(error instanceof Error ? error.message : "Erro ao validar PIN.");
    } finally {
      setBusy("");
    }
  }

  async function forgetPlayerDevice() {
    setBusy("forget-player");
    setMessage("");
    try {
      const response = await fetch("/api/war-callup-auth", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ player_tag: selectedTag }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Não foi possível remover o jogador lembrado.");
      setSelectedTag("");
      setPinAuthenticated(false);
      setPlayerPin("");
      setRememberDevice(false);
      setMessage("Este jogador foi removido dos jogadores lembrados neste dispositivo.");
      await refresh("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Erro ao remover o jogador deste dispositivo.");
    } finally {
      setBusy("");
    }
  }

  async function generatePlayerPin(player: Player) {
    setBusy(`pin:${player.player_tag}`);
    setMessage("");
    try {
      const response = await fetch("/api/admin/war-callup-pins", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ player_tag: player.player_tag }),
      });
      const result = await response.json() as { error?: string; pin?: string };
      if (!response.ok || !result.pin) throw new Error(result.error || "Não foi possível gerar o PIN.");
      setPlayerPins((current) => ({ ...current, [player.player_tag]: result.pin as string }));
      setMessage(`PIN consultado para ${player.name}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Erro ao gerar PIN.");
    } finally {
      setBusy("");
    }
  }

  async function closeCallup(callupId: string) {
    setBusy(callupId);
    setMessage("");
    try {
      const response = await fetch(`/api/war-callups/${callupId}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "close" }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Não foi possível encerrar a convocação.");
      setMessage("Convocação encerrada.");
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Erro ao encerrar convocação.");
    } finally {
      setBusy("");
    }
  }

  return (
    <main className="callup-shell">
      <header className="callup-header">
        <Link href="/ghosthunt" className="callup-brand"><span>GH</span><b>GHOST HUNT</b></Link>
        <Link href="/ghosthunt" className="callup-back">Voltar ao clã</Link>
      </header>
      <section className="callup-content">
        <div className="callup-heading"><span>ORGANIZAÇÃO DO CLÃ</span><h1>Convocação para <em>guerra</em></h1><p>Informe sua disponibilidade para a próxima guerra do clã.</p></div>

        {data.isAdmin && <section className="callup-admin-panel">
          <div><span className="callup-kicker">LIDERANÇA</span><h2>Abrir convocação</h2></div>
          <form onSubmit={createCallup}>
            <label>Título<input value={title} onChange={(event) => setTitle(event.target.value)} minLength={3} maxLength={100} required /></label>
            <label>Prazo para responder<input type="datetime-local" value={deadline} onChange={(event) => setDeadline(event.target.value)} required /></label>
            <button type="submit" disabled={busy === "create" || !deadline}>{busy === "create" ? "Abrindo..." : "Abrir convocação"}</button>
          </form>
          <div className="callup-access-panel">
            <div className="callup-access-heading">
              <h3>Permissão para inscrição</h3>
              <p>Escolha quem pode responder às convocações de guerra. Todos começam liberados.</p>
            </div>
            <details className="callup-access-details">
              <summary>Mostrar jogadores ({data.managedPlayers.length})</summary>
              <div className="callup-access-list">
              {data.managedPlayers.map((player, index) => {
                const blocked = data.blockedPlayerTags.includes(player.player_tag.trim().toUpperCase());
                const accessKey = `access:${player.player_tag}`;
                const suspension = data.suspensions.find((item) => item.player_tag === player.player_tag.trim().toUpperCase());
                const isSuspended = suspension && new Date(suspension.suspended_until).getTime() > Date.now();
                const punishmentKey = `punishment:${player.player_tag}`;
                return (
                  <div className="callup-access-row" key={player.player_tag}>
                    <span className="callup-access-player-name"><b>{index + 1}.</b> {player.name}</span>
                    <small className="callup-pin-value">PIN: <b>{playerPins[player.player_tag] ?? "Preparando..."}</b></small>
                    <div className="callup-access-actions">
                      <button type="button" className="callup-punishment-clear" disabled={busy === `pin:${player.player_tag}`} onClick={() => generatePlayerPin(player)}>
                        {busy === `pin:${player.player_tag}` ? "Consultando..." : "Consultar PIN"}
                      </button>
                      <button
                        type="button"
                        className={blocked ? "blocked" : "allowed"}
                        aria-pressed={!blocked}
                        disabled={busy === accessKey}
                        onClick={() => updatePlayerAccess(player, blocked)}
                      >
                        {busy === accessKey ? "Salvando..." : blocked ? "Bloqueado" : "Permitido"}
                      </button>
                      {isSuspended ? (
                        <button type="button" className="callup-punishment-clear" disabled={busy === punishmentKey} onClick={() => updatePlayerPunishment(player, null)}>
                          {busy === punishmentKey ? "Salvando..." : "Retirar punição"}
                        </button>
                      ) : (
                        <button type="button" className="callup-punishment-apply" disabled={busy === punishmentKey} onClick={() => updatePlayerPunishment(player, Number(punishmentDays[player.player_tag] ?? "2"))}>
                          {busy === punishmentKey ? "Aplicando..." : "Punir"}
                        </button>
                      )}
                    </div>
                    {isSuspended ? (
                      <small className="callup-suspension-info">Suspenso até {localDateTime(suspension.suspended_until)}</small>
                    ) : (
                      <div className="callup-punishment-duration">
                        <input
                          aria-label={`Dias de suspensão para ${player.name}`}
                          type="number"
                          min={1}
                          max={365}
                          value={punishmentDays[player.player_tag] ?? "2"}
                          onChange={(event) => setPunishmentDays((current) => ({ ...current, [player.player_tag]: event.target.value }))}
                        />
                        <span className="callup-punishment-label">Dias de suspensão</span>
                      </div>
                    )}
                  </div>
                );
              })}
              {data.managedPlayers.length === 0 && <small>Nenhum jogador ativo encontrado.</small>}
              </div>
            </details>
          </div>
        </section>}

        <section className="callup-player-select">
          <label htmlFor="callup-player">Identifique seu jogador</label>
          <select id="callup-player" value={selectedTag} onChange={(event) => {
            setSelectedTag(event.target.value);
            setPinAuthenticated(false);
            setPlayerPin("");
            refresh(event.target.value).catch(() => setMessage("Não foi possível carregar sua resposta."));
          }}>
            <option value="">Selecione seu nome na lista</option>
            {data.players.map((player) => <option value={player.player_tag} key={player.player_tag}>{player.name} · {player.player_tag}</option>)}
          </select>
          <small>A seleção do nome não confirma sua identidade. Para responder, use o PIN individual fornecido pela liderança.</small>
          {selectedPlayer && <span className="callup-selected">Jogador selecionado: {selectedPlayer.name}</span>}
          {selectedPlayer && !pinAuthenticated && <div className="callup-player-pin">
            <label htmlFor="callup-player-pin">PIN individual (6 dígitos)</label>
            <input id="callup-player-pin" type="password" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={playerPin} onChange={(event) => setPlayerPin(event.target.value.replace(/\D/g, "").slice(0, 6))} />
            <label className="callup-remember-device"><input type="checkbox" checked={rememberDevice} onChange={(event) => setRememberDevice(event.target.checked)} /> Lembrar meu jogador neste dispositivo</label>
            <button type="button" disabled={busy === "pin-login" || playerPin.length !== 6} onClick={authenticatePlayer}>{busy === "pin-login" ? "Validando..." : "Confirmar identidade"}</button>
          </div>}
          {selectedPlayer && pinAuthenticated && <>
            <span className="callup-selected">Identidade confirmada pelo PIN.</span>
            <button type="button" className="callup-punishment-clear" disabled={busy === "forget-player"} onClick={forgetPlayerDevice}>{busy === "forget-player" ? "Removendo..." : "Esquecer jogador neste dispositivo"}</button>
          </>}

        </section>

        {message && <p className="callup-message" role="status">{message}</p>}
        {loading ? <p className="callup-empty">Carregando convocações...</p> : data.callups.length === 0 ? (
          <p className="callup-empty">Ainda não há convocações abertas ou registradas.</p>
        ) : <section className="callup-list">
          {data.callups.map((callup) => <article className="callup-card" key={callup.id}>
            <div className="callup-card-head"><div><span className={callup.status === "open" ? "callup-status open" : "callup-status"}>{callup.status === "open" ? "ABERTA" : "ENCERRADA"}</span><h2>{callup.title}</h2><small>{callup.status === "open" ? "Responder até" : "Prazo"}: {localDateTime(callup.deadline_at)}</small></div></div>
            <div className="callup-counts">
              <div className="yes"><b>{callup.counts.yes}</b><span>Confirmados</span></div>
              <div className="no"><b>{callup.counts.no}</b><span>Não participarão</span></div>
              <div className="reserve"><b>{callup.counts.reserve}</b><span>Reservas</span></div>
              {data.isAdmin && <div className="pending"><b>{callup.counts.notResponded ?? 0}</b><span>Sem resposta</span></div>}
            </div>
            {callup.status === "open" && <div className="callup-response-area">
              {selectedPlayerBlocked ? (
                <span className="callup-blocked-notice">Sua inscrição está bloqueada pela liderança deste clã.</span>
              ) : <>
                <span>{callup.myResponse ? `Sua resposta atual: ${responseLabels[callup.myResponse]}` : "Selecione uma opção para responder:"}</span>
                <div className="callup-response-buttons">
                  <button className="yes" disabled={!selectedTag || !pinAuthenticated || busy === callup.id} onClick={() => respond(callup.id, "yes")}>Sim</button>
                  <button className="no" disabled={!selectedTag || !pinAuthenticated || busy === callup.id} onClick={() => respond(callup.id, "no")}>Não</button>
                  <button className="reserve" disabled={!selectedTag || !pinAuthenticated || busy === callup.id} onClick={() => respond(callup.id, "reserve")}>Reserva</button>
                </div>
              </>}
            </div>}
            {data.isAdmin && <details className="callup-admin-details">
              <summary>Ver respostas ({callup.counts.total})</summary>
              <div className="callup-response-list">
                {(callup.responses ?? []).map((entry) => <div key={entry.player_tag ?? entry.player_name}><span>{entry.player_name}</span><b className={entry.response}>{responseLabels[entry.response]}</b></div>)}
                {callup.counts.total === 0 && <small>Nenhuma resposta registrada.</small>}
              </div>
              {callup.status === "open" && <button className="callup-close" disabled={busy === callup.id} onClick={() => closeCallup(callup.id)}>Encerrar convocação</button>}
            </details>}
          </article>)}
        </section>}
        <p className="callup-security-note">Respostas protegidas por PIN individual, sessão assinada e limite distribuído de tentativas.</p>
      </section>
    </main>
  );
}
