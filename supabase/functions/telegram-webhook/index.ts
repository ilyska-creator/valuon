import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { sanitizeReturnOrigin } from "../_shared/cors.ts";
import { getTelegramBotStrings, normalizeLang } from "../_shared/i18n.ts";

async function sendTelegramMessage(
  botToken: string,
  chatId: number,
  text: string,
  replyMarkup?: Record<string, unknown>,
) {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };
  if (replyMarkup) payload.reply_markup = replyMarkup;

  const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    console.error("[telegram-webhook] sendMessage failed:", res.status, await res.text());
  }
}

function normalizeE164(raw: string): string | null {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return `+${digits}`;
}

function safeOrigin(raw: unknown): string {
  return sanitizeReturnOrigin(raw);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response("OK", { status: 200 });
  }

  const webhookSecret = (Deno.env.get("TELEGRAM_WEBHOOK_SECRET") || "").trim();
  const incomingSecret = (req.headers.get("x-telegram-bot-api-secret-token") || "").trim();
  if (!timingSafeEqual(incomingSecret, webhookSecret)) {
    console.error("[telegram-webhook] secret mismatch", {
      hasEnvSecret: Boolean(webhookSecret),
    });
    return new Response("Forbidden", { status: 403 });
  }

  const botToken = (Deno.env.get("TELEGRAM_BOT_TOKEN") || "").trim();
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  if (!botToken) {
    console.error("[telegram-webhook] TELEGRAM_BOT_TOKEN not configured");
    return new Response("OK", { status: 200 });
  }

  const admin = createClient(supabaseUrl, supabaseServiceKey);

  try {
    const update = await req.json();
    const msg = update?.message;
    if (!msg || !msg.chat?.id) {
      return new Response("OK", { status: 200 });
    }

    const chatId: number = msg.chat.id;
    const fromId: number | undefined = msg.from?.id;
    const userLangCode: string = String(msg.from?.language_code || "").toLowerCase();
    const text: string = typeof msg.text === "string" ? msg.text.trim() : "";

    // 1. Handle /status (or bare /start without a verification token)
    if (text === "/status" || text === "/start") {
      const { data: prof } = await admin
        .from("profiles")
        .select("phone, phone_verified, telegram_alerts, telegram_lang")
        .eq("telegram_chat_id", chatId)
        .maybeSingle();

      const botLang = normalizeLang(prof?.telegram_lang || userLangCode, "en");
      const msgT = getTelegramBotStrings(botLang);
      const appOrigin = safeOrigin(null);

      if (prof?.phone && prof?.phone_verified) {
        const alertsOn = prof.telegram_alerts !== false;
        await sendTelegramMessage(botToken, chatId, msgT.statusConnected(String(prof.phone), alertsOn), {
          inline_keyboard: [
            [
              { text: msgT.btnOpenValuon, web_app: { url: `${appOrigin}/dashboard?view=view-receipts` } },
              { text: msgT.btnSettings, web_app: { url: `${appOrigin}/dashboard?view=view-settings` } },
            ],
          ],
        });
      } else {
        await sendTelegramMessage(botToken, chatId, msgT.welcomeUnlinked, {
          inline_keyboard: [
            [
              { text: msgT.btnOpenSettings, web_app: { url: `${appOrigin}/dashboard?view=view-settings` } },
            ],
          ],
        });
      }
      return new Response("OK", { status: 200 });
    }

    // 2. Handle /start <token>
    if (text.startsWith("/start ")) {
      const parts = text.split(/\s+/);
      const token = (parts[1] || "").trim();
      const nowIso = new Date().toISOString();

      let tokRow: Record<string, unknown> | null = null;
      const q1 = await admin
        .from("telegram_verify_tokens")
        .select("token, user_id, lang, return_origin, expires_at, used_at")
        .eq("token", token)
        .maybeSingle();

      if (q1.error && String(q1.error.code || "") === "42703") {
        const q2 = await admin
          .from("telegram_verify_tokens")
          .select("token, user_id, lang, expires_at, used_at")
          .eq("token", token)
          .maybeSingle();
        tokRow = q2.data as Record<string, unknown> | null;
      } else {
        tokRow = q1.data as Record<string, unknown> | null;
      }

      const expiresMs = tokRow?.expires_at ? Date.parse(String(tokRow.expires_at)) : NaN;
      const startLang = normalizeLang(tokRow?.lang || userLangCode, "en");
      const startT = getTelegramBotStrings(startLang);
      if (!tokRow || tokRow.used_at || !Number.isFinite(expiresMs) || expiresMs < Date.now()) {
        const appOrigin = safeOrigin(tokRow?.return_origin);
        await sendTelegramMessage(
          botToken,
          chatId,
          startT.linkExpired,
          {
            inline_keyboard: [
              [
                { text: startT.btnOpenSettings, web_app: { url: `${appOrigin}/dashboard?view=view-settings` } },
              ],
            ],
          },
        );
        return new Response("OK", { status: 200 });
      }

      // Bind token to the first Telegram chat that opens it (prevents forwarding hijack)
      const { data: boundTok } = await admin
        .from("telegram_verify_tokens")
        .update({ telegram_chat_id: chatId })
        .eq("token", token)
        .is("telegram_chat_id", null)
        .select("token")
        .maybeSingle();

      if (!boundTok) {
        const { data: sameChat } = await admin
          .from("telegram_verify_tokens")
          .select("token")
          .eq("token", token)
          .eq("telegram_chat_id", chatId)
          .maybeSingle();
        if (!sameChat) {
          await sendTelegramMessage(botToken, chatId, startT.linkInUse);
          return new Response("OK", { status: 200 });
        }
      }

      await sendTelegramMessage(
        botToken,
        chatId,
        startT.tapToShare,
        {
          keyboard: [
            [
              { text: startT.btnSharePhone, request_contact: true },
            ],
          ],
          resize_keyboard: true,
          one_time_keyboard: true,
        },
      );
      return new Response("OK", { status: 200 });
    }

    // 3. Handle shared contact
    if (msg.contact) {
      const contact = msg.contact;
      const nowIso = new Date().toISOString();

      let tokRow: Record<string, unknown> | null = null;
      const q1 = await admin
        .from("telegram_verify_tokens")
        .select("token, user_id, lang, return_origin, expires_at, used_at")
        .eq("telegram_chat_id", chatId)
        .is("used_at", null)
        .gt("expires_at", nowIso)
        .order("expires_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (q1.error && String(q1.error.code || "") === "42703") {
        const q2 = await admin
          .from("telegram_verify_tokens")
          .select("token, user_id, lang, expires_at, used_at")
          .eq("telegram_chat_id", chatId)
          .is("used_at", null)
          .gt("expires_at", nowIso)
          .order("expires_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        tokRow = q2.data as Record<string, unknown> | null;
      } else {
        tokRow = q1.data as Record<string, unknown> | null;
      }

      const contactLang = normalizeLang(tokRow?.lang || userLangCode, "en");
      const contactT = getTelegramBotStrings(contactLang);
      const appOrigin = safeOrigin(tokRow?.return_origin);

      if (!tokRow) {
        await sendTelegramMessage(botToken, chatId, contactT.noActiveRequest, { remove_keyboard: true });
        return new Response("OK", { status: 200 });
      }

      if (!fromId || contact.user_id !== fromId) {
        await sendTelegramMessage(botToken, chatId, contactT.shareOwnPhone);
        return new Response("OK", { status: 200 });
      }

      // Atomically claim token to prevent duplicate webhook retries from running concurrently
      const { data: claimedTok } = await admin
        .from("telegram_verify_tokens")
        .update({ used_at: nowIso })
        .eq("token", String(tokRow.token))
        .is("used_at", null)
        .select("token")
        .maybeSingle();

      if (!claimedTok) {
        return new Response("OK", { status: 200 });
      }

      const tokenValue = String(tokRow.token);
      const markTokenError = async (code: string) => {
        await admin
          .from("telegram_verify_tokens")
          .update({ error_code: code, used_at: nowIso })
          .eq("token", tokenValue);
      };

      const normalizedPhone = normalizeE164(contact.phone_number);
      if (!normalizedPhone) {
        await markTokenError("invalid_phone");
        await sendTelegramMessage(botToken, chatId, contactT.invalidPhone, { remove_keyboard: true });
        return new Response("OK", { status: 200 });
      }

      const userId = String(tokRow.user_id);

      const { data: existingPhone } = await admin
        .from("profiles")
        .select("id")
        .eq("phone", normalizedPhone)
        .eq("phone_verified", true)
        .neq("id", userId)
        .maybeSingle();

      if (existingPhone) {
        await markTokenError("phone_taken");
        await sendTelegramMessage(botToken, chatId, contactT.phoneTaken, { remove_keyboard: true });
        return new Response("OK", { status: 200 });
      }

      const { data: existingChat } = await admin
        .from("profiles")
        .select("id")
        .eq("telegram_chat_id", chatId)
        .neq("id", userId)
        .maybeSingle();

      if (existingChat) {
        await markTokenError("telegram_taken");
        await sendTelegramMessage(botToken, chatId, contactT.telegramTaken, { remove_keyboard: true });
        return new Response("OK", { status: 200 });
      }

      // Clear any stale unverified claim on this number ONLY after all uniqueness checks pass
      await admin
        .from("profiles")
        .update({ phone: null, updated_at: nowIso })
        .eq("phone", normalizedPhone)
        .eq("phone_verified", false)
        .neq("id", userId);

      let authUserEmail: string | null = null;
      let prevMeta: Record<string, unknown> = {};
      try {
        const { data: uData } = await admin.auth.admin.getUserById(userId);
        authUserEmail = uData?.user?.email ? String(uData.user.email).trim().toLowerCase() : null;
        prevMeta = (uData?.user?.user_metadata || {}) as Record<string, unknown>;
      } catch (metaFetchErr) {
        console.error("[telegram-webhook] getUserById error:", metaFetchErr);
      }

      const langVal = contactLang;
      const upsertPayload: Record<string, unknown> = {
        id: userId,
        phone: normalizedPhone,
        phone_verified: true,
        telegram_chat_id: chatId,
        telegram_lang: langVal,
        updated_at: nowIso,
      };
      if (authUserEmail) upsertPayload.email = authUserEmail;

      let { error: updErr } = await admin
        .from("profiles")
        .upsert(upsertPayload, { onConflict: "id" });

      if (updErr && String(updErr.code || "") === "42703") {
        const { telegram_lang: _omit, ...fallbackPayload } = upsertPayload;
        const fb = await admin
          .from("profiles")
          .upsert(fallbackPayload, { onConflict: "id" });
        updErr = fb.error;
      }

      if (updErr) {
        console.error("[telegram-webhook] profile upsert error:", updErr);
        await markTokenError("save_failed");
        await sendTelegramMessage(botToken, chatId, contactT.saveFailed, { remove_keyboard: true });
        return new Response("OK", { status: 200 });
      }

      let boundCount = 0;
      try {
        const { data: boundRows, error: bindErr } = await admin
          .from("business_receipts")
          .update({
            status: "verified",
            customer_user_id: userId,
          })
          .eq("status", "pending")
          .eq("customer_phone", normalizedPhone)
          .is("customer_user_id", null)
          .select("id");
        if (bindErr) {
          console.error("[telegram-webhook] bind receipts update error:", bindErr);
        }
        boundCount = Array.isArray(boundRows) ? boundRows.length : 0;

        if (boundCount > 0 && authUserEmail) {
          const boundIds = boundRows.map((r: { id: string }) => r.id);
          const { error: emailBackfillErr } = await admin
            .from("business_receipts")
            .update({ customer_email: authUserEmail })
            .in("id", boundIds)
            .is("customer_email", null);
          if (emailBackfillErr) {
            console.error("[telegram-webhook] email backfill error:", emailBackfillErr);
          }
        }
      } catch (bindErr) {
        console.error("[telegram-webhook] bind receipts error:", bindErr);
      }

      await admin
        .from("telegram_verify_tokens")
        .update({ bound_count: boundCount })
        .eq("token", tokenValue);

      try {
        await admin.auth.admin.updateUserById(userId, {
          user_metadata: { ...prevMeta, phone: normalizedPhone },
        });
      } catch (metaErr) {
        console.error("[telegram-webhook] metadata sync error:", metaErr);
      }

      // Message 1: confirm & remove reply keyboard
      await sendTelegramMessage(
        botToken,
        chatId,
        contactT.phoneVerified(normalizedPhone, boundCount),
        { remove_keyboard: true },
      );

      // Message 2: return-to-site inline button
      const returnUrl = boundCount > 0
        ? `${appOrigin}/dashboard?view=view-receipts`
        : `${appOrigin}/dashboard?view=view-settings`;
      const returnLabel = boundCount > 0 ? contactT.btnOpenReceipts : contactT.btnReturn;

      await sendTelegramMessage(
        botToken,
        chatId,
        contactT.alertsInfo,
        {
          inline_keyboard: [[{ text: returnLabel, web_app: { url: returnUrl } }]],
        },
      );

      return new Response("OK", { status: 200 });
    }

    return new Response("OK", { status: 200 });
  } catch (err) {
    console.error("[telegram-webhook] error:", err);
    return new Response("OK", { status: 200 });
  }
});
