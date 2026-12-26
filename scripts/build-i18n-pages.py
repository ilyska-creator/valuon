#!/usr/bin/env python3
"""
Generate static localized public pages for Valuon (en, et, de, fr, es, ru)
with full-mesh hreflang tags, self-referencing canonicals, pre-rendered
translations from i18n/<lang>/<ns>.json, and an updated sitemap.xml.

Single source of truth:
  - Root English HTML files (index.html, verify.html, about.html, roadmap.html,
    privacy.html, terms.html, dpa.html)
  - Translation dictionaries in i18n/<lang>/<ns>.json

Usage:
  python3 scripts/build-i18n-pages.py
"""

from __future__ import annotations

import datetime
import html
import json
import pathlib
import re
import subprocess
import sys
from html.parser import HTMLParser

ROOT = pathlib.Path(__file__).resolve().parent.parent
ORIGIN = "https://valuon.online"

DEFAULT_LANG = "en"
LANGS = ["en", "et", "de", "fr", "es", "ru"]
NON_DEFAULT_LANGS = [l for l in LANGS if l != DEFAULT_LANG]

OG_LOCALES = {
    "en": "en_US",
    "et": "et_EE",
    "de": "de_DE",
    "fr": "fr_FR",
    "es": "es_ES",
    "ru": "ru_RU",
}

# (filename, url_slug, i18n_namespace)
PUBLIC_PAGES = [
    ("index.html", "", "index"),
    ("verify.html", "verify", "verify"),
    ("about.html", "about", "about"),
    ("roadmap.html", "roadmap", "roadmap"),
    ("privacy.html", "privacy", "privacy"),
    ("terms.html", "terms", "terms"),
    ("dpa.html", "dpa", "dpa"),
    ("repair-shops.html", "repair-shops", "repair-shops"),
]

HTML_ALLOWLIST = {"hero_title", "feat_title", "reg_terms", "google_terms_note"}

VOID_ELEMENTS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input",
    "link", "meta", "param", "source", "track", "wbr",
}

HREFLANG_START = "<!-- hreflang:start -->"
HREFLANG_END = "<!-- hreflang:end -->"


def page_url(lang: str, slug: str) -> str:
    if lang == DEFAULT_LANG:
        return f"{ORIGIN}/" if not slug else f"{ORIGIN}/{slug}"
    return f"{ORIGIN}/{lang}/" if not slug else f"{ORIGIN}/{lang}/{slug}"


def build_hreflang_block(slug: str, indent: str = "    ") -> str:
    lines = [f"{indent}{HREFLANG_START}"]
    for lang in LANGS:
        lines.append(f'{indent}<link rel="alternate" hreflang="{lang}" href="{page_url(lang, slug)}">')
    lines.append(f'{indent}<link rel="alternate" hreflang="x-default" href="{page_url(DEFAULT_LANG, slug)}">')
    lines.append(f"{indent}{HREFLANG_END}")
    return "\n".join(lines)


def inject_hreflang(content: str, slug: str) -> str:
    block = build_hreflang_block(slug)
    marker_re = re.compile(
        r"[ \t]*" + re.escape(HREFLANG_START) + r".*?" + re.escape(HREFLANG_END),
        re.S,
    )
    if marker_re.search(content):
        return marker_re.sub(block, content, count=1)

    canon_re = re.compile(r'(<link\s+rel="canonical"\s+href="[^"]*">)', re.I)
    if canon_re.search(content):
        return canon_re.sub(r"\1\n" + block, content, count=1)

    return content.replace("</head>", block + "\n</head>", 1)


def load_dict(lang: str, ns: str) -> dict[str, str]:
    path = ROOT / "i18n" / lang / f"{ns}.json"
    if not path.exists():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def format_i18n_inner(ns: str, key: str, raw: str, existing_inner: str, attrs_dict: dict[str, str | None]) -> str:
    if key in HTML_ALLOWLIST or "data-i18n-html" in attrs_dict:
        return raw

    if ns in ("about", "roadmap") and "card-status" in (attrs_dict.get("class") or ""):
        m = re.search(r"(<i\b[^>]*>.*?</i>)", existing_inner, re.S | re.I)
        icon_html = (m.group(1) + " ") if m else ""
        return f"{icon_html}{html.escape(raw)}"

    if (
        (ns == "privacy" and re.match(r"^privacy_s[57]_i\d+$", key))
        or (ns == "dpa" and re.match(r"^dpa_s[245]_i\d+$", key))
    ) and " — " in raw:
        idx = raw.index(" — ")
        return f"<strong>{html.escape(raw[:idx])}</strong>{html.escape(raw[idx:])}"

    if ns == "dpa" and key == "dpa_s6_telegram_note" and ": " in raw:
        idx = raw.index(": ")
        return f"<strong>{html.escape(raw[: idx + 1])}</strong>{html.escape(raw[idx + 1 :])}"

    return html.escape(raw)


def translate_html_body(content: str, ns: str, translations: dict[str, str]) -> str:
    """Pre-render data-i18n text and attributes directly into static HTML."""

    # 1) Translate attribute-based directives (placeholder, title, alt, aria-label)
    attr_map = [
        ("data-i18n-placeholder", "placeholder"),
        ("data-i18n-title", "title"),
        ("data-i18n-alt", "alt"),
        ("data-i18n-aria-label", "aria-label"),
    ]

    def replace_tag_attrs(match: re.Match[str]) -> str:
        tag_str = match.group(0)
        for data_attr, target_attr in attr_map:
            dm = re.search(rf'(?<![\w-]){data_attr}="([^"]+)"', tag_str)
            if not dm:
                continue
            key = dm.group(1)
            val = translations.get(key)
            if not isinstance(val, str) or not val:
                continue
            escaped = html.escape(val, quote=True)
            tm = re.search(rf'(?<![\w-])({target_attr}=")([^"]*)(")', tag_str)
            if tm:
                tag_str = tag_str[: tm.start(2)] + escaped + tag_str[tm.end(2) :]
            else:
                tag_str = tag_str[:-1] + f' {target_attr}="{escaped}">'
        return tag_str

    content = re.sub(
        r"<[a-zA-Z][^>]*data-i18n-(?:placeholder|title|alt|aria-label)=[^>]*>",
        replace_tag_attrs,
        content,
    )

    # 2) Pre-render inner text/HTML of elements carrying data-i18n="key"
    # Build line-start offset table to convert (line, col) -> char index
    line_offsets = [0]
    for line in content.splitlines(keepends=True):
        line_offsets.append(line_offsets[-1] + len(line))

    def to_offset(pos: tuple[int, int]) -> int:
        ln, col = pos
        return line_offsets[ln - 1] + col

    class I18nSpanFinder(HTMLParser):
        def __init__(self) -> None:
            super().__init__(convert_charrefs=False)
            self.stack: list[dict] = []
            self.replacements: list[tuple[int, int, str]] = []

        def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
            if tag.lower() in VOID_ELEMENTS:
                return
            start_off = to_offset(self.getpos())
            raw_tag = self.get_starttag_text() or ""
            inner_start = start_off + len(raw_tag)
            attrs_dict = dict(attrs)
            self.stack.append({
                "tag": tag.lower(),
                "inner_start": inner_start,
                "attrs": attrs_dict,
                "key": attrs_dict.get("data-i18n"),
            })

        def handle_endtag(self, tag: str) -> None:
            t = tag.lower()
            for i in range(len(self.stack) - 1, -1, -1):
                if self.stack[i]["tag"] == t:
                    entry = self.stack.pop(i)
                    key = entry["key"]
                    if key and key in translations and isinstance(translations[key], str):
                        # Only replace leaf/direct targets (avoid clobbering nested data-i18n children)
                        end_off = to_offset(self.getpos())
                        existing_inner = content[entry["inner_start"] : end_off]
                        if "data-i18n=" not in existing_inner:
                            rendered = format_i18n_inner(
                                ns, key, translations[key], existing_inner, entry["attrs"]
                            )
                            self.replacements.append((entry["inner_start"], end_off, rendered))
                    break

    parser = I18nSpanFinder()
    parser.feed(content)

    # Apply non-overlapping replacements from back to front
    for start, end, replacement in sorted(parser.replacements, key=lambda x: x[0], reverse=True):
        content = content[:start] + replacement + content[end:]

    return content


def localize_head_and_paths(content: str, lang: str, slug: str, translations: dict[str, str]) -> str:
    url = page_url(lang, slug)
    og_locale = OG_LOCALES[lang]
    title = (
        translations.get("page_title")
        or translations.get("about_title")
        or (f"{translations[f'{slug}_title']} — Valuon" if slug and translations.get(f"{slug}_title") else None)
    )
    desc = translations.get("meta_description") or translations.get("about_desc")

    # <html lang="...">
    content = re.sub(r'<html\s+lang="[^"]*"', f'<html lang="{lang}"', content, count=1)

    # Inline early lang-detection snippet: prioritize URL lang prefix
    content = content.replace(
        'function g(){try{var s=n(localStorage.getItem("valuon-lang"));if(s)return s;}catch(_){}return d();}',
        'function g(){var u=/^\\/(et|de|fr|es|ru)(?:\\/|$)/i.exec(location.pathname||"");if(u)return u[1].toLowerCase();try{var s=n(localStorage.getItem("valuon-lang"));if(s)return s;}catch(_){}return d();}',
    )

    # <title>
    if title:
        esc_title = html.escape(title)
        content = re.sub(r"<title>.*?</title>", f"<title>{esc_title}</title>", content, count=1, flags=re.S)
        content = re.sub(
            r'(<meta\s+property="og:title"\s+content=")[^"]*(")',
            lambda m: m.group(1) + html.escape(title, quote=True) + m.group(2),
            content,
            count=1,
        )
        content = re.sub(
            r'(<meta\s+name="twitter:title"\s+content=")[^"]*(")',
            lambda m: m.group(1) + html.escape(title, quote=True) + m.group(2),
            content,
            count=1,
        )

    # <meta name="description"> & og/twitter description
    if desc:
        esc_desc = html.escape(desc, quote=True)
        content = re.sub(
            r'(<meta\s+name="description"[^>]*?\bcontent=")[^"]*(")',
            lambda m: m.group(1) + esc_desc + m.group(2),
            content,
            count=1,
            flags=re.S,
        )
        content = re.sub(
            r'(<meta\s+property="og:description"\s+content=")[^"]*(")',
            lambda m: m.group(1) + esc_desc + m.group(2),
            content,
            count=1,
            flags=re.S,
        )
        content = re.sub(
            r'(<meta\s+name="twitter:description"\s+content=")[^"]*(")',
            lambda m: m.group(1) + esc_desc + m.group(2),
            content,
            count=1,
            flags=re.S,
        )

    # Canonical, og:url, twitter:url, og:locale
    content = re.sub(
        r'<link\s+rel="canonical"\s+href="[^"]*">',
        f'<link rel="canonical" href="{url}">',
        content,
        count=1,
    )
    content = re.sub(
        r'<meta\s+property="og:url"\s+content="[^"]*">',
        f'<meta property="og:url" content="{url}">',
        content,
        count=1,
    )
    content = re.sub(
        r'<meta\s+name="twitter:url"\s+content="[^"]*">',
        f'<meta name="twitter:url" content="{url}">',
        content,
        count=1,
    )
    content = re.sub(
        r'<meta\s+property="og:locale"\s+content="[^"]*">',
        f'<meta property="og:locale" content="{og_locale}">',
        content,
        count=1,
    )
    # Swap og:locale:alternate so current locale is replaced by en_US
    content = content.replace(
        f'<meta property="og:locale:alternate" content="{og_locale}">',
        '<meta property="og:locale:alternate" content="en_US">',
    )

    # Update JSON-LD inLanguage and localized WebPage URL
    def update_jsonld(m: re.Match[str]) -> str:
        raw_json = m.group(1)
        try:
            data = json.loads(raw_json)
        except Exception:
            return m.group(0)

        def strip_html(val: str) -> str:
            return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", val)).strip()

        HOME_LABELS = {
            "ru": "Главная",
            "et": "Avaleht",
            "de": "Startseite",
            "fr": "Accueil",
            "es": "Inicio",
        }
        FEATURE_LISTS = {
            "ru": [
                "Криптографически подписанные (Ed25519) цифровые чеки с неизменяемой историей событий",
                "Мгновенная проверка чека по QR-коду и короткому коду в браузере без приложения",
                "Актуальный статус возвратов и аннулирований для защиты от мошенничества",
                "Вебхуки Shopify, плагин WooCommerce, REST API и веб-касса за 15 секунд",
                "Автоматический отсчёт гарантии, напоминания за 30 дней и события календаря",
                "Хостинг в ЕС (Франкфурт), приватность покупателя в QR и GDPR Art. 28 DPA",
            ],
            "et": [
                "Ed25519 digiallkirjaga kviitungid muutmatu sündmuste ajalooga iga poe jaoks",
                "Kohene kviitungi kontroll QR-koodi või lühikoodiga brauseris ilma äpita",
                "Reaalajas tagastuste ja tühistamiste staatus pettuste ennetamiseks",
                "Shopify webhookid, WooCommerce pistikprogramm, REST API ja 15-sekundiline veebikassa",
                "Automaatne garantii loendur, 30 päeva meeldetuletused ja kalendriteavitused",
                "EL-i majutus (Frankfurt), ostja privaatsus avalikus QR-is ja GDPR art 28 DPA",
            ],
            "de": [
                "Kryptografisch signierte (Ed25519) digitale Belege mit unveränderlichem Prüfpfad",
                "Sofortige QR-Code- und Kurzcode-Prüfung im Browser ohne App",
                "Live-Status für Erstattungen und Stornierungen gegen Rückgabebetrug",
                "Shopify-Webhooks, WooCommerce-Plugin, REST-API und 15-Sekunden-Webkasse",
                "Automatischer Garantie-Countdown, 30-Tage-Erinnerungen und Kalendereinträge",
                "EU-Hosting (Frankfurt), Käufer-Privatsphäre im öffentlichen QR und DSGVO Art. 28 AVV",
            ],
            "fr": [
                "Reçus numériques signés cryptographiquement (Ed25519) avec journal immuable",
                "Vérification instantanée par QR code ou code court dans le navigateur sans application",
                "Statut en temps réel des remboursements et annulations contre la fraude",
                "Webhooks Shopify, plugin WooCommerce, API REST et caisse web en 15 secondes",
                "Compte à rebours de garantie, alertes à 30 jours et rappels de calendrier",
                "Hébergement UE (Francfort), confidentialité acheteur sur QR public et DPA RGPD art. 28",
            ],
            "es": [
                "Recibos digitales firmados criptográficamente (Ed25519) con historial inmutable",
                "Verificación instantánea por QR y código corto en el navegador sin app",
                "Estado en vivo de reembolsos y anulaciones para prevenir fraudes",
                "Webhooks de Shopify, plugin de WooCommerce, API REST y caja web en 15 segundos",
                "Cuenta atrás de garantía automática, alertas de 30 días y recordatorios de calendario",
                "Alojamiento en la UE (Fráncfort), privacidad del comprador en QR y DPA RGPD art. 28",
            ],
        }

        def patch_node(node: dict) -> None:
            t = node.get("@type")
            if t in ("WebPage", "AboutPage", "CollectionPage"):
                node["url"] = url
                node["@id"] = f"{url}#webpage"
                node["inLanguage"] = lang
                if title:
                    node["name"] = title
                if desc:
                    node["description"] = desc
            elif t in ("Organization", "WebApplication"):
                if desc:
                    node["description"] = desc
                if t == "WebApplication" and lang in FEATURE_LISTS and isinstance(node.get("featureList"), list):
                    node["featureList"] = FEATURE_LISTS[lang]
            elif t == "FAQPage" and isinstance(node.get("mainEntity"), list):
                node["inLanguage"] = lang
                for idx, qa in enumerate(node["mainEntity"], start=1):
                    if not isinstance(qa, dict):
                        continue
                    q_txt = translations.get(f"faq_{idx}_q") or translations.get(f"faq_q{idx}")
                    a_txt = translations.get(f"faq_{idx}_a") or translations.get(f"faq_a{idx}")
                    if not a_txt and idx == 4:
                        a1 = translations.get("faq_4_a1", "")
                        dpa = translations.get("faq_4_dpa_link", "")
                        if a1 or dpa:
                            a_txt = f"{a1} {dpa}".strip()
                    if q_txt:
                        qa["name"] = strip_html(q_txt)
                    if a_txt and isinstance(qa.get("acceptedAnswer"), dict):
                        qa["acceptedAnswer"]["text"] = strip_html(a_txt)
            elif t == "BreadcrumbList" and isinstance(node.get("itemListElement"), list):
                items = node["itemListElement"]
                if len(items) >= 1 and isinstance(items[0], dict):
                    items[0]["item"] = page_url(lang, "")
                    if lang in HOME_LABELS:
                        items[0]["name"] = HOME_LABELS[lang]
                if len(items) >= 2 and isinstance(items[-1], dict):
                    items[-1]["item"] = url
                    if title:
                        items[-1]["name"] = title.split(" — ")[0]

        if isinstance(data, dict):
            if "@graph" in data and isinstance(data["@graph"], list):
                for item in data["@graph"]:
                    if isinstance(item, dict):
                        patch_node(item)
            else:
                patch_node(data)

        formatted = json.dumps(data, ensure_ascii=False, indent=4)
        indented = "\n".join("    " + line for line in formatted.splitlines())
        return f'<script type="application/ld+json">\n{indented}\n    </script>'

    content = re.sub(
        r'<script\s+type="application/ld\+json">(.*?)</script>',
        update_jsonld,
        content,
        flags=re.S,
    )

    # Rewrite relative asset paths to root-absolute so /<lang>/... resolves cleanly
    content = re.sub(r'(\b(?:href|src)=")(css/|js/|assets/|i18n/|manifest\.webmanifest)', r"\1/\2", content)

    # Rewrite internal public navigation links to stay inside /<lang>/
    public_slugs = [s for _, s, _ in PUBLIC_PAGES if s]
    content = re.sub(r'(\bhref=")/(?=["#])', rf"\1/{lang}/", content)
    for pslug in public_slugs:
        content = re.sub(
            rf'(\bhref=")/{pslug}(?=["#?])',
            rf"\1/{lang}/{pslug}",
            content,
        )
        content = re.sub(
            rf'(\bhref="){pslug}\.html(?=["#?])',
            rf"\1/{lang}/{pslug}",
            content,
        )
    content = re.sub(r'(\bhref=")index\.html(?=["#?])', rf"\1/{lang}/", content)

    return content


def page_content(source: str) -> str:
    # Asset versions and inline styles/scripts change on unrelated releases.
    source = re.sub(r"<(script|style)\b[^>]*>.*?</\1>|<!--.*?-->", "", source, flags=re.I | re.S)
    source = re.sub(r"\?v=\d+", "", source)
    return " ".join(source.split())


def page_lastmod(path: pathlib.Path, previous: str, today: str) -> str:
    if not path.exists():
        return previous
    relative = path.relative_to(ROOT).as_posix()
    def git(*args: str) -> str:
        return subprocess.check_output(["git", *args], cwd=ROOT, text=True, stderr=subprocess.DEVNULL)
    try:
        # Compare with the last published sitemap, including pending local edits.
        revision = git("log", "-1", "--format=%H", "--", "sitemap.xml").strip()
        if not revision:
            return previous
        before = git("show", f"{revision}:{relative}")
        current = page_content(path.read_text(encoding="utf-8"))
        if current == page_content(before):
            return previous
        if current != page_content(git("show", f"HEAD:{relative}")):
            return today
        date = git("log", "-1", "--format=%cs", "--", relative).strip()
        return max(previous, min(date, today))
    except (OSError, subprocess.CalledProcessError):
        return previous


def write_sitemap() -> None:
    today = datetime.date.today().isoformat()
    existing_lastmod: dict[str, str] = {}
    sm_path = ROOT / "sitemap.xml"
    if sm_path.exists():
        old = sm_path.read_text(encoding="utf-8")
        for m in re.finditer(r"<loc>(.*?)</loc>\s*<lastmod>(.*?)</lastmod>", old, re.S):
            existing_lastmod[m.group(1).strip()] = m.group(2).strip()

    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ]
    for filename, slug, _ in PUBLIC_PAGES:
        en_url = page_url(DEFAULT_LANG, slug)
        lm = existing_lastmod.get(en_url, today)
        for lang in LANGS:
            u = page_url(lang, slug)
            path = ROOT / filename if lang == DEFAULT_LANG else ROOT / lang / filename
            changed = page_lastmod(path, existing_lastmod.get(u, lm), today)
            lines.append("  <url>")
            lines.append(f"    <loc>{u}</loc>")
            lines.append(f"    <lastmod>{changed}</lastmod>")
            lines.append("  </url>")
    docs_url = f"{ORIGIN}/docs"
    lines.append("  <url>")
    lines.append(f"    <loc>{docs_url}</loc>")
    docs_date = page_lastmod(ROOT / "docs.html", existing_lastmod.get(docs_url, today), today)
    lines.append(f"    <lastmod>{docs_date}</lastmod>")
    lines.append("  </url>")
    lines.append("</urlset>")
    sm_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    generated = 0
    for filename, slug, ns in PUBLIC_PAGES:
        src_path = ROOT / filename
        if not src_path.exists():
            print(f"ERROR: missing {filename}", file=sys.stderr)
            return 1

        en_html = src_path.read_text(encoding="utf-8")
        en_with_hreflang = inject_hreflang(en_html, slug)
        if en_with_hreflang != en_html:
            src_path.write_text(en_with_hreflang, encoding="utf-8")

        for lang in NON_DEFAULT_LANGS:
            translations = load_dict(lang, ns)
            out_dir = ROOT / lang
            out_dir.mkdir(exist_ok=True)
            localized = localize_head_and_paths(en_with_hreflang, lang, slug, translations)
            localized = translate_html_body(localized, ns, translations)
            if ns == "repair-shops":
                localized = re.sub(r'<section class="fix-demo".*?</section>',
                                   lambda m: m.group().replace("£", "€"), localized, flags=re.S)
            localized = inject_hreflang(localized, slug)
            (out_dir / filename).write_text(localized, encoding="utf-8")
            generated += 1

    write_sitemap()
    print(f"OK: updated {len(PUBLIC_PAGES)} root pages, generated {generated} localized pages, updated sitemap.xml ({len(PUBLIC_PAGES) * len(LANGS)} URLs).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
