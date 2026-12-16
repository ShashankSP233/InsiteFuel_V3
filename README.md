# InsiteFuel V3

InsiteFuel records fuel on marine vessels shift by shift: fuel received,
engine running, transfers between vessels, fuel issued to vessels the system
does not track, and soundings. Every shift's closing fuel is calculated from
an append-only ledger, and every change is audited.

It runs on an internal Windows server: **FastAPI** and **Uvicorn** (Python),
**PostgreSQL** with **SQLAlchemy** and **Alembic**, a plain HTML/JavaScript
frontend, and **PM2** to keep it running.

Installing a server from scratch is covered step by step in
[setup.md](setup.md). This README explains how the app works, how to run and
update it, and the rules to keep when changing it.

## Contents

- [How the data is organised](#how-the-data-is-organised)
- [Roles](#roles)
- [Shifts](#shifts)
- [The fuel ledger](#the-fuel-ledger)
- [Transfers and fuel issues](#transfers-and-fuel-issues)
- [Soundings, transfer notes and attachments](#soundings-transfer-notes-and-attachments)
- [Lubricants](#lubricants)
- [IoT integration](#iot-integration)
- [Dashboard low-fuel alert](#dashboard-low-fuel-alert)
- [Audit log](#audit-log)
- [Sign-in and security](#sign-in-and-security)
- [Project layout](#project-layout)
- [Configuration](#configuration)
- [Running locally](#running-locally)
- [Tests](#tests)
- [Migrations](#migrations)
- [Server deployment and updates](#server-deployment-and-updates)
- [Backups and restore](#backups-and-restore)
- [Troubleshooting](#troubleshooting)
- [Rules for changing the app](#rules-for-changing-the-app)

---

## How the data is organised

```text
Project
└── Site                 a working location within the project
    └── Vessel           has a vessel type and equipment (engines)
        └── Shift        MORNING or EVENING on a date
            ├── fuel ledger rows (received, engine use, transfers, issues, adjustments)
            ├── soundings (photos of tank readings)
            ├── attachments (bills, transfer notes)
            └── advancement (m) and dredging hours, for dredging vessels
```

A vessel always belongs to a project and may be placed at one of that
project's sites. A site cannot be moved to another project while vessels are
on it.

Users other than administrators are assigned to projects and only see those
projects' vessels and records.

## Roles

There are three roles. Administrators can do everything.

| Role | Can |
| --- | --- |
| **Operator** | Start or continue a shift; record fuel received and engine running; upload bills, transfer notes and sounding photos; enter advancement and dredging hours; close the shift. Start a transfer, confirm receiving one, and request a fuel issue. Correct or delete their **own** entries while the shift is open and is the vessel's latest. |
| **Manager** | Everything an operator can, plus: approve or reject transfers and fuel issues; set a vessel's first opening fuel; add fuel adjustments; change opening fuel when no later shift exists; manage projects, sites, vessels, equipment and low-fuel levels; see the dashboard, reports, charts, production and soundings pages. |
| **Administrator** | Everything, plus: Shift management (correct any record on any shift, reopen and close shifts, with a preview of the effect on later shifts), voiding transfers, vessel types, the audit log, users and backups, lubricants, and the IoT inbox. |

The backend enforces these rules; hiding a button in the UI is never the
only check.

## Shifts

- Each vessel has a chain of shifts: a date's MORNING, then its EVENING, then
  the next date's MORNING. Days may be skipped.
- **Start / continue shift** opens the vessel's open shift, or starts the
  next one in the chain with the previous closing fuel carried forward as the
  opening. A vessel's very first shift is set up by a manager with **Set
  initial opening**.
- A shift cannot be created for a date after today (IST).
- **Only one shift today:** when starting (or while working) a MORNING
  shift, tick "Only one shift today" if no evening shift will be worked.
  When the morning closes, its EVENING is recorded automatically: opened
  and closed at once with the morning's closing fuel, no entries, and
  marked "Not worked (single-shift day)". The chain then continues with the
  next day's MORNING. The evening is created at close and not earlier,
  because a morning that already has a later shift can no longer take fuel
  entries.
- Fuel entries are only possible on the vessel's latest shift. Changing an
  earlier shift would change every later balance, so that goes through Shift
  management (administrators), which shows the effect first.

### Closing a shift

The shift screen lists what closing still needs, above the Close button. The
same rules are enforced when closing (`FuelService.close_checks`):

1. **Dredging data:** for vessel types that need it, advancement and dredging
   hours must be entered (see below).
2. **At least one sounding.**
3. **Closing fuel is not negative.**
4. **Transfer notes:** every *approved* transfer on the shift, in or out,
   has at least one transfer note.

Pending transfers and fuel issues do **not** block closing.

**Which vessel types need dredging data** is set per type by an
administrator in Masters → Vessel types (column "Advancement & dredging
hours at close"). For a type where it has never been
set, only the type named exactly `Dredger` needs it, which was the rule
before the setting existed.

### Closed shifts can still change

A closed shift's balance can change afterwards, always with an audit entry:

- a transfer or fuel issue on it is approved later,
- an administrator corrects a record in Shift management, or
- a transfer is voided.

When that happens, the opening and closing fuel of every later shift of the
vessel is recalculated ("reconciled") so the chain stays continuous.
Administrators can also reopen a shift.

## The fuel ledger

All fuel movements are rows in `fuel_transactions`: `RECEIPT`,
`ENGINE_CONSUMPTION`, `TRANSFER_IN`, `TRANSFER_OUT`, `ISSUE_OUT` and
`ADJUSTMENT` (IN or OUT).

```text
closing = opening + received + transfer in + adjustments in
                  − engine use − transfer out − issued out − adjustments out
```

The ledger is **append-only**. A correction never edits or deletes a row's
quantity: it adds a *reversal* row (same type and quantity, with
`reverses_transaction_id` pointing at the original) that cancels it, and a
new row with the right value. Transfer rows carry `transfer_id`. Balances,
reports and the dashboard all come from one place,
`backend/services/ledger.py`.

To check that a change leaves every balance as it was, the snapshot script
saves and compares every shift's opening and closing fuel:

```powershell
python -m backend.scripts.ledger_snapshot save before.json
# ... migrate or change something ...
python -m backend.scripts.ledger_snapshot save after.json
python -m backend.scripts.ledger_snapshot compare before.json after.json
```

## Transfers and fuel issues

**Transfers** move fuel between two tracked vessels:

```text
INITIATED ──► RECEIVED ──► APPROVED ──► (VOIDED)
                  │
                  └──────► REJECTED
```

1. An operator on the sending vessel starts the transfer (`INITIATED`).
2. The receiving vessel confirms the quantity received (`RECEIVED`).
3. A manager or administrator approves or rejects it. Fuel only moves on
   **approval**, which posts `TRANSFER_OUT` and `TRANSFER_IN` to the two
   shifts.
4. An administrator can void an approved transfer, which reverses both sides
   and reconciles later shifts.

Older rows may still hold the statuses of the earlier, longer workflow
(`RECEIVING_CONFIRMED`, `MANAGER_REVIEW`, `BALANCES_UPDATED`); the app treats
them as `RECEIVED` / `APPROVED`.

**Fuel issues** give fuel to a vessel the system does not track:
`PENDING` → `APPROVED` or `REJECTED`. Anyone may request one; a manager or
administrator approves it, which posts `ISSUE_OUT` on the source vessel's
shift, even if that shift is already closed.

## Soundings, transfer notes and attachments

- **Soundings** belong to a shift: at least 1 to close it, at most 5. They are
  due on the day after the shift date at 06:00 IST by default
  (`INSITEFUEL_SOUNDING_DEADLINE_HOUR` / `_MINUTE`), the same deadline for
  Morning and Evening.
- **Transfer notes** belong to a transfer: at most 5. Approval does not need
  one, but closing a shift with an approved transfer does. A note attached by
  mistake can be removed (with a reason, audited; the file is kept): by the
  person who uploaded it while the shift is open and the vessel's latest, or by
  an administrator at any time, from the shift page or Shift management.
- **Uploads** are JPEG, PNG, WebP or PDF, up to 10 MB. The type is decided by
  the file's content, not its name or what the browser says. Files are stored
  in `<storage>/attachments`.
- **Shift archive:** administrators can download a zip of chosen vessels'
  shifts over a date range, with a CSV per shift and its attachments.

## Lubricants

Administrators keep each vessel's lubricant stock on the **Lubricants** page.
Unlike fuel, nothing is recorded per shift: a change is entered when it
happens, which may be weekly, monthly or less often.

- **Lubricant types** (engine oil, gear oil, grease, ...) are one list for
  the whole company, kept in Masters → Lubricants, each in litres or kg.
  The unit can't change once a vessel has stock of it recorded.
- **Add lubricant to vessel** starts tracking a lubricant on a vessel with
  its stock on board on a given date (an *opening* entry). Changes before
  that date can't be recorded. **Stop tracking** needs the stock to be zero
  first; the history stays.
- **Record a change:** received, consumed, transferred to another vessel, or
  an adjustment up or down after a stock check. A date in the past is
  allowed, a future date is not. A transfer writes the outgoing side on the
  sender and the incoming side on the receiver in one step, and starts
  tracking the lubricant on the receiver (opening 0) if it wasn't already.
  There is no approval step: the administrator is the approver.
- **No negative stock on any day.** Entries are taken in date order, so a
  back-dated entry is checked against everything after it as well.
- **Corrections:** a wrong entry is **voided** with a reason. That records a
  reversal on the same date and keeps both rows; voiding a transfer cancels
  both sides. Entries are never edited or deleted.
- **Register:** for a date range, one row per day with changes and, per
  lubricant, opening balance, received, consumption, transferred, balance
  and remarks. It is shown as one table per lubricant (or side by side, like
  the paper register). **Export Excel** downloads the paper register's
  layout for one vessel, or for several vessels at once with a tab per
  vessel.

The data is in `lubricants`, `vessel_lubricants` and the append-only
`lubricant_transactions` (`backend/services/lubricant_service.py`). Every
change is in the audit log under "Lubricants".

## IoT integration

On-board sensors can post engine data to `/api/iot` with the shared key in
`INSITEFUEL_IOT_API_KEY` (empty disables it). Vessels and engines are mapped
to the vendor's ids in the IoT inbox. Data creates and fills shifts; such a
shift is closed automatically `INSITEFUEL_IOT_SHIFT_AUTO_CLOSE_HOURS` (11)
hours after its data arrived.

The automatic close **waives** the sounding and dredging-data requirements,
since the feed cannot supply them; the audit entry lists what was waived.
Negative closing fuel and missing transfer notes still block it.

## Dashboard low-fuel alert

A vessel is flagged when its latest closing fuel is at or below its
effective threshold:

- **Calculated threshold** = 6 × average daily **engine consumption** over
  the latest 10 calendar days, counting only days with consumption. Fuel
  received, transfers and issues do not count.
- **Effective threshold** = the larger of the calculated threshold and the
  vessel's manual minimum (Masters → Vessels). With no consumption in the 10
  days, the manual minimum applies.

The dashboard's date range does not affect the threshold.

## Audit log

Every change is written to `audit_logs`: who, what, which record, the values
before and after, and the reason where one is required. Administrators read
it on the Audit log page, filtered by type of change, vessel, person and date,
and each shift in Shift management has its own history. Entries are never
edited or deleted.

Sign-ins, failed sign-ins and lockouts are recorded too, under the
**Sign-ins** filter; they are left out of "All activity".

## Sign-in and security

- Sessions last 12 hours and are per browser tab (a new tab signs in again).
  Expired sessions are removed at start-up and on each sign-in.
- After 5 failed sign-ins for one username within 15 minutes, that username
  is refused until the 15 minutes pass; one client address may fail 25 times
  across usernames. (Settings below. The count is kept in memory, which suits
  the single server process the app runs as; a restart clears it.)
- Users change their own password from the account menu; their other
  sessions are signed out. Administrators reset other users' passwords in
  Users & backup.
- Responses send `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`
  and `Referrer-Policy: same-origin`.
- On a new installation the first administrator is `admin` with the password
  from `INSITEFUEL_BOOTSTRAP_ADMIN_PASSWORD` (default `ChangeMe@2026!`).
  **Change it straight after the first sign-in.**

## Project layout

```text
backend/
  main.py            FastAPI app (backend.main:app), start-up, error handler
  config.py          settings, read from .env with the INSITEFUEL_ prefix
  dependencies.py    sign-in and role checks for routes
  models/            SQLAlchemy tables
  schemas/           request and response shapes (Pydantic)
  routes/            API endpoints: thin, they call services
  services/          business rules (shifts, ledger, transfers, audit, ...)
  migrations/        Alembic migrations
  scripts/           ledger_snapshot.py
  tests/             unittest suite
frontend/
  index.html         the page; every screen is a section in it
  css/style.css
  js/core.js         shared state, navigation, dialogs, the API client
  js/<page>.js       one file per screen (shift, transfers, charts, ...)
  js/main.js         sign-in, start-up and event wiring
  vendor/            Chart.js 4.6.3 and the IBM Plex fonts
storage/             attachments/ and backups/ (not in git)
start.bat            starts the server on port 8010
setup.md             server installation guide
```

Services raise `ValueError` with a message written for the user when a
request breaks a business rule; the app returns it as a 400.

The frontend scripts are plain (classic) scripts sharing one global scope,
because the page's buttons call functions through inline `onclick`
handlers. `index.html` loads them in order: `core.js` first, `main.js` last.
Everything is served locally, so the UI works without internet access. When
a frontend file changes, bump the `?v=` value on the script and stylesheet
tags so browsers fetch the new copy. The open page is kept in the URL
(`/ui/#/transfers`), so refresh and the back button work.

## Configuration

Settings come from `.env` in the project root (copy `.env.example`). Every
name starts with `INSITEFUEL_` so it cannot clash with other applications on
the server; do not set a machine-wide `DATABASE_URL` for InsiteFuel. The old
unprefixed names `DATABASE_URL`, `APP_NAME` and `DEBUG` are still read, with
a warning in the log.

| Setting | Default | Meaning |
| --- | --- | --- |
| `INSITEFUEL_DATABASE_URL` | local `insitefuel_v3` | PostgreSQL URL, e.g. `postgresql+psycopg://postgres:PASSWORD@localhost:5432/insitefuel_v3` |
| `INSITEFUEL_DEBUG` | `false` | |
| `INSITEFUEL_STORAGE_DIR` | `<project>/storage` | Folder holding `attachments/` and `backups/` |
| `INSITEFUEL_PG_DUMP_PATH` | `pg_dump` | Full path to `pg_dump` if it is not on PATH |
| `INSITEFUEL_BACKUP_KEEP` | `30` | Newest backups kept; older ones are deleted (0 keeps all) |
| `INSITEFUEL_SOUNDING_DEADLINE_HOUR` / `_MINUTE` | `6` / `0` | Sounding deadline, IST, on the day after the shift |
| `INSITEFUEL_LOGIN_MAX_FAILURES` | `5` | Failed sign-ins per username before a pause |
| `INSITEFUEL_LOGIN_ADDRESS_FAILURE_FACTOR` | `5` | A client address may fail this many times the above |
| `INSITEFUEL_LOGIN_WINDOW_MINUTES` | `15` | The window and the pause |
| `INSITEFUEL_IOT_API_KEY` | empty | Key for IoT data; empty disables it |
| `INSITEFUEL_IOT_SHIFT_AUTO_CLOSE_HOURS` | `11` | When IoT shifts close automatically |
| `INSITEFUEL_BOOTSTRAP_ADMIN_USERNAME` / `_PASSWORD` / `_NAME` | `admin` / `ChangeMe@2026!` / System Administrator | First administrator on an empty database |

Times are Indian Standard Time (`Asia/Kolkata`) throughout.

## Running locally

```powershell
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
copy .env.example .env        # then set INSITEFUEL_DATABASE_URL
alembic upgrade head
.\start.bat                   # or: python -m uvicorn backend.main:app --host 0.0.0.0 --port 8010
```

Open <http://127.0.0.1:8010>. The bare address opens the app at `/ui/`, so
old `/ui` links and bookmarks keep working.

The app object is `backend.main:app`; `uvicorn main:app` fails with
"Could not import module main".

## Tests

```powershell
python -m unittest discover -s backend/tests -t .
```

The tests use an in-memory SQLite database. The row-locking tests need
PostgreSQL: set `INSITEFUEL_TEST_DATABASE_URL` to a **disposable** database
to run them, otherwise they are skipped. The IoT sample-file tests are
skipped when the vendor sample (not in git) is absent.

## Migrations

Schema changes go through Alembic:

```powershell
alembic revision --autogenerate -m "describe the change"   # then read the file
alembic upgrade head
alembic current          # where the database is
alembic history
```

Production holds real data, so migrations must leave existing rows and their
effect unchanged: add nullable columns, do not rewrite or backfill values,
and include a working downgrade. For anything touching fuel, compare a
ledger snapshot before and after (see [The fuel ledger](#the-fuel-ledger)).

## Server deployment and updates

The server runs PostgreSQL and the app under PM2, which starts `start.bat`:

```powershell
pm2 start C:\Windows\System32\cmd.exe --name InsiteFuel --cwd D:\InsiteFuel -- /c D:\InsiteFuel\start.bat
pm2 save
```

Users open `http://SERVER_IP:8010` (old `/ui` links still work). If it works on the server but not
from other PCs, allow the port through Windows Firewall (as Administrator):

```cmd
netsh advfirewall firewall add rule name="InsiteFuel V3" dir=in action=allow protocol=TCP localport=8010
```

The full installation is in [setup.md](setup.md).

**Updating the server:**

1. Make a backup (Users & backup → Create backup).
2. `git status`: the server's `.env` must not be overwritten.
3. `git pull origin main`
4. `.venv\Scripts\activate`, then `pip install -r requirements.txt` if
   requirements changed.
5. `alembic upgrade head`
6. `pm2 restart InsiteFuel`, then check `pm2 status` and
   `pm2 logs InsiteFuel --lines 50`.
7. Open the app and refresh the browser.

## Backups and restore

Administrators make backups from **Users & backup → Create backup** and
download them from the list. A backup is a zip in `<storage>/backups`
containing:

- `database.sql`: a plain `pg_dump` of the whole database, including user
  accounts and password hashes, so keep backups somewhere safe;
- `attachments/`: every uploaded file;
- `metadata.json`.

The newest 30 are kept (`INSITEFUEL_BACKUP_KEEP`). Copy backups off the
server regularly: a backup on the same disk does not survive that disk.
Making and downloading backups is recorded in the audit log.

**Restoring** (stop the app first: `pm2 stop InsiteFuel`):

```powershell
# 1. Unzip the backup somewhere, e.g. D:\restore
# 2. Recreate the database and load the dump
psql -U postgres -c "DROP DATABASE insitefuel_v3 WITH (FORCE)"
psql -U postgres -c "CREATE DATABASE insitefuel_v3"
psql -U postgres -d insitefuel_v3 -f D:\restore\database.sql
# 3. Put the files back
robocopy D:\restore\attachments D:\InsiteFuel\storage\attachments /E
# 4. Bring the schema up to date if the backup is older than the code
alembic upgrade head
pm2 start InsiteFuel
```

Try a restore into a spare database (`CREATE DATABASE insitefuel_restore_test`)
now and then, to know the backups work.

## Troubleshooting

| Problem | Check |
| --- | --- |
| PM2 shows `errored` | `pm2 logs InsiteFuel --lines 50` before recreating anything |
| `ERR_CONNECTION_REFUSED` | `pm2 status`; `netstat -ano \| findstr :8010` |
| Works on the server, not from other PCs | Server IP (`ipconfig`), firewall rule above |
| Cannot connect to the database | `python -c "from backend.config import settings; print(settings.database_url)"`; is PostgreSQL running? |
| "Unprefixed settings in .env are deprecated" in the log | Rename the keys in `.env` to `INSITEFUEL_...` |
| Backup fails: "pg_dump was not found" | Set `INSITEFUEL_PG_DUMP_PATH` to PostgreSQL's `bin\pg_dump.exe` |
| Backup fails otherwise | The server log has pg_dump's message |
| "Too many failed sign-in attempts" | Wait 15 minutes, or restart the app to clear the count |
| Migration errors | `alembic current` and `alembic history`; do not edit production tables by hand |
| UI looks out of date after an update | Refresh; if it persists, the `?v=` values in `index.html` were not bumped |

## Rules for changing the app

1. **Business rules live in services** and are enforced by the backend;
   routes stay thin, and frontend checks are only for convenience.
2. **The ledger is append-only.** Correct fuel by reversing and re-posting,
   never by editing or deleting rows, and reconcile later shifts.
3. **Audit every change** through `AuditService.log`, with before and after
   values and the reason when one is asked for.
4. **Migrations keep old data and its effect.** Additive changes only; check
   balances with the ledger snapshot.
5. **Keep the close rules in `FuelService.close_checks`,** so the checklist
   and the close stay the same.
6. **Advancement and dredging hours are recorded, not calculated with.**
   They do not feed the production figures; changing that is a feature of
   its own.
7. **Use `INSITEFUEL_` settings** rather than machine-wide environment
   variables; other applications share the server.
