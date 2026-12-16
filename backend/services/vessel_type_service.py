from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.models.vessel import Vessel
from backend.models.vessel_type import VesselType
from backend.services.audit_service import AuditService


def list_vessel_types(db: Session) -> list[dict]:
    counts = dict(
        db.execute(
            select(Vessel.vessel_type, func.count(Vessel.id))
            .group_by(Vessel.vessel_type)
        ).all()
    )
    rows = db.scalars(select(VesselType).order_by(VesselType.name)).all()
    return [
        {
            "id": row.id,
            "name": row.name,
            "is_active": row.is_active,
            "vessel_count": counts.get(row.name, 0),
            "created_at": row.created_at,
            "updated_at": row.updated_at,
        }
        for row in rows
    ]


def get_vessel_type_by_name(db: Session, name: str) -> VesselType | None:
    # Case-insensitive so "tanker" cannot be added next to "Tanker".
    return db.scalar(
        select(VesselType).where(func.lower(VesselType.name) == name.strip().lower())
    )


def is_active_vessel_type(db: Session, name: str) -> bool:
    row = db.scalar(select(VesselType).where(VesselType.name == name))
    return row is not None and row.is_active


def create_vessel_type(
    db: Session,
    *,
    name: str,
    created_by_user_id: int | None = None,
) -> VesselType:
    name = " ".join(name.split())
    if not name:
        raise ValueError("Vessel type name cannot be empty.")

    if get_vessel_type_by_name(db, name) is not None:
        raise ValueError(f"Vessel type '{name}' already exists.")

    row = VesselType(name=name, is_active=True)
    db.add(row)
    db.flush()

    AuditService.log(
        db=db,
        user_id=created_by_user_id,
        action="CREATE_VESSEL_TYPE",
        entity="vessel_types",
        entity_id=row.id,
        new_values={"name": row.name, "is_active": row.is_active},
    )
    return row


def set_vessel_type_active(
    db: Session,
    row: VesselType,
    *,
    is_active: bool,
    updated_by_user_id: int | None = None,
) -> VesselType:
    old = row.is_active
    row.is_active = is_active
    db.flush()

    AuditService.log(
        db=db,
        user_id=updated_by_user_id,
        action="UPDATE_VESSEL_TYPE",
        entity="vessel_types",
        entity_id=row.id,
        old_values={"is_active": old},
        new_values={"is_active": row.is_active},
    )
    return row
