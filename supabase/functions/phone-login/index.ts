// Supabase Edge Function: phone-login
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { extractClientIp } from "../_shared/ip.ts";

const E164_RE = /^\+[1-9]\d{6,14}$/;
const MIN_AUTH_FAIL_MS = 320;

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

async function padAuthFailureTiming(startedAt: number): Promise<void> {
  const jitter = Math.floor(Math.random() * 60);
  const elapsed = Date.now() - startedAt;
  const remaining = MIN_AUTH_FAIL_MS + jitter - elapsed;
  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }
}

async function verifyTurnstile(
  secret: string,
  token: string,
  remoteIp: string | null,
): Promise<boolean> {
  if (!token) return false;
  const form = new URLSearchParams();
  form.set("secret", secret);
  form.set("response", token);
  if (remoteIp) form.set("remoteip", remoteIp);

  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: form,
  });
  if (!res.ok) return false;
  const data = await res.json().catch(() => null);
  return Boolean(data?.success);
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405, corsHeaders);
  }

  const startedAt = Date.now();

  try {
    const payload = await req.json().catch(() => null);
    const rawPhone = typeof payload?.phone === "string" ? payload.phone.trim() : "";
    const password = typeof payload?.password === "string" ? payload.password : "";
    const captchaToken = typeof payload?.captchaToken === "string" ? payload.captchaToken.trim() : "";

    if (!E164_RE.test(rawPhone) || password.length < 1 || password.length > 256) {
      await padAuthFailureTiming(startedAt);
      return jsonResponse({ error: "invalid_credentials" }, 401, corsHeaders);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
      return jsonResponse({ error: "server_misconfigured" }, 500, corsHeaders);
    }

    const turnstileSecret = (Deno.env.get("TURNSTILE_SECRET_KEY") || "").trim();
    const allowNoCaptcha = Deno.env.get("ALLOW_NO_CAPTCHA") === "true";
    if (!captchaToken) {
      return jsonResponse({ error: "captcha_failed" }, 400, corsHeaders);
    }

    let forwardCaptchaToAuth = true;
    if (turnstileSecret) {
      const clientIp = extractClientIp(req);
      const captchaOk = await verifyTurnstile(turnstileSecret, captchaToken, clientIp);
      if (!captchaOk) {
        return jsonResponse({ error: "captcha_failed" }, 400, corsHeaders);
      }
      forwardCaptchaToAuth = false;
    } else if (!allowNoCaptcha) {
      console.error("[phone-login] TURNSTILE_SECRET_KEY is not configured");
      return jsonResponse({ error: "server_misconfigured" }, 500, corsHeaders);
    }

    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: profile, error: lookupError } = await serviceClient
      .from("profiles")
      .select("id")
      .eq("phone", rawPhone)
      .eq("phone_verified", true)
      .maybeSingle();

    if (lookupError) {
      console.error("[phone-login] profile lookup error:", lookupError.message);
      return jsonResponse({ error: "server_error" }, 500, corsHeaders);
    }

    let email = "";
    if (profile?.id) {
      const { data: authUser, error: authUserErr } = await serviceClient.auth.admin.getUserById(
        profile.id,
      );
      if (authUserErr) {
        console.error("[phone-login] getUserById error:", authUserErr.message);
      }
      email = authUser?.user?.email ? String(authUser.user.email).trim().toLowerCase() : "";
    }

    if (!email) {
      await padAuthFailureTiming(startedAt);
      return jsonResponse({ error: "invalid_credentials" }, 401, corsHeaders);
    }

    const authClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const signInOpts = forwardCaptchaToAuth && captchaToken
      ? { captchaToken }
      : undefined;

    const { data: signInData, error: signInError } = await authClient.auth.signInWithPassword({
      email,
      password,
      options: signInOpts,
    });

    if (signInError || !signInData?.session) {
      const msg = (signInError?.message || "").toLowerCase();
      if (msg.includes("captcha")) {
        return jsonResponse({ error: "captcha_failed" }, 400, corsHeaders);
      }
      if (msg.includes("rate limit") || signInError?.status === 429) {
        return jsonResponse({ error: "rate_limited" }, 429, corsHeaders);
      }
      await padAuthFailureTiming(startedAt);
      return jsonResponse({ error: "invalid_credentials" }, 401, corsHeaders);
    }

    const { access_token, refresh_token, expires_at, expires_in, token_type } = signInData.session;
    return jsonResponse(
      {
        session: {
          access_token,
          refresh_token,
          expires_at,
          expires_in,
          token_type,
        },
      },
      200,
      corsHeaders,
    );
  } catch (err) {
    console.error("[phone-login] unexpected error:", err);
    return jsonResponse({ error: "server_error" }, 500, corsHeaders);
  }
});
