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

    function ensureThemeMorphStyles() {
        if (document.getElementById('valuon-theme-morph-styles')) return;
        const style = document.createElement('style');
        style.id = 'valuon-theme-morph-styles';
        style.textContent = `
            .valuon-theme-glyph {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 1.24em;
                height: 1.24em;
                line-height: 1;
                flex-shrink: 0;
            }
            .valuon-theme-glyph svg {
                width: 100%;
                height: 100%;
                overflow: visible;
                display: block;
            }
            .valuon-theme-glyph .vt-sun-core {
                transform-origin: 12px 12px;
                transform: scale(1.64);
                transition: transform 0.48s cubic-bezier(0.34, 1.56, 0.64, 1);
            }
            .valuon-theme-glyph .vt-moon-cut {
                transform: translate(-6.8px, 7.4px);
                transition: transform 0.44s cubic-bezier(0.22, 1, 0.36, 1);
            }
            .valuon-theme-glyph .vt-sun-rays {
                transform-origin: 12px 12px;
                transform: rotate(-32deg) scale(0.45);
                opacity: 0;
                transition: transform 0.48s cubic-bezier(0.34, 1.56, 0.64, 1),
                            opacity 0.26s ease;
            }
            [data-theme="dark"] .valuon-theme-glyph .vt-sun-core {
                transform: scale(1);
            }
            [data-theme="dark"] .valuon-theme-glyph .vt-moon-cut {
                transform: translate(0, 0);
            }
            [data-theme="dark"] .valuon-theme-glyph .vt-sun-rays {
                transform: rotate(0deg) scale(1);
                opacity: 1;
            }
            @media (prefers-reduced-motion: reduce) {
                .valuon-theme-glyph .vt-sun-core,
                .valuon-theme-glyph .vt-moon-cut,
                .valuon-theme-glyph .vt-sun-rays {
                    transition: none !important;
                }
            }
        `;
        document.head.appendChild(style);
    }

    let maskSeq = 0;
    function mountMorphIcon(btn) {
        if (!btn || btn.querySelector('.valuon-theme-glyph')) return;
        const faIcon = btn.querySelector('i.fa-moon, i.fa-sun');
        if (!faIcon) return;
        ensureThemeMorphStyles();
        const maskId = `vt-moon-mask-${++maskSeq}`;
        const glyph = document.createElement('span');
        glyph.className = 'valuon-theme-glyph';
        glyph.setAttribute('aria-hidden', 'true');
        glyph.innerHTML = `
            <svg viewBox="0 0 24 24" fill="none">
                <mask id="${maskId}">
                    <rect x="0" y="0" width="24" height="24" fill="white" stroke="none" />
                    <circle class="vt-moon-cut" cx="22" cy="2" r="4.5" fill="black" stroke="none" />
                </mask>
                <circle class="vt-sun-core" cx="12" cy="12" r="5" fill="currentColor" stroke="none" mask="url(#${maskId})" />
                <g class="vt-sun-rays" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="12" y1="1.5" x2="12" y2="3.5" />
                    <line x1="12" y1="20.5" x2="12" y2="22.5" />
                    <line x1="4.58" y1="4.58" x2="5.99" y2="5.99" />
                    <line x1="18.01" y1="18.01" x2="19.42" y2="19.42" />
                    <line x1="1.5" y1="12" x2="3.5" y2="12" />
                    <line x1="20.5" y1="12" x2="22.5" y2="12" />
                    <line x1="4.58" y1="19.42" x2="5.99" y2="18.01" />
                    <line x1="18.01" y1="5.99" x2="19.42" y2="4.58" />
                </g>
            </svg>
        `;
        faIcon.replaceWith(glyph);
    }

    ['#theme-toggle', '#theme-toggle-btn', '#settings-theme-toggle'].forEach((sel) => {
        document.querySelectorAll(sel).forEach(mountMorphIcon);
    });

    if (themeToggle) {
        themeToggle.addEventListener('click', (e) => {
            e.preventDefault();
            window.toggleValuonTheme(themeToggle);
        });
    }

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
            window.dispatchEvent(new CustomEvent('themeChange', { detail: { theme: newTheme } }));
        }
    });
});
