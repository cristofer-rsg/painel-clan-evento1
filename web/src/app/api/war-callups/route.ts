import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAdmin } from "@/lib/supabase/admin";
import { adminSessionCookie, isAdminSessionValid } from "@/lib/ghost-hunt/session";
import { getPlayerSession, playerSessionCookie, playerSessionCookieForTag, playerSessionCookieOptions } from "@/lib/ghost-hunt/war-callup-security";

export const dynamic = "force-dynamic";

type PlayerRow = { name: string; player_tag: string; active: boolean | null };
type CallupRow = {
  id: string;
  title: string;
  war_type: string;
  status: "open" | "closed";
  deadline_at: string;
  created_at: string;
  closed_at: string | null;
};
type ResponseRow = {
  callup_id: string;
  player_name: string;
  player_tag: string | null;
  response: "yes" | "no" | "reserve";
  updated_at: string;
};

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

async function isAdmin(request: NextRequest) {
  return isAdminSessionValid(request.cookies.get(adminSessionCookie.name)?.value);
}

export async function GET(request: NextRequest) {
  try {
    const admin = await isAdmin(request);
    const requestedTag = request.nextUrl.searchParams.get("tag")?.trim().toUpperCase() ?? "";
    const selectedCookie = /^#[A-Z0-9]{3,15}$/.test(requestedTag)
      ? playerSessionCookieForTag(requestedTag)
      : playerSessionCookie;
    const selectedToken = request.cookies.get(selectedCookie.name)?.value;
    const legacyToken = request.cookies.get(playerSessionCookie.name)?.value;
    const selectedSession = await getPlayerSession(selectedToken);
    const legacySession = selectedSession ? null : await getPlayerSession(legacyToken);
    const playerSession = selectedSession
      ?? (legacySession && (!requestedTag || legacySession.playerTag === requestedTag) ? legacySession : null);
    const activeCookie = selectedSession ? selectedCookie : playerSessionCookie;
    const activeToken = selectedSession ? selectedToken : legacyToken;
    const db = createSupabaseAdmin();
    let normalizedTag: string | null = null;
    if (playerSession) {
      const { data: credential, error: credentialError } = await db.from("war_callup_player_credentials")
        .select("pin_hash").eq("player_tag", playerSession.playerTag).maybeSingle();
      if (credentialError) throw credentialError;
      if (credential?.pin_hash === playerSession.credentialHash) normalizedTag = playerSession.playerTag;
    }

    const now = new Date().toISOString();
    const { error: expiryError } = await db.from("war_callups")
      .update({ status: "closed", closed_at: now })
      .eq("status", "open").lte("deadline_at", now);
    if (expiryError) throw expiryError;

    const [callupsResult, playersResult, blockedResult, suspensionsResult] = await Promise.all([
      db.from("war_callups")
        .select("id,title,war_type,status,deadline_at,created_at,closed_at")
        .order("created_at", { ascending: false }).limit(30),
      db.from("players").select("name,player_tag,active")
        .eq("active", true).not("player_tag", "is", null).order("name", { ascending: true }),
      db.from("war_callup_player_access").select("player_tag"),
      db.from("war_callup_player_suspensions").select("player_tag,suspended_until"),
    ]);
    if (callupsResult.error || playersResult.error || blockedResult.error || suspensionsResult.error) throw new Error("Database query failed");

    const callups = (callupsResult.data ?? []) as CallupRow[];
    const players = (playersResult.data ?? []) as PlayerRow[];
    const blockedPlayerTags = (blockedResult.data ?? []).map((row) => String(row.player_tag).trim().toUpperCase());
    const suspensions = (suspensionsResult.data ?? []) as { player_tag: string; suspended_until: string }[];
    const suspendedTags = new Set(suspensions.filter((item) => new Date(item.suspended_until).getTime() > Date.now()).map((item) => item.player_tag.trim().toUpperCase()));
    const eligiblePlayers = players.filter((player) => !suspendedTags.has(player.player_tag.trim().toUpperCase()));
    const ids = callups.map((item) => item.id);
    let responses: ResponseRow[] = [];
    if (ids.length) {
      const { data, error } = await db.from("war_callup_responses")
        .select("callup_id,player_name,player_tag,response,updated_at")
        .in("callup_id", ids);
      if (error) throw error;
      responses = (data ?? []) as ResponseRow[];
    }

    const validPlayer = normalizedTag
      ? players.find((player) => player.player_tag.trim().toUpperCase() === normalizedTag)
      : null;

    const response = NextResponse.json({
      isAdmin: admin,
      authenticatedPlayerTag: validPlayer?.player_tag ?? null,
      players: eligiblePlayers.map(({ name, player_tag }) => ({ name, player_tag })),
      managedPlayers: admin ? players.map(({ name, player_tag }) => ({ name, player_tag })) : [],
      blockedPlayerTags,
      suspensions,
      callups: callups.map((callup) => {
        const entries = responses.filter((entry) => entry.callup_id === callup.id);
        const myResponse = validPlayer
          ? entries.find((entry) => entry.player_tag?.trim().toUpperCase() === normalizedTag)?.response ?? null
          : null;
        return {
          ...callup,
          counts: {
            yes: entries.filter((entry) => entry.response === "yes").length,
            no: entries.filter((entry) => entry.response === "no").length,
            reserve: entries.filter((entry) => entry.response === "reserve").length,
            total: entries.length,
            notResponded: admin ? Math.max(0, eligiblePlayers.length - entries.length) : null,
          },
          myResponse,
          responses: admin ? entries : undefined,
        };
      }),
    });
    if (validPlayer && playerSession && activeToken) {
      response.cookies.set(activeCookie.name, activeToken, playerSessionCookieOptions(true));
    }
    return response;
  } catch {
    return errorResponse("Não foi possível carregar as convocações.", 500);
  }
}

export async function POST(request: NextRequest) {
  if (!(await isAdmin(request))) return errorResponse("Não autorizado.", 401);
  const body = await readBody(request);
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  const deadlineAt = typeof body?.deadline_at === "string" ? new Date(body.deadline_at) : null;
  if (title.length < 3 || title.length > 100) return errorResponse("O título deve ter entre 3 e 100 caracteres.", 400);
  if (!deadlineAt || Number.isNaN(deadlineAt.getTime()) || deadlineAt.getTime() <= Date.now()) {
    return errorResponse("Informe um prazo futuro válido.", 400);
  }

  try {
    const { data, error } = await createSupabaseAdmin().from("war_callups")
      .insert({ title, war_type: "normal", status: "open", deadline_at: deadlineAt.toISOString(), created_by: "admin" })
      .select("id,title,war_type,status,deadline_at,created_at,closed_at").single();
    if (error) throw error;
    return NextResponse.json({ callup: data }, { status: 201 });
  } catch {
    return errorResponse("Não foi possível abrir a convocação.", 500);
  }
}
