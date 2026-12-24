import json
from collections import Counter
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from urllib.parse import quote

from supabase import create_client

CLASHKING_API_URL = "https://api.clashk.ing/v2"


def api_get(path):
    request = urllib.request.Request(
        f"{CLASHKING_API_URL}{path}",
        headers={
            "Accept": "application/json",
            "User-Agent": "GhostHunt-MultiplayerSync/2.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=45) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(
            f"Erro na API ClashKing ({error.code}) em {path}: {detail}"
        ) from error
    except (urllib.error.URLError, TimeoutError) as error:
        raise RuntimeError(f"Falha de comunicação com a API ClashKing: {error}") from error

    if not isinstance(payload, dict) or not isinstance(payload.get("items"), list):
        raise RuntimeError(f"Resposta inválida da API ClashKing em {path}.")
    return payload["items"]


def api_get_activity_summary(path):
    request = urllib.request.Request(
        f"{CLASHKING_API_URL}{path}",
        headers={
            "Accept": "application/json",
            "User-Agent": "GhostHunt-MultiplayerSync/2.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=45) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError) as error:
        raise RuntimeError(f"Falha ao consultar activity-summary: {error}") from error

    if not isinstance(payload, dict):
        raise RuntimeError("Resposta inválida do activity-summary.")
    return payload


def normalize_battle_time(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("battleTime ausente ou inválido.")

    raw = value.strip()
    for pattern in ("%Y%m%dT%H%M%S.%fZ", "%Y%m%dT%H%M%SZ"):
        try:
            parsed = datetime.strptime(raw, pattern).replace(tzinfo=timezone.utc)
            return parsed.isoformat(timespec="microseconds").replace("+00:00", "Z")
        except ValueError:
            continue

    normalized = raw.replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError as error:
        raise ValueError(f"Formato battleTime não reconhecido: {raw}") from error

    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).isoformat(timespec="microseconds").replace(
        "+00:00", "Z"
    )


def main():
    supabase_url = os.environ["SUPABASE_URL"].strip().rstrip("/")
    supabase_key = os.environ["SUPABASE_SECRET_KEY"].strip()
    if not supabase_url.startswith("https://") or not supabase_key:
        raise RuntimeError("Configuração do Supabase inválida.")

    db = create_client(supabase_url, supabase_key)
    players = (
        db.table("players")
        .select("name,player_tag")
        .eq("active", True)
        .execute()
        .data or []
    )
    players = [
        player for player in players
        if isinstance(player.get("name"), str)
        and isinstance(player.get("player_tag"), str)
    ]
    if not players:
        raise RuntimeError("Nenhum jogador ativo com tag cadastrado.")

    snapshot = []
    battles_seen = 0
    modes_seen = Counter()
    items_seen = 0
    invalid_items = 0
    summaries_ok = 0
    summaries_failed = 0
    summary_farming_attacks = 0
    summary_ranked_attacks = 0
    summary_legend_attacks = 0
    summary_days_with_attacks = 0
    for player in players:
        tag = player["player_tag"].strip().upper()
        encoded_tag = quote(tag, safe="")
        items = api_get(f"/player/{encoded_tag}/battlelog/history")

        try:
            summary = api_get_activity_summary(
                f"/player/{encoded_tag}/activity-summary"
            )
            summaries_ok += 1
            summary_farming_attacks += int(summary.get("farmingAttacks") or 0)
            summary_ranked_attacks += int(summary.get("rankedAttacks") or 0)
            summary_legend_attacks += int(summary.get("legendAttacks") or 0)
            days = summary.get("days")
            if isinstance(days, list):
                summary_days_with_attacks += sum(
                    1 for day in days
                    if isinstance(day, dict) and any(
                        int(day.get(key) or 0) > 0
                        for key in ("farmingAttacks", "rankedAttacks", "legendAttacks")
                    )
                )
        except (RuntimeError, TypeError, ValueError):
            summaries_failed += 1

        items_seen += len(items)
        for battle in items:
            if not isinstance(battle, dict):
                invalid_items += 1
                continue
            mode = str(battle.get("battleMode", "")).strip().lower() or "(vazio)"
            modes_seen[mode] += 1
            if mode != "farming":
                continue

            try:
                stars = battle.get("stars")
                destruction = battle.get("destructionPercentage")
                if isinstance(stars, bool) or not isinstance(stars, int):
                    raise ValueError("stars inválido.")
                if isinstance(destruction, bool) or not isinstance(destruction, (int, float)):
                    raise ValueError("destructionPercentage inválido.")
                if not 0 <= stars <= 3 or not 0 <= destruction <= 100:
                    raise ValueError("Estrelas ou destruição fora do intervalo.")
                battle_time = normalize_battle_time(battle.get("battleTime"))
            except (TypeError, ValueError) as error:
                raise RuntimeError(
                    f"Batalha farming inválida para {player['name']} ({tag}): {error}"
                ) from error

            snapshot.append({
                "player_tag": tag,
                "player_name": player["name"],
                "battle_mode": "farming",
                "battle_time": battle_time,
                "stars": stars,
                "destruction_percentage": destruction,
            })
            battles_seen += 1

    result = db.rpc(
        "sync_multiplayer_battle_history",
        {"p_snapshot": snapshot},
    ).execute()

    data = result.data or {}
    if isinstance(data, list) and data:
        data = data[0]
    if not isinstance(data, dict):
        raise RuntimeError("Resposta inválida da sincronização de batalhas no Supabase.")

    print(f"Jogadores consultados: {len(players)}")
    print(f"Registros brutos recebidos: {items_seen}")
    print(f"Distribuição de battleMode: {dict(sorted(modes_seen.items()))}")
    print(f"Registros não reconhecidos como objeto: {invalid_items}")
    print(f"Activity-summary consultados com sucesso: {summaries_ok}")
    print(f"Falhas no activity-summary: {summaries_failed}")
    print(f"Total farmingAttacks (últimos 30 dias): {summary_farming_attacks}")
    print(f"Total rankedAttacks (últimos 30 dias): {summary_ranked_attacks}")
    print(f"Total legendAttacks (últimos 30 dias): {summary_legend_attacks}")
    print(f"Dias com ataques observados (últimos 30 dias): {summary_days_with_attacks}")
    print(f"Batalhas farming recebidas: {battles_seen}")
    print(f"Batalhas novas registradas: {data.get('battles_created', 0)}")
    print(f"Dias de atividade criados: {data.get('activity_days_created', 0)}")
    print(f"Registros ignorados: {data.get('records_ignored', 0)}")
    print("Sincronização do Multiplayer tradicional concluída.")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"ERRO: {error}", file=sys.stderr)
        sys.exit(1)
