import "server-only";

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { SignJWT, jwtVerify } from "jose";
import type { NextRequest } from "next/server";

const scrypt = promisify(scryptCallback);
const PLAYER_COOKIE = "ghost_hunt_player";
const PLAYER_COOKIE_MAX_AGE = 60 * 60 * 24 * 400;
const RATE_LIMIT_SCRIPT = `
local first = redis.call("INCR", KEYS[1])
if first == 1 then redis.call("EXPIRE", KEYS[1], ARGV[2]) end
local second = redis.call("INCR", KEYS[2])
if second == 1 then redis.call("EXPIRE", KEYS[2], ARGV[2]) end
local count = math.max(first, second)
local ttl = math.max(redis.call("TTL", KEYS[1]), redis.call("TTL", KEYS[2]))
return {count, ttl}
`;

function sessionKey() {
  const secret = process.env.GHOST_HUNT_SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("GHOST_HUNT_SESSION_SECRET inválido.");
  return new TextEncoder().encode(secret);
}

function redisCredentials() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error("A conexão Redis do Upstash não está configurada.");
  return { url: url.replace(/\/$/, ""), token };
}

export function getRequestIpHash(request: NextRequest) {
  const secret = process.env.GHOST_HUNT_SESSION_SECRET;
  const ip = request.headers.get("x-real-ip")?.trim()
    || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (!secret || !ip) throw new Error("Não foi possível identificar a origem da solicitação.");
  return createHmac("sha256", secret).update(ip).digest("hex");
}

export async function enforceWarCallupRateLimit(
  request: NextRequest,
  playerTag: string,
  scope: "auth" | "respond",
) {
  const { url, token } = redisCredentials();
  const ipHash = getRequestIpHash(request);
  const tagHash = createHmac("sha256", sessionKey()).update(playerTag).digest("hex");
  const limit = scope === "auth" ? 5 : 20;
  const windowSeconds = scope === "auth" ? 900 : 600;
  const keys = [
    `gh:warcallup:${scope}:ip:${ipHash}`,
    `gh:warcallup:${scope}:player:${tagHash}`,
  ];
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(["EVAL", RATE_LIMIT_SCRIPT, 2, ...keys, limit, windowSeconds]),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("O serviço de proteção de tentativas está indisponível.");
  const result: unknown = await response.json();
  const payload = result as { result?: unknown };
  const values = payload.result;
  if (!Array.isArray(values) || typeof values[0] !== "number") {
    throw new Error("Resposta inválida do serviço de proteção.");
  }
  if (values[0] > limit) {
    const retryAfter = typeof values[1] === "number" ? Math.max(1, values[1]) : windowSeconds;
    return { allowed: false, retryAfter };
  }
  return { allowed: true, retryAfter: 0 };
}

export async function createPlayerPin() {
  const pin = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const salt = randomBytes(16).toString("hex");
  const derived = await scrypt(pin, salt, 64) as Buffer;
  return { pin, salt, pinHash: derived.toString("hex"), encryptedPin: encryptPlayerPin(pin) };
}

function pinEncryptionKey() {
  const secret = process.env.GHOST_HUNT_SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("GHOST_HUNT_SESSION_SECRET inválido.");
  return createHash("sha256").update(secret).update(":ghost-hunt-player-pin:v1").digest();
}

export function encryptPlayerPin(pin: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", pinEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(pin, "utf8"), cipher.final()]);
  return [iv.toString("hex"), cipher.getAuthTag().toString("hex"), encrypted.toString("hex")].join(".");
}

export function decryptPlayerPin(value: string) {
  const [ivHex, tagHex, encryptedHex] = value.split(".");
  if (!ivHex || !tagHex || !encryptedHex) throw new Error("PIN criptografado inválido.");
  const decipher = createDecipheriv("aes-256-gcm", pinEncryptionKey(), Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(encryptedHex, "hex")), decipher.final()]).toString("utf8");
}

export async function verifyPlayerPin(pin: string, salt: string, expectedHash: string) {
  const derived = await scrypt(pin, salt, 64) as Buffer;
  const expected = Buffer.from(expectedHash, "hex");
  return expected.length === derived.length && timingSafeEqual(derived, expected);
}

export async function createPlayerSession(
  playerTag: string,
  credentialHash: string,
  rememberDevice: boolean,
) {
  const session = new SignJWT({ role: "player", playerTag, credentialHash })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("ghost-hunt")
    .setAudience("ghost-hunt-war-callups")
    .setIssuedAt();
  if (!rememberDevice) session.setExpirationTime("8h");
  return session.sign(sessionKey());
}

export async function getPlayerSession(token?: string | null) {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, sessionKey(), {
      issuer: "ghost-hunt",
      audience: "ghost-hunt-war-callups",
      algorithms: ["HS256"],
    });
    if (payload.role !== "player" || typeof payload.playerTag !== "string"
      || typeof payload.credentialHash !== "string") return null;
    return { playerTag: payload.playerTag, credentialHash: payload.credentialHash };
  } catch {
    return null;
  }
}

const playerCookieBase = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/",
};

export const playerSessionCookie = {
  name: PLAYER_COOKIE,
  ...playerCookieBase,
};

export function playerSessionCookieForTag(playerTag: string) {
  const tagHash = createHash("sha256").update(playerTag.trim().toUpperCase()).digest("hex").slice(0, 32);
  return { name: `${PLAYER_COOKIE}_${tagHash}`, ...playerCookieBase };
}

export function playerSessionCookieOptions(rememberDevice: boolean) {
  return rememberDevice
    ? { ...playerSessionCookie, maxAge: PLAYER_COOKIE_MAX_AGE }
    : playerSessionCookie;
}
