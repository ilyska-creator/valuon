// supabase/functions/founder-api/index.ts
//
// Closed Founder Cabinet API (/founder).
// Enforces on EVERY request:
//   1. VALUON_FOUNDER_USER_ID and VALUON_FOUNDER_TOTP_FACTOR_ID env vars are valid UUIDs (fail-closed).
//   2. Valid Supabase Auth user JWT verified server-side via auth.getUser(jwt).
//   3. Verified user.id and JWT sub match VALUON_FOUNDER_USER_ID (constant-time compare).
//   4. Authoritative server-side factor list check via auth.admin.mfa.listFactors({ userId }):
//      the pinned VALUON_FOUNDER_TOTP_FACTOR_ID must exist with factor_type === "totp" and status === "verified".
//   5. For data/session actions:
//      - JWT assurance level is aal2 AND amr proves TOTP method was used.
//      - Active session_id is bound to VALUON_FOUNDER_TOTP_FACTOR_ID in public.founder_verified_sessions
//        (created only by server-side verify_totp against the pinned factor).
//   6. Cache-Control: no-store on every response; never logs codes, tokens, or secrets.
//   7. Never exposes ip_hash, raw pricelist_path, or secrets to the browser.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { extractClientIp } from "../_shared/ip.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOTP_CODE_RE = /^\d{6}$/;
const ALLOWED_STATUSES = new Set(["new", "contacted", "imported", "archived"]);
const ALLOWED_LINKED_FILTERS = new Set(["all", "linked", "unlinked"]);
const ALLOWED_DAYS = new Set([0, 7, 30, 90]);
const PRICELIST_SIGNED_URL_TTL_SECONDS = 60;
const VERIFIED_SESSION_TTL_SECONDS = 43200; // 12 hours max
const TOTP_RL_WINDOW = "00:15:00";
const TOTP_IP_LIMIT = 10;
const TOTP_GLOBAL_LIMIT = 15;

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
      "Vary": "Origin, Authorization",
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

function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  const parts = jwt.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    let b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const rem = b64.length % 4;
    if (rem > 0) b64 += "=".repeat(4 - rem);
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

interface VerifiedClaims {
  aal: string;
  sub: string;
  sessionId: string;
  amr: unknown[];
}

async function extractClaims(
  userClient: ReturnType<typeof createClient>,
  jwt: string,
): Promise<VerifiedClaims | null> {
  let claims: Record<string, unknown> | null = null;
  const authApi = userClient.auth as unknown as {
    getClaims?: (token?: string) => Promise<{ data?: { claims?: Record<string, unknown> }; error?: unknown }>;
  };
  if (typeof authApi.getClaims === "function") {
    try {
      const { data: claimsData, error: claimsErr } = await authApi.getClaims(jwt);
      if (!claimsErr && claimsData?.claims && typeof claimsData.claims === "object") {
        claims = claimsData.claims;
      }
    } catch {
      // Fallback to payload decoded from the already getUser()-verified JWT
    }
  }
  if (!claims) {
    claims = decodeJwtPayload(jwt);
  }
  if (!claims) return null;

  return {
    aal: String(claims.aal || "").trim().toLowerCase(),
    sub: String(claims.sub || "").trim().toLowerCase(),
    sessionId: String(claims.session_id || "").trim().toLowerCase(),
    amr: Array.isArray(claims.amr) ? claims.amr : [],
  };
}

function hasTotpAmr(amr: unknown[]): boolean {
  return amr.some((entry) => {
    if (typeof entry === "string") return entry.trim().toLowerCase() === "totp";
    if (entry && typeof entry === "object") {
      const method = String((entry as Record<string, unknown>).method || "").trim().toLowerCase();
      return method === "totp";
    }
    return false;
  });
}

function hasPinnedVerifiedTotpFactor(factors: unknown, pinnedFactorId: string): boolean {
  if (!Array.isArray(factors) || factors.length === 0) return false;
  const target = pinnedFactorId.toLowerCase();
  return factors.some((f) => {
    if (!f || typeof f !== "object") return false;
    const rec = f as Record<string, unknown>;
    const id = String(rec.id || "").trim().toLowerCase();
    const factorType = String(rec.factor_type || "").trim().toLowerCase();
    const status = String(rec.status || "").trim().toLowerCase();
    return factorType === "totp" && status === "verified" && timingSafeEqual(id, target);
  });
}

function isSafePricelistPath(leadId: string, storagePath: string): boolean {
  if (!storagePath || storagePath.includes("..") || storagePath.includes("\\")) {
    return false;
  }
  return storagePath.toLowerCase().startsWith(`${leadId.toLowerCase()}/`);
}

function stripForbiddenFields<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripForbiddenFields(item)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "ip_hash" || k === "pricelist_path") continue;
      out[k] = stripForbiddenFields(v);
    }
    return out as T;
  }
  return value;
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

  // 1. Fail-closed if VALUON_FOUNDER_USER_ID or VALUON_FOUNDER_TOTP_FACTOR_ID is missing or malformed
  const founderUserId = (Deno.env.get("VALUON_FOUNDER_USER_ID") || "").trim();
  const founderTotpFactorId = (Deno.env.get("VALUON_FOUNDER_TOTP_FACTOR_ID") || "").trim();
  const founderUsername = (Deno.env.get("VALUON_FOUNDER_USERNAME") || "").trim();
  if (!UUID_RE.test(founderUserId) || !UUID_RE.test(founderTotpFactorId)) {
    console.error("[founder-api] Founder auth configuration is missing or invalid");
    return jsonResp(req, 403, { error: "forbidden" });
  }

  const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").trim();
  const anonKey = (Deno.env.get("SUPABASE_ANON_KEY") || "").trim();
  const serviceKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "").trim();
  if (!supabaseUrl || !anonKey || !serviceKey) {
    console.error("[founder-api] Supabase environment variables missing");
    return jsonResp(req, 500, { error: "internal_error" });
  }

  // 2. Require Bearer JWT
  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return jsonResp(req, 401, { error: "unauthorized" });
  }
  const jwt = authHeader.slice(7).trim();
  if (!jwt) {
    return jsonResp(req, 401, { error: "unauthorized" });
  }

  // 3. Verify JWT against Supabase Auth server (confirms signature, expiry, and live session)
  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });

  const { data: userData, error: userErr } = await userClient.auth.getUser(jwt);
  if (userErr || !userData?.user?.id) {
    return jsonResp(req, 401, { error: "unauthorized" });
  }
  const user = userData.user;
  const userIdLower = String(user.id).trim().toLowerCase();

  // 4. Verify confirmed UUID matches VALUON_FOUNDER_USER_ID
  if (!timingSafeEqual(userIdLower, founderUserId.toLowerCase())) {
    return jsonResp(req, 403, { error: "forbidden" });
  }

  // 5. Extract and validate claims (sub must match user.id, session_id must be valid UUID)
  const claims = await extractClaims(userClient, jwt);
  if (!claims || !claims.sub || !timingSafeEqual(claims.sub, userIdLower)) {
    return jsonResp(req, 401, { error: "unauthorized" });
  }
  if (!UUID_RE.test(claims.sessionId)) {
    return jsonResp(req, 401, { error: "unauthorized" });
  }

  // 6. Parse request payload
  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResp(req, 400, { error: "bad_request" });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResp(req, 400, { error: "bad_request" });
  }

  const action = String(body.action || "").trim();
  if (!action) {
    return jsonResp(req, 400, { error: "missing_action" });
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 7. Explicit logout: revoke server-side verified session binding even if aal1
  if (action === "logout") {
    try {
      await admin.rpc("founder_revoke_verified_session", {
        p_session_id: claims.sessionId,
        p_user_id: founderUserId,
      });
    } catch {
      console.error("[founder-api] logout revoke error");
    }
    return jsonResp(req, 200, { ok: true });
  }

  // 8. Authoritative server-side factor list check via Supabase Auth Admin MFA API.
  //    Never skip when user.factors is missing/null/malformed.
  if (user.factors !== undefined && !Array.isArray(user.factors)) {
    return jsonResp(req, 403, { error: "mfa_required", mfa_configured: false });
  }

  let authoritativeFactors: unknown = null;
  try {
    const adminMfa = (admin.auth as unknown as {
      admin?: {
        mfa?: {
          listFactors?: (params: { userId: string }) => Promise<{
            data?: { factors?: unknown };
            error?: unknown;
          }>;
        };
      };
    }).admin?.mfa;

    if (typeof adminMfa?.listFactors !== "function") {
      console.error("[founder-api] admin.mfa.listFactors unavailable");
      return jsonResp(req, 503, { error: "mfa_check_unavailable" });
    }

    const { data: factorsData, error: factorsErr } = await adminMfa.listFactors({
      userId: founderUserId,
    });
    if (factorsErr || !factorsData || !Array.isArray(factorsData.factors)) {
      console.error("[founder-api] Failed to fetch authoritative MFA factors");
      return jsonResp(req, 503, { error: "mfa_check_unavailable" });
    }
    authoritativeFactors = factorsData.factors;
  } catch {
    console.error("[founder-api] Exception while fetching authoritative MFA factors");
    return jsonResp(req, 503, { error: "mfa_check_unavailable" });
  }

  // Both authoritative server factor list (and user.factors if provided) must confirm pinned verified TOTP
  const pinnedOkServer = hasPinnedVerifiedTotpFactor(authoritativeFactors, founderTotpFactorId);
  const pinnedOkUser = user.factors === undefined
    ? true
    : hasPinnedVerifiedTotpFactor(user.factors, founderTotpFactorId);

  if (!pinnedOkServer || !pinnedOkUser) {
    return jsonResp(req, 403, { error: "mfa_required", mfa_configured: false });
  }

  // 9. Server-side pinned TOTP verification for the current founder session
  if (action === "verify_totp") {
    const clientIp = extractClientIp(req) || "unknown";
    const ipHash = await sha256Hex(`founder-totp:${clientIp}`);

    const [{ data: ipAllowed, error: ipRlErr }, { data: globalAllowed, error: globalRlErr }] =
      await Promise.all([
        admin.rpc("check_and_log_rate_limit", {
          p_bucket: "founder_totp_ip",
          p_subject: ipHash,
          p_limit: TOTP_IP_LIMIT,
          p_window: TOTP_RL_WINDOW,
        }),
        admin.rpc("check_and_log_rate_limit", {
          p_bucket: "founder_totp_global",
          p_subject: founderUserId.toLowerCase(),
          p_limit: TOTP_GLOBAL_LIMIT,
          p_window: TOTP_RL_WINDOW,
        }),
      ]);

    if (ipRlErr || globalRlErr) {
      console.error("[founder-api] TOTP rate limit check failed");
      return jsonResp(req, 503, { error: "service_unavailable" });
    }
    if (ipAllowed === false || globalAllowed === false) {
      return jsonResp(req, 429, { error: "rate_limited" }, { "Retry-After": "900" });
    }

    const code = String(body.code || "").replace(/\s+/g, "");
    if (!TOTP_CODE_RE.test(code)) {
      return jsonResp(req, 400, { error: "invalid_totp_code" });
    }

    const mfaApi = userClient.auth.mfa as unknown as {
      challenge?: (p: { factorId: string }) => Promise<{ data?: { id?: string }; error?: { status?: number; message?: string } | null }>;
      verify?: (p: { factorId: string; challengeId: string; code: string }) => Promise<{ data?: Record<string, unknown>; error?: { status?: number; message?: string } | null }>;
      challengeAndVerify?: (p: { factorId: string; code: string }) => Promise<{ data?: Record<string, unknown>; error?: { status?: number; message?: string } | null }>;
    };

    let verifiedData: Record<string, unknown> | null = null;
    let verifyErr: { status?: number; message?: string } | null = null;

    if (typeof mfaApi.challengeAndVerify === "function") {
      const res = await mfaApi.challengeAndVerify({
        factorId: founderTotpFactorId,
        code,
      });
      verifiedData = res.data || null;
      verifyErr = res.error || null;
    } else if (typeof mfaApi.challenge === "function" && typeof mfaApi.verify === "function") {
      const ch = await mfaApi.challenge({ factorId: founderTotpFactorId });
      if (ch.error || !ch.data?.id) {
        verifyErr = ch.error || { message: "challenge_failed" };
      } else {
        const vr = await mfaApi.verify({
          factorId: founderTotpFactorId,
          challengeId: ch.data.id,
          code,
        });
        verifiedData = vr.data || null;
        verifyErr = vr.error || null;
      }
    } else {
      console.error("[founder-api] Supabase MFA client API unavailable");
      return jsonResp(req, 500, { error: "internal_error" });
    }

    if (verifyErr || !verifiedData) {
      const msg = String(verifyErr?.message || "").toLowerCase();
      if (verifyErr?.status === 429 || msg.includes("rate limit")) {
        return jsonResp(req, 429, { error: "rate_limited" }, { "Retry-After": "900" });
      }
      return jsonResp(req, 401, { error: "invalid_totp_code" });
    }

    const accessToken = String(verifiedData.access_token || "").trim();
    const refreshToken = String(verifiedData.refresh_token || "").trim();
    if (!accessToken || !refreshToken) {
      return jsonResp(req, 500, { error: "mfa_session_failed" });
    }

    // Confirm the newly issued JWT is aal2, belongs to founderUserId, and carries a valid session_id
    const newClaims = decodeJwtPayload(accessToken);
    const newSub = String(newClaims?.sub || "").trim().toLowerCase();
    const newAal = String(newClaims?.aal || "").trim().toLowerCase();
    const newSessionId = String(newClaims?.session_id || claims.sessionId).trim().toLowerCase();
    const newAmr = Array.isArray(newClaims?.amr) ? newClaims.amr : [];

    if (
      !timingSafeEqual(newSub, founderUserId.toLowerCase()) ||
      newAal !== "aal2" ||
      !hasTotpAmr(newAmr) ||
      !UUID_RE.test(newSessionId)
    ) {
      return jsonResp(req, 403, { error: "mfa_required", mfa_configured: true });
    }

    const { error: recordErr } = await admin.rpc("founder_record_verified_session", {
      p_session_id: newSessionId,
      p_user_id: founderUserId,
      p_factor_id: founderTotpFactorId,
      p_ttl_seconds: VERIFIED_SESSION_TTL_SECONDS,
    });
    if (recordErr) {
      console.error("[founder-api] Failed to record verified founder session");
      return jsonResp(req, 500, { error: "mfa_session_failed" });
    }

    return jsonResp(req, 200, {
      ok: true,
      session: {
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_at: verifiedData.expires_at ?? null,
        expires_in: verifiedData.expires_in ?? null,
        token_type: verifiedData.token_type ?? "bearer",
      },
    });
  }

  // 10. All remaining actions require:
  //     (a) JWT aal === "aal2"
  //     (b) JWT amr proves TOTP method
  //     (c) Active session_id is server-bound to VALUON_FOUNDER_TOTP_FACTOR_ID
  if (claims.aal !== "aal2" || !hasTotpAmr(claims.amr)) {
    return jsonResp(req, 403, { error: "mfa_required", mfa_configured: true });
  }

  const { data: sessionBound, error: sessionBoundErr } = await admin.rpc(
    "founder_check_verified_session",
    {
      p_session_id: claims.sessionId,
      p_user_id: founderUserId,
      p_factor_id: founderTotpFactorId,
    },
  );
  if (sessionBoundErr) {
    console.error("[founder-api] Failed to check founder verified session");
    return jsonResp(req, 503, { error: "mfa_check_unavailable" });
  }
  if (sessionBound !== true) {
    return jsonResp(req, 403, { error: "mfa_required", mfa_configured: true });
  }

  if (action === "session") {
    return jsonResp(req, 200, {
      ok: true,
      founder: {
        id: user.id,
        username: founderUsername || null,
        aal: "aal2",
      },
    });
  }

  try {
    if (action === "prospects") {
      const { data, error } = await admin.rpc("founder_prospect_list");
      if (error || !Array.isArray(data)) return jsonResp(req, 500, { error: "query_failed" });
      return jsonResp(req, 200, { ok: true, items: data });
    }
    if (action === "save_prospects") {
      const changes = body.changes;
      const invalid = () => jsonResp(req, 400, { error: "invalid_changes" });
      if (!Array.isArray(changes) || !changes.length || changes.length > 500 ||
          JSON.stringify(changes).length > 2_000_000) return invalid();
      const batch = new Map();
      for (const row of changes) {
        if (!row || typeof row.id !== "string" || !row.id || row.id.length > 256 ||
            batch.has(row.id) || !Number.isSafeInteger(row.revision) || row.revision < 0 ||
            (row.shop_id !== null && (typeof row.shop_id !== "string" || !UUID_RE.test(row.shop_id)))) return invalid();
        const p = row.progress;
        if (!p || typeof p !== "object" || Array.isArray(p) ||
            !Number.isSafeInteger(p.updated) || p.updated < 0 ||
            !Number.isInteger(p.status ?? 0) || (p.status ?? 0) < 0 || p.status > 9 ||
            !Number.isInteger(p.via ?? 0) || (p.via ?? 0) < 0 || p.via > 5 ||
            !Array.isArray(p.history ?? []) || (p.history ?? []).some((h: {time: number; s: string}) =>
              !h || !Number.isSafeInteger(h.time) || typeof h.s !== "string") ||
            Object.entries(p).some(([k,v]) => !["history","via","status","updated"].includes(k) &&
              (typeof v !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(k)))) return invalid();
        batch.set(row.id, { ...row, resume: row.resume === true, enroll: row.enroll === true });
      }
      const { data, error } = await admin.rpc("founder_prospect_save", { p_changes: Object.fromEntries(batch) });
      if (error) return jsonResp(req, 400, { error: "update_failed" });
      if (data !== true) return jsonResp(req, 409, { error: "stale_prospect" });
      return jsonResp(req, 200, { ok: true });
    }

    const includeTests = body.include_tests === true;
    if (action === "overview" || action === "directory" || action === "business") {
      const id = String(body.id || "");
      if (action === "business" && !UUID_RE.test(id)) return jsonResp(req, 400, { error: "invalid_shop_id" });
      const { data, error } = action === "overview"
        ? await admin.rpc("founder_overview", { p_include_tests: includeTests })
        : action === "business"
        ? await admin.rpc("founder_business", { p_id: id })
        : await admin.rpc("founder_directory_page", {
          p_query: String(body.search || "").slice(0, 120),
          p_filter: String(body.filter || "all").slice(0, 32),
          p_page: Math.min(100000, Math.max(1, Math.floor(Number(body.page) || 1))),
          p_include_tests: includeTests,
          p_pilots: body.pilots === true,
        });
      if (error) return jsonResp(req, 500, { error: "query_failed" });
      if (!data) return jsonResp(req, 404, { error: "shop_not_found" });
      return jsonResp(req, 200, stripForbiddenFields({ ok: true, ...data }));
    }

    if (["save_business", "create_lead", "save_lead", "complete_task"].includes(action)) {
      const id = String(body.id || "");
      const followAt = String(body.follow_at || "");
      const task = String(body.follow_action || "").trim();
      const email = String(body.email || "").trim();
      const notes = String(body.notes ?? "");
      const name = String(body.name || "").trim();
      const channel = String(body.channel || "unknown");
      if (!UUID_RE.test(id) || notes.length > 4000 || task.length > 240 ||
        !/^[a-z0-9_-]{1,40}$/.test(channel) || Boolean(followAt) !== Boolean(task) ||
        (followAt && !Number.isFinite(Date.parse(followAt))) ||
        (action === "save_lead" && !ALLOWED_STATUSES.has(String(body.status))) ||
        (action === "save_business" && (!["real", "qa", "internal", "demo"].includes(String(body.kind)) ||
          typeof body.direct_pilot !== "boolean")) ||
        (action === "complete_task" && (!task || !["lead", "shop"].includes(String(body.target)))) ||
        (action === "create_lead" && (!name || name.length > 160 || email.length > 254 ||
          (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))))) {
        return jsonResp(req, 400, { error: "invalid_input" });
      }
      const { data, error } = await admin.rpc("founder_manage", {
        p_action: action,
        p_data: { id, channel, notes, name, email, kind: body.kind, direct_pilot: body.direct_pilot,
          status: body.status, target: body.target, follow_at: followAt || null, follow_action: task || null },
      });
      if (error || !data) return jsonResp(req, 400, { error: "update_failed" });
      return jsonResp(req, 200, stripForbiddenFields({ ok: true, result: data }));
    }

    if (action === "list_leads") {
      const rawStatus = String(body.status || "all").trim().toLowerCase();
      const status = rawStatus === "all" || ALLOWED_STATUSES.has(rawStatus) ? rawStatus : "all";
      const rawLinked = String(body.linked || "all").trim().toLowerCase();
      const linked = ALLOWED_LINKED_FILTERS.has(rawLinked) ? rawLinked : "all";
      const search = String(body.search || "").trim().slice(0, 120);
      const page = Math.max(1, Math.floor(Number(body.page) || 1));
      const pageSize = Math.min(100, Math.max(1, Math.floor(Number(body.page_size) || 25)));

      const { data, error } = await admin.rpc("founder_scoped_leads", {
        p_include_tests: includeTests,
        p_status: status === "all" ? null : status,
        p_search: search || null,
        p_linked: linked,
        p_page: page,
        p_page_size: pageSize,
      });
      if (error) {
        console.error("[founder-api] list_leads error");
        return jsonResp(req, 500, { error: "query_failed" });
      }
      return jsonResp(req, 200, stripForbiddenFields({ ok: true, ...(data as Record<string, unknown>) }));
    }

    if (action === "get_lead") {
      const leadId = String(body.lead_id || "").trim();
      if (!UUID_RE.test(leadId)) {
        return jsonResp(req, 400, { error: "invalid_lead_id" });
      }
      const { data, error } = await admin.rpc("founder_get_lead", { p_lead_id: leadId });
      if (error) {
        console.error("[founder-api] get_lead error");
        return jsonResp(req, 500, { error: "query_failed" });
      }
      if (!data) {
        return jsonResp(req, 404, { error: "lead_not_found" });
      }
      return jsonResp(req, 200, stripForbiddenFields({ ok: true, lead: data }));
    }

    if (action === "update_lead") {
      const leadId = String(body.lead_id || "").trim();
      if (!UUID_RE.test(leadId)) {
        return jsonResp(req, 400, { error: "invalid_lead_id" });
      }

      const setStatus = Object.prototype.hasOwnProperty.call(body, "status");
      let statusVal: string | null = null;
      if (setStatus) {
        statusVal = String(body.status || "").trim().toLowerCase();
        if (!ALLOWED_STATUSES.has(statusVal)) {
          return jsonResp(req, 400, { error: "invalid_status" });
        }
      }

      const setNotes = Object.prototype.hasOwnProperty.call(body, "founder_notes");
      let notesVal: string | null = null;
      if (setNotes) {
        notesVal = body.founder_notes === null ? null : String(body.founder_notes ?? "").slice(0, 4000);
      }

      const setLinkedShop = Object.prototype.hasOwnProperty.call(body, "linked_shop_id");
      let linkedShopId: string | null = null;
      if (setLinkedShop) {
        if (body.linked_shop_id === null || body.linked_shop_id === "") {
          linkedShopId = null;
        } else {
          const candidate = String(body.linked_shop_id).trim();
          if (!UUID_RE.test(candidate)) {
            return jsonResp(req, 400, { error: "invalid_shop_id" });
          }
          linkedShopId = candidate;
        }
      }

      if (!setStatus && !setNotes && !setLinkedShop) {
        return jsonResp(req, 400, { error: "no_fields_to_update" });
      }

      const { data, error } = await admin.rpc("founder_update_lead", {
        p_lead_id: leadId,
        p_set_status: setStatus,
        p_status: statusVal,
        p_set_founder_notes: setNotes,
        p_founder_notes: notesVal,
        p_set_linked_shop: setLinkedShop,
        p_linked_shop_id: linkedShopId,
      });

      if (error) {
        const msg = String(error.message || "");
        if (msg.includes("lead_not_found")) {
          return jsonResp(req, 404, { error: "lead_not_found" });
        }
        if (msg.includes("shop_not_found")) {
          return jsonResp(req, 404, { error: "shop_not_found" });
        }
        if (msg.includes("invalid_status")) {
          return jsonResp(req, 400, { error: "invalid_status" });
        }
        console.error("[founder-api] update_lead error");
        return jsonResp(req, 500, { error: "update_failed" });
      }

      return jsonResp(req, 200, stripForbiddenFields({ ok: true, lead: data }));
    }

    if (action === "pricelist_download_url") {
      const leadId = String(body.lead_id || "").trim();
      if (!UUID_RE.test(leadId)) {
        return jsonResp(req, 400, { error: "invalid_lead_id" });
      }

      const { data, error } = await admin.rpc("founder_get_lead_pricelist", { p_lead_id: leadId });
      if (error) {
        console.error("[founder-api] pricelist lookup error");
        return jsonResp(req, 500, { error: "query_failed" });
      }
      const row = Array.isArray(data) ? data[0] : data;
      if (!row || !row.lead_id) {
        return jsonResp(req, 404, { error: "lead_not_found" });
      }
      const storagePath = String(row.pricelist_path || "").trim();
      if (!storagePath) {
        return jsonResp(req, 404, { error: "pricelist_not_found" });
      }
      if (!isSafePricelistPath(leadId, storagePath)) {
        console.warn("[founder-api] rejected unsafe pricelist_path");
        return jsonResp(req, 400, { error: "invalid_pricelist_path" });
      }

      const filename = String(row.pricelist_name || "pricelist").slice(0, 120);
      const { data: signed, error: signErr } = await admin.storage
        .from("lead-pricelists")
        .createSignedUrl(storagePath, PRICELIST_SIGNED_URL_TTL_SECONDS, {
          download: filename,
        });

      if (signErr || !signed?.signedUrl) {
        console.error("[founder-api] createSignedUrl error");
        return jsonResp(req, 500, { error: "signed_url_failed" });
      }

      return jsonResp(req, 200, {
        ok: true,
        url: signed.signedUrl,
        expires_in: PRICELIST_SIGNED_URL_TTL_SECONDS,
        filename,
      });
    }

    if (action === "search_shops") {
      const query = String(body.query || "").trim().slice(0, 120);
      const limit = Math.min(50, Math.max(1, Math.floor(Number(body.limit) || 20)));
      const { data, error } = await admin.rpc("founder_search_shops", {
        p_query: query,
        p_limit: limit,
      });
      if (error) {
        console.error("[founder-api] search_shops error");
        return jsonResp(req, 500, { error: "query_failed" });
      }
      return jsonResp(req, 200, stripForbiddenFields({ ok: true, ...(data as Record<string, unknown>) }));
    }

    if (action === "analytics") {
      const rawDays = Number(body.days ?? 30);
      const days = ALLOWED_DAYS.has(rawDays) ? rawDays : 30;
      const { data, error } = await admin.rpc("founder_analytics", { p_days: days, p_include_tests: includeTests });
      if (error) {
        console.error("[founder-api] analytics error");
        return jsonResp(req, 500, { error: "query_failed" });
      }
      return jsonResp(req, 200, stripForbiddenFields({ ok: true, analytics: data }));
    }

    return jsonResp(req, 400, { error: "unknown_action" });
  } catch {
    console.error("[founder-api] unhandled error");
    return jsonResp(req, 500, { error: "internal_error" });
  }
});
