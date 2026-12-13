// supabase/functions/telegram-web-login/index.ts
// Website "Sign in with Telegram" via @Valuonbot deep-link + polling (no @BotFather /setdomain required).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { normalizeLang } from "../_shared/i18n.ts";
import { extractClientIp } from "../_shared/ip.ts";

const LOGIN_TTL_MS = 5 * 60 * 1000; // 5 minutes
const BOT_USERNAME = (Deno.env.get("TELEGRAM_BOT_USERNAME") || "Valuonbot").replace(/^@/, "");

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function randomHex(bytesLen: number): string {
  const bytes = new Uint8Array(bytesLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405, corsHeaders);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "server_misconfigured" }, 500, corsHeaders);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const body = await req.json().catch(() => null);
    const action = typeof body?.action === "string" ? body.action.trim() : "start";

    if (action === "start") {
      const clientIp = extractClientIp(req) || "unknown";
      const ipHash = await sha256Hex(`tg-web-login:${clientIp}`);
      const { data: allowed, error: rlErr } = await admin.rpc("check_and_log_rate_limit", {
        p_bucket: "telegram_web_login_start",
        p_subject: ipHash,
        p_limit: 15,
        p_window: "00:05:00",
      });
      if (rlErr) {
        console.error("[telegram-web-login] rate limit check failed:", rlErr.message);
        return jsonResponse({ error: "service_unavailable" }, 503, corsHeaders);
      }
      if (allowed === false) {
        return jsonResponse({ error: "rate_limited" }, 429, corsHeaders);
      }

      const lang = normalizeLang(body?.lang, "en");
      const token = randomHex(16); // 32 hex chars (fits Telegram's 64-char start payload with "login_" prefix)
      const pollSecret = randomHex(24);
      const pollSecretHash = await sha256Hex(pollSecret);
      const expiresAt = new Date(Date.now() + LOGIN_TTL_MS).toISOString();

      const { error: insErr } = await admin
        .from("telegram_login_tokens")
        .insert({
          token,
          poll_secret_hash: pollSecretHash,
          status: "pending",
          lang,
          expires_at: expiresAt,
        });

      if (insErr) {
        console.error("[telegram-web-login] insert failed:", insErr.message);
        return jsonResponse({ error: "db_error" }, 500, corsHeaders);
      }

      const botUrl = `https://t.me/${BOT_USERNAME}?start=login_${token}`;
      return jsonResponse({ token, poll_secret: pollSecret, bot_url: botUrl, expires_at: expiresAt }, 200, corsHeaders);
    }

    if (action === "poll") {
      const clientIp = extractClientIp(req) || "unknown";
      const ipHash = await sha256Hex(`tg-web-poll:${clientIp}`);
      const { data: pollAllowed, error: pollRlErr } = await admin.rpc("check_and_log_rate_limit", {
        p_bucket: "telegram_web_login_poll",
        p_subject: ipHash,
        p_limit: 60,
        p_window: "00:01:00",
      });
      if (pollRlErr) {
        console.error("[telegram-web-login] poll rate limit check failed:", pollRlErr.message);
        return jsonResponse({ error: "service_unavailable" }, 503, corsHeaders);
      }
      if (pollAllowed === false) {
        return jsonResponse({ error: "rate_limited" }, 429, corsHeaders);
      }

      const token = typeof body?.token === "string" ? body.token.trim() : "";
      const pollSecret = typeof body?.poll_secret === "string" ? body.poll_secret.trim() : "";
      if (!/^[0-9a-f]{32}$/.test(token) || !/^[0-9a-f]{48}$/.test(pollSecret)) {
        return jsonResponse({ error: "invalid_token" }, 400, corsHeaders);
      }

      const { data: row, error: fetchErr } = await admin
        .from("telegram_login_tokens")
        .select("token, poll_secret_hash, status, user_id, bound_count, expires_at, used_at")
        .eq("token", token)
        .maybeSingle();

      if (fetchErr || !row) {
        return jsonResponse({ status: "expired" }, 200, corsHeaders);
      }

      const expectedHash = await sha256Hex(pollSecret);
      if (!timingSafeEqual(expectedHash, String(row.poll_secret_hash || ""))) {
        return jsonResponse({ error: "unauthorized" }, 401, corsHeaders);
      }

      const expiresMs = Date.parse(String(row.expires_at || ""));
      if (!Number.isFinite(expiresMs) || expiresMs < Date.now() || row.used_at || row.status === "used") {
        return jsonResponse({ status: "expired" }, 200, corsHeaders);
      }

      if (row.status === "cancelled") {
        const isNotLinked = Number(row.bound_count || 0) === -1;
        return jsonResponse({ status: isNotLinked ? "not_linked" : "cancelled" }, 200, corsHeaders);
      }

      if (row.status !== "approved" || !row.user_id) {
        return jsonResponse({ status: "pending" }, 200, corsHeaders);
      }

      // Atomically mark token used so it can only be exchanged once
      const nowIso = new Date().toISOString();
      const { data: claimed } = await admin
        .from("telegram_login_tokens")
        .update({ status: "used", used_at: nowIso })
        .eq("token", token)
        .eq("status", "approved")
        .is("used_at", null)
        .select("user_id, bound_count")
        .maybeSingle();

      if (!claimed?.user_id) {
        return jsonResponse({ status: "expired" }, 200, corsHeaders);
      }

      const { data: uData, error: uErr } = await admin.auth.admin.getUserById(String(claimed.user_id));
      const email = uData?.user?.email ? String(uData.user.email).trim().toLowerCase() : "";
      if (uErr || !email) {
        return jsonResponse({ error: "user_not_found" }, 500, corsHeaders);
      }

      const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
        type: "magiclink",
        email,
      });

      const tokenHash = linkData?.properties?.hashed_token;
      if (linkErr || !tokenHash) {
        console.error("[telegram-web-login] generateLink failed:", linkErr?.message);
        return jsonResponse({ error: "session_create_failed" }, 500, corsHeaders);
      }

      return jsonResponse(
        {
          status: "approved",
          token_hash: tokenHash,
          bound_count: Number(claimed.bound_count || 0),
        },
        200,
        corsHeaders,
      );
    }

    return jsonResponse({ error: "invalid_action" }, 400, corsHeaders);
  } catch (err) {
    console.error("[telegram-web-login] unexpected error:", err);
    return jsonResponse({ error: "server_error" }, 500, corsHeaders);
  }
});
