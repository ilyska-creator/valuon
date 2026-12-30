#!/usr/bin/env node
// Local-only browser TOTP enrollment tool for the Valuon Founder account.
// Lives under scripts/ so it is NEVER copied into dist/, Vercel, or Service Worker cache.
//
// Security properties:
//   - Refuses CLI arguments so credentials never appear in shell history or ps output.
//   - Binds strictly to 127.0.0.1 (loopback only) on port 4319 (override with PORT env var).
//   - Serves an in-memory HTML page with Cache-Control: no-store and Referrer-Policy: no-referrer.
//   - Credentials, Turnstile tokens, QR code, TOTP secret, and JWT stay strictly in the
//     user's local browser RAM (persistSession: false) and go directly to Supabase Auth.
//     This local server NEVER receives or logs any secret, password, code, or token.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.argv.length > 2) {
    console.error('Do not pass credentials or options as CLI arguments.');
    console.error('Run: node scripts/founder-totp-setup.mjs');
    process.exit(1);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const supabaseClientJs = fs.readFileSync(path.join(ROOT, 'js', 'supabase-client.js'), 'utf8');
const defaultUrlMatch = supabaseClientJs.match(/https:\/\/[a-z0-9-]+\.supabase\.co/i);
const defaultKeyMatch = supabaseClientJs.match(/sb_publishable_[A-Za-z0-9_-]+/);

const DEFAULT_SUPABASE_URL = (process.env.SUPABASE_URL || defaultUrlMatch?.[0] || '').trim();
const DEFAULT_ANON_KEY = (process.env.SUPABASE_ANON_KEY || defaultKeyMatch?.[0] || '').trim();
const TURNSTILE_SITEKEY = (process.env.TURNSTILE_SITEKEY || '0x4AAAAAADxC9yNLOh3uKLe-').trim();
const PORT = Math.max(1024, Math.min(65535, Number(process.env.PORT) || 4319));
const HOST = '127.0.0.1';

function escapeJsString(str) {
    return JSON.stringify(String(str ?? '')).replace(/</g, '\\u003c');
}

const HTML = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Valuon — Локальная настройка TOTP основателя</title>
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
<style>
  :root {
    --bg: #f7f7f8; --card: #ffffff; --subtle: #f1f2f5;
    --text: #0f1115; --muted: #525866; --border: rgba(15, 23, 42, 0.12);
    --cta: #0f1115; --cta-text: #ffffff; --danger: #dc2626; --ok: #16a34a;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #090a0c; --card: #111317; --subtle: #1a1d24;
      --text: #f3f4f6; --muted: #9ca3af; --border: rgba(255, 255, 255, 0.12);
      --cta: #f3f4f6; --cta-text: #090a0c; --danger: #ef4444; --ok: #22c55e;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 20px;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif;
    background: var(--bg); color: var(--text);
  }
  .card {
    width: 100%; max-width: 460px; background: var(--card); border: 1px solid var(--border);
    border-radius: 20px; padding: 26px; display: flex; flex-direction: column; gap: 16px;
  }
  h1 { margin: 0; font-size: 1.2rem; }
  p { margin: 0; font-size: 0.875rem; line-height: 1.5; color: var(--muted); }
  .badge {
    display: inline-block; width: fit-content; padding: 4px 10px; border-radius: 999px;
    background: var(--subtle); border: 1px solid var(--border); font-size: 0.75rem; font-weight: 600;
  }
  form, .step { display: flex; flex-direction: column; gap: 12px; }
  .is-hidden { display: none !important; }
  label { display: flex; flex-direction: column; gap: 5px; font-size: 0.84rem; font-weight: 600; }
  input {
    width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border);
    background: var(--bg); color: var(--text); font: inherit; font-size: 0.94rem;
  }
  input.totp { text-align: center; letter-spacing: 0.28em; font-size: 1.25rem; font-family: ui-monospace, monospace; }
  button {
    height: 40px; padding: 0 14px; border-radius: 9px; border: 1px solid var(--border);
    background: var(--subtle); color: var(--text); font: inherit; font-size: 0.9rem; font-weight: 600; cursor: pointer;
  }
  button.primary { background: var(--cta); color: var(--cta-text); border-color: var(--cta); }
  button:disabled { opacity: 0.55; cursor: not-allowed; }
  .err { color: var(--danger); font-size: 0.84rem; min-height: 1.2em; white-space: pre-line; }
  .ok { color: var(--ok); font-size: 0.86rem; font-weight: 600; }
  .qr-box {
    display: flex; flex-direction: column; align-items: center; gap: 10px;
    padding: 16px; border-radius: 12px; background: var(--subtle); border: 1px solid var(--border);
  }
  .qr-box img { width: 200px; height: 200px; background: #fff; padding: 8px; border-radius: 8px; }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.82rem;
    word-break: break-all; padding: 10px 12px; border-radius: 8px;
    background: var(--subtle); border: 1px solid var(--border); user-select: all;
  }
  .turnstile-box { min-height: 65px; }
  .hint {
    padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(220,38,38,0.35);
    background: rgba(220,38,38,0.06); font-size: 0.82rem; line-height: 1.45;
  }
</style>
</head>
<body>
<main class="card">
  <span class="badge">LOCAL ONLY · 127.0.0.1</span>
  <h1>Первичная настройка TOTP основателя</h1>
  <p>Страница работает только локально. Пароль, QR-код, секрет TOTP и токены остаются в памяти браузера и отправляются напрямую в Supabase Auth.</p>

  <!-- Step 1: Sign in to pre-created founder account with Turnstile -->
  <form id="step-login" novalidate>
    <label>Email заранее созданного аккаунта основателя
      <input type="email" id="email" required autocomplete="off" placeholder="founder-account@example.com">
    </label>
    <label>Пароль
      <input type="password" id="password" required autocomplete="off">
    </label>
    <div class="turnstile-box">
      <div id="setup-turnstile"></div>
    </div>
    <div id="turnstile-domain-hint" class="hint is-hidden">
      <strong>Виджет Turnstile не разрешил текущий локальный адрес.</strong><br>
      Добавьте <code>localhost</code> во временный список разрешённых доменов в
      <strong>Cloudflare Dashboard → Turnstile → ваш виджет → Hostname Management</strong>,
      затем обновите страницу (<code>http://localhost:${PORT}/</code>). После настройки <code>localhost</code> можно удалить из списка.
    </div>
    <div id="login-err" class="err" role="alert"></div>
    <button type="submit" id="login-btn" class="primary">Войти и начать привязку TOTP</button>
  </form>

  <!-- Step 2: Scan QR and verify 6-digit code -->
  <form id="step-enroll" class="is-hidden" novalidate>
    <p>Отсканируйте QR-код в приложении-аутентификаторе (1Password, Apple Passwords, Google Authenticator, Authy) или введите секрет вручную:</p>
    <div class="qr-box">
      <img id="qr-img" src="" alt="QR-код TOTP">
      <div id="secret-text" class="mono"></div>
    </div>
    <label>6-значный код из приложения-аутентификатора
      <input type="text" id="totp-code" class="totp" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" placeholder="000000" required>
    </label>
    <div id="enroll-err" class="err" role="alert"></div>
    <button type="submit" id="verify-btn" class="primary">Подтвердить TOTP</button>
    <button type="button" id="cancel-btn">Отменить и выйти</button>
  </form>

  <!-- Step 3: Done — show only UUID and Factor ID -->
  <div id="step-done" class="step is-hidden">
    <p class="ok" id="done-title">TOTP подтверждён, локальная сессия завершена.</p>
    <p>Скопируйте эти два значения для секретов Supabase Edge Functions (QR-код и секрет TOTP уже очищены со страницы):</p>
    <pre id="done-env" class="mono"></pre>
    <button type="button" id="shutdown-btn" class="primary">Остановить локальный сервер</button>
  </div>
</main>

<script type="module">
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.111.0/+esm';

const SUPABASE_URL = ${escapeJsString(DEFAULT_SUPABASE_URL)};
const SUPABASE_ANON_KEY = ${escapeJsString(DEFAULT_ANON_KEY)};
const TURNSTILE_SITEKEY = ${escapeJsString(TURNSTILE_SITEKEY)};

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

const $ = (id) => document.getElementById(id);
let widgetId = null;
let captchaToken = '';
let enrolledFactorId = null;
let activeUserId = null;

function resetTurnstile() {
  captchaToken = '';
  if (typeof window.turnstile !== 'undefined' && widgetId !== null) {
    try { window.turnstile.reset(widgetId); } catch (_) {}
  }
}

function renderTurnstile() {
  if (typeof window.turnstile === 'undefined') {
    setTimeout(renderTurnstile, 150);
    return;
  }
  const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  widgetId = window.turnstile.render('#setup-turnstile', {
    sitekey: TURNSTILE_SITEKEY,
    theme: dark ? 'dark' : 'light',
    size: 'flexible',
    callback: (token) => {
      captchaToken = String(token || '');
      $('login-err').textContent = '';
      $('turnstile-domain-hint').classList.add('is-hidden');
    },
    'expired-callback': () => {
      captchaToken = '';
      $('login-err').textContent = 'Токен Turnstile истёк. Пройдите проверку ещё раз.';
      resetTurnstile();
    },
    'timeout-callback': () => {
      captchaToken = '';
      $('login-err').textContent = 'Время проверки Turnstile истекло. Попробуйте снова.';
      resetTurnstile();
    },
    'error-callback': (code) => {
      captchaToken = '';
      $('turnstile-domain-hint').classList.remove('is-hidden');
      $('login-err').textContent = 'Ошибка Turnstile (код: ' + String(code || 'unknown') + '). Проверьте разрешённые домены виджета.';
    },
  });
}
renderTurnstile();

function showStep(name) {
  $('step-login').classList.toggle('is-hidden', name !== 'login');
  $('step-enroll').classList.toggle('is-hidden', name !== 'enroll');
  $('step-done').classList.toggle('is-hidden', name !== 'done');
}

function wipeSecretsFromDom() {
  $('password').value = '';
  $('totp-code').value = '';
  $('qr-img').removeAttribute('src');
  $('secret-text').textContent = '';
}

async function finishWithIds(userId, factorId, alreadyVerified) {
  try { await supabase.auth.signOut({ scope: 'local' }); } catch (_) {}
  wipeSecretsFromDom();
  $('done-title').textContent = alreadyVerified
    ? 'У аккаунта уже есть подтверждённый TOTP-фактор (локальная сессия завершена).'
    : 'TOTP подтверждён, локальная сессия завершена.';
  $('done-env').textContent =
    'VALUON_FOUNDER_USER_ID=' + userId + '\\n' +
    'VALUON_FOUNDER_TOTP_FACTOR_ID=' + factorId;
  showStep('done');
}

$('step-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-err').textContent = '';
  const email = $('email').value.trim();
  const password = $('password').value;
  const token = captchaToken || (typeof window.turnstile !== 'undefined' && widgetId !== null ? window.turnstile.getResponse(widgetId) : '');

  if (!email || !password) {
    $('login-err').textContent = 'Введите email и пароль заранее созданного аккаунта.';
    return;
  }
  if (!token) {
    $('login-err').textContent = 'Сначала пройдите проверку Cloudflare Turnstile.';
    return;
  }

  $('login-btn').disabled = true;
  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
      options: { captchaToken: token },
    });
    if (error || !data?.user?.id) {
      $('login-err').textContent = 'Ошибка входа: ' + (error?.message || 'unknown');
      return;
    }

    activeUserId = data.user.id;
    $('password').value = '';

    const { data: factors, error: listErr } = await supabase.auth.mfa.listFactors();
    if (listErr) {
      $('login-err').textContent = 'Не удалось получить список факторов: ' + listErr.message;
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      return;
    }

    const verified = (factors?.totp || []).filter((f) => f.status === 'verified');
    if (verified.length > 0) {
      await finishWithIds(activeUserId, verified[0].id, true);
      return;
    }

    for (const stale of (factors?.all || []).filter((f) => f.factor_type === 'totp' && f.status !== 'verified')) {
      await supabase.auth.mfa.unenroll({ factorId: stale.id }).catch(() => {});
    }

    const { data: enrolled, error: enrollErr } = await supabase.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName: 'Valuon Founder',
    });
    if (enrollErr || !enrolled?.id || !enrolled?.totp) {
      $('login-err').textContent = 'Не удалось создать TOTP-фактор: ' + (enrollErr?.message || 'unknown');
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      return;
    }

    enrolledFactorId = enrolled.id;
    $('qr-img').src = enrolled.totp.qr_code;
    $('secret-text').textContent = enrolled.totp.secret;
    showStep('enroll');
    $('totp-code').focus();
  } finally {
    resetTurnstile();
    $('login-btn').disabled = false;
  }
});

$('step-enroll').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('enroll-err').textContent = '';
  const code = $('totp-code').value.replace(/\\s+/g, '');
  if (!/^\\d{6}$/.test(code) || !enrolledFactorId) {
    $('enroll-err').textContent = 'Введите 6-значный код.';
    return;
  }

  $('verify-btn').disabled = true;
  try {
    const { error } = await supabase.auth.mfa.challengeAndVerify({
      factorId: enrolledFactorId,
      code,
    });
    if (error) {
      $('enroll-err').textContent = 'Код не подошёл: ' + error.message;
      $('totp-code').value = '';
      $('totp-code').focus();
      return;
    }
    await finishWithIds(activeUserId, enrolledFactorId, false);
  } finally {
    $('verify-btn').disabled = false;
  }
});

$('cancel-btn').addEventListener('click', async () => {
  if (enrolledFactorId) {
    await supabase.auth.mfa.unenroll({ factorId: enrolledFactorId }).catch(() => {});
    enrolledFactorId = null;
  }
  await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
  wipeSecretsFromDom();
  showStep('login');
  resetTurnstile();
});

$('shutdown-btn').addEventListener('click', async () => {
  $('shutdown-btn').disabled = true;
  $('shutdown-btn').textContent = 'Сервер остановлен. Можно закрыть вкладку.';
  try { await fetch('/shutdown', { method: 'POST' }); } catch (_) {}
});
</script>
</body>
</html>`;

const CSP = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    `connect-src 'self' ${DEFAULT_SUPABASE_URL} https://cdn.jsdelivr.net https://challenges.cloudflare.com`,
    "frame-src https://challenges.cloudflare.com",
    "object-src 'none'",
    "base-uri 'none'",
].join('; ');

const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/shutdown') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end('{"ok":true}');
        setTimeout(() => {
            server.close(() => process.exit(0));
        }, 100);
        return;
    }
    if (req.method !== 'GET' || (req.url !== '/' && !req.url.startsWith('/?'))) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('Not found');
        return;
    }
    res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        'Pragma': 'no-cache',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow, noarchive',
        'Content-Security-Policy': CSP,
    });
    res.end(HTML);
});

server.listen(PORT, HOST, () => {
    console.log('');
    console.log('Valuon Founder TOTP Local Setup Server running (loopback only):');
    console.log(`  http://localhost:${PORT}/`);
    console.log('');
    console.log('Notes:');
    console.log('  - Open the URL above in your browser (use localhost, not 127.0.0.1, for Turnstile).');
    console.log('  - If Turnstile shows error 110200 (domain not allowed), temporarily add "localhost"');
    console.log('    in Cloudflare Dashboard -> Turnstile -> Widget -> Hostname Management.');
    console.log('  - Press Ctrl+C or click "Остановить локальный сервер" after setup finishes.');
    console.log('');
});
