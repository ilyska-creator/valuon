import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const E164_RE = /^\+[1-9]\d{6,14}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

const DEFAULT_ALLOWED_ORIGINS = [
  'https://valuon.online',
  'https://www.valuon.online',
  'https://valuon.vercel.app',
  'https://valuon.app',
  'https://www.valuon.app',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') || '';
  const allowEnv = Deno.env.get('ALLOWED_ORIGINS') || '';
  const allowedList = allowEnv
    ? allowEnv.split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;

  const isVercelPreview = !allowEnv && /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin);
  const isLocalDev = !allowEnv && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  const allowOrigin = (origin && (allowedList.includes(origin) || isVercelPreview || isLocalDev))
    ? origin
    : allowedList[0];

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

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
  let score = 0;
  if (password.length >= 8) score++;
  if (/[A-Z]/.test(password)) score++;
  if (/[a-z]/.test(password)) score++;
  if (/[0-9]/.test(password)) score++;
  return score >= 3;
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
    if (rawPhone && !E164_RE.test(rawPhone)) {
      return jsonResponse({ error: 'invalid_phone' }, 400, corsHeaders);
    }
    if (!firstName || firstName.length > 100 || !lastName || lastName.length > 100) {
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

    const turnstileSecret = Deno.env.get('TURNSTILE_SECRET_KEY') || '';
    let forwardCaptchaToAuth = true;
    if (turnstileSecret) {
      const clientIp = req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for');
      const captchaOk = await verifyTurnstile(turnstileSecret, captchaToken, clientIp);
      if (!captchaOk) {
        return jsonResponse({ error: 'captcha_failed' }, 400, corsHeaders);
      }
      forwardCaptchaToAuth = false;
    } else if (!captchaToken) {
      return jsonResponse({ error: 'captcha_failed' }, 400, corsHeaders);
    }

    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    if (rawPhone) {
      const { data: existingPhone, error: phoneLookupErr } = await serviceClient
        .from('profiles')
        .select('id')
        .eq('phone', rawPhone)
        .maybeSingle();

      if (phoneLookupErr && phoneLookupErr.code !== '42703') {
        console.error('[register-user] phone lookup error:', phoneLookupErr.message);
        return jsonResponse({ error: 'server_error' }, 500, corsHeaders);
      }
      if (existingPhone?.id) {
        return jsonResponse({ error: 'phone_taken' }, 409, corsHeaders);
      }
    }

    const displayName = `${firstName} ${lastName}`;
    const authClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const signUpOptions: Record<string, unknown> = {
      data: {
        display_name: displayName,
        first_name: firstName,
        last_name: lastName,
        phone: rawPhone || null,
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
      const baseProfile: Record<string, unknown> = {
        id: signUpData.user.id,
        email,
        first_name: firstName,
        last_name: lastName,
        birthdate: birthdate || null,
        currency,
      };
      const profilePayload = rawPhone ? { ...baseProfile, phone: rawPhone } : baseProfile;

      const { error: profileErr } = await serviceClient
        .from('profiles')
        .upsert(profilePayload, { onConflict: 'id' });

      if (profileErr && profileErr.code === '42703') {
        await serviceClient.from('profiles').upsert(baseProfile, { onConflict: 'id' });
      } else if (profileErr) {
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
