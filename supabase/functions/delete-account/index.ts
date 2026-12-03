// supabase/functions/delete-account/index.ts
//
// GDPR Art. 17 self-service account deletion:
// - Verifies JWT and identity (password via verify_user_password RPC for email accounts,
//   or confirm_email match for OAuth-only accounts).
// - Runs atomic gdpr_prepare_account_deletion RPC (erases items, anonymizes buyer PII in
//   business_receipts, closes/anonymizes shops with receipts or deletes empty shops).
// - Removes personal receipt files and deleted shop logos from Supabase Storage in batches.
// - Sends optional farewell notice in Telegram if linked.
// - Permanently deletes auth.users row (cascades profiles, receipts, notifications, push_subscriptions).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildCorsHeaders } from "../_shared/cors.ts";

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

async function removeStoragePathsInChunks(
  serviceClient: ReturnType<typeof createClient>,
  bucket: string,
  paths: string[],
) {
  const unique = Array.from(new Set(paths.map((p) => String(p || "").trim()).filter(Boolean)));
  if (unique.length === 0) return;

  const CHUNK_SIZE = 100;
  for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
    const chunk = unique.slice(i, i + CHUNK_SIZE);
    for (let attempt = 1; attempt <= 2; attempt++) {
      const { error } = await serviceClient.storage.from(bucket).remove(chunk);
      if (!error) break;
      console.error(`[delete-account] storage.remove(${bucket}) attempt ${attempt} failed:`, error.message);
      if (attempt < 2) await new Promise((r) => setTimeout(r, 400));
    }
  }
}

async function sendTelegramFarewell(chatId: number, lang: string) {
  const botToken = (Deno.env.get("TELEGRAM_BOT_TOKEN") || "").trim();
  if (!botToken || !chatId) return;

  const isRu = lang === "ru";
  const text = isRu
    ? "🗑 <b>Ваш аккаунт Valuon удалён.</b>\n\nЛичные данные, вещи и файлы чеков стёрты, уведомления в Telegram отключены."
    : "🗑 <b>Your Valuon account has been deleted.</b>\n\nYour personal data, items, and receipt files have been erased, and Telegram alerts are now disabled.";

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

  let body: { password?: string; confirm_email?: string } = {};
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad_request" }, 400, corsHeaders);
  }

  const serviceClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Determine whether user has a password (email identity) or is OAuth-only
  const identities = Array.isArray(user.identities) ? user.identities : [];
  const hasEmailIdentity = identities.some((id: { provider?: string }) => id?.provider === "email");

  if (hasEmailIdentity) {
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
    const actualEmail = String(user.email || "").trim().toLowerCase();
    if (!actualEmail || confirmEmail !== actualEmail) {
      return json({ error: "confirm_email_mismatch" }, 403, corsHeaders);
    }
  }

  // Run atomic DB cleanup & anonymization
  const { data: prep, error: prepErr } = await serviceClient.rpc("gdpr_prepare_account_deletion", {
    p_user_id: user.id,
  });

  if (prepErr) {
    console.error("[delete-account] gdpr_prepare_account_deletion error:", prepErr);
    return json({ error: "cleanup_failed" }, 500, corsHeaders);
  }

  const receiptPaths = Array.isArray(prep?.receipt_paths) ? prep.receipt_paths : [];
  const shopLogoPaths = Array.isArray(prep?.shop_logo_paths) ? prep.shop_logo_paths : [];
  const tgChatId = prep?.telegram_chat_id ? Number(prep.telegram_chat_id) : 0;
  const tgLang = typeof prep?.telegram_lang === "string" ? prep.telegram_lang : "en";

  // Clean up Storage objects (receipts + deleted empty shop logos)
  await removeStoragePathsInChunks(serviceClient, "receipts", receiptPaths);
  await removeStoragePathsInChunks(serviceClient, "shop-logos", shopLogoPaths);

  // Send Telegram farewell notice (best-effort)
  if (tgChatId) {
    await sendTelegramFarewell(tgChatId, tgLang);
  }

  // Permanently delete auth user (cascades profiles, receipts, notifications, push_subscriptions, tokens)
  const { error: deleteErr } = await serviceClient.auth.admin.deleteUser(user.id);
  if (deleteErr) {
    console.error("[delete-account] auth.admin.deleteUser failed:", deleteErr.message);
    return json({ error: "delete_user_failed" }, 500, corsHeaders);
  }

  return json({ ok: true, shop_action: prep?.shop_action || "none" }, 200, corsHeaders);
});
