import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAdmin } from "@/lib/supabase/admin";
import { adminSessionCookie, isAdminSessionValid } from "@/lib/ghost-hunt/session";

export const dynamic = "force-dynamic";

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

async function readBody(request: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await request.json();
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function normalizeTag(value: string) {
  return value.trim().toUpperCase().replace(/^([^#])/, "#$1");
}

export async function POST(request: NextRequest) {
  const isAdmin = await isAdminSessionValid(
    request.cookies.get(adminSessionCookie.name)?.value,
  );
  if (!isAdmin) return errorResponse("Não autorizado.", 401);

  const body = await readBody(request);
  const playerTag = typeof body?.player_tag === "string" ? normalizeTag(body.player_tag) : "";
  const allowed = body?.allowed;
  const punishmentDays = body?.punishment_days;
  const isAccessChange = typeof allowed === "boolean";
  const isPunishmentChange = punishmentDays === null || (typeof punishmentDays === "number" && Number.isInteger(punishmentDays) && punishmentDays >= 1 && punishmentDays <= 365);
  if (!/^#[A-Z0-9]{3,15}$/.test(playerTag) || (!isAccessChange && !isPunishmentChange)) {
    return errorResponse("Informe um jogador e uma permissão válidos.", 400);
  }

  try {
    const db = createSupabaseAdmin();
    const { data: player, error: playerError } = await db.from("players")
      .select("name,player_tag,active").eq("player_tag", playerTag).maybeSingle();
    if (playerError) throw playerError;
    if (!player || player.active === false) {
      return errorResponse("Jogador não encontrado ou inativo.", 404);
    }

    if (isPunishmentChange) {
      if (punishmentDays === null) {
        const { error } = await db.from("war_callup_player_suspensions").delete().eq("player_tag", playerTag);
        if (error) throw error;
      } else {
        const suspendedUntil = new Date(Date.now() + Number(punishmentDays) * 24 * 60 * 60 * 1000).toISOString();
        const { error } = await db.from("war_callup_player_suspensions").upsert({
          player_tag: playerTag,
          player_name: player.name,
          suspended_until: suspendedUntil,
          created_at: new Date().toISOString(),
        }, { onConflict: "player_tag" });
        if (error) throw error;
      }
      return NextResponse.json({ success: true, player_tag: playerTag, suspended_until: punishmentDays === null ? null : new Date(Date.now() + Number(punishmentDays) * 24 * 60 * 60 * 1000).toISOString() });
    }

    if (allowed) {
      const { error } = await db.from("war_callup_player_access")
        .delete().eq("player_tag", playerTag);
      if (error) throw error;
    } else {
      const { error } = await db.from("war_callup_player_access").upsert({
        player_tag: playerTag,
        player_name: player.name,
        blocked_at: new Date().toISOString(),
      }, { onConflict: "player_tag" });
      if (error) throw error;
    }

    return NextResponse.json({ success: true, player_tag: playerTag, allowed });
  } catch {
    return errorResponse("Não foi possível atualizar a permissão de inscrição.", 500);
  }
}
