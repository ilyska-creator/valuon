import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import webpush from 'npm:web-push@3.6.7';
import { buildCorsHeaders as buildBaseCorsHeaders } from '../_shared/cors.ts';
import {
  formatPushNotification,
  getTelegramOpenButton,
  getTestPushMessage,
  normalizeLang,
} from '../_shared/i18n.ts';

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
    case 'receipt_claimed': return '✅';
    case 'receipt_voided': return '🚫';
    case 'receipt_refunded':
    case 'receipt_partially_refunded': return '↩️';
    case 'weekly_digest': return '📊';
    case 'phone_linked': return '📱';
    case 'phone_unlinked': return '🔕';
    case 'warranty_expiring_today':
    case 'warranty_expired': return '⚠️';
    case 'warranty_expiring_7d':
    case 'warranty_expiring_30d': return '⏰';
    default: return '🔔';
  }
}

const TEST_PUSH_COOLDOWN_SEC = 15;

function isAllowedPushEndpoint(raw: unknown): boolean {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'fcm.googleapis.com' ||
    host === 'android.googleapis.com' ||
    host === 'web.push.apple.com' ||
    host.endsWith('.push.apple.com') ||
    host.endsWith('.push.services.mozilla.com') ||
    host.endsWith('.notify.windows.com') ||
    host.endsWith('.push.microsoft.com')
  ) {
    return true;
  }
  return false;
}

async function sendTelegramAlert(
  chatId: number,
  notifType: string,
  content: { title: string; body: string; url: string },
  lang: string,
): Promise<{ sent: boolean; blocked: boolean; transientError: boolean }> {
  const botToken = (Deno.env.get('TELEGRAM_BOT_TOKEN') || '').trim();
  if (!botToken || !chatId) return { sent: false, blocked: false, transientError: false };

  const normLang = normalizeLang(lang, 'en');
  const emoji = telegramEmojiForType(notifType);
  const rawFullUrl = content.url.startsWith('http')
    ? content.url
    : `${APP_BASE_URL}${content.url.startsWith('/') ? '' : '/'}${content.url}`;
  // Telegram Mini App clients overwrite URL #hash with #tgWebAppData=..., so pass view as ?view=...
  const fullUrl = rawFullUrl.replace(/#view-([a-z0-9-]+)$/i, '?view=view-$1');
  const btnText = getTelegramOpenButton(notifType, normLang);

  const text = `${emoji} <b>${escapeHtml(content.title)}</b>\n${escapeHtml(content.body)}`;
  const reqBody = JSON.stringify({
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [[{ text: btnText, web_app: { url: fullUrl } }]],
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
  return formatPushNotification(row, lang);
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

      const { data: rlAllowed, error: rlErr } = await serviceClient.rpc('check_and_log_rate_limit', {
        p_bucket: 'send_push_test',
        p_subject: userData.user.id,
        p_limit: 1,
        p_window: `00:00:${String(TEST_PUSH_COOLDOWN_SEC).padStart(2, '0')}`,
      });
      if (rlErr) {
        console.error('[send-push] rate limit check failed:', rlErr.message);
        return jsonResponse({ error: 'service_unavailable' }, 503, corsHeaders);
      }
      if (rlAllowed === false) {
        return jsonResponse({ error: 'rate_limited' }, 429, corsHeaders);
      }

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
        if (!isAllowedPushEndpoint(sub.endpoint)) {
          console.warn('[send-push] rejected disallowed push endpoint:', sub.id);
          staleIds.push(sub.id);
          return;
        }
        const testMsg = getTestPushMessage(normalizeLang(sub.lang, 'en'));
        const pushPayload = JSON.stringify({
          title: testMsg.title,
          body: testMsg.body,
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
      const tgLang = normalizeLang(profile.telegram_lang, 'en');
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
        if (!isAllowedPushEndpoint(sub.endpoint)) {
          console.warn('[send-push] rejected disallowed push endpoint:', sub.id);
          staleIds.push(sub.id);
          return;
        }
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
