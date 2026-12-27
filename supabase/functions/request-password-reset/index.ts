import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import {
  buildCorsHeaders,
  DEFAULT_ALLOWED_ORIGINS,
  DEFAULT_APP_ORIGIN,
  isLocalDevOrigin,
} from '../_shared/cors.ts';
import { extractClientIp } from '../_shared/ip.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function getAllowedOrigins(): string[] {
  const allowEnv = (Deno.env.get('ALLOWED_ORIGINS') || '').trim();
  if (!allowEnv) return DEFAULT_ALLOWED_ORIGINS;
  const parsed = allowEnv
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return parsed.length > 0 ? parsed : DEFAULT_ALLOWED_ORIGINS;
}

function sanitizeResetRedirectTo(raw: unknown): string {
  const fallbackOrigin = (Deno.env.get('APP_BASE_URL') || DEFAULT_APP_ORIGIN).replace(/\/+$/, '');
  const fallback = `${fallbackOrigin}/reset-password`;
  if (typeof raw !== 'string' || !raw.trim()) return fallback;

  try {
    const parsed = new URL(raw.trim());
    const origin = parsed.origin.replace(/\/+$/, '');
    const allowLocalDev = Deno.env.get('ALLOW_LOCAL_DEV_ORIGINS') === 'true';
    const isAllowedOrigin = getAllowedOrigins().includes(origin) || (allowLocalDev && isLocalDevOrigin(origin));
    if (!isAllowedOrigin) return fallback;

    const pathname = parsed.pathname === '/reset-password.html' ? '/reset-password.html' : '/reset-password';
    const safeUrl = new URL(`${origin}${pathname}`);

    const innerRedirect = (parsed.searchParams.get('redirect') || '').trim();
    if (innerRedirect && !innerRedirect.includes('\\') && !innerRedirect.startsWith('//')) {
      try {
        const innerParsed = new URL(innerRedirect, origin);
        if (
          innerParsed.origin === origin &&
          !/^\/(login|register|reset-password)(\.html)?$/i.test(innerParsed.pathname)
        ) {
          safeUrl.searchParams.set('redirect', `${innerParsed.pathname}${innerParsed.search}${innerParsed.hash}`);
        }
      } catch (_) { /* ignore invalid inner redirect */ }
    }

    return safeUrl.toString();
  } catch (_) {
    return fallback;
  }
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed' }, 405, corsHeaders);
  }

  try {
    const payload = await req.json().catch(() => null);
    const email = typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : '';
    const captchaToken = typeof payload?.captchaToken === 'string' ? payload.captchaToken.trim() : '';

    if (!EMAIL_RE.test(email) || email.length > 254) {
      return jsonResponse({ error: 'invalid_email' }, 400, corsHeaders);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
      return jsonResponse({ error: 'server_misconfigured' }, 500, corsHeaders);
    }

    const allowNoCaptcha = Deno.env.get('ALLOW_NO_CAPTCHA') === 'true';
    if (!captchaToken && !allowNoCaptcha) {
      return jsonResponse({ error: 'captcha_failed' }, 400, corsHeaders);
    }

    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // 1. Per-IP limit: max 5 requests per 1 minute
    const clientIp = extractClientIp(req) || 'unknown';
    const ipHash = await sha256Hex(`password-reset-ip:${clientIp}`);
    const { data: ipAllowed, error: ipRlErr } = await serviceClient.rpc('check_and_log_rate_limit', {
      p_bucket: 'password_reset_ip',
      p_subject: ipHash,
      p_limit: 5,
      p_window: '00:01:00',
    });
    if (ipRlErr) {
      console.error('[request-password-reset] IP rate limit check failed:', ipRlErr.message);
      return jsonResponse({ error: 'service_unavailable' }, 503, corsHeaders);
    }
    if (ipAllowed === false) {
      return jsonResponse({ error: 'rate_limited' }, 429, corsHeaders);
    }

    // 2. Per-email limit: max 2 requests per 5 minutes (prevents bombing a single inbox)
    const emailHash = await sha256Hex(`password-reset-email:${email}`);
    const { data: emailAllowed, error: emailRlErr } = await serviceClient.rpc('check_and_log_rate_limit', {
      p_bucket: 'password_reset_email',
      p_subject: emailHash,
      p_limit: 2,
      p_window: '00:05:00',
    });
    if (emailRlErr) {
      console.error('[request-password-reset] email rate limit check failed:', emailRlErr.message);
      return jsonResponse({ error: 'service_unavailable' }, 503, corsHeaders);
    }
    if (emailAllowed === false) {
      return jsonResponse({ error: 'rate_limited' }, 429, corsHeaders);
    }

    const safeRedirectTo = sanitizeResetRedirectTo(payload?.redirectTo);
    const authClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        flowType: 'implicit',
      },
    });

    const resetOptions: { redirectTo: string; captchaToken?: string } = {
      redirectTo: safeRedirectTo,
    };
    if (captchaToken) {
      resetOptions.captchaToken = captchaToken;
    }

    const { error: resetError } = await authClient.auth.resetPasswordForEmail(email, resetOptions);

    if (resetError) {
      const msg = (resetError.message || '').toLowerCase();
      if (msg.includes('captcha')) {
        return jsonResponse({ error: 'captcha_failed' }, 400, corsHeaders);
      }
      if (resetError.status === 429 || msg.includes('rate limit') || msg.includes('only request this after')) {
        return jsonResponse({ error: 'rate_limited' }, 429, corsHeaders);
      }
      console.error('[request-password-reset] resetPasswordForEmail error:', resetError.message);
      return jsonResponse({ error: 'reset_failed' }, 500, corsHeaders);
    }

    // Always return identical 200 response regardless of whether the account exists (GDPR anti-enumeration)
    return jsonResponse({ ok: true }, 200, corsHeaders);
  } catch (err) {
    console.error('[request-password-reset] unexpected error:', err);
    return jsonResponse({ error: 'server_error' }, 500, corsHeaders);
  }
});
