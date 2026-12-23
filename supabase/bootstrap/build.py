"""Write a single transaction for a new, empty Supabase project to stdout."""
import json
from pathlib import Path
import re

root = Path(__file__).resolve().parent
history = json.loads((root / 'history.json').read_text())
versions = [entry['version'] for entry in history]
if versions != sorted(set(versions)) or versions[-1] != '20261223140516':
    raise ValueError('Snapshot and migration history do not agree')

sql = ['BEGIN;', (root / 'schema.sql').read_text(), 'SET LOCAL check_function_bodies = on;']
for migration in sorted((root.parent / 'migrations').glob('*.sql')):
    version = migration.name.split('_')[0]
    if not re.fullmatch(r'\d{14}', version):
        raise ValueError(migration.name)
    if version <= versions[-1]:
        continue
    sql.extend(['-- ' + migration.name, migration.read_text()])
sql.append('COMMIT;')
print('\n'.join(sql))
