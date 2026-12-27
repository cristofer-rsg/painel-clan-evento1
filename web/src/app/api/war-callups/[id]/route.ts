import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAdmin } from "@/lib/supabase/admin";
import { adminSessionCookie, isAdminSessionValid } from "@/lib/ghost-hunt/session";
import { enforceWarCallupRateLimit, getPlayerSession, getRequestIpHash, playerSessionCookie, playerSessionCookieForTag } from "@/lib/ghost-hunt/war-callup-security";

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

    const requestedTag = typeof body?.player_tag === "string"
      ? body.player_tag.trim().toUpperCase()
      : "";
    if (!/^#[A-Z0-9]{3,15}$/.test(requestedTag)) {
      return errorResponse("Selecione um jogador válido antes de responder.", 400);
    }

    const selectedCookie = playerSessionCookieForTag(requestedTag);
    const selectedToken = request.cookies.get(selectedCookie.name)?.value;
    const legacyToken = request.cookies.get(playerSessionCookie.name)?.value;
    const selectedSession = await getPlayerSession(selectedToken);
    const legacySession = selectedSession ? null : await getPlayerSession(legacyToken);
    const playerSession = selectedSession
      ?? (legacySession?.playerTag === requestedTag ? legacySession : null);
    if (!playerSession || playerSession.playerTag !== requestedTag) {
      return errorResponse("Identifique o jogador selecionado com o PIN individual antes de responder.", 401);
    }
    const playerTag = playerSession.playerTag;
    const { data: currentCredential, error: credentialError } = await db.from("war_callup_player_credentials")
      .select("pin_hash").eq("player_tag", playerTag).maybeSingle();
    if (credentialError) throw credentialError;
    if (!currentCredential || currentCredential.pin_hash !== playerSession.credentialHash) {
      return errorResponse("Seu PIN foi redefinido. Faça a identificação novamente.", 401);
    }
    const response = body?.response;
    if (response !== "yes" && response !== "no" && response !== "reserve") {
      return errorResponse("Selecione uma resposta válida.", 400);
    }
    const rate = await enforceWarCallupRateLimit(request, playerTag, "respond");
    if (!rate.allowed) {
      return NextResponse.json({ error: "Muitas alterações de resposta. Aguarde antes de tentar novamente." }, {
        status: 429, headers: { "Retry-After": String(rate.retryAfter) },
      });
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

    const { error } = await db.from("war_callup_responses").upsert({
      callup_id: id,
      player_name: player.name,
      player_tag: player.player_tag,
      response,
      ip_hash: getRequestIpHash(request),
      updated_at: new Date().toISOString(),
    }, { onConflict: "callup_id,player_tag" });
    if (error) throw error;
    return NextResponse.json({ success: true, response });
  } catch {
    return errorResponse("Não foi possível registrar sua resposta.", 500);
  }
}
