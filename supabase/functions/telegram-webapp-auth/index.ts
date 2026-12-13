// Supabase Edge Function: telegram-webapp-auth
// Verifies Telegram Mini App initData (HMAC-SHA256 with TELEGRAM_BOT_TOKEN)
// and exchanges a linked telegram_chat_id for a real Supabase Auth session (via magiclink token_hash).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { normalizeLang } from "../_shared/i18n.ts";
import { extractClientIp } from "../_shared/ip.ts";

const MAX_AUTH_AGE_SEC = 300; // 5-minute window for Telegram Mini App initData

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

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

function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return new Uint8Array(sig);
}

interface VerifiedTgUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

async function verifyTelegramInitData(
  initData: string,
  botToken: string,
): Promise<{ ok: true; user: VerifiedTgUser; authDate: number } | { ok: false; error: string }> {
  if (!initData || initData.length > 8192) {
    return { ok: false, error: "invalid_init_data" };
  }

  const params = new URLSearchParams(initData);
  const hash = (params.get("hash") || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    return { ok: false, error: "missing_hash" };
  }

  const authDate = Number(params.get("auth_date") || "0");
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate <= 0 || Math.abs(nowSec - authDate) > MAX_AUTH_AGE_SEC) {
    return { ok: false, error: "init_data_expired" };
  }

  const pairs: string[] = [];
  for (const [k, v] of params.entries()) {
    if (k === "hash") continue;
    pairs.push(`${k}=${v}`);
  }
  pairs.sort();
  const dataCheckString = pairs.join("\n");

  const secretKey = await hmacSha256(new TextEncoder().encode("WebAppData"), botToken);
  const computedBytes = await hmacSha256(secretKey, dataCheckString);
  const computedHex = bytesToHex(computedBytes);

  if (!timingSafeEqualHex(computedHex, hash)) {
    return { ok: false, error: "invalid_signature" };
  }

  const userRaw = params.get("user");
  if (!userRaw) {
    return { ok: false, error: "missing_user" };
  }

  try {
    const parsed = JSON.parse(userRaw) as VerifiedTgUser;
    const id = Number(parsed?.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return { ok: false, error: "invalid_user" };
    }
    return { ok: true, user: { ...parsed, id }, authDate };
  } catch {
    return { ok: false, error: "invalid_user_json" };
  }
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405, corsHeaders);
  }

  try {
    const botToken = (Deno.env.get("TELEGRAM_BOT_TOKEN") || "").trim();
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!botToken || !supabaseUrl || !serviceRoleKey) {
      console.error("[telegram-webapp-auth] missing required environment variables");
      return jsonResponse({ error: "server_misconfigured" }, 500, corsHeaders);
    }

    const body = await req.json().catch(() => null);
    const initData = typeof body?.initData === "string" ? body.initData.trim() : "";
    const action = typeof body?.action === "string" ? body.action.trim() : "auth";

    const verified = await verifyTelegramInitData(initData, botToken);
    if (!verified.ok) {
      return jsonResponse({ error: verified.error }, 401, corsHeaders);
    }

    const tgUser = verified.user;
    const tgLang = normalizeLang(tgUser.language_code, "en");

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const clientIp = extractClientIp(req) || "unknown";
    const rlSubject = `${tgUser.id}:${await sha256Hex(`tg-webapp:${clientIp}`)}`;
    const { data: rlAllowed, error: rlErr } = await admin.rpc("check_and_log_rate_limit", {
      p_bucket: "telegram_webapp_auth",
      p_subject: rlSubject,
      p_limit: 12,
      p_window: "00:05:00",
    });
    if (rlErr) {
      console.error("[telegram-webapp-auth] rate limit check failed:", rlErr.message);
      return jsonResponse({ error: "service_unavailable" }, 503, corsHeaders);
    }
    if (rlAllowed === false) {
      return jsonResponse({ error: "rate_limited" }, 429, corsHeaders);
    }

    // Optional action: "link" — binds verified telegram_chat_id to currently signed-in Valuon user
    if (action === "link") {
      const authHeader = req.headers.get("authorization") || req.headers.get("Authorization") || "";
      const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();
      if (!jwt) {
        return jsonResponse({ error: "unauthorized" }, 401, corsHeaders);
      }
      const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
      if (userErr || !userData?.user?.id) {
        return jsonResponse({ error: "unauthorized" }, 401, corsHeaders);
      }
      const userId = userData.user.id;

      const { data: existingOwner, error: existingErr } = await admin
        .from("profiles")
        .select("id")
        .eq("telegram_chat_id", tgUser.id)
        .neq("id", userId)
        .limit(1)
        .maybeSingle();

      if (existingErr) {
        console.error("[telegram-webapp-auth] link conflict check error:", existingErr.message);
        return jsonResponse({ error: "db_error" }, 500, corsHeaders);
      }

      if (existingOwner?.id) {
        return jsonResponse({ error: "telegram_taken" }, 409, corsHeaders);
      }

      const { error: updErr } = await admin
        .from("profiles")
        .upsert(
          {
            id: userId,
            telegram_chat_id: tgUser.id,
            telegram_lang: tgLang,
            telegram_alerts: true,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "id" },
        );

      if (updErr) {
        console.error("[telegram-webapp-auth] link upsert error:", updErr.message);
        return jsonResponse({ error: "db_error" }, 500, corsHeaders);
      }
      return jsonResponse({ ok: true, linked: true, telegram_chat_id: tgUser.id }, 200, corsHeaders);
    }

    // Default action: "auth" — look up linked profile by telegram_chat_id
    const { data: profile, error: lookupErr } = await admin
      .from("profiles")
      .select("id, telegram_lang")
      .eq("telegram_chat_id", tgUser.id)
      .order("phone_verified", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lookupErr) {
      console.error("[telegram-webapp-auth] profile lookup error:", lookupErr.message);
      return jsonResponse({ error: "server_error" }, 500, corsHeaders);
    }

    if (!profile?.id) {
      return jsonResponse(
        {
          linked: false,
          lang: tgLang,
          telegramUser: {
            id: tgUser.id,
            first_name: tgUser.first_name || "",
            username: tgUser.username || "",
          },
        },
        200,
        corsHeaders,
      );
    }

    const { data: authUserRes, error: authUserErr } = await admin.auth.admin.getUserById(profile.id);
    const email = authUserRes?.user?.email ? String(authUserRes.user.email).trim().toLowerCase() : "";
    if (authUserErr || !email) {
      console.error("[telegram-webapp-auth] getUserById failed:", authUserErr?.message);
      return jsonResponse({ linked: false, lang: tgLang }, 200, corsHeaders);
    }

    const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email,
    });

    const tokenHash = linkData?.properties?.hashed_token;
    if (linkErr || !tokenHash) {
      console.error("[telegram-webapp-auth] generateLink failed:", linkErr?.message);
      return jsonResponse({ error: "session_create_failed" }, 500, corsHeaders);
    }

    return jsonResponse(
      {
        linked: true,
        token_hash: tokenHash,
        lang: normalizeLang(profile.telegram_lang || tgLang, "en"),
      },
      200,
      corsHeaders,
    );
  } catch (err) {
    console.error("[telegram-webapp-auth] unexpected error:", err);
    return jsonResponse({ error: "server_error" }, 500, corsHeaders);
  }
});
