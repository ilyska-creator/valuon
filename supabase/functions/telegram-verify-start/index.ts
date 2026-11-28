import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const DEFAULT_RETURN_ORIGIN = "https://valuon.online";

function sanitizeReturnOrigin(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_RETURN_ORIGIN;
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (
    trimmed === "https://valuon.online" ||
    trimmed === "https://www.valuon.online" ||
    trimmed === "https://valuon.vercel.app" ||
    trimmed === "https://valuon.app" ||
    /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(trimmed)
  ) {
    return trimmed;
  }
  return DEFAULT_RETURN_ORIGIN;
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function generateToken(bytesLen = 24): string {
  const bytes = new Uint8Array(bytesLen);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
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
      return json({ error: "unauthorized" }, 401);
    }

    let lang = "ru";
    let returnOrigin = sanitizeReturnOrigin(req.headers.get("origin"));
    try {
      const body = await req.json();
      if (body?.lang === "en") lang = "en";
      if (body?.origin) returnOrigin = sanitizeReturnOrigin(body.origin);
    } catch { /* optional body */ }

    const admin = createClient(supabaseUrl, supabaseServiceKey);
    const nowIso = new Date().toISOString();

    // Opportunistically clean up expired tokens and previous unused tokens for this user
    await admin.from("telegram_verify_tokens").delete().lt("expires_at", nowIso);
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
      return json({ error: "token_create_failed" }, 500);
    }

    return json({
      url: `https://t.me/${botUsername}?start=${token}`,
      expires_at: expiresAt,
    });
  } catch (err) {
    console.error("[telegram-verify-start] error:", err);
    return json({ error: "internal_error" }, 500);
  }
});
