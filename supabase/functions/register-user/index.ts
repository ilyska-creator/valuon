import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
import { buildCorsHeaders } from '../_shared/cors.ts';
import { extractClientIp } from '../_shared/ip.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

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

async function verifyTurnstile(secret: string, token: string, remoteIp: string | null): Promise<boolean> {
  if (!token) return false;
  const form = new URLSearchParams();
  form.set('secret', secret);
  form.set('response', token);
  if (remoteIp) form.set('remoteip', remoteIp);

  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: form,
  });
  if (!res.ok) return false;
  const data = await res.json().catch(() => null);
  return Boolean(data?.success);
}

function isStrongPassword(password: string): boolean {
  if (password.length < 8 || password.length > 128) return false;
  let classes = 0;
  if (/[A-Z]/.test(password)) classes++;
  if (/[a-z]/.test(password)) classes++;
  if (/[0-9]/.test(password)) classes++;
  if (/[^A-Za-z0-9]/.test(password)) classes++;
  return classes >= 3;
}

function isValidBirthdate(str: string): boolean {
  if (!DATE_RE.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return false;

  const now = new Date();
  let age = now.getUTCFullYear() - y;
  const mDiff = now.getUTCMonth() - (m - 1);
  if (mDiff < 0 || (mDiff === 0 && now.getUTCDate() < d)) age--;
  return age >= 16 && age <= 120;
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
    const password = typeof payload?.password === 'string' ? payload.password : '';
    const rawPhone = typeof payload?.phone === 'string' ? payload.phone.trim() : '';
    const firstName = typeof payload?.firstName === 'string' ? payload.firstName.trim() : '';
    const lastName = typeof payload?.lastName === 'string' ? payload.lastName.trim() : '';
    const birthdate = typeof payload?.birthdate === 'string' ? payload.birthdate.trim() : '';
    const currencyRaw = typeof payload?.currency === 'string' ? payload.currency.trim().toUpperCase() : 'EUR';
    const captchaToken = typeof payload?.captchaToken === 'string' ? payload.captchaToken.trim() : '';

    if (!EMAIL_RE.test(email) || email.length > 254) {
      return jsonResponse({ error: 'invalid_email' }, 400, corsHeaders);
    }
    if (!isStrongPassword(password)) {
      return jsonResponse({ error: 'weak_password' }, 400, corsHeaders);
    }
    if (rawPhone) {
      return jsonResponse({ error: 'phone_verification_required' }, 400, corsHeaders);
    }
    if (firstName.length > 100 || lastName.length > 100) {
      return jsonResponse({ error: 'invalid_name' }, 400, corsHeaders);
    }
    if (birthdate && !isValidBirthdate(birthdate)) {
      return jsonResponse({ error: 'invalid_birthdate' }, 400, corsHeaders);
    }
    const currency = CURRENCY_RE.test(currencyRaw) ? currencyRaw : 'EUR';

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
      return jsonResponse({ error: 'server_misconfigured' }, 500, corsHeaders);
    }

    const turnstileSecret = (Deno.env.get('TURNSTILE_SECRET_KEY') || '').trim();
    const allowNoCaptcha = Deno.env.get('ALLOW_NO_CAPTCHA') === 'true';
    let forwardCaptchaToAuth = true;
    if (turnstileSecret) {
      const clientIp = extractClientIp(req);
      const captchaOk = await verifyTurnstile(turnstileSecret, captchaToken, clientIp);
      if (!captchaOk) {
        return jsonResponse({ error: 'captcha_failed' }, 400, corsHeaders);
      }
      forwardCaptchaToAuth = false;
    } else if (!allowNoCaptcha) {
      console.error('[register-user] TURNSTILE_SECRET_KEY is not configured');
      return jsonResponse({ error: 'server_misconfigured' }, 500, corsHeaders);
    } else if (!captchaToken) {
      return jsonResponse({ error: 'captcha_failed' }, 400, corsHeaders);
    }

    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const displayName = [firstName, lastName].filter(Boolean).join(' ') || email.split('@')[0] || 'User';
    const authClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const signUpOptions: Record<string, unknown> = {
      data: {
        display_name: displayName,
        first_name: firstName || null,
        last_name: lastName || null,
        birthdate: birthdate || null,
        currency,
        created_at: new Date().toISOString(),
      },
    };
    if (forwardCaptchaToAuth && captchaToken) {
      signUpOptions.captchaToken = captchaToken;
    }

    const { data: signUpData, error: signUpError } = await authClient.auth.signUp({
      email,
      password,
      options: signUpOptions,
    });

    if (signUpError) {
      const msg = (signUpError.message || '').toLowerCase();
      if (msg.includes('already registered') || msg.includes('already been registered')) {
        return jsonResponse({ error: 'email_taken' }, 409, corsHeaders);
      }
      if (msg.includes('captcha')) {
        return jsonResponse({ error: 'captcha_failed' }, 400, corsHeaders);
      }
      if (msg.includes('rate limit') || signUpError.status === 429) {
        return jsonResponse({ error: 'rate_limited' }, 429, corsHeaders);
      }
      if (msg.includes('password')) {
        return jsonResponse({ error: 'weak_password' }, 400, corsHeaders);
      }
      console.error('[register-user] signUp error:', signUpError.message);
      return jsonResponse({ error: 'signup_failed' }, 400, corsHeaders);
    }

    if (signUpData?.user && Array.isArray(signUpData.user.identities) && signUpData.user.identities.length === 0) {
      return jsonResponse({ error: 'email_taken' }, 409, corsHeaders);
    }

    if (signUpData?.user?.id) {
      const profilePayload: Record<string, unknown> = {
        id: signUpData.user.id,
        email,
        first_name: firstName || null,
        last_name: lastName || null,
        birthdate: birthdate || null,
        currency,
      };

      const { error: profileErr } = await serviceClient
        .from('profiles')
        .upsert(profilePayload, { onConflict: 'id' });

      if (profileErr) {
        console.error('[register-user] profile upsert error:', profileErr.message);
      }
    }

    const sess = signUpData?.session;
    return jsonResponse(
      {
        session: sess
          ? {
              access_token: sess.access_token,
              refresh_token: sess.refresh_token,
              expires_at: sess.expires_at,
              expires_in: sess.expires_in,
              token_type: sess.token_type,
            }
          : null,
        needsEmailConfirmation: !sess,
      },
      200,
      corsHeaders,
    );
  } catch (err) {
    console.error('[register-user] unexpected error:', err);
    return jsonResponse({ error: 'server_error' }, 500, corsHeaders);
  }
});
