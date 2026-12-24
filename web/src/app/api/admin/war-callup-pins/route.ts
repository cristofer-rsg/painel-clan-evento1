import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAdmin } from "@/lib/supabase/admin";
import { adminSessionCookie, isAdminSessionValid } from "@/lib/ghost-hunt/session";
import { createPlayerPin } from "@/lib/ghost-hunt/war-callup-security";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const admin = await isAdminSessionValid(request.cookies.get(adminSessionCookie.name)?.value);
  if (!admin) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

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
    const { data: player, error: playerError } = await db.from("players")
      .select("name,player_tag,active").eq("player_tag", playerTag).maybeSingle();
    if (playerError) throw playerError;
    if (!player || player.active === false) {
      return NextResponse.json({ error: "Jogador não encontrado ou inativo." }, { status: 404 });
    }

    const credential = await createPlayerPin();
    const { error } = await db.from("war_callup_player_credentials").upsert({
      player_tag: playerTag,
      pin_salt: credential.salt,
      pin_hash: credential.pinHash,
      updated_at: new Date().toISOString(),
    }, { onConflict: "player_tag" });
    if (error) throw error;

    return NextResponse.json({ success: true, player: player.name, pin: credential.pin });
  } catch {
    return NextResponse.json({ error: "Não foi possível gerar o PIN. Verifique a migration do banco." }, { status: 500 });
  }
}
