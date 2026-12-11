import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import webpush from 'npm:web-push@3.6.7';
import { buildCorsHeaders as buildBaseCorsHeaders } from '../_shared/cors.ts';

const APP_BASE_URL = (Deno.env.get('APP_BASE_URL') || 'https://valuon.online').replace(/\/+$/, '');

function buildCorsHeaders(req: Request): Record<string, string> {
  return buildBaseCorsHeaders(req, { extraHeaders: ['x-push-secret'] });
}

function jsonResponse(body: Record<string, unknown>, status: number, corsHeaders: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function telegramEmojiForType(type: string): string {
  switch (type) {
    case 'receipt_issued': return '🧾';
    case 'receipt_voided': return '🚫';
    case 'receipt_refunded':
    case 'receipt_partially_refunded': return '↩️';
    case 'weekly_digest': return '📊';
    case 'phone_linked': return '📱';
    case 'phone_unlinked': return '🔕';
    case 'warranty_expiring_today':
    case 'warranty_expired': return '⚠️';
    default: return '⏰';
  }
}

const testPushCooldownByUser = new Map<string, number>();
const TEST_PUSH_COOLDOWN_MS = 15_000;

async function sendTelegramAlert(
  chatId: number,
  notifType: string,
  content: { title: string; body: string; url: string },
  lang: string,
): Promise<{ sent: boolean; blocked: boolean; transientError: boolean }> {
  const botToken = (Deno.env.get('TELEGRAM_BOT_TOKEN') || '').trim();
  if (!botToken || !chatId) return { sent: false, blocked: false, transientError: false };

  const isRu = lang === 'ru';
  const emoji = telegramEmojiForType(notifType);
  const fullUrl = content.url.startsWith('http')
    ? content.url
    : `${APP_BASE_URL}${content.url.startsWith('/') ? '' : '/'}${content.url}`;
  const btnText = notifType === 'receipt_issued'
    ? (isRu ? '🧾 Открыть чек в Valuon' : '🧾 Open receipt in Valuon')
    : (isRu ? 'Открыть в Valuon' : 'Open in Valuon');

  const text = `${emoji} <b>${escapeHtml(content.title)}</b>\n${escapeHtml(content.body)}`;
  const reqBody = JSON.stringify({
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [[{ text: btnText, url: fullUrl }]],
    },
  });

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: reqBody,
      });
      if (res.ok) {
        return { sent: true, blocked: false, transientError: false };
      }
      const errText = await res.text();
      console.error(`[send-push] telegram send attempt ${attempt} failed:`, res.status, errText);
      if (res.status === 403) {
        return { sent: false, blocked: true, transientError: false };
      }
      const isTransient = res.status >= 500 || res.status === 429;
      if (!isTransient) {
        return { sent: false, blocked: false, transientError: false };
      }
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 600));
      } else {
        return { sent: false, blocked: false, transientError: true };
      }
    } catch (err) {
      console.error(`[send-push] telegram send attempt ${attempt} error:`, err);
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 600));
      } else {
        return { sent: false, blocked: false, transientError: true };
      }
    }
  }
  return { sent: false, blocked: false, transientError: true };
}

function formatPushContent(row: { type: string; payload: Record<string, unknown> }, lang: string) {
  const isRu = lang === 'ru';
  const p = row.payload || {};
  const receiptNum = p.receipt_number ? `#RCP-${p.receipt_number}` : '';
  const shop = String(p.shop_name || 'Valuon');
  const item = String(p.item_name || (isRu ? 'Товар' : 'Item'));
  const currency = String(p.currency || 'EUR');
  const fmtAmt = (val: unknown) => {
    const n = Number(val);
    return Number.isFinite(n) ? `${n.toFixed(2)} ${currency}` : '';
  };

  switch (row.type) {
    case 'weekly_digest': {
      const active = Number(p.active_warranties) || 0;
      const expiring = Number(p.expiring_30d) || 0;
      const newReceipts = Number(p.new_receipts_7d) || 0;
      return {
        title: isRu ? 'Еженедельная сводка Valuon' : 'Valuon Weekly Digest',
        body: isRu
          ? `Активных гарантий: ${active} · Истекают за 30 дн.: ${expiring} · Новых чеков: ${newReceipts}`
          : `Active warranties: ${active} · Expiring in 30d: ${expiring} · New receipts: ${newReceipts}`,
        url: '/dashboard#view-notifications',
      };
    }
    case 'phone_linked': {
      const ph = String(p.phone || '');
      return {
        title: isRu ? 'Номер телефона привязан' : 'Phone number linked',
        body: isRu
          ? `Номер ${ph} подтверждён через Telegram.`
          : `Phone ${ph} verified via Telegram.`,
        url: '/dashboard#view-settings',
      };
    }
    case 'phone_unlinked': {
      const ph = String(p.phone || '');
      return {
        title: isRu ? 'Номер телефона удалён' : 'Phone number removed',
        body: isRu
          ? `Номер ${ph} отвязан от вашего аккаунта.`
          : `Phone ${ph} has been unlinked from your account.`,
        url: '/dashboard#view-settings',
      };
    }
    case 'receipt_issued':
      return {
        title: isRu ? `Новый чек ${receiptNum}`.trim() : `New receipt ${receiptNum}`.trim(),
        body: isRu
          ? `Магазин «${shop}» выписал чек на ${fmtAmt(p.gross_total)}.`
          : `${shop} issued a receipt for ${fmtAmt(p.gross_total)}.`,
        url: '/dashboard#view-receipts',
      };
    case 'receipt_voided':
      return {
        title: isRu ? `Чек ${receiptNum} аннулирован`.trim() : `Receipt ${receiptNum} voided`.trim(),
        body: isRu
          ? `Магазин «${shop}» аннулировал чек.`
          : `${shop} voided the receipt.`,
        url: '/dashboard#view-notifications',
      };
    case 'receipt_refunded':
      return {
        title: isRu ? `Возврат по чеку ${receiptNum}`.trim() : `Refund on receipt ${receiptNum}`.trim(),
        body: isRu
          ? `Магазин «${shop}» оформил полный возврат (${fmtAmt(p.gross_total ?? p.refunded_amount)}).`
          : `${shop} issued a full refund (${fmtAmt(p.gross_total ?? p.refunded_amount)}).`,
        url: '/dashboard#view-notifications',
      };
    case 'receipt_partially_refunded':
      return {
        title: isRu ? `Частичный возврат ${receiptNum}`.trim() : `Partial refund ${receiptNum}`.trim(),
        body: isRu
          ? `Магазин «${shop}» вернул часть позиций (${fmtAmt(p.amount_delta ?? p.refunded_amount)}).`
          : `${shop} refunded part of your order (${fmtAmt(p.amount_delta ?? p.refunded_amount)}).`,
        url: '/dashboard#view-notifications',
      };
    case 'warranty_expiring_today':
      return {
        title: isRu ? `Гарантия «${item}» истекает сегодня` : `Warranty for "${item}" expires today`,
        body: isRu
          ? 'Последний день гарантии. Проверьте состояние устройства.'
          : 'Last day of warranty. Check device condition.',
        url: '/dashboard#view-notifications',
      };
    case 'warranty_expired':
      return {
        title: isRu ? `Гарантия «${item}» истекла` : `Warranty for "${item}" has expired`,
        body: isRu
          ? 'Срок гарантийного обслуживания завершён.'
          : 'The warranty period has ended.',
        url: '/dashboard#view-notifications',
      };
    case 'warranty_expiring_7d':
    case 'warranty_expiring_30d':
    default: {
      let daysText = isRu ? 'Скоро истекает гарантия.' : 'Warranty is expiring soon.';
      if (typeof p.warranty_end_date === 'string') {
        const endMs = Date.parse(`${p.warranty_end_date}T00:00:00Z`);
        const now = new Date();
        const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
        const days = Math.round((endMs - todayMs) / 86400000);
        if (Number.isFinite(days) && days > 0) {
          daysText = isRu
            ? `Осталось ${days} дн. Проверьте состояние устройства.`
            : `${days} days left. Check device condition.`;
        }
      }
      return {
        title: isRu ? `Гарантия «${item}» истекает` : `Warranty for "${item}" is expiring`,
        body: daysText,
        url: '/dashboard#view-notifications',
      };
    }
  }
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405, corsHeaders);

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: 'server_misconfigured' }, 500, corsHeaders);
    }

    const authHeaderEarly = (req.headers.get('authorization') || '').trim();
    const headerSecret = (req.headers.get('x-push-secret') || '').trim();
    if (!authHeaderEarly && !headerSecret) {
      return jsonResponse({ error: 'unauthorized' }, 401, corsHeaders);
    }

    const body = await req.json().catch(() => ({}));
    const isTestRequest = body?.test === true;

    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const loadPushConfig = async () => {
      const { data: cfg, error: cfgErr } = await serviceClient.rpc('get_push_config');
      if (cfgErr || !cfg) {
        console.error('[send-push] config error:', cfgErr?.message);
        return null;
      }
      const vapidPublic = Deno.env.get('VAPID_PUBLIC_KEY') || cfg.vapid_public_key;
      const vapidPrivate = Deno.env.get('VAPID_PRIVATE_KEY') || cfg.vapid_private_key;
      const vapidSubject = Deno.env.get('VAPID_SUBJECT') || cfg.vapid_subject || 'mailto:support@valuon.online';
      const webhookSecret = Deno.env.get('PUSH_WEBHOOK_SECRET') || cfg.webhook_secret || '';
      const hasVapid = Boolean(vapidPublic && vapidPrivate);
      if (hasVapid) {
        webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
      }
      return { hasVapid, webhookSecret };
    };

    if (isTestRequest) {
      // Authenticate user JWT BEFORE touching Vault / DB config
      const jwt = authHeaderEarly.replace(/^Bearer\s+/i, '').trim();
      if (!jwt) return jsonResponse({ error: 'unauthorized' }, 401, corsHeaders);
      const { data: userData, error: userErr } = await serviceClient.auth.getUser(jwt);
      if (userErr || !userData?.user?.id) return jsonResponse({ error: 'unauthorized' }, 401, corsHeaders);

      const nowMs = Date.now();
      // Prune expired cooldown entries to keep Map bounded
      if (testPushCooldownByUser.size > 200) {
        for (const [uid, ts] of testPushCooldownByUser.entries()) {
          if (nowMs - ts >= TEST_PUSH_COOLDOWN_MS) testPushCooldownByUser.delete(uid);
        }
      }
      const prevTestMs = testPushCooldownByUser.get(userData.user.id) || 0;
      if (nowMs - prevTestMs < TEST_PUSH_COOLDOWN_MS) {
        return jsonResponse({ error: 'rate_limited' }, 429, corsHeaders);
      }
      testPushCooldownByUser.set(userData.user.id, nowMs);

      const pushCfg = await loadPushConfig();
      if (!pushCfg) return jsonResponse({ error: 'config_error' }, 500, corsHeaders);
      if (!pushCfg.hasVapid) {
        return jsonResponse({ error: 'vapid_not_configured' }, 503, corsHeaders);
      }

      const { data: subs } = await serviceClient
        .from('push_subscriptions')
        .select('id, endpoint, p256dh, auth, lang')
        .eq('user_id', userData.user.id);

      let sent = 0;
      const staleIds: string[] = [];
      await Promise.allSettled((subs || []).map(async (sub) => {
        const isRu = sub.lang === 'ru';
        const pushPayload = JSON.stringify({
          title: isRu ? 'Valuon — уведомления включены' : 'Valuon — notifications enabled',
          body: isRu
            ? 'Вы будете получать напоминания о гарантиях и новых чеках.'
            : 'You will receive warranty reminders and new receipt alerts.',
          url: '/dashboard#view-notifications',
          tag: 'valuon-test',
        });
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            pushPayload,
          );
          sent++;
        } catch (err: unknown) {
          const status = (err as { statusCode?: number })?.statusCode;
          if (status === 404 || status === 410) staleIds.push(sub.id);
          else console.error('[send-push] test send error:', status, (err as Error)?.message);
        }
      }));
      if (staleIds.length > 0) {
        await serviceClient.from('push_subscriptions').delete().in('id', staleIds);
      }
      return jsonResponse({ ok: true, sent }, 200, corsHeaders);
    }

    // Webhook mode: require x-push-secret header BEFORE calling get_push_config()
    if (!headerSecret) {
      return jsonResponse({ error: 'forbidden' }, 403, corsHeaders);
    }
    const envWebhookSecret = (Deno.env.get('PUSH_WEBHOOK_SECRET') || '').trim();
    if (envWebhookSecret && !timingSafeEqual(headerSecret, envWebhookSecret)) {
      return jsonResponse({ error: 'forbidden' }, 403, corsHeaders);
    }

    const pushCfg = await loadPushConfig();
    if (!pushCfg) return jsonResponse({ error: 'config_error' }, 500, corsHeaders);
    const { hasVapid, webhookSecret } = pushCfg;

    if (!timingSafeEqual(headerSecret, webhookSecret)) {
      return jsonResponse({ error: 'forbidden' }, 403, corsHeaders);
    }

    const notificationId = typeof body?.notification_id === 'string' ? body.notification_id.trim() : '';
    if (!notificationId) {
      return jsonResponse({ error: 'missing_notification_id' }, 400, corsHeaders);
    }

    // Atomically claim notification before dispatching external requests (prevents duplicate sends)
    const { data: notif, error: notifErr } = await serviceClient
      .from('notifications')
      .update({ push_sent_at: new Date().toISOString() })
      .eq('id', notificationId)
      .is('push_sent_at', null)
      .is('dismissed_at', null)
      .select('id, user_id, type, payload')
      .maybeSingle();

    if (notifErr) {
      console.error('[send-push] claim error:', notifErr.message);
      return jsonResponse({ error: 'db_error' }, 500, corsHeaders);
    }
    if (!notif) {
      return jsonResponse({ ok: true, skipped: true }, 200, corsHeaders);
    }

    // Fetch user notification preferences + Telegram chat ID
    let profile: Record<string, unknown> | null = null;
    const p1 = await serviceClient
      .from('profiles')
      .select('expiry_alerts, telegram_chat_id, telegram_alerts, telegram_lang')
      .eq('id', notif.user_id)
      .maybeSingle();
    if (p1.error && String(p1.error.code || '') === '42703') {
      const p2 = await serviceClient
        .from('profiles')
        .select('expiry_alerts, telegram_chat_id')
        .eq('id', notif.user_id)
        .maybeSingle();
      profile = p2.data as Record<string, unknown> | null;
    } else {
      profile = p1.data as Record<string, unknown> | null;
    }

    if (notif.type.startsWith('warranty_') && profile && profile.expiry_alerts === false) {
      return jsonResponse({ ok: true, skipped: 'expiry_alerts_disabled' }, 200, corsHeaders);
    }

    let sent = 0;
    let tgSent = false;
    let hadTransientFailure = false;

    // 1. Deliver via Telegram if user linked @Valuonbot and alerts are enabled
    if (profile?.telegram_chat_id && profile?.telegram_alerts !== false) {
      const tgLang = profile.telegram_lang === 'en' ? 'en' : 'ru';
      const tgContent = formatPushContent(notif, tgLang);
      const tgRes = await sendTelegramAlert(Number(profile.telegram_chat_id), notif.type, tgContent, tgLang);
      tgSent = tgRes.sent;
      if (tgSent) sent++;
      if (tgRes.transientError) hadTransientFailure = true;
      if (tgRes.blocked) {
        // User blocked @Valuonbot — pause telegram_alerts so we don't keep hitting 403
        await serviceClient
          .from('profiles')
          .update({ telegram_alerts: false, updated_at: new Date().toISOString() })
          .eq('id', notif.user_id);
      }
    }

    // 2. Deliver via Web Push subscriptions in parallel (skip if VAPID keys are missing)
    const staleIds: string[] = [];
    if (hasVapid) {
      const { data: subs } = await serviceClient
        .from('push_subscriptions')
        .select('id, endpoint, p256dh, auth, lang')
        .eq('user_id', notif.user_id);

      await Promise.allSettled((subs || []).map(async (sub) => {
        const content = formatPushContent(notif, sub.lang || 'en');
        const pushPayload = JSON.stringify({
          title: content.title,
          body: content.body,
          url: content.url,
          tag: `valuon-${notif.id}`,
        });
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            await webpush.sendNotification(
              { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
              pushPayload,
            );
            sent++;
            break;
          } catch (err: unknown) {
            const status = (err as { statusCode?: number })?.statusCode;
            if (status === 404 || status === 410) {
              staleIds.push(sub.id);
              break;
            }
            const isTransient = !status || status >= 500 || status === 429;
            console.error(`[send-push] delivery attempt ${attempt} error:`, status, (err as Error)?.message);
            if (isTransient && attempt < 2) {
              await new Promise((r) => setTimeout(r, 600));
            } else {
              if (isTransient) hadTransientFailure = true;
              break;
            }
          }
        }
      }));

      if (staleIds.length > 0) {
        await serviceClient.from('push_subscriptions').delete().in('id', staleIds);
      }
    }

    // If every attempted channel failed transiently (0 delivered), unclaim push_sent_at so it can be retried
    if (sent === 0 && hadTransientFailure) {
      await serviceClient
        .from('notifications')
        .update({ push_sent_at: null })
        .eq('id', notif.id);
      return jsonResponse({ ok: false, error: 'delivery_failed', sent: 0 }, 503, corsHeaders);
    }

    return jsonResponse({ ok: true, sent, telegram: tgSent, pruned: staleIds.length }, 200, corsHeaders);
  } catch (err) {
    console.error('[send-push] unexpected error:', err);
    return jsonResponse({ error: 'server_error' }, 500, corsHeaders);
  }
});
