# Handover (updated): deploy InsiteFuel V3 `main` @ 1a60cf1 to this production server

This is the production server, and the database holds real fuel records. Your job is to bring the app up to GitHub `main` at commit `1a60cf1` or newer.

- Don't change application code.
- If anything looks wrong, stop and tell me.

## What happened so far

- The first attempt, at `a0933e0`, was stopped before any change to the database. The app read the machine-wide `DATABASE_URL`, which belongs to another application, instead of `INSITEFUEL_DATABASE_URL` from `.env`.
- That is fixed in `1a60cf1`. The old unprefixed names `DATABASE_URL`, `DEBUG` and `APP_NAME` are now read only from InsiteFuel's own `.env`, never from the machine's environment.
- The database is unchanged, still at alembic revision `b3e8d41c7a92`. Nothing was written to the other app's `postgres` database.
- Backup from the first attempt: `D:\InsiteFuel_backups\pre-deploy-2026-12-16_1920\`. It holds the database dumps, attachments and `.env`. Its `pre-switch_1925\` folder holds a full copy of the code and a git bundle.
- The old code is saved on branch `server-main-cbd5d7c`. This is the rollback point.
- The app may currently be running the old code if it was rolled back meanwhile. Check with `pm2 status` and `git log --oneline -1`.

## How this server runs (verify)

- App folder: `D:\InsiteFuel`. The app runs under PM2 as `InsiteFuel` (`start.bat`) on port 8010.
- PostgreSQL 18. The database is named in `.env` as `INSITEFUEL_DATABASE_URL`.
- A machine-wide `DATABASE_URL` for another application exists. Leave it alone; the app now ignores it.
- Never print, copy into chat, or commit `.env` or the database password. Never overwrite `.env`.

## Step 1: backup

- **If the old app has run since the first backup and people used it:** make a fresh backup in `D:\InsiteFuel_backups\pre-deploy-<yyyy-mm-dd_hhmm>`, as in the first attempt:
  - `pg_dump -Fc` to `database.dump`, and a plain `pg_dump` to `database.sql`. Pass the password through `PGPASSWORD` in the environment.
  - `robocopy` the attachments.
  - Copy `.env` to `env.backup`.
- **If the app stayed stopped since then:** the existing backup is still valid.
- Either way, check the backup you'll rely on: `pg_restore -l database.dump` lists tables, and the attachment file counts match.
- Save the "before" data into the backup folder:
  - `before_shifts.csv`:
    `\copy (SELECT id, vessel_id, shift_date, shift_name, status, opening_fuel, calculated_closing_fuel FROM shifts ORDER BY id) TO '<folder>\before_shifts.csv' CSV HEADER`
  - `before_counts.txt`: row counts of shifts, fuel_transactions, transfers, users, vessels and attachments.
- Tell me which backup you'll use, and wait for my OK.

## Step 2: get the fixed code

1. `pm2 stop InsiteFuel`
2. `git status`. There must be no modified tracked files.
3. `git fetch origin`, then `git checkout main`, then `git pull origin main`. Confirm `git log --oneline -1` shows `1a60cf1` or newer.

## Step 3: confirm the right database BEFORE migrating (required)

Run these with the machine-wide `DATABASE_URL` still set, as it normally is.

1. `.venv\Scripts\python -c "from backend.config import settings; print(settings.database_url.rsplit('/',1)[1])"` must print `insitefuel_v3`.
2. `.venv\Scripts\alembic current` must show `b3e8d41c7a92`.

If either shows anything else, stop and tell me. Do not migrate.

## Step 4: update

1. `.venv\Scripts\activate`, then `pip install -r requirements.txt`.
2. `alembic upgrade head`. The target is `b2d8f5e3a071`. Five additive migrations apply (new tables and nullable columns only):
   - fuel ledger links
   - transfer void columns
   - vessel-type dredging flag
   - single-shift day
   - lubricant tracking

   If one fails, stop and show me the error. Don't patch anything.
3. `pm2 restart InsiteFuel` (or `pm2 start InsiteFuel`), then `pm2 save`.

## Step 5: verify

1. Check `pm2 status` and `pm2 logs InsiteFuel --lines 50` for tracebacks.
2. Check the web addresses:
   - `curl -I http://127.0.0.1:8010/` returns 307 to `/ui/`.
   - `/ui/` returns 200.
   - `/api/health` returns `{"status":"ok"}`.
3. Export `after_shifts.csv` with the same query.
   - Every shift that existed before must have identical `opening_fuel`, `calculated_closing_fuel` and `status`.
   - Row counts must be unchanged, apart from activity since the backup if the old app was running.
4. `python -m backend.scripts.ledger_snapshot save <folder>\after_ledger.json` must finish without errors.
5. Make one backup from inside the app (Users & backup → Create backup). It must succeed. This proves backups now use the right database.
6. Report to me:
   - old commit → new commit
   - alembic `b3e8d41c7a92` → `b2d8f5e3a071`
   - comparison result
   - any warnings

Users should refresh their browsers. They can now open just `http://SERVER_IP:8010`.

## Rollback (only if needed, and ask me first)

1. `pm2 stop InsiteFuel`
2. `git checkout server-main-cbd5d7c`
3. If migrations ran, restore the database from the backup. Don't use `alembic downgrade`.
   - `psql -c "DROP DATABASE insitefuel_v3 WITH (FORCE)"`
   - `psql -c "CREATE DATABASE insitefuel_v3"`
   - `pg_restore -d insitefuel_v3 <folder>\database.dump`
4. `pip install -r requirements.txt`, then `pm2 start InsiteFuel`.

## Rules

- Ask before anything destructive: dropping a database, deleting files, `git reset --hard`, or force operations.
- Don't commit or push from the server.
- Don't edit code or migrations to make something pass.
