import { NextRequest, NextResponse } from "next/server";
import { createHmac } from "node:crypto";
import { createSupabaseAdmin } from "@/lib/supabase/admin";
import { adminSessionCookie, isAdminSessionValid } from "@/lib/ghost-hunt/session";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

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

function hashIp(request: NextRequest): string | null {
  const secret = process.env.GHOST_HUNT_SESSION_SECRET;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || request.headers.get("x-real-ip")?.trim();
  if (!secret || !ip) return null;
  return createHmac("sha256", secret).update(ip).digest("hex");
}

export async function POST(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return errorResponse("Convocação inválida.", 400);
  const body = await readBody(request);
  const action = typeof body?.action === "string" ? body.action : "";

  try {
    const db = createSupabaseAdmin();
    const { data: callup, error: callupError } = await db.from("war_callups")
      .select("id,status,deadline_at").eq("id", id).maybeSingle();
    if (callupError) throw callupError;
    if (!callup) return errorResponse("Convocação não encontrada.", 404);

    if (action === "close") {
      const admin = await isAdminSessionValid(request.cookies.get(adminSessionCookie.name)?.value);
      if (!admin) return errorResponse("Não autorizado.", 401);
      const { error } = await db.from("war_callups")
        .update({ status: "closed", closed_at: new Date().toISOString() })
        .eq("id", id).eq("status", "open");
      if (error) throw error;
      return NextResponse.json({ success: true });
    }

    if (action !== "respond") return errorResponse("Ação inválida.", 400);
    if (callup.status !== "open" || new Date(callup.deadline_at).getTime() <= Date.now()) {
      return errorResponse("Esta convocação está encerrada.", 409);
    }

    const playerTag = typeof body?.player_tag === "string" ? normalizeTag(body.player_tag) : "";
    const response = body?.response;
    if (!/^#[A-Z0-9]{3,15}$/.test(playerTag)) return errorResponse("Selecione um jogador válido.", 400);
    if (response !== "yes" && response !== "no" && response !== "reserve") {
      return errorResponse("Selecione uma resposta válida.", 400);
    }

    const { data: player, error: playerError } = await db.from("players")
      .select("name,player_tag,active").eq("player_tag", playerTag).maybeSingle();
    if (playerError) throw playerError;
    if (!player || player.active === false) return errorResponse("Jogador não encontrado ou inativo.", 404);

    const { data: accessBlock, error: accessError } = await db.from("war_callup_player_access")
      .select("player_tag").eq("player_tag", playerTag).maybeSingle();
    if (accessError) throw accessError;
    if (accessBlock) return errorResponse("A liderança bloqueou sua inscrição nesta convocação.", 403);

    const { data: suspension, error: suspensionError } = await db.from("war_callup_player_suspensions")
      .select("suspended_until").eq("player_tag", playerTag).maybeSingle();
    if (suspensionError) throw suspensionError;
    if (suspension && new Date(suspension.suspended_until).getTime() > Date.now()) {
      return errorResponse("Você está temporariamente suspenso das inscrições de guerra.", 403);
    }

    const ipHash = hashIp(request);
    const { error } = await db.from("war_callup_responses").upsert({
      callup_id: id,
      player_name: player.name,
      player_tag: player.player_tag,
      response,
      ip_hash: ipHash,
      updated_at: new Date().toISOString(),
    }, { onConflict: "callup_id,player_tag" });
    if (error) throw error;
    return NextResponse.json({ success: true, response });
  } catch {
    return errorResponse("Não foi possível registrar sua resposta.", 500);
  }
}
