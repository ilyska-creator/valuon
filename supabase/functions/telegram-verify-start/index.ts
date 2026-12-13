import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildCorsHeaders, sanitizeReturnOrigin } from "../_shared/cors.ts";
import { normalizeLang } from "../_shared/i18n.ts";

function json(data: unknown, status: number, corsHeaders: Record<string, string>) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function generateToken(bytesLen = 24): string {
  const bytes = new Uint8Array(bytesLen);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

const EXPIRED_TOKEN_GRACE_MS = 15 * 60 * 1000;

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405, corsHeaders);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const botUsername = (Deno.env.get("TELEGRAM_BOT_USERNAME") || "Valuonbot").replace(/^@/, "");

    const authHeader = req.headers.get("Authorization") || "";
    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: userErr } = await userClient.auth.getUser();
    if (userErr || !user) {
      return json({ error: "unauthorized" }, 401, corsHeaders);
    }

    let lang = "en";
    // Derive return_origin strictly from the HTTP Origin header (never body.origin)
    // and validate against the exact production domain allowlist.
    const returnOrigin = sanitizeReturnOrigin(req.headers.get("origin"));
    try {
      const body = await req.json();
      if (body?.lang) lang = normalizeLang(body.lang, "en");
    } catch { /* optional body */ }

    const admin = createClient(supabaseUrl, supabaseServiceKey);

    const { data: rlAllowed, error: rlErr } = await admin.rpc("check_and_log_rate_limit", {
      p_bucket: "telegram_verify_start",
      p_subject: user.id,
      p_limit: 10,
      p_window: "00:10:00",
    });
    if (rlErr) {
      console.error("[telegram-verify-start] rate limit check failed:", rlErr.message);
      return json({ error: "service_unavailable" }, 503, corsHeaders);
    }
    if (rlAllowed === false) {
      return json({ error: "rate_limited" }, 429, corsHeaders);
    }

    const cleanupCutoffIso = new Date(Date.now() - EXPIRED_TOKEN_GRACE_MS).toISOString();

    // Clean up only tokens expired > 15m ago so other users' active UI pollers still see 'expired'
    await admin.from("telegram_verify_tokens").delete().lt("expires_at", cleanupCutoffIso);
    await admin
      .from("telegram_verify_tokens")
      .delete()
      .eq("user_id", user.id)
      .is("used_at", null);

    const token = generateToken(24);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    // Try inserting with return_origin; fall back gracefully if column not yet migrated
    let { error: insertErr } = await admin
      .from("telegram_verify_tokens")
      .insert({
        token,
        user_id: user.id,
        lang,
        return_origin: returnOrigin,
        expires_at: expiresAt,
      });

    if (insertErr && String(insertErr.code || "") === "42703") {
      const fallback = await admin
        .from("telegram_verify_tokens")
        .insert({
          token,
          user_id: user.id,
          lang,
          expires_at: expiresAt,
        });
      insertErr = fallback.error;
    }

    if (insertErr) {
      console.error("[telegram-verify-start] insert error:", insertErr);
      return json({ error: "token_create_failed" }, 500, corsHeaders);
    }

    return json({
      url: `https://t.me/${botUsername}?start=${token}`,
      expires_at: expiresAt,
    }, 200, corsHeaders);
  } catch (err) {
    console.error("[telegram-verify-start] error:", err);
    return json({ error: "internal_error" }, 500, corsHeaders);
  }
});
