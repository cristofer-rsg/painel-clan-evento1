import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAdmin } from "@/lib/supabase/admin";
import { adminSessionCookie, isAdminSessionValid } from "@/lib/ghost-hunt/session";
import { createPlayerPin, decryptPlayerPin } from "@/lib/ghost-hunt/war-callup-security";

export const dynamic = "force-dynamic";

async function authorized(request: NextRequest) {
  return isAdminSessionValid(request.cookies.get(adminSessionCookie.name)?.value);
}

export async function GET(request: NextRequest) {
  if (!(await authorized(request))) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  try {
    const db = createSupabaseAdmin();
    const [{ data: players, error: playersError }, { data: credentials, error: credentialsError }] = await Promise.all([
      db.from("players").select("name,player_tag").eq("active", true).not("player_tag", "is", null).order("name", { ascending: true }),
      db.from("war_callup_player_credentials").select("player_tag,pin_salt,pin_hash,encrypted_pin"),
    ]);
    if (playersError || credentialsError) throw playersError || credentialsError;

    const credentialByTag = new Map((credentials ?? []).map((item) => [item.player_tag, item]));
    const pins: { player_tag: string; name: string; pin: string }[] = [];

    for (const player of players ?? []) {
      if (!player.player_tag) continue;
      let credential = credentialByTag.get(player.player_tag);
      if (!credential?.encrypted_pin) {
        const generated = await createPlayerPin();
        const { data, error } = await db.from("war_callup_player_credentials").upsert({
          player_tag: player.player_tag,
          pin_salt: generated.salt,
          pin_hash: generated.pinHash,
          encrypted_pin: generated.encryptedPin,
          updated_at: new Date().toISOString(),
        }, { onConflict: "player_tag" }).select("player_tag,pin_salt,pin_hash,encrypted_pin").single();
        if (error) throw error;
        credential = data;
      }
      pins.push({ player_tag: player.player_tag, name: player.name, pin: decryptPlayerPin(credential.encrypted_pin) });
    }

    return NextResponse.json({ pins });
  } catch {
    return NextResponse.json({ error: "Não foi possível consultar os PINs dos jogadores." }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  if (!(await authorized(request))) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Solicitação inválida." }, { status: 400 });
  }
  const playerTag = body && typeof body === "object" && "player_tag" in body
    && typeof body.player_tag === "string" ? body.player_tag.trim().toUpperCase() : "";
  if (!/^#[A-Z0-9]{3,15}$/.test(playerTag)) {
    return NextResponse.json({ error: "Jogador inválido." }, { status: 400 });
  }

  try {
    const db = createSupabaseAdmin();
    const [{ data: player, error: playerError }, { data: existing, error: credentialError }] = await Promise.all([
      db.from("players").select("name,player_tag,active").eq("player_tag", playerTag).maybeSingle(),
      db.from("war_callup_player_credentials").select("pin_salt,pin_hash,encrypted_pin").eq("player_tag", playerTag).maybeSingle(),
    ]);
    if (playerError || credentialError) throw playerError || credentialError;
    if (!player || player.active === false) {
      return NextResponse.json({ error: "Jogador não encontrado ou inativo." }, { status: 404 });
    }

    if (existing?.encrypted_pin) {
      return NextResponse.json({ success: true, player: player.name, pin: decryptPlayerPin(existing.encrypted_pin) });
    }

    const credential = await createPlayerPin();
    const { error } = await db.from("war_callup_player_credentials").upsert({
      player_tag: playerTag,
      pin_salt: credential.salt,
      pin_hash: credential.pinHash,
      encrypted_pin: credential.encryptedPin,
      updated_at: new Date().toISOString(),
    }, { onConflict: "player_tag" });
    if (error) throw error;

    return NextResponse.json({ success: true, player: player.name, pin: credential.pin });
  } catch {
    return NextResponse.json({ error: "Não foi possível consultar ou gerar o PIN." }, { status: 500 });
  }
}
