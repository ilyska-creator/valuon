(function () {
    function syncThemeColorMeta(theme) {
        try {
            const meta = document.querySelector('meta[name="theme-color"]');
            if (meta) meta.setAttribute('content', theme === 'dark' ? '#0b0d12' : '#2563eb');
        } catch (_) {}
    }

    let savedTheme = null;
    try { savedTheme = localStorage.getItem('valuon-theme'); } catch (_) {}
    const prefersDark = !savedTheme
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const initialTheme = savedTheme === 'dark' || prefersDark ? 'dark' : 'light';
    if (initialTheme === 'dark') {
        document.documentElement.setAttribute('data-theme', 'dark');
    } else {
        document.documentElement.removeAttribute('data-theme');
    }
    syncThemeColorMeta(initialTheme);

    function applyThemeDom(newTheme) {
        if (newTheme === 'dark') {
            document.documentElement.setAttribute('data-theme', 'dark');
        } else {
            document.documentElement.removeAttribute('data-theme');
        }
        syncThemeColorMeta(newTheme);
        try { localStorage.setItem('valuon-theme', newTheme); } catch (_) {}
        window.dispatchEvent(new CustomEvent('themeChange', { detail: { theme: newTheme } }));
    }

    window.toggleValuonTheme = function toggleValuonTheme(triggerEl) {
        const currentTheme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
        const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
        const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        if (!document.startViewTransition || reduced) {
            applyThemeDom(newTheme);
            return newTheme;
        }

        let x = window.innerWidth / 2;
        let y = window.innerHeight / 2;
        if (triggerEl && typeof triggerEl.getBoundingClientRect === 'function') {
            const rect = triggerEl.getBoundingClientRect();
            x = rect.left + rect.width / 2;
            y = rect.top + rect.height / 2;
        }
        const endRadius = Math.hypot(
            Math.max(x, window.innerWidth - x),
            Math.max(y, window.innerHeight - y)
        );

        document.documentElement.classList.add('is-theme-transitioning');
        const transition = document.startViewTransition(() => {
            applyThemeDom(newTheme);
        });

        transition.finished.finally(() => {
            document.documentElement.classList.remove('is-theme-transitioning');
        });

        transition.ready.then(() => {
            document.documentElement.animate(
                {
                    clipPath: [
                        `circle(0px at ${x}px ${y}px)`,
                        `circle(${endRadius}px at ${x}px ${y}px)`
                    ]
                },
                {
                    duration: 420,
                    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
                    pseudoElement: '::view-transition-new(root)'
                }
            );
        }).catch(() => {});

        return newTheme;
    };
})();

document.addEventListener('DOMContentLoaded', () => {
    const themeToggle = document.getElementById('theme-toggle');

    function syncThemeIcon(themeOverride, animate = false) {
        const icon = themeToggle?.querySelector('i');
        if (!icon) return;

        const theme = themeOverride || document.documentElement.getAttribute('data-theme') || 'light';
        icon.className = theme === 'dark' ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
        if (animate && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
            icon.classList.remove('is-theme-spin');
            void icon.offsetWidth;
            icon.classList.add('is-theme-spin');
        }
    }

    if (themeToggle) {
        syncThemeIcon();

        themeToggle.addEventListener('click', (e) => {
            e.preventDefault();
            window.toggleValuonTheme(themeToggle);
        });
    }

    window.addEventListener('themeChange', () => {
        syncThemeIcon(undefined, true);
    });

    window.addEventListener('storage', (e) => {
        if (e.key === 'valuon-theme') {
            const newTheme = e.newValue || 'light';
            if (newTheme === 'dark') {
                document.documentElement.setAttribute('data-theme', 'dark');
            } else {
                document.documentElement.removeAttribute('data-theme');
            }
            try {
                const meta = document.querySelector('meta[name="theme-color"]');
                if (meta) meta.setAttribute('content', newTheme === 'dark' ? '#0b0d12' : '#2563eb');
            } catch (_) {}
            syncThemeIcon(newTheme);
            window.dispatchEvent(new CustomEvent('themeChange', { detail: { theme: newTheme } }));
        }
    });
});
