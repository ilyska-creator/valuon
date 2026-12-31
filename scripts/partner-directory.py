"""Read the ignored local Partner Desk and generate a private, insert-only seed on stdout.
Do not commit the output or put it in the static build. Progress is imported separately.
"""
import json
from pathlib import Path
import sys

source = Path(__file__).resolve().parents[1] / "docs/partner-desk/index.html"
lines = source.read_text(encoding="utf-8").splitlines()

def extract(name):
    prefix = f"const {name}="
    text = next(line for line in lines if line.startswith(prefix))
    return json.JSONDecoder().raw_decode(text[len(prefix):])[0]

profiles = extract("data")
checks = extract("checks")
if len(profiles) != len(checks) or len({p["id"] for p in profiles}) != len(profiles):
    raise ValueError("Invalid directory size, checks or duplicate IDs")
# The legacy desk kept this filing reference in its renderer.
for check in checks:
    if check.get("num") == "16473081":
        check["filing"] = "https://find-and-update.company-information.service.gov.uk/company/16473081/filing-history"
rows = [dict(id=p["id"], position=i, profile=p, evidence=checks[i]) for i,p in enumerate(profiles)]
payload = json.dumps(rows,ensure_ascii=False,separators=(",",":"))
if sys.argv[1:] == ["--json"]:
    print(payload)
elif sys.argv[1:] == ["--sql"]:
    print("""INSERT INTO public.founder_prospects (id,position,profile,evidence)
SELECT id,position,profile,evidence FROM jsonb_to_recordset('"""+payload.replace("'","''")+"""'::jsonb)
AS contacts(id text,position integer,profile jsonb,evidence jsonb)
ON CONFLICT(id) DO NOTHING;""")
else:
    print("Use --sql for private import or --json for a local preview", file=sys.stderr)
    sys.exit(1)
