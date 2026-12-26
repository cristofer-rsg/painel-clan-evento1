import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAdmin } from "@/lib/supabase/admin";
import {
  createPlayerSession,
  enforceWarCallupRateLimit,
  playerSessionCookie,
  playerSessionCookieForTag,
  playerSessionCookieOptions,
  verifyPlayerPin,
} from "@/lib/ghost-hunt/war-callup-security";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Informe jogador e PIN." }, { status: 400 });
  }
  const playerTag = body && typeof body === "object" && "player_tag" in body
    && typeof body.player_tag === "string" ? body.player_tag.trim().toUpperCase() : "";
  const pin = body && typeof body === "object" && "pin" in body
    && typeof body.pin === "string" ? body.pin.trim() : "";
  const rememberDevice = Boolean(body && typeof body === "object" && "remember_device" in body
    && body.remember_device === true);
  if (!/^#[A-Z0-9]{3,15}$/.test(playerTag) || !/^\d{6}$/.test(pin)) {
    return NextResponse.json({ error: "Informe um jogador e um PIN de 6 dígitos." }, { status: 400 });
  }

  try {
    const rate = await enforceWarCallupRateLimit(request, playerTag, "auth");
    if (!rate.allowed) {
      return NextResponse.json({ error: "Muitas tentativas. Aguarde antes de tentar novamente." }, {
        status: 429, headers: { "Retry-After": String(rate.retryAfter) },
      });
    }

    const db = createSupabaseAdmin();
    const [{ data: player, error: playerError }, { data: credential, error: credentialError }] = await Promise.all([
      db.from("players").select("name,player_tag,active").eq("player_tag", playerTag).maybeSingle(),
      db.from("war_callup_player_credentials").select("pin_salt,pin_hash,updated_at").eq("player_tag", playerTag).maybeSingle(),
    ]);
    if (playerError || credentialError) throw playerError || credentialError;
    if (!player || player.active === false || !credential) {
      return NextResponse.json({ error: "Jogador sem PIN cadastrado. Solicite o código à liderança." }, { status: 403 });
    }
    const valid = await verifyPlayerPin(pin, credential.pin_salt, credential.pin_hash);
    if (!valid) return NextResponse.json({ error: "PIN incorreto." }, { status: 401 });

    const token = await createPlayerSession(playerTag, credential.pin_hash, rememberDevice);
    const response = NextResponse.json({ success: true, player: player.name, remembered: rememberDevice });
    const sessionCookie = rememberDevice ? playerSessionCookieForTag(playerTag) : playerSessionCookie;
    response.cookies.set(sessionCookie.name, token, playerSessionCookieOptions(rememberDevice));
    return response;
  } catch {
    return NextResponse.json({ error: "Não foi possível validar o PIN. Tente novamente." }, { status: 503 });
  }
}


export async function DELETE(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin !== request.nextUrl.origin) {
    return NextResponse.json({ error: "Origem não autorizada." }, { status: 403 });
  }

  let playerTag = "";
  try {
    const body: unknown = await request.json();
    if (body && typeof body === "object" && "player_tag" in body && typeof body.player_tag === "string") {
      playerTag = body.player_tag.trim().toUpperCase();
    }
  } catch {
    playerTag = "";
  }

  const response = NextResponse.json({ success: true });
  if (/^#[A-Z0-9]{3,15}$/.test(playerTag)) {
    const sessionCookie = playerSessionCookieForTag(playerTag);
    response.cookies.set(sessionCookie.name, "", { ...sessionCookie, maxAge: 0 });
  } else {
    response.cookies.set(playerSessionCookie.name, "", { ...playerSessionCookie, maxAge: 0 });
  }
  return response;
}
