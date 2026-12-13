#!/usr/bin/env python3
"""Stamp static CSS/JS URLs and ES module imports with ?v=<ver> and bump sw.js CACHE_VERSION.

Covers:
  1. sw.js (CACHE_VERSION)
  2. Root *.html files: href/src attributes (css/*, js/*, ./js/*, /js/*)
     and inline ES module imports (from './js/*.js', import('./js/*.js'))
  3. js/*.js files: local static & dynamic ES module imports
     (from './*.js', import('./*.js')) so every module resolves to a single
     canonical URL with no duplicate ES module instances.

Usage:
    python3 scripts/bump-version.py [version]
    python3 scripts/bump-version.py --check
"""
import datetime
import glob
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

SW_VERSION_RE = re.compile(r"const CACHE_VERSION = 'valuon-static-([^']+)';")

# HTML attributes: href="css/foo.css", src="./js/bar.js?v=old", src="/js/bar.js"
HTML_ATTR_RE = re.compile(
    r'''(?P<attr>\b(?:href|src)=["'])(?P<path>(?:\./|/)?(?:css|js)/[^"'?\s#]+\.(?:css|js))(?:\?v=[^"'#\s]+)?(?P<quote>["'])'''
)

# Inline ES imports in HTML: from './js/foo.js', import './js/foo.js', import('./js/foo.js?v=old')
HTML_IMPORT_RE = re.compile(
    r'''(?P<prefix>(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["'])(?P<path>(?:\./|/)?js/[^"'?\s#]+\.js)(?:\?v=[^"'#\s]+)?(?P<quote>["'])'''
)

# Local ES imports in js/*.js: from './foo.js', import './foo.js', import('./foo.js?v=old')
JS_IMPORT_RE = re.compile(
    r'''(?P<prefix>(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["'])(?P<path>\./[^"'?\s#]+\.js)(?:\?v=[^"'#\s]+)?(?P<quote>["'])'''
)


def stamp_html(src: str, ver: str) -> tuple[str, int]:
    out, c1 = HTML_ATTR_RE.subn(
        lambda m: f"{m.group('attr')}{m.group('path')}?v={ver}{m.group('quote')}",
        src,
    )
    out, c2 = HTML_IMPORT_RE.subn(
        lambda m: f"{m.group('prefix')}{m.group('path')}?v={ver}{m.group('quote')}",
        out,
    )
    return out, c1 + c2


def stamp_js(src: str, ver: str) -> tuple[str, int]:
    return JS_IMPORT_RE.subn(
        lambda m: f"{m.group('prefix')}{m.group('path')}?v={ver}{m.group('quote')}",
        src,
    )


def main() -> None:
    args = [a for a in sys.argv[1:] if a.strip()]
    check_mode = '--check' in args
    pos_args = [a for a in args if a != '--check']

    sw_path = os.path.join(ROOT, 'sw.js')
    with open(sw_path, 'r', encoding='utf-8') as f:
        sw_src = f.read()

    sw_match = SW_VERSION_RE.search(sw_src)
    if not sw_match:
        print('Could not find CACHE_VERSION in sw.js', file=sys.stderr)
        sys.exit(1)

    if check_mode:
        ver = sw_match.group(1)
        mismatches: list[str] = []

        for html_path in sorted(glob.glob(os.path.join(ROOT, '*.html'))):
            with open(html_path, 'r', encoding='utf-8') as f:
                src = f.read()
            expected, _ = stamp_html(src, ver)
            if expected != src:
                mismatches.append(os.path.relpath(html_path, ROOT))

        for js_path in sorted(glob.glob(os.path.join(ROOT, 'js', '*.js'))):
            with open(js_path, 'r', encoding='utf-8') as f:
                src = f.read()
            expected, _ = stamp_js(src, ver)
            if expected != src:
                mismatches.append(os.path.relpath(js_path, ROOT))

        if mismatches:
            print(f'Version check FAILED (expected ?v={ver}) in {len(mismatches)} file(s):', file=sys.stderr)
            for rel in mismatches:
                print(f'  - {rel}', file=sys.stderr)
            sys.exit(1)

        print(f'Version check OK: all HTML and JS module refs match sw.js ({ver}).')
        return

    if pos_args:
        ver = re.sub(r'[^a-zA-Z0-9._-]', '', pos_args[0].strip())
    else:
        ver = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d%H%M')

    if not ver:
        print('Invalid version string', file=sys.stderr)
        sys.exit(1)

    # 1. Update sw.js CACHE_VERSION
    sw_new = SW_VERSION_RE.sub(f"const CACHE_VERSION = 'valuon-static-{ver}';", sw_src, count=1)
    if sw_new != sw_src:
        with open(sw_path, 'w', encoding='utf-8') as f:
            f.write(sw_new)

    # 2. Stamp root *.html files (attributes + inline ES imports)
    updated_html = 0
    html_refs = 0
    for html_path in sorted(glob.glob(os.path.join(ROOT, '*.html'))):
        with open(html_path, 'r', encoding='utf-8') as f:
            src = f.read()
        new_src, count = stamp_html(src, ver)
        if count > 0 and new_src != src:
            with open(html_path, 'w', encoding='utf-8') as f:
                f.write(new_src)
            updated_html += 1
            html_refs += count

    # 3. Stamp local ES imports in js/*.js
    updated_js = 0
    js_refs = 0
    for js_path in sorted(glob.glob(os.path.join(ROOT, 'js', '*.js'))):
        with open(js_path, 'r', encoding='utf-8') as f:
            src = f.read()
        new_src, count = stamp_js(src, ver)
        if count > 0 and new_src != src:
            with open(js_path, 'w', encoding='utf-8') as f:
                f.write(new_src)
            updated_js += 1
            js_refs += count

    print(
        f'Bumped static version to {ver}: sw.js updated, '
        f'{html_refs} refs across {updated_html} HTML files, '
        f'{js_refs} ES imports across {updated_js} JS files.'
    )


if __name__ == '__main__':
    main()
