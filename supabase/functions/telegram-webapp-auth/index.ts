// Supabase Edge Function: telegram-webapp-auth
// Verifies Telegram Mini App initData (HMAC-SHA256 with TELEGRAM_BOT_TOKEN)
// and exchanges a linked telegram_chat_id for a real Supabase Auth session (via magiclink token_hash).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { normalizeLang } from "../_shared/i18n.ts";
import { findOrCreateTelegramAccount } from "../_shared/telegram-onboard.ts";

const MAX_AUTH_AGE_SEC = 3600; // 1 hour window for Telegram Mini App initData
const MAX_CONTACT_AGE_SEC = 600; // 10 minutes strict window for fresh requestContact() response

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

interface VerifiedContact {
  phone_number: string;
  first_name?: string;
  last_name?: string;
  user_id?: number;
}

async function verifyTelegramContactResponse(
  contactResponse: string,
  botToken: string,
  expectedUserId: number,
): Promise<{ ok: true; contact: VerifiedContact } | { ok: false; error: string }> {
  if (!contactResponse || contactResponse.length > 4096) {
    return { ok: false, error: "invalid_contact_response" };
  }

  const params = new URLSearchParams(contactResponse);
  const hash = (params.get("hash") || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    return { ok: false, error: "missing_contact_hash" };
  }

  const authDate = Number(params.get("auth_date") || "0");
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate <= 0 || Math.abs(nowSec - authDate) > MAX_CONTACT_AGE_SEC) {
    return { ok: false, error: "contact_expired" };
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
    return { ok: false, error: "invalid_contact_signature" };
  }

  const contactRaw = params.get("contact");
  if (!contactRaw) {
    return { ok: false, error: "missing_contact" };
  }

  try {
    const parsed = JSON.parse(contactRaw) as VerifiedContact;
    if (!parsed?.phone_number) {
      return { ok: false, error: "missing_phone" };
    }
    if (Number(parsed.user_id) !== Number(expectedUserId)) {
      return { ok: false, error: "contact_user_mismatch" };
    }
    return { ok: true, contact: parsed };
  } catch {
    return { ok: false, error: "invalid_contact_json" };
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

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Optional action: "set_email" — allows Telegram-only (@telegram.valuon.local) accounts to attach
    // their first real email without triggering Supabase double-confirm to the non-existent synthetic address.
    if (action === "set_email") {
      const authHeader = req.headers.get("authorization") || req.headers.get("Authorization") || "";
      const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();
      if (!jwt) return jsonResponse({ error: "unauthorized" }, 401, corsHeaders);

      const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
      const user = userData?.user;
      if (userErr || !user?.id) return jsonResponse({ error: "unauthorized" }, 401, corsHeaders);

      const currentEmail = String(user.email || "").trim().toLowerCase();
      const isSynthetic = currentEmail.endsWith("@telegram.valuon.local");
      const isUnconfirmed = !user.email_confirmed_at;
      if (!isSynthetic && !isUnconfirmed) {
        return jsonResponse({ error: "not_synthetic_email" }, 400, corsHeaders);
      }

      const newEmail = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
      if (
        !newEmail ||
        newEmail.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail) ||
        newEmail.endsWith("@telegram.valuon.local")
      ) {
        return jsonResponse({ error: "invalid_email" }, 400, corsHeaders);
      }

      const { data: existingProf } = await admin
        .from("profiles")
        .select("id")
        .ilike("email", newEmail)
        .neq("id", user.id)
        .maybeSingle();
      if (existingProf?.id) {
        return jsonResponse({ error: "email_in_use" }, 409, corsHeaders);
      }

      const { error: updAuthErr } = await admin.auth.admin.updateUserById(user.id, {
        email: newEmail,
        email_confirm: false,
      });
      if (updAuthErr) {
        const msg = String(updAuthErr.message || "").toLowerCase();
        if (msg.includes("already") || msg.includes("exists") || msg.includes("duplicate")) {
          return jsonResponse({ error: "email_in_use" }, 409, corsHeaders);
        }
        console.error("[telegram-webapp-auth] set_email updateUserById failed:", updAuthErr.message);
        return jsonResponse({ error: "email_update_failed" }, 500, corsHeaders);
      }

      const nowIso = new Date().toISOString();
      await admin
        .from("profiles")
        .update({ email: newEmail, updated_at: nowIso })
        .eq("id", user.id);

      // Send verification link to the new real email address
      const anonKey = (Deno.env.get("SUPABASE_ANON_KEY") || "").trim();
      if (anonKey) {
        const anonClient = createClient(supabaseUrl, anonKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        await anonClient.auth.resend({ type: "signup", email: newEmail }).catch((e) => {
          console.error("[telegram-webapp-auth] resend confirmation failed:", e);
        });
      }

      // Dismiss the in-app "setup_email" reminder notification
      await admin
        .from("notifications")
        .update({ read_at: nowIso, dismissed_at: nowIso })
        .eq("user_id", user.id)
        .eq("type", "setup_email")
        .is("dismissed_at", null);

      return jsonResponse({ ok: true, email: newEmail }, 200, corsHeaders);
    }

    const verified = await verifyTelegramInitData(initData, botToken);
    if (!verified.ok) {
      return jsonResponse({ error: verified.error }, 401, corsHeaders);
    }

    const tgUser = verified.user;
    const tgLang = normalizeLang(tgUser.language_code, "en");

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

      // Detach this telegram_chat_id from any stale profile before binding
      await admin
        .from("profiles")
        .update({ telegram_chat_id: null, updated_at: new Date().toISOString() })
        .eq("telegram_chat_id", tgUser.id)
        .neq("id", userId);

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

    // Optional action: "onboard_contact" — 1-click sign-in / sign-up using Telegram WebApp.requestContact() signed response
    if (action === "onboard_contact") {
      const contactResponse = typeof body?.contactResponse === "string" ? body.contactResponse.trim() : "";
      const verifiedContact = await verifyTelegramContactResponse(contactResponse, botToken, tgUser.id);
      if (!verifiedContact.ok) {
        return jsonResponse({ error: verifiedContact.error }, 401, corsHeaders);
      }

      const onboard = await findOrCreateTelegramAccount(admin, {
        tgUserId: tgUser.id,
        phone: verifiedContact.contact.phone_number,
        firstName: verifiedContact.contact.first_name || tgUser.first_name,
        lastName: verifiedContact.contact.last_name || tgUser.last_name,
        lang: tgLang,
      });

      if (!onboard.ok) {
        const status = onboard.error === "phone_taken" ? 409 : 400;
        return jsonResponse({ error: onboard.error }, status, corsHeaders);
      }

      const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
        type: "magiclink",
        email: onboard.email,
      });

      const tokenHash = linkData?.properties?.hashed_token;
      if (linkErr || !tokenHash) {
        console.error("[telegram-webapp-auth] onboard generateLink failed:", linkErr?.message);
        return jsonResponse({ error: "session_create_failed" }, 500, corsHeaders);
      }

      return jsonResponse(
        {
          linked: true,
          is_new: onboard.isNew,
          bound_count: onboard.boundCount,
          token_hash: tokenHash,
          lang: tgLang,
        },
        200,
        corsHeaders,
      );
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
