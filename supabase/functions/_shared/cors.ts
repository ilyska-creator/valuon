// supabase/functions/_shared/cors.ts
//
// Strict origin allowlist for Valuon Edge Functions (CORS + Telegram return_origin).
// Wildcard *.vercel.app is intentionally disallowed.

export const DEFAULT_APP_ORIGIN = "https://valuon.online";

export const DEFAULT_ALLOWED_ORIGINS = [
  "https://valuon.online",
  "https://www.valuon.online",
  "https://valuon.app",
  "https://www.valuon.app",
  "https://valuon.vercel.app",
];

function getAllowedOrigins(): string[] {
  const allowEnv = (Deno.env.get("ALLOWED_ORIGINS") || "").trim();
  if (!allowEnv) return DEFAULT_ALLOWED_ORIGINS;
  const parsed = allowEnv
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return parsed.length > 0 ? parsed : DEFAULT_ALLOWED_ORIGINS;
}

export function isLocalDevOrigin(origin: string): boolean {
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

/**
 * Strict allowlist check for redirect / Telegram bot return URLs.
 * Never allows localhost or arbitrary *.vercel.app domains.
 */
export function sanitizeReturnOrigin(raw: unknown): string {
  const fallback = (Deno.env.get("APP_BASE_URL") || DEFAULT_APP_ORIGIN).replace(/\/+$/, "");
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim().replace(/\/+$/, "");
  const allowed = getAllowedOrigins();
  return allowed.includes(trimmed) ? trimmed : fallback;
}

export function buildCorsHeaders(
  req: Request,
  options?: { extraHeaders?: string[]; allowLocalDev?: boolean },
): Record<string, string> {
  const origin = (req.headers.get("origin") || "").trim().replace(/\/+$/, "");
  const allowedList = getAllowedOrigins();
  const allowLocalDev = options?.allowLocalDev
    ?? (Deno.env.get("ALLOW_LOCAL_DEV_ORIGINS") === "true");

  const isAllowed = Boolean(origin) && (
    allowedList.includes(origin) ||
    (allowLocalDev && isLocalDevOrigin(origin))
  );

  const allowOrigin = isAllowed ? origin : allowedList[0];
  const baseHeaders = ["authorization", "x-client-info", "apikey", "content-type"];
  const allHeaders = options?.extraHeaders?.length
    ? [...baseHeaders, ...options.extraHeaders]
    : baseHeaders;

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers": allHeaders.join(", "),
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
