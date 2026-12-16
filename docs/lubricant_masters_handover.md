# Handover: add the standard lubricant types to Masters on the production server

This is the production server. Add the company's standard lubricant types to the
lubricant master list (**Masters → Lubricants**). Only the master list is
added. Don't attach lubricants to vessels and don't record any stock: an
administrator does that from the Lubricants page.

## Before you start

Do these only after the main deployment
([deploy_handover_2026-12.md](deploy_handover_2026-12.md)) has finished and
been checked.

1. Run `.venv\Scripts\alembic current`. It must show `b2d8f5e3a071 (head)`,
   because that migration creates the `lubricants` table. If it shows anything
   else, stop and tell me.
2. Run the database check from the deployment handover. It must print
   `insitefuel_v3`:
   `.venv\Scripts\python -c "from backend.config import settings; print(settings.database_url.rsplit('/',1)[1])"`
3. Ask me which administrator account the additions should be recorded under in
   the audit log. The default is `admin`.
4. No extra backup is needed for this. It only adds 7 rows and their audit
   entries. The pre-deploy backup and the in-app backup from the deployment
   already cover it.

## The list to add (exactly these names and units)

| Name | Unit |
| --- | --- |
| Engine oil 15W40 | L |
| Gear oil HP90 | L |
| Transmission oil SAE 30 | L |
| Hydraulic oil 68 | L |
| Grease MP3 | kg |
| Servocoat | L |
| Coolant Kool-plus | L |

Units can only be `L` or `kg`. Grease is the only one in `kg`.

## Option A: through the app (simplest, nothing to run)

As an administrator, open **Masters → Lubricants**. Add each row from the table
above with **Add**, choosing the unit, then check that the list shows all 7.

## Option B: a script that uses the app's own service (audited)

It goes through `LubricantService.create_lubricant`: the same checks and audit
log as the Masters page, without needing a password. It skips names that
already exist (the check ignores upper and lower case), so running it twice is
safe. By default it only shows what it would do; add `--apply` to write.

Save this as a temporary file **outside the repo**, for example
`D:\InsiteFuel_backups\add_lubricants.py`. Run it from the app folder
`D:\InsiteFuel`, so `backend` and `.env` are found.

```python
"""Add the standard lubricant types to the master list. Dry run unless --apply."""
import os
import sys

sys.path.insert(0, os.getcwd())  # run from the app folder, so `backend` is found

from sqlalchemy import select

from backend.database import SessionLocal
from backend.models.user import User
from backend.services.lubricant_service import LubricantService

LUBRICANTS = [
    ("Engine oil 15W40", "L"),
    ("Gear oil HP90", "L"),
    ("Transmission oil SAE 30", "L"),
    ("Hydraulic oil 68", "L"),
    ("Grease MP3", "kg"),
    ("Servocoat", "L"),
    ("Coolant Kool-plus", "L"),
]

apply = "--apply" in sys.argv
username = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--user=")), "admin")

db = SessionLocal()
try:
    user = db.scalar(select(User).where(User.username == username))
    if user is None or user.role != "ADMIN":
        sys.exit(f"No administrator named {username!r}.")
    for name, unit in LUBRICANTS:
        if LubricantService._name_taken(db, name):
            print(f"skip   {name} (already exists)")
            continue
        LubricantService.create_lubricant(db, name=name, unit=unit, user_id=user.id)
        print(f"{'add   ' if apply else 'would add'} {name} [{unit}]")
    if apply:
        db.commit()
        print("Saved.")
    else:
        db.rollback()
        print("Dry run only; nothing saved. Run again with --apply.")
finally:
    db.close()
```

Run it from `D:\InsiteFuel`:

```powershell
.venv\Scripts\python D:\InsiteFuel_backups\add_lubricants.py --user=admin          # dry run
.venv\Scripts\python D:\InsiteFuel_backups\add_lubricants.py --user=admin --apply  # write
```

Show me the dry-run output and wait for my OK before running with `--apply`.

## Check afterwards

- Run `psql ... -c "SELECT id, name, unit, is_active FROM lubricants ORDER BY id"`.
  There should be 7 rows (plus any that existed before), all active.
- In the app, **Masters → Lubricants** lists them, and **Audit log → Lubricants**
  has one "added lubricant" entry each.
- No app restart is needed. Users just refresh the page.
- Delete the temporary script afterwards. Never commit it.

## Rules

- Don't add, edit or delete anything else. In particular, no vessel lubricants,
  no stock entries, and no direct `INSERT` into the tables, because that would
  skip the audit log.
- If a name already exists with a different unit, don't change it. Tell me.
- Don't commit or push from the server.
