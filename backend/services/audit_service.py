from sqlalchemy.orm import Session

from backend.models.audit_log import AuditLog


# Audit entries name the table they are about. Some older entries used the
# model class name instead; those stay as stored and are read as aliases.
LEGACY_ENTITY_NAMES = {
    "Attachment": "attachments",
    "Equipment": "equipment",
    "Project": "projects",
    "ProductionRecord": "production_records",
    "Vessel": "vessels",
}


def entity_names(entity: str) -> tuple[str, ...]:
    """The stored names that mean ``entity``: its table name and any old alias."""
    canonical = LEGACY_ENTITY_NAMES.get(entity, entity)
    return (canonical, *(old for old, new in LEGACY_ENTITY_NAMES.items() if new == canonical))


class AuditService:

    @staticmethod
    def log(
        db: Session,
        *,
        user_id: int | None,
        action: str,
        entity: str,
        entity_id: int | None = None,
        old_values: dict | None = None,
        new_values: dict | None = None,
        reason: str | None = None,
        details: str | None = None,
    ) -> AuditLog:
        audit = AuditLog(
            user_id=user_id,
            action=action,
            entity=LEGACY_ENTITY_NAMES.get(entity, entity),
            entity_id=entity_id,
            old_values=old_values,
            new_values=new_values,
            reason=reason,
            details=details,
        )

        db.add(audit)
        db.flush()

        return audit

# ---------------------------------------------------------------------------
# Readable audit log: categories, filters and context enrichment.
#
# Everything below is read-only. Stored audit rows are never modified; we only
# look up names (users, vessels, shifts, transfers, ...) so the UI can say
# "Ravi corrected a fuel receipt on DV-12 · 16 Dec 2026 · Morning" instead of
# showing raw ids.
# ---------------------------------------------------------------------------

AUDIT_CATEGORIES: dict[str, tuple[str, ...]] = {
    "shifts": (
        "CREATE_SHIFT",
        "CLOSE_SHIFT",
        "REOPEN_SHIFT",
        "UPDATE_SHIFT_PRODUCTION_DATA",
        "SET_SINGLE_SHIFT_DAY",
        "RECONCILE_DOWNSTREAM_SHIFT_FUEL",
    ),
    "fuel": (
        "CREATE_FUEL_TRANSACTION",
        "CORRECT_FUEL_RECEIPT",
        "CORRECT_ADJUSTMENT",
        "CORRECT_OPENING_FUEL",
        "CORRECT_SHIFT_OPENING_FUEL",
        "ESTABLISH_INITIAL_OPENING_FUEL",
    ),
    "engine": (
        "CREATE_ENGINE_EVENT",
        "UPDATE_ENGINE_EVENT",
        "DELETE_ENGINE_EVENT",
    ),
    "transfers": (
        "INITIATE_TRANSFER",
        "CONFIRM_TRANSFER_RECEIVING",
        "SUBMIT_TRANSFER_FOR_REVIEW",
        "APPROVE_TRANSFER",
        "REJECT_TRANSFER",
        "CORRECT_TRANSFER",
        "CORRECT_APPROVED_TRANSFER",
        "VOID_TRANSFER",
        "RECORD_BALANCE_NEUTRAL_TRANSFER_LEDGER",
        "ADD_TRANSFER_ATTACHMENT",
        "REMOVE_TRANSFER_ATTACHMENT",
    ),
    "issues": (
        "CREATE_FUEL_ISSUE",
        "APPROVE_FUEL_ISSUE",
    ),
    "soundings": (
        "CREATE_SOUNDING",
        "UPDATE_SOUNDING",
        "DELETE_SOUNDING",
    ),
    "production": (
        "CREATE_PRODUCTION_RECORD",
        "UPDATE_PRODUCTION_RECORD",
        "DELETE_PRODUCTION_RECORD",
    ),
    "files": (
        "UPLOAD_ATTACHMENT",
        "DELETE_ATTACHMENT",
        "REMOVE_SHIFT_ATTACHMENT_LINK",
    ),
    "masters": (
        "CREATE_PROJECT",
        "UPDATE_PROJECT",
        "CREATE_SITE",
        "UPDATE_SITE",
        "CREATE_VESSEL",
        "UPDATE_VESSEL",
        "MOVE_VESSEL_SITE",
        "MOVE_VESSEL_PROJECT",
        "UPDATE_VESSEL_FUEL_THRESHOLD",
        "CREATE_EQUIPMENT",
        "UPDATE_EQUIPMENT",
        "CREATE_VESSEL_TYPE",
        "UPDATE_VESSEL_TYPE",
    ),
    "users": (
        "CREATE_USER",
        "UPDATE_USER",
        "RESET_USER_PASSWORD",
        "CHANGE_OWN_PASSWORD",
    ),
    "iot": (
        "INGEST_IOT_PAYLOAD",
        "SET_VESSEL_IOT_MAPPING",
        "SET_EQUIPMENT_IOT_MAPPING",
    ),
    "lubricants": (
        "CREATE_LUBRICANT",
        "UPDATE_LUBRICANT",
        "ADD_VESSEL_LUBRICANT",
        "UPDATE_VESSEL_LUBRICANT",
        "RECORD_LUBRICANT_CHANGE",
        "TRANSFER_LUBRICANT",
        "VOID_LUBRICANT_CHANGE",
    ),
    # Sign-ins are left out of "All activity" (see list_audit_logs): every
    # shift starts with some, and they would bury the changes.
    "access": (
        "SIGN_IN",
        "SIGN_IN_FAILED",
        "SIGN_IN_LOCKED",
    ),
    "system": (
        "CREATE_BACKUP",
        "DOWNLOAD_BACKUP",
        "BOOTSTRAP_ADMIN",
        "BOOTSTRAP_PROJECT",
        "BOOTSTRAP_VESSEL",
        "BOOTSTRAP_EQUIPMENT",
    ),
}

# Not a category of its own: a filter for "fixes made after the fact", which
# is what admins most often need to trace.
CORRECTION_ACTIONS: tuple[str, ...] = (
    "REOPEN_SHIFT",
    "RECONCILE_DOWNSTREAM_SHIFT_FUEL",
    "CORRECT_FUEL_RECEIPT",
    "CORRECT_ADJUSTMENT",
    "CORRECT_OPENING_FUEL",
    "CORRECT_SHIFT_OPENING_FUEL",
    "UPDATE_ENGINE_EVENT",
    "DELETE_ENGINE_EVENT",
    "CORRECT_TRANSFER",
    "CORRECT_APPROVED_TRANSFER",
    "VOID_TRANSFER",
    "RECORD_BALANCE_NEUTRAL_TRANSFER_LEDGER",
    "UPDATE_SOUNDING",
    "DELETE_SOUNDING",
    "UPDATE_PRODUCTION_RECORD",
    "DELETE_PRODUCTION_RECORD",
    "DELETE_ATTACHMENT",
    "REMOVE_SHIFT_ATTACHMENT_LINK",
    "REMOVE_TRANSFER_ATTACHMENT",
    "VOID_LUBRICANT_CHANGE",
)

ACTION_CATEGORY: dict[str, str] = {
    action: category
    for category, actions in AUDIT_CATEGORIES.items()
    for action in actions
}

_SHIFT_KEYS = ("shift_id", "from_shift_id", "to_shift_id", "source_shift_id")
_VESSEL_KEYS = ("vessel_id", "from_vessel_id", "to_vessel_id", "source_vessel_id")
_USER_KEYS = (
    "user_id",
    "created_by_user_id",
    "approved_by_user_id",
    "initiated_by_user_id",
    "received_by_user_id",
    "submitted_by_user_id",
    "voided_by_user_id",
    "reviewed_by_user_id",
)


def audit_category(action: str) -> str:
    return ACTION_CATEGORY.get(action, "other")


def _as_int(value) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return None


def _values(entry) -> list[dict]:
    return [v for v in (entry.old_values, entry.new_values) if isinstance(v, dict)]


def _first(entry, keys) -> int | None:
    for values in _values(entry):
        for key in keys:
            found = _as_int(values.get(key))
            if found is not None:
                return found
    return None


def _collect(entry, keys) -> set[int]:
    found: set[int] = set()
    for values in _values(entry):
        for key in keys:
            number = _as_int(values.get(key))
            if number is not None:
                found.add(number)
    return found


def _json_text(column, key):
    """``column ->> key`` as text, portable between PostgreSQL and SQLite."""
    from sqlalchemy import String, cast

    return cast(column[key].as_string(), String)


def _id_strings(subquery):
    from sqlalchemy import String, cast, select

    inner = subquery.subquery()
    column = list(inner.c)[0]
    return select(cast(column, String))


def _scope_conditions(shift_ids, vessel_id: int | None):
    """OR-conditions matching audit rows that belong to a set of shifts.

    ``shift_ids`` is a SELECT returning shift ids (one shift, or every shift
    of a vessel). Rows match through their own entity or through the shift /
    transfer references recorded in their old or new values.
    """
    from sqlalchemy import or_, select

    from backend.models.engine import EngineEvent
    from backend.models.fuel import FuelTransaction
    from backend.models.production import ProductionRecord
    from backend.models.transfer import FuelTransfer as Transfer

    shift_id_text = _id_strings(shift_ids)
    transfer_ids = select(Transfer.id).where(
        or_(
            Transfer.from_shift_id.in_(shift_ids),
            Transfer.to_shift_id.in_(shift_ids),
        )
    )

    conditions = [
        (AuditLog.entity == "shifts") & AuditLog.entity_id.in_(shift_ids),
        (AuditLog.entity == "transfers") & AuditLog.entity_id.in_(transfer_ids),
        (AuditLog.entity == "fuel_transactions")
        & AuditLog.entity_id.in_(
            select(FuelTransaction.id).where(FuelTransaction.shift_id.in_(shift_ids))
        ),
        (AuditLog.entity == "engine_events")
        & AuditLog.entity_id.in_(
            select(EngineEvent.id).where(EngineEvent.shift_id.in_(shift_ids))
        ),
        AuditLog.entity.in_(entity_names("production_records"))
        & AuditLog.entity_id.in_(
            select(ProductionRecord.id).where(ProductionRecord.shift_id.in_(shift_ids))
        ),
        _json_text(AuditLog.new_values, "transfer_id").in_(_id_strings(transfer_ids)),
    ]
    for column in (AuditLog.old_values, AuditLog.new_values):
        for key in _SHIFT_KEYS:
            conditions.append(_json_text(column, key).in_(shift_id_text))

    if vessel_id is not None:
        from backend.models.equipment import Equipment

        vessel_text = str(vessel_id)
        conditions.append(
            AuditLog.entity.in_(entity_names("vessels")) & (AuditLog.entity_id == vessel_id)
        )
        conditions.append(
            AuditLog.entity.in_(entity_names("equipment"))
            & AuditLog.entity_id.in_(
                select(Equipment.id).where(Equipment.vessel_id == vessel_id)
            )
        )
        for column in (AuditLog.old_values, AuditLog.new_values):
            for key in _VESSEL_KEYS:
                conditions.append(_json_text(column, key) == vessel_text)

    return or_(*conditions)


def build_audit_query(
    *,
    action: str | None = None,
    entity: str | None = None,
    entity_id: int | None = None,
    user_id: int | None = None,
    category: str | None = None,
    from_date=None,
    to_date=None,
    vessel_id: int | None = None,
    shift_id: int | None = None,
    search: str | None = None,
):
    from datetime import datetime, time, timedelta

    from sqlalchemy import Text, cast, or_, select

    from backend.models.shift import Shift
    from backend.utils.time import IST

    query = select(AuditLog)

    if action:
        query = query.where(AuditLog.action == action)
    if entity:
        query = query.where(AuditLog.entity.in_(entity_names(entity)))
    if entity_id is not None:
        query = query.where(AuditLog.entity_id == entity_id)
    if user_id is not None:
        query = query.where(AuditLog.user_id == user_id)

    if not category and not action:
        query = query.where(AuditLog.action.not_in(AUDIT_CATEGORIES["access"]))
    if category:
        if category == "corrections":
            query = query.where(AuditLog.action.in_(CORRECTION_ACTIONS))
        elif category == "other":
            query = query.where(AuditLog.action.not_in(tuple(ACTION_CATEGORY)))
        else:
            query = query.where(
                AuditLog.action.in_(AUDIT_CATEGORIES.get(category, ("__none__",)))
            )

    if from_date is not None:
        query = query.where(
            AuditLog.created_at >= datetime.combine(from_date, time.min, tzinfo=IST)
        )
    if to_date is not None:
        query = query.where(
            AuditLog.created_at
            < datetime.combine(to_date + timedelta(days=1), time.min, tzinfo=IST)
        )

    if shift_id is not None:
        query = query.where(
            _scope_conditions(select(Shift.id).where(Shift.id == shift_id), None)
        )
    if vessel_id is not None:
        query = query.where(
            _scope_conditions(
                select(Shift.id).where(Shift.vessel_id == vessel_id), vessel_id
            )
        )

    if search and search.strip():
        pattern = f"%{search.strip()}%"
        query = query.where(
            or_(
                AuditLog.action.ilike(pattern),
                AuditLog.reason.ilike(pattern),
                AuditLog.details.ilike(pattern),
                cast(AuditLog.old_values, Text).ilike(pattern),
                cast(AuditLog.new_values, Text).ilike(pattern),
            )
        )

    return query


def _person(user) -> str:
    return (user.full_name or "").strip() or user.username


def enrich_audit_rows(db, rows) -> list[dict]:
    """Serialize audit rows with readable names for everything they reference."""
    from sqlalchemy import select

    from backend.models.engine import EngineEvent
    from backend.models.equipment import Equipment
    from backend.models.fuel import FuelTransaction
    from backend.models.project import Project
    from backend.models.shift import Shift
    from backend.models.site import Site
    from backend.models.transfer import FuelTransfer as Transfer
    from backend.models.user import User
    from backend.models.vessel import Vessel

    def load(model, ids):
        ids = {i for i in ids if i is not None}
        if not ids:
            return {}
        return {obj.id: obj for obj in db.scalars(select(model).where(model.id.in_(ids)))}

    def ids_for(entities):
        return {r.entity_id for r in rows if r.entity in entities and r.entity_id is not None}

    transactions = load(FuelTransaction, ids_for({"fuel_transactions"}))
    engine_events = load(EngineEvent, ids_for({"engine_events"}))
    transfers = load(
        Transfer,
        ids_for({"transfers"}) | {t for r in rows for t in _collect(r, ("transfer_id",))},
    )

    shift_ids = ids_for({"shifts"})
    for r in rows:
        shift_ids |= _collect(r, _SHIFT_KEYS)
    shift_ids |= {t.shift_id for t in transactions.values()}
    shift_ids |= {e.shift_id for e in engine_events.values()}
    for t in transfers.values():
        shift_ids |= {t.from_shift_id, t.to_shift_id}
    shifts = load(Shift, shift_ids)

    equipment = load(
        Equipment,
        ids_for(set(entity_names("equipment")))
        | {e for r in rows for e in _collect(r, ("equipment_id",))}
        | {e.equipment_id for e in engine_events.values()},
    )

    vessel_ids = ids_for(set(entity_names("vessels")))
    for r in rows:
        vessel_ids |= _collect(r, _VESSEL_KEYS)
    vessel_ids |= {s.vessel_id for s in shifts.values()}
    vessel_ids |= {e.vessel_id for e in equipment.values()}
    vessel_ids |= {t.vessel_id for t in transactions.values()}
    for t in transfers.values():
        vessel_ids |= {t.from_vessel_id, t.to_vessel_id}
    vessels = load(Vessel, vessel_ids)

    sites = load(
        Site,
        ids_for({"sites"}) | {s for r in rows for s in _collect(r, ("site_id",))},
    )
    projects = load(
        Project,
        ids_for(set(entity_names("projects")))
        | {p for r in rows for p in _collect(r, ("project_id",))},
    )
    user_ids = {r.user_id for r in rows} | ids_for({"users"})
    for r in rows:
        user_ids |= _collect(r, _USER_KEYS)
    users = load(User, user_ids)

    def vessel_name(vid):
        vessel = vessels.get(vid)
        return vessel.name if vessel else (f"Vessel #{vid}" if vid else None)

    def shift_label(sid):
        shift = shifts.get(sid)
        if not shift:
            return f"Shift #{sid}" if sid else None
        name = str(getattr(shift.shift_name, "value", shift.shift_name)).title()
        return f"{vessel_name(shift.vessel_id)} · {shift.shift_date.strftime('%d %b %Y')} · {name}"

    def transfer_label(tid):
        transfer = transfers.get(tid)
        if not transfer:
            return f"Transfer #{tid}" if tid else None
        return (
            f"Transfer #{transfer.id} · {vessel_name(transfer.from_vessel_id)}"
            f" → {vessel_name(transfer.to_vessel_id)}"
        )

    result = []
    for r in rows:
        # The shift this entry is about.
        shift_id = None
        if r.entity == "shifts":
            shift_id = r.entity_id
        elif r.entity == "fuel_transactions" and r.entity_id in transactions:
            shift_id = transactions[r.entity_id].shift_id
        elif r.entity == "engine_events" and r.entity_id in engine_events:
            shift_id = engine_events[r.entity_id].shift_id
        if shift_id is None and r.entity != "transfers":
            shift_id = _first(r, ("shift_id",))

        transfer_id = None
        if r.entity == "transfers":
            transfer_id = r.entity_id
        else:
            transfer_id = _first(r, ("transfer_id",))

        vessel_id = None
        if r.entity in entity_names("vessels"):
            vessel_id = r.entity_id
        elif shift_id is not None and shift_id in shifts:
            vessel_id = shifts[shift_id].vessel_id
        else:
            vessel_id = _first(r, ("vessel_id",))
            if vessel_id is None and r.entity in entity_names("equipment") and r.entity_id in equipment:
                vessel_id = equipment[r.entity_id].vessel_id

        equipment_id = None
        if r.entity in entity_names("equipment"):
            equipment_id = r.entity_id
        elif r.entity == "engine_events" and r.entity_id in engine_events:
            equipment_id = engine_events[r.entity_id].equipment_id
        else:
            equipment_id = _first(r, ("equipment_id",))

        context: dict = {}
        if vessel_id is not None:
            context["vessel_id"] = vessel_id
            context["vessel_name"] = vessel_name(vessel_id)
        if shift_id is not None:
            context["shift_id"] = shift_id
            context["shift_label"] = shift_label(shift_id)
        if transfer_id is not None:
            context["transfer_id"] = transfer_id
            context["transfer_label"] = transfer_label(transfer_id)
            transfer = transfers.get(transfer_id)
            if transfer:
                context["from_vessel_name"] = vessel_name(transfer.from_vessel_id)
                context["to_vessel_name"] = vessel_name(transfer.to_vessel_id)
                context["from_shift_label"] = shift_label(transfer.from_shift_id)
                context["to_shift_label"] = shift_label(transfer.to_shift_id)
        if equipment_id is not None and equipment_id in equipment:
            context["equipment_name"] = equipment[equipment_id].name
        if r.entity in ("sites",) and r.entity_id in sites:
            context["site_name"] = sites[r.entity_id].name
        if r.entity in entity_names("projects") and r.entity_id in projects:
            context["project_name"] = projects[r.entity_id].name
        if r.entity == "users" and r.entity_id in users:
            context["target_user_name"] = _person(users[r.entity_id])

        # Names for every id that appears in the stored values, so changed
        # fields such as "site_id: 1 → 2" can be shown as site names.
        refs: dict[str, str] = {}
        for key, lookup in (
            (_VESSEL_KEYS, vessel_name),
            (_SHIFT_KEYS, shift_label),
        ):
            for found in _collect(r, key):
                refs[f"{'vessel' if lookup is vessel_name else 'shift'}:{found}"] = lookup(found)
        for found in _collect(r, ("site_id",)):
            if found in sites:
                refs[f"site:{found}"] = sites[found].name
        for found in _collect(r, ("project_id",)):
            if found in projects:
                refs[f"project:{found}"] = projects[found].name
        for found in _collect(r, ("equipment_id",)):
            if found in equipment:
                refs[f"equipment:{found}"] = equipment[found].name
        for found in _collect(r, _USER_KEYS):
            if found in users:
                refs[f"user:{found}"] = _person(users[found])

        user = users.get(r.user_id)
        result.append(
            {
                "id": r.id,
                "user_id": r.user_id,
                "user_name": _person(user) if user else None,
                "action": r.action,
                "category": audit_category(r.action),
                "entity": r.entity,
                "entity_id": r.entity_id,
                "old_values": r.old_values,
                "new_values": r.new_values,
                "reason": r.reason,
                "details": r.details,
                "created_at": r.created_at,
                "context": context,
                "refs": refs,
            }
        )
    return result
