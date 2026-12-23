import json
import os
import sys
import urllib.error
import urllib.request
from urllib.parse import quote

from supabase import create_client

API_URL = "https://cocproxy.royaleapi.dev/v1"


def api_get(token, path):
    request = urllib.request.Request(
        f"{API_URL}{path}",
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "User-Agent": "GhostHunt-MultiplayerSync/1.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(
            f"Erro na API Clash of Clans ({error.code}) em {path}: {detail}"
        ) from error


def main():
    token = "".join(os.environ["CLASH_API_TOKEN"].split())
    if len(token.split(".")) != 3:
        raise RuntimeError("CLASH_API_TOKEN ausente ou inválido.")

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
    for player in players:
        tag = player["player_tag"].strip().upper()
        encoded_tag = quote(tag, safe="")
        profile = api_get(token, f"/players/{encoded_tag}")
        returned_tag = str(profile.get("tag", "")).strip().upper()
        attack_wins = profile.get("attackWins")
        if returned_tag != tag:
            raise RuntimeError(f"A API retornou uma tag divergente para {player['name']}.")
        if not isinstance(attack_wins, int) or attack_wins < 0:
            raise RuntimeError(f"attackWins inválido para {player['name']}.")

        if tag == "#P8CCGYU0":
            print(f"DIAGNÓSTICO MK | tag={returned_tag} | attackWins recebido da API={attack_wins}")

        snapshot.append({
            "player_tag": tag,
            "player_name": player["name"],
            "attack_wins": attack_wins,
        })

    result = db.rpc(
        "sync_multiplayer_attack_wins",
        {"p_snapshot": snapshot},
    ).execute()

    data = result.data or {}
    if isinstance(data, list) and data:
        data = data[0]
    if not isinstance(data, dict):
        data = {}

    print(f"Jogadores consultados: {len(snapshot)}")
    print(f"Atividades de vitória registradas: {data.get('activities_created', 0)}")
    print(f"Linhas de base criadas: {data.get('baselines_created', 0)}")
    print(f"Contadores reiniciados: {data.get('counter_resets', 0)}")
    print("Sincronização do Multiplayer tradicional concluída.")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"ERRO: {error}", file=sys.stderr)
        sys.exit(1)
