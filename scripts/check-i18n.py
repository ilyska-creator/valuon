#!/usr/bin/env python3
"""Validate i18n JSON dictionaries across all languages against i18n/en/.

Checks:
  1. Every language directory under i18n/ has the exact same namespace .json files as en/.
  2. Every file is a valid JSON object with string values.
  3. No missing or extra keys compared to en/.
  4. Placeholder tokens ({name}) match between en/ and other languages.

Usage:
    python3 scripts/check-i18n.py
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
I18N_DIR = os.path.join(ROOT, 'i18n')
BASE_LANG = 'en'
PLACEHOLDER_RE = re.compile(r'\{([a-zA-Z0-9_]+)\}')


def flatten_dict(data: dict, prefix: str = '', path: str = '') -> dict[str, str]:
    out: dict[str, str] = {}
    for k, v in data.items():
        full = f'{prefix}.{k}' if prefix else k
        if isinstance(v, dict):
            out.update(flatten_dict(v, full, path))
        elif isinstance(v, list) and all(isinstance(x, str) for x in v):
            for idx, x in enumerate(v):
                out[f'{full}[{idx}]'] = x
        elif isinstance(v, str):
            out[full] = v
        else:
            raise ValueError(f'{path}: key "{full}" must have a string, string[], or object value')
    return out


def load_json(path: str) -> dict[str, str]:
    with open(path, 'r', encoding='utf-8') as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError(f'{path}: root must be a JSON object')
    return flatten_dict(data, '', path)


def main() -> None:
    if not os.path.isdir(I18N_DIR):
        print('i18n/ directory not found', file=sys.stderr)
        sys.exit(1)

    langs = sorted(
        d for d in os.listdir(I18N_DIR)
        if os.path.isdir(os.path.join(I18N_DIR, d)) and not d.startswith('.')
    )
    if BASE_LANG not in langs:
        print(f'Base language "{BASE_LANG}" not found in i18n/', file=sys.stderr)
        sys.exit(1)

    base_dir = os.path.join(I18N_DIR, BASE_LANG)
    base_files = sorted(f for f in os.listdir(base_dir) if f.endswith('.json'))
    errors: list[str] = []
    total_keys = 0

    base_dicts: dict[str, dict] = {}
    for fname in base_files:
        try:
            d = load_json(os.path.join(base_dir, fname))
            base_dicts[fname] = d
            total_keys += len(d)
        except Exception as exc:
            errors.append(str(exc))

    for lang in langs:
        if lang == BASE_LANG:
            continue
        lang_dir = os.path.join(I18N_DIR, lang)
        lang_files = sorted(f for f in os.listdir(lang_dir) if f.endswith('.json'))

        missing_files = set(base_files) - set(lang_files)
        extra_files = set(lang_files) - set(base_files)
        for f in sorted(missing_files):
            errors.append(f'i18n/{lang}/{f}: missing file')
        for f in sorted(extra_files):
            errors.append(f'i18n/{lang}/{f}: extra file not in {BASE_LANG}/')

        for fname in base_files:
            if fname not in lang_files or fname not in base_dicts:
                continue
            fpath = os.path.join(lang_dir, fname)
            try:
                cur = load_json(fpath)
            except Exception as exc:
                errors.append(str(exc))
                continue

            base = base_dicts[fname]
            missing_keys = sorted(set(base.keys()) - set(cur.keys()))
            extra_keys = sorted(set(cur.keys()) - set(base.keys()))
            if missing_keys:
                errors.append(f'i18n/{lang}/{fname}: missing {len(missing_keys)} key(s): {", ".join(missing_keys[:8])}')
            if extra_keys:
                errors.append(f'i18n/{lang}/{fname}: extra {len(extra_keys)} key(s): {", ".join(extra_keys[:8])}')

            for k in sorted(set(base.keys()) & set(cur.keys())):
                base_ph = set(PLACEHOLDER_RE.findall(base[k]))
                cur_ph = set(PLACEHOLDER_RE.findall(cur[k]))
                if base_ph != cur_ph:
                    errors.append(
                        f'i18n/{lang}/{fname}[{k}]: placeholder mismatch '
                        f'(en={sorted(base_ph)}, {lang}={sorted(cur_ph)})'
                    )

    if errors:
        print(f'i18n check FAILED with {len(errors)} error(s):', file=sys.stderr)
        for e in errors:
            print(f'  - {e}', file=sys.stderr)
        sys.exit(1)

    print(
        f'i18n check OK: {len(langs)} languages ({", ".join(langs)}), '
        f'{len(base_files)} namespaces, {total_keys} keys per language.'
    )


if __name__ == '__main__':
    main()
