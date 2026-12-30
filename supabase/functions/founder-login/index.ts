// supabase/functions/founder-login/index.ts
//
// First-step login endpoint for the closed Founder Cabinet (/founder).
// Enforces on EVERY request:
//   1. Strict CORS allowlist (POST + OPTIONS only), Cache-Control: no-store.
//   2. All 4 founder secrets must be configured (fail-closed if any is missing/invalid):
//      VALUON_FOUNDER_USERNAME, VALUON_FOUNDER_EMAIL,
//      VALUON_FOUNDER_USER_ID, VALUON_FOUNDER_TOTP_FACTOR_ID.
//   3. Distributed Postgres rate limiting with pg_advisory_xact_lock
//      (per-IP + global founder bucket) to resist concurrent bursts across instances.
//   4. Constant-time username check + padded failure timing so wrong username and
//      wrong password return the exact same error ("invalid_credentials").
//   5. Signs in via Supabase Auth using the anon key and server-side email.
//   6. Verifies returned user.id === VALUON_FOUNDER_USER_ID; if mismatched,
//      revokes the created session immediately and returns invalid_credentials.
//   7. Never logs credentials, tokens, request bodies, or secrets.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { extractClientIp } from "../_shared/ip.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_AUTH_FAIL_MS = 350;
const RATE_LIMIT_WINDOW = "00:15:00";
const IP_RATE_LIMIT = 10;
const GLOBAL_RATE_LIMIT = 25;

function jsonResp(
  req: Request,
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): Response {
  const cors = buildCorsHeaders(req);
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
      "Pragma": "no-cache",
      "Vary": "Origin",
      ...(extraHeaders || {}),
    },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0 && ab.length > 0;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function padAuthFailureTiming(startedAt: number): Promise<void> {
  const jitter = Math.floor(Math.random() * 60);
  const elapsed = Date.now() - startedAt;
  const remaining = MIN_AUTH_FAIL_MS + jitter - elapsed;
  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...buildCorsHeaders(req),
        "Cache-Control": "no-store, no-cache, must-revalidate, private",
      },
    });
  }
  if (req.method !== "POST") {
    return jsonResp(req, 405, { error: "method_not_allowed" });
  }

  const startedAt = Date.now();

  // 1. Fail-closed if any founder auth secret is missing or malformed
  const founderUsername = (Deno.env.get("VALUON_FOUNDER_USERNAME") || "").trim();
  const founderEmail = (Deno.env.get("VALUON_FOUNDER_EMAIL") || "").trim().toLowerCase();
  const founderUserId = (Deno.env.get("VALUON_FOUNDER_USER_ID") || "").trim();
  const founderTotpFactorId = (Deno.env.get("VALUON_FOUNDER_TOTP_FACTOR_ID") || "").trim();

  if (
    !founderUsername ||
    !EMAIL_RE.test(founderEmail) ||
    !UUID_RE.test(founderUserId) ||
    !UUID_RE.test(founderTotpFactorId)
  ) {
    console.error("[founder-login] Founder auth configuration is incomplete or invalid");
    return jsonResp(req, 503, { error: "founder_auth_not_configured" });
  }

  const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").trim();
  const anonKey = (Deno.env.get("SUPABASE_ANON_KEY") || "").trim();
  const serviceKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "").trim();
  if (!supabaseUrl || !anonKey || !serviceKey) {
    console.error("[founder-login] Supabase environment variables missing");
    return jsonResp(req, 500, { error: "internal_error" });
  }

  // 2. Distributed rate limiting (serialized via pg_advisory_xact_lock in Postgres)
  const serviceClient = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const clientIp = extractClientIp(req) || "unknown";
  const ipHash = await sha256Hex(`founder-login:${clientIp}`);

  const [{ data: ipAllowed, error: ipRlErr }, { data: globalAllowed, error: globalRlErr }] =
    await Promise.all([
      serviceClient.rpc("check_and_log_rate_limit", {
        p_bucket: "founder_login_ip",
        p_subject: ipHash,
        p_limit: IP_RATE_LIMIT,
        p_window: RATE_LIMIT_WINDOW,
      }),
      serviceClient.rpc("check_and_log_rate_limit", {
        p_bucket: "founder_login_global",
        p_subject: "founder",
        p_limit: GLOBAL_RATE_LIMIT,
        p_window: RATE_LIMIT_WINDOW,
      }),
    ]);

  if (ipRlErr || globalRlErr) {
    console.error("[founder-login] Rate limit check failed");
    return jsonResp(req, 503, { error: "service_unavailable" });
  }

  if (ipAllowed === false || globalAllowed === false) {
    return jsonResp(req, 429, { error: "rate_limited" }, { "Retry-After": "900" });
  }

  // 3. Parse request body safely (never log payload)
  let rawUsername = "";
  let password = "";
  let captchaToken = "";
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      await padAuthFailureTiming(startedAt);
      return jsonResp(req, 401, { error: "invalid_credentials" });
    }
    const body = parsed as Record<string, unknown>;
    rawUsername = typeof body.username === "string" ? body.username.trim() : "";
    password = typeof body.password === "string" ? body.password : "";
    captchaToken = typeof body.captchaToken === "string" ? body.captchaToken.trim() : "";
  } catch {
    await padAuthFailureTiming(startedAt);
    return jsonResp(req, 401, { error: "invalid_credentials" });
  }

  const allowNoCaptcha = Deno.env.get("ALLOW_NO_CAPTCHA") === "true";
  if (!captchaToken && !allowNoCaptcha) {
    return jsonResp(req, 400, { error: "captcha_failed" });
  }

  if (
    rawUsername.length < 1 ||
    rawUsername.length > 128 ||
    password.length < 1 ||
    password.length > 256
  ) {
    await padAuthFailureTiming(startedAt);
    return jsonResp(req, 401, { error: "invalid_credentials" });
  }

  // 4. Constant-time username match; wrong username never calls Supabase Auth
  const usernameOk = timingSafeEqual(rawUsername.toLowerCase(), founderUsername.toLowerCase());
  if (!usernameOk) {
    await padAuthFailureTiming(startedAt);
    return jsonResp(req, 401, { error: "invalid_credentials" });
  }

  // 5. Authenticate via Supabase Auth using anon key + server-side email + Turnstile captchaToken
  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const signInOpts = captchaToken ? { captchaToken } : undefined;
  const { data: signInData, error: signInError } = await authClient.auth.signInWithPassword({
    email: founderEmail,
    password,
    options: signInOpts,
  });

  if (signInError || !signInData?.session?.access_token || !signInData?.user?.id) {
    const msg = String(signInError?.message || "").toLowerCase();
    if (msg.includes("captcha")) {
      return jsonResp(req, 400, { error: "captcha_failed" });
    }
    if (msg.includes("rate limit") || signInError?.status === 429) {
      return jsonResp(req, 429, { error: "rate_limited" }, { "Retry-After": "900" });
    }
    await padAuthFailureTiming(startedAt);
    return jsonResp(req, 401, { error: "invalid_credentials" });
  }

  // 6. Verify authenticated UUID matches VALUON_FOUNDER_USER_ID; revoke stray session on mismatch
  const returnedUserId = String(signInData.user.id).trim().toLowerCase();
  if (!timingSafeEqual(returnedUserId, founderUserId.toLowerCase())) {
    try {
      await authClient.auth.signOut({ scope: "local" });
    } catch {
      // ignore
    }
    try {
      const adminAuth = serviceClient.auth as unknown as {
        admin?: { signOut?: (jwt: string, scope?: string) => Promise<unknown> };
      };
      if (typeof adminAuth.admin?.signOut === "function") {
        await adminAuth.admin.signOut(signInData.session.access_token, "local");
      }
    } catch {
      // ignore
    }
    console.error("[founder-login] Authenticated user UUID does not match VALUON_FOUNDER_USER_ID");
    await padAuthFailureTiming(startedAt);
    return jsonResp(req, 401, { error: "invalid_credentials" });
  }

  // 7. Return only the minimal session tokens required by founderSupabase.auth.setSession()
  const { access_token, refresh_token, expires_at, expires_in, token_type } = signInData.session;
  return jsonResp(req, 200, {
    ok: true,
    session: {
      access_token,
      refresh_token,
      expires_at,
      expires_in,
      token_type,
    },
  });
});
