import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { sanitizeReturnOrigin } from "../_shared/cors.ts";
import { getTelegramBotStrings, normalizeLang, type ValuonLang } from "../_shared/i18n.ts";

const BOT_LANG_MAP: Record<string, { code: ValuonLang; label: string }> = {
  "🇬🇧 English": { code: "en", label: "🇬🇧 English" },
  "🇷🇺 Русский": { code: "ru", label: "🇷🇺 Русский" },
  "🇪🇪 Eesti": { code: "et", label: "🇪🇪 Eesti" },
  "🇩🇪 Deutsch": { code: "de", label: "🇩🇪 Deutsch" },
  "🇫🇷 Français": { code: "fr", label: "🇫🇷 Français" },
  "🇪🇸 Español": { code: "es", label: "🇪🇸 Español" },
};

const LANG_PICKER_KEYBOARD = {
  keyboard: [
    [{ text: "🇬🇧 English" }, { text: "🇷🇺 Русский" }],
    [{ text: "🇪🇪 Eesti" }, { text: "🇩🇪 Deutsch" }],
    [{ text: "🇫🇷 Français" }, { text: "🇪🇸 Español" }],
  ],
  resize_keyboard: true,
  one_time_keyboard: true,
};

function getWebLoginStrings(rawLang: unknown) {
  const lang = normalizeLang(rawLang, "en");
  switch (lang) {
    case "ru":
      return {
        expired: "⏳ Ссылка для входа устарела. Нажмите «Войти через Telegram» на сайте ещё раз.",
        confirmPrompt: "🔐 <b>Подтверждение входа в Valuon</b>\n\nНажмите кнопку ниже, чтобы войти в ваш аккаунт на сайте.",
        btnConfirm: "✅ Подтвердить вход",
        btnCancel: "❌ Отмена",
        notLinked: "⚠️ Этот Telegram ещё не привязан к аккаунту <b>Valuon</b>.\n\nЗарегистрируйтесь или войдите на сайте и привяжите Telegram в настройках — после этого вход в 1 клик будет работать автоматически.",
        approved: "✅ <b>Вход выполнен!</b>\n\nВернитесь в браузер — вы уже в своём аккаунте.",
        cancelled: "❌ Вход отменён.",
      };
    case "et":
      return {
        expired: "⏳ Sisselogimislink on aegunud. Vajuta veebilehel uuesti «Logi sisse Telegramiga».",
        confirmPrompt: "🔐 <b>Kinnita sisselogimine Valuoni</b>\n\nVajuta allolevat nuppu, et oma kontole sisse logida.",
        btnConfirm: "✅ Kinnita sisselogimine",
        btnCancel: "❌ Tühista",
        notLinked: "⚠️ See Telegrami konto pole veel <b>Valuoni</b> kontoga seotud.\n\nRegistreeru või logi veebilehel sisse ja seo Telegram seadetes.",
        approved: "✅ <b>Sisselogimine õnnestus!</b>\n\nNaase brauserisse — oled juba sisse logitud.",
        cancelled: "❌ Sisselogimine tühistatud.",
      };
    case "de":
      return {
        expired: "⏳ Dieser Login-Link ist abgelaufen. Tippe auf der Website erneut auf «Mit Telegram anmelden».",
        confirmPrompt: "🔐 <b>Anmeldung bei Valuon bestätigen</b>\n\nTippe unten, um dich auf der Website anzumelden.",
        btnConfirm: "✅ Anmeldung bestätigen",
        btnCancel: "❌ Abbrechen",
        notLinked: "⚠️ Dieses Telegram-Konto ist noch nicht mit einem <b>Valuon</b>-Konto verknüpft.\n\nMelde dich auf der Website an oder registriere dich und verknüpfe Telegram in den Einstellungen.",
        approved: "✅ <b>Anmeldung erfolgreich!</b>\n\nKehre zum Browser zurück — du bist angemeldet.",
        cancelled: "❌ Anmeldung abgebrochen.",
      };
    case "fr":
      return {
        expired: "⏳ Ce lien de connexion a expiré. Cliquez à nouveau sur « Se connecter avec Telegram » sur le site.",
        confirmPrompt: "🔐 <b>Confirmer la connexion à Valuon</b>\n\nAppuyez ci-dessous pour vous connecter sur le site.",
        btnConfirm: "✅ Confirmer la connexion",
        btnCancel: "❌ Annuler",
        notLinked: "⚠️ Ce compte Telegram n'est pas encore associé à un compte <b>Valuon</b>.\n\nInscrivez-vous ou connectez-vous sur le site, puis associez Telegram dans les paramètres.",
        approved: "✅ <b>Connexion réussie !</b>\n\nRetournez dans votre navigateur — vous êtes connecté.",
        cancelled: "❌ Connexion annulée.",
      };
    case "es":
      return {
        expired: "⏳ Este enlace de inicio de sesión ha caducado. Pulsa «Iniciar sesión con Telegram» en la web de nuevo.",
        confirmPrompt: "🔐 <b>Confirmar acceso a Valuon</b>\n\nPulsa el botón de abajo para iniciar sesión en la web.",
        btnConfirm: "✅ Confirmar acceso",
        btnCancel: "❌ Cancelar",
        notLinked: "⚠️ Esta cuenta de Telegram aún no está vinculada a una cuenta de <b>Valuon</b>.\n\nRegístrate o inicia sesión en la web y vincula Telegram en los ajustes.",
        approved: "✅ <b>¡Sesión iniciada!</b>\n\nVuelve al navegador — ya estás dentro.",
        cancelled: "❌ Inicio de sesión cancelado.",
      };
    default:
      return {
        expired: "⏳ This login link has expired. Tap «Sign in with Telegram» on the website again.",
        confirmPrompt: "🔐 <b>Confirm sign-in to Valuon</b>\n\nTap the button below to sign in to your account on the website.",
        btnConfirm: "✅ Confirm sign-in",
        btnCancel: "❌ Cancel",
        notLinked: "⚠️ This Telegram account is not linked to a <b>Valuon</b> account yet.\n\nSign up or sign in on the website and link Telegram in Settings — after that, 1-click sign-in will work automatically.",
        approved: "✅ <b>Signed in!</b>\n\nReturn to your browser — you're now signed in.",
        cancelled: "❌ Sign-in cancelled.",
      };
  }
}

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

async function answerCallbackQuery(botToken: string, callbackQueryId: string, text?: string) {
  const payload: Record<string, unknown> = { callback_query_id: callbackQueryId };
  if (text) payload.text = text;
  await fetch(`https://api.telegram.org/bot${botToken}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).catch(() => {});
}

async function clearInlineKeyboard(botToken: string, chatId: number, messageId?: number) {
  if (!messageId) return;
  await fetch(`https://api.telegram.org/bot${botToken}/editMessageReplyMarkup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: [] },
    }),
  }).catch(() => {});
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

    // Handle inline button callbacks for website Telegram login confirmation/cancellation
    const cb = update?.callback_query;
    if (cb?.id && typeof cb.data === "string") {
      const cbChat = cb.message?.chat;
      if (!cbChat?.id || cbChat.type !== "private") {
        await answerCallbackQuery(botToken, cb.id);
        return new Response("OK", { status: 200 });
      }
      const cbChatId: number = cbChat.id;
      const cbMsgId: number | undefined = cb.message?.message_id;
      const cbLang = String(cb.from?.language_code || "").toLowerCase();
      const dataStr = cb.data.trim();
      const isApprove = dataStr.startsWith("login_ok:");
      const isCancel = dataStr.startsWith("login_no:");
      if (isApprove || isCancel) {
        const loginToken = dataStr.slice(9).trim();
        const nowIso = new Date().toISOString();
        const { data: loginTok } = await admin
          .from("telegram_login_tokens")
          .select("token, lang, status, telegram_chat_id, expires_at")
          .eq("token", loginToken)
          .maybeSingle();

        const lt = getWebLoginStrings(loginTok?.lang || cbLang);
        const expiresMs = loginTok?.expires_at ? Date.parse(String(loginTok.expires_at)) : NaN;
        if (
          !loginTok ||
          loginTok.status !== "pending" ||
          Number(loginTok.telegram_chat_id) !== cbChatId ||
          !Number.isFinite(expiresMs) ||
          expiresMs < Date.now()
        ) {
          await clearInlineKeyboard(botToken, cbChatId, cbMsgId);
          await answerCallbackQuery(botToken, cb.id);
          await sendTelegramMessage(botToken, cbChatId, lt.expired);
          return new Response("OK", { status: 200 });
        }

        if (isCancel) {
          await admin
            .from("telegram_login_tokens")
            .update({ status: "cancelled" })
            .eq("token", loginTok.token)
            .eq("status", "pending");
          await clearInlineKeyboard(botToken, cbChatId, cbMsgId);
          await answerCallbackQuery(botToken, cb.id);
          await sendTelegramMessage(botToken, cbChatId, lt.cancelled);
          return new Response("OK", { status: 200 });
        }

        const { data: prof } = await admin
          .from("profiles")
          .select("id")
          .eq("telegram_chat_id", cbChatId)
          .order("phone_verified", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (!prof?.id) {
          await admin
            .from("telegram_login_tokens")
            .update({ status: "cancelled", bound_count: -1 })
            .eq("token", loginTok.token)
            .eq("status", "pending");
          await clearInlineKeyboard(botToken, cbChatId, cbMsgId);
          await answerCallbackQuery(botToken, cb.id);
          await sendTelegramMessage(botToken, cbChatId, lt.notLinked);
          return new Response("OK", { status: 200 });
        }

        const { data: updatedTok, error: approveErr } = await admin
          .from("telegram_login_tokens")
          .update({ status: "approved", user_id: prof.id })
          .eq("token", loginTok.token)
          .eq("status", "pending")
          .gt("expires_at", nowIso)
          .select("token")
          .maybeSingle();

        await clearInlineKeyboard(botToken, cbChatId, cbMsgId);
        await answerCallbackQuery(botToken, cb.id);
        if (approveErr || !updatedTok?.token) {
          await sendTelegramMessage(botToken, cbChatId, lt.expired);
        } else {
          await sendTelegramMessage(botToken, cbChatId, lt.approved);
        }
        return new Response("OK", { status: 200 });
      }
      await answerCallbackQuery(botToken, cb.id);
      return new Response("OK", { status: 200 });
    }

    const msg = update?.message;
    if (!msg || !msg.chat?.id || msg.chat.type !== "private") {
      return new Response("OK", { status: 200 });
    }

    const chatId: number = msg.chat.id;
    const fromId: number | undefined = msg.from?.id;
    const userLangCode: string = String(msg.from?.language_code || "").toLowerCase();
    const text: string = typeof msg.text === "string" ? msg.text.trim() : "";

    // 1a. Handle /lang or /language explicitly (works for both linked and unlinked users)
    if (text === "/lang" || text === "/language") {
      await sendTelegramMessage(
        botToken,
        chatId,
        "🌐 <b>Choose your language / Выберите язык:</b>",
        LANG_PICKER_KEYBOARD,
      );
      return new Response("OK", { status: 200 });
    }

    // 1b. Handle language selection from Reply Keyboard
    if (text && Object.prototype.hasOwnProperty.call(BOT_LANG_MAP, text)) {
      const chosen = BOT_LANG_MAP[text];
      const { data: prof } = await admin
        .from("profiles")
        .select("id, phone, phone_verified, telegram_alerts")
        .eq("telegram_chat_id", chatId)
        .maybeSingle();

      const msgT = getTelegramBotStrings(chosen.code);
      const appOrigin = safeOrigin(null);

      await sendTelegramMessage(botToken, chatId, `✅ ${chosen.label}`, { remove_keyboard: true });

      if (prof?.id) {
        await admin
          .from("profiles")
          .update({ telegram_lang: chosen.code, updated_at: new Date().toISOString() })
          .eq("id", prof.id);
      }

      if (prof?.phone && prof?.phone_verified) {
        const alertsOn = prof.telegram_alerts !== false;
        await sendTelegramMessage(botToken, chatId, msgT.statusConnected(String(prof.phone), alertsOn), {
          inline_keyboard: [
            [
              { text: msgT.btnOpenValuon, web_app: { url: `${appOrigin}/dashboard?view=view-receipts&lang=${chosen.code}` } },
              { text: msgT.btnSettings, web_app: { url: `${appOrigin}/dashboard?view=view-settings&lang=${chosen.code}` } },
            ],
          ],
        });
      } else {
        await sendTelegramMessage(botToken, chatId, msgT.welcomeUnlinked, {
          inline_keyboard: [
            [
              { text: msgT.btnOpenValuon, web_app: { url: `${appOrigin}/dashboard?lang=${chosen.code}` } },
            ],
          ],
        });
      }
      return new Response("OK", { status: 200 });
    }

    // 1c. Handle /status (or bare /start without a verification token)
    if (text === "/status" || text === "/start") {
      const { data: prof } = await admin
        .from("profiles")
        .select("phone, phone_verified, telegram_alerts, telegram_lang")
        .eq("telegram_chat_id", chatId)
        .maybeSingle();

      // Unlinked user opening the bot directly via /start -> ask them to choose language first
      if (text === "/start" && !(prof?.phone && prof?.phone_verified)) {
        await sendTelegramMessage(
          botToken,
          chatId,
          "👋 <b>Valuon</b>\n\n🌐 Choose your language / Выберите язык:",
          LANG_PICKER_KEYBOARD,
        );
        return new Response("OK", { status: 200 });
      }

      const botLang = normalizeLang(prof?.telegram_lang || userLangCode, "en");
      const msgT = getTelegramBotStrings(botLang);
      const appOrigin = safeOrigin(null);

      if (prof?.phone && prof?.phone_verified) {
        const alertsOn = prof.telegram_alerts !== false;
        await sendTelegramMessage(botToken, chatId, msgT.statusConnected(String(prof.phone), alertsOn), {
          inline_keyboard: [
            [
              { text: msgT.btnOpenValuon, web_app: { url: `${appOrigin}/dashboard?view=view-receipts&lang=${botLang}` } },
              { text: msgT.btnSettings, web_app: { url: `${appOrigin}/dashboard?view=view-settings&lang=${botLang}` } },
            ],
          ],
        });
      } else {
        await sendTelegramMessage(botToken, chatId, msgT.welcomeUnlinked, {
          inline_keyboard: [
            [
              { text: msgT.btnOpenValuon, web_app: { url: `${appOrigin}/dashboard?lang=${botLang}` } },
            ],
          ],
        });
      }
      return new Response("OK", { status: 200 });
    }

    // 1b. Handle legacy website Telegram login confirmation / cancellation reply buttons (exact match only)
    if (text && (text.startsWith("✅ ") || text.startsWith("❌ "))) {
      const nowIso = new Date().toISOString();
      const { data: loginTok } = await admin
        .from("telegram_login_tokens")
        .select("token, lang, expires_at")
        .eq("telegram_chat_id", chatId)
        .eq("status", "pending")
        .gt("expires_at", nowIso)
        .order("expires_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (loginTok?.token) {
        const lt = getWebLoginStrings(loginTok.lang || userLangCode);
        if (text === lt.btnCancel) {
          await admin
            .from("telegram_login_tokens")
            .update({ status: "cancelled" })
            .eq("token", loginTok.token);
          await sendTelegramMessage(botToken, chatId, lt.cancelled, { remove_keyboard: true });
          return new Response("OK", { status: 200 });
        }
        if (text !== lt.btnConfirm) {
          // Ignore casual user messages that happen to start with ✅ / ❌
        } else {
          const { data: prof } = await admin
            .from("profiles")
            .select("id")
            .eq("telegram_chat_id", chatId)
            .order("phone_verified", { ascending: false })
            .limit(1)
            .maybeSingle();

          if (!prof?.id) {
            await admin
              .from("telegram_login_tokens")
              .update({ status: "cancelled", bound_count: -1 })
              .eq("token", loginTok.token);
            await sendTelegramMessage(botToken, chatId, lt.notLinked, { remove_keyboard: true });
            return new Response("OK", { status: 200 });
          }

          const { data: updatedTok, error: approveErr } = await admin
            .from("telegram_login_tokens")
            .update({ status: "approved", user_id: prof.id })
            .eq("token", loginTok.token)
            .eq("status", "pending")
            .gt("expires_at", nowIso)
            .select("token")
            .maybeSingle();

          if (approveErr || !updatedTok?.token) {
            await sendTelegramMessage(botToken, chatId, lt.expired, { remove_keyboard: true });
          } else {
            await sendTelegramMessage(botToken, chatId, lt.approved, { remove_keyboard: true });
          }
          return new Response("OK", { status: 200 });
        }
      }
    }

    // 2. Handle /start <token>
    if (text.startsWith("/start ")) {
      const parts = text.split(/\s+/);
      const token = (parts[1] || "").trim();
      const nowIso = new Date().toISOString();

      // 2a. Handle /start login_<token> (Website "Sign in with Telegram")
      if (token.startsWith("login_")) {
        const loginToken = token.slice(6).trim();
        const { data: loginRow } = await admin
          .from("telegram_login_tokens")
          .select("token, status, lang, telegram_chat_id, expires_at")
          .eq("token", loginToken)
          .maybeSingle();

        const loginLang = normalizeLang(loginRow?.lang || userLangCode, "en");
        const lt = getWebLoginStrings(loginLang);
        const expiresMs = loginRow?.expires_at ? Date.parse(String(loginRow.expires_at)) : NaN;

        if (!loginRow || loginRow.status !== "pending" || !Number.isFinite(expiresMs) || expiresMs < Date.now()) {
          await sendTelegramMessage(botToken, chatId, lt.expired, { remove_keyboard: true });
          return new Response("OK", { status: 200 });
        }

        if (loginRow.telegram_chat_id && Number(loginRow.telegram_chat_id) !== chatId) {
          await sendTelegramMessage(botToken, chatId, lt.expired, { remove_keyboard: true });
          return new Response("OK", { status: 200 });
        }

        if (!loginRow.telegram_chat_id) {
          const { data: boundRow, error: bindErr } = await admin
            .from("telegram_login_tokens")
            .update({ telegram_chat_id: chatId })
            .eq("token", loginToken)
            .eq("status", "pending")
            .is("telegram_chat_id", null)
            .select("token")
            .maybeSingle();

          if (bindErr || !boundRow?.token) {
            await sendTelegramMessage(botToken, chatId, lt.expired, { remove_keyboard: true });
            return new Response("OK", { status: 200 });
          }
        }

        const { data: linkedProf } = await admin
          .from("profiles")
          .select("id")
          .eq("telegram_chat_id", chatId)
          .limit(1)
          .maybeSingle();

        if (linkedProf?.id) {
          await sendTelegramMessage(botToken, chatId, lt.confirmPrompt, {
            keyboard: [
              [{ text: lt.btnConfirm }],
              [{ text: lt.btnCancel }],
            ],
            resize_keyboard: true,
            one_time_keyboard: true,
          });
        } else {
          await admin
            .from("telegram_login_tokens")
            .update({ status: "cancelled", bound_count: -1 })
            .eq("token", loginToken);
          const botT = getTelegramBotStrings(loginLang);
          const appOrigin = safeOrigin(null);
          await sendTelegramMessage(botToken, chatId, lt.notLinked, {
            inline_keyboard: [
              [{ text: botT.btnOpenValuon, web_app: { url: `${appOrigin}/login?lang=${loginLang}` } }],
            ],
          });
        }
        return new Response("OK", { status: 200 });
      }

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
