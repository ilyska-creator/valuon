// Переводы, мобильное меню, плавный скролл и состояние шапки работают
// в js/index-lang.js (не-модульный скрипт, не зависит от Supabase CDN).
// Этот модуль отвечает только за подмену CTA для авторизованных пользователей.
// Для незалогиненных гостей Supabase SDK (~150 КБ) вообще не загружается.

function hasStoredAuthToken() {
    try {
        const re = /^sb-[a-z0-9-]+-auth-token$/i;
        for (const st of [localStorage, sessionStorage]) {
            for (let i = 0; i < st.length; i++) {
                const k = st.key(i);
                if (k && re.test(k) && st.getItem(k)) return true;
            }
        }
    } catch (_) { /* storage unavailable */ }
    return false;
}

async function checkAuthOnHome() {
    if (!hasStoredAuthToken()) {
        if (typeof window.setHomeAuthUI === 'function') {
            window.setHomeAuthUI(false);
        }
        return;
    }
    const { getAuthSession } = await import('./dashboard-auth.js?v=202612031718');
    const { session } = await getAuthSession();
    if (typeof window.setHomeAuthUI === 'function') {
        window.setHomeAuthUI(Boolean(session));
    }
}

if (document.querySelector('.hero-actions')) {
    checkAuthOnHome().catch(e => console.warn('checkAuthOnHome failed:', e));
}
