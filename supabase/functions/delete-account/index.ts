// supabase/functions/delete-account/index.ts
//
// GDPR Art. 17 self-service account deletion:
// - Verifies JWT, enforces server-side per-user rate limit (5 attempts / 15 min), and verifies
//   identity (password via verify_user_password RPC for email accounts, or confirm_email for OAuth-only).
// - Runs atomic gdpr_prepare_account_deletion RPC (erases items, anonymizes buyer PII in
//   business_receipts, closes/anonymizes shops with receipts or deletes empty shops).
// - Removes personal receipt files and deleted shop logos from Supabase Storage in batches with retries,
//   failing before auth.users deletion if any files could not be removed.
// - Permanently deletes auth.users row with retries (cascades profiles, receipts, notifications, etc.).
// - Sends optional farewell notice in Telegram ONLY after auth.users deletion succeeds.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { getTelegramFarewellMessage } from "../_shared/i18n.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function json(body: Record<string, unknown>, status: number, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

type CleanupPlan = {
  stage: "storage" | "auth";
  shop_action: string;
  receipt_paths: string[];
  shop_logo_paths: string[];
  telegram_chat_id?: number;
  telegram_lang?: string;
};

async function removeStoragePathsInChunks(
  serviceClient: ReturnType<typeof createClient>,
  bucket: string,
  paths: string[],
): Promise<string[]> {
  const unique = Array.from(new Set(paths.filter(Boolean)));
  if (unique.length === 0) return [];

  const failedPaths: string[] = [];
  const CHUNK_SIZE = 100;
  for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
    const chunk = unique.slice(i, i + CHUNK_SIZE);
    let chunkRemoved = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { error } = await serviceClient.storage.from(bucket).remove(chunk);
      if (!error) {
        chunkRemoved = true;
        break;
      }
      console.error(`[delete-account] storage.remove(${bucket}) attempt ${attempt} failed:`, error.message);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 400 * attempt));
    }
    if (!chunkRemoved) {
      failedPaths.push(...chunk);
    }
  }
  return failedPaths;
}

async function sendTelegramFarewell(chatId: number, lang: string) {
  const botToken = (Deno.env.get("TELEGRAM_BOT_TOKEN") || "").trim();
  if (!botToken || !chatId) return;

  const text = getTelegramFarewellMessage(lang);

  try {
    await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });
  } catch (err) {
    console.error("[delete-account] telegram farewell failed:", err);
  }
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);

  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, corsHeaders);

  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return json({ error: "unauthorized" }, 401, corsHeaders);
  }
  const jwt = authHeader.slice(7).trim();
  if (!jwt) return json({ error: "unauthorized" }, 401, corsHeaders);

  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authHeader } },
  });

  const { data: userData, error: userErr } = await userClient.auth.getUser(jwt);
  if (userErr || !userData?.user?.id) {
    return json({ error: "unauthorized" }, 401, corsHeaders);
  }
  const user = userData.user;

  let body: { password?: string; confirm_email?: string; confirm_telegram?: boolean } = {};
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({ error: "bad_request" }, 400, corsHeaders);
    }
    body = parsed;
  } catch {
    return json({ error: "bad_request" }, 400, corsHeaders);
  }

  const serviceClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Server-side per-user rate limit (max 5 attempts per 15 minutes)
  const { data: attemptAllowed, error: rlErr } = await serviceClient.rpc(
    "check_and_log_delete_attempt",
    { p_user_id: user.id, p_limit: 5, p_window: "15 minutes" },
  );
  if (rlErr) {
    console.error("[delete-account] rate limit rpc error:", rlErr.message);
    return json({ error: "verification_unavailable" }, 503, corsHeaders);
  }
  if (attemptAllowed !== true) {
    return json({ error: "rate_limited" }, 429, corsHeaders);
  }

  // Determine whether user has a password (email identity), is OAuth-only, or is a synthetic Telegram-only account
  const identities = Array.isArray(user.identities) ? user.identities : [];
  const actualEmail = String(user.email || "").trim().toLowerCase();
  const isSyntheticTg = /@telegram\.valuon\.local$/i.test(actualEmail);
  const hasEmailIdentity = !isSyntheticTg && identities.some((id: { provider?: string }) => id?.provider === "email");

  if (isSyntheticTg) {
    if (body.confirm_telegram !== true && String(body.confirm_email || "").trim().toLowerCase() !== actualEmail) {
      return json({ error: "confirm_email_mismatch" }, 403, corsHeaders);
    }
  } else if (hasEmailIdentity) {
    const password = typeof body.password === "string" ? body.password : "";
    if (!password) {
      return json({ error: "password_required" }, 400, corsHeaders);
    }
    const { data: pwOk, error: pwErr } = await serviceClient.rpc("verify_user_password", {
      p_user_id: user.id,
      p_password: password,
    });
    if (pwErr) {
      console.error("[delete-account] verify_user_password rpc error:", pwErr.message);
      return json({ error: "verification_unavailable" }, 500, corsHeaders);
    }
    if (pwOk !== true) {
      return json({ error: "wrong_password" }, 403, corsHeaders);
    }
  } else {
    const confirmEmail = typeof body.confirm_email === "string" ? body.confirm_email.trim().toLowerCase() : "";
    if (!actualEmail || confirmEmail !== actualEmail) {
      return json({ error: "confirm_email_mismatch" }, 403, corsHeaders);
    }
  }

  // Persist the job, revoke integrations and prepare DB records in one transaction.
  // A retry rechecks actual objects, including interrupted uploads, before deleting Auth.
  let prep: CleanupPlan | undefined;
  for (let pass = 0; pass < 3; pass++) {
    const { data, error } = await serviceClient.rpc("prepare_account_cleanup", { p_user_id: user.id });
    if (error || !data || !Array.isArray(data.receipt_paths) || !Array.isArray(data.shop_logo_paths)) {
      console.error("[delete-account] cleanup preparation failed", error?.code);
      return json({ error: prep ? "cleanup_pending" : "cleanup_failed" }, 503, corsHeaders);
    }
    prep = data as CleanupPlan;
    if (prep.stage === "auth" && !prep.receipt_paths.length && !prep.shop_logo_paths.length) break;
    if (prep.stage !== "storage" || pass === 2) {
      return json({ error: "cleanup_pending" }, 503, corsHeaders);
    }
    // Always confirm removal against Storage on the next pass, even after an ambiguous response.
    await Promise.allSettled([
      removeStoragePathsInChunks(serviceClient, "receipts", prep.receipt_paths),
      removeStoragePathsInChunks(serviceClient, "shop-logos", prep.shop_logo_paths),
    ]);
  }
  if (prep?.stage !== "auth") return json({ error: "cleanup_pending" }, 503, corsHeaders);

  const tgChatId = prep?.telegram_chat_id ? Number(prep.telegram_chat_id) : 0;
  const tgLang = typeof prep?.telegram_lang === "string" ? prep.telegram_lang : "en";

  // Permanently delete auth user with retries (cascades profiles, receipts, notifications, push_subscriptions, tokens)
  let deleteErr: { message: string } | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await serviceClient.auth.admin.deleteUser(user.id);
    if (!res.error) {
      deleteErr = null;
      break;
    }
    deleteErr = res.error;
    console.error(`[delete-account] auth.admin.deleteUser attempt ${attempt} failed:`, res.error.message);
    if (attempt < 3) await new Promise((r) => setTimeout(r, 500 * attempt));
  }
  if (deleteErr) {
    return json({ error: "cleanup_pending" }, 503, corsHeaders);
  }

  // Send Telegram farewell notice ONLY after auth user deletion succeeded
  if (tgChatId) {
    await sendTelegramFarewell(tgChatId, tgLang);
  }

  return json({ ok: true, shop_action: prep?.shop_action || "none" }, 200, corsHeaders);
});
